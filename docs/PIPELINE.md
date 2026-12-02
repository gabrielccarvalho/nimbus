# Pipeline

Every step runs in the worker as a job. Each handler reads inputs from the DB and storage, writes outputs, transitions the project and enqueues the next job in one transaction. Commands below are what `features/render/*` and the step handlers actually build. Paths are absolute paths resolved by the StorageAdapter.

All ffmpeg invocations use `-hide_banner -nostdin -y`. Long-running ones add `-progress pipe:1 -nostats` so the runner can parse progress (see "Progress").

## 0. download (`downloading → uploaded`, link imports only)

`importFromUrl` validates the link (http/https, public host, no fragment), creates the project in `downloading` with `sourceUrl` and enqueues `download`. The step (`features/pipeline/steps/download.ts`) asks the Downloader (`features/downloads`) for the video's details (title, language, thumbnail and YouTube's 100-point replay heatmap, stored on `projects.audience_heatmap`; `[]` when the video has none), then downloads into `tmp/downloads/<projectId>/`, moves the file to the project's source key, creates the source asset and continues to `probe`. The download dir is removed whatever happens; the sweep clears anything older than 24 h.

```
yt-dlp --no-playlist --no-warnings --ignore-config [--ffmpeg-location FFMPEG_PATH] \
  --flat-playlist --dump-single-json --skip-download URL
yt-dlp --no-playlist --no-warnings --ignore-config [--ffmpeg-location FFMPEG_PATH] \
  --format "bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=1080]+ba/b[height<=1080]/b" \
  --merge-output-format mp4/mkv --max-filesize MAX_UPLOAD_BYTES \
  --newline --progress-template "download:progress %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s" \
  --paths <download dir> --output "source.%(ext)s" URL
```

- At most 1080p: vertical output is 1080 wide, so anything larger only costs download time. H.264/AAC is preferred so the MP4 merge is a remux.
- Live, upcoming and still-processing streams, playlists and channel pages are rejected before downloading. The project takes the video's title.
- The site's thumbnail (yt-dlp's `thumbnail` field, https and public hosts only) is saved with `ffmpeg -i <url> -frames:v 1 -vf scale=640:-2` before the download starts. Failing to fetch it only logs a warning. Probe doesn't replace an existing thumbnail.
- Progress: the first stream (video) maps to 0–90%, the second (audio) to 90–100%, switching on yt-dlp's `[download] Destination:` lines.
- yt-dlp errors are mapped to readable reasons (`describeYtDlpError`): private, members-only, age-restricted and removed videos fail without retrying; rate limits and network errors retry with backoff. A signed-in request that gets no formats is tried once more without cookies; if that fails too, the signed-in failure is the one reported, as an out-of-date yt-dlp (ADR-0079).
- YouTube through the importer's browser (ADR-0096): when `YOUTUBE_VIA_EXTENSION` is `always`, or `fallback` and yt-dlp hits the bot check, the step runs yt-dlp through a local proxy (`features/relay/proxy.ts`) that turns each request into a `fetch` row in `relay_tasks` for the extension of the user who imported the link (`projects.imported_by`), then has the extension download the chosen video and audio streams straight into the bucket as multipart uploads of 16 MiB parts, one `transfer` row per part. At most 8 parts are outstanding per import, and each part's upload URL is signed as its row is created. The extension fetches a part from googlevideo in ranges of at most 10 MiB and PUTs it once. The extension's next claim takes `fetch` rows before `transfer` rows, then the oldest, so a second import's page requests aren't stuck behind the first one's video. The worker completes the uploads, copies the streams into the job's scratch dir, merges with ffmpeg and goes on to probe; the disk check budgets twice the video's size. It needs `STORAGE_BACKEND=s3`, and a project with no importer fails at once. When yt-dlp hits the bot check through the importer's browser, the step fails with "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then import the link again.".
- While no task is claimed the overview shows "Waiting for your browser". The first pickup may take 10 minutes. After that the step fails with "Open Nimbus in a browser with the Nimbus extension installed, then try again." when a fetch stays claimed for 60 s, when no part has finished for `max(5 min, 16 × part size / 256 KiB/s)` (about 17 min for 16 MiB parts: 4 parts at a time, each tried 4 times), or when a task stays pending for 2 minutes while none of the user's tasks, in any import, was claimed or finished. Rows are deleted when the step starts, when a dead worker's download is re-queued and when the step settles; the sweep removes leftovers older than a day.
- Retrying a failed download re-runs the step; a project that already has its source skips straight to probe.

## 1. probe (`uploaded → probing → transcribing`)

Input: source asset. Output: asset metadata, `thumbnail` and `proxy` assets.

```sh
ffprobe -v error -print_format json -show_format -show_streams <source>
```

Parsed with zod (`features/pipeline/steps/probe-parse.ts`). Width/height are swapped when the video stream has a ±90° rotation (side data `rotation` or `tags.rotate`). Display aspect = `w·SAR / h`.

```sh
# thumbnail at 10%
ffmpeg -ss <0.1·duration> -i <source> -frames:v 1 -vf scale=640:-2 -q:v 4 <thumb.jpg>

# proxy for previews and client-side webcam detection
ffmpeg -i <source> -vf scale=640:-2 -c:v libx264 -preset veryfast -crf 30 \
  -c:a aac -b:a 96k -movflags +faststart <proxy.mp4>
```

Failure modes: not a media file, no video or no audio stream, zero duration, ffprobe missing (job fails non-retryably with `DEPENDENCY_MISSING`).

## 2. transcribe (`transcribing → analyzing`)

```sh
ffmpeg -i <source> [-map 0:a:<voice track>] -vn -ac 1 -ar 16000 -c:a pcm_s16le <audio.wav>
```

The voice track comes from project settings (`audioTrack`, null for the default). Analysis keeps using the full mix when a voice track is chosen.

The Transcriber needs the workspace's Groq key (Settings › Workspace, `workspaces.groq_key`, stored encrypted). Without one the step stops after the audio, saves no transcript and finishes as skipped (`detail.phase: "skipped"`, `detail.skipReason: "no_key"`). The transcript is saved after each chunk (`onChunk`), with `transcripts.partial = { untilMs, audioTrack }` until the last one (`null` when complete). A later run with a partial transcript from the same audio track, and a language setting that is unset or the same, skips language detection and sends only the chunks from `untilMs` on (`fromMs`). When Groq rejects the key (`rejected`), answers 429 (`rate_limited`) or fails on the job's last attempt (`api_error`), during language detection or any chunk, the step also finishes as skipped and keeps the words already saved; a re-run only overwrites a transcript once it reaches further (ADR-0093). Only errors tagged `details.transcriber` count, so an ffmpeg failure still fails the step; analysis and selection run on the audio alone, clips have no captions, and the overview shows the Transcribe step as skipped (amber arc arrow) with the reason, links to Settings when there is no key or it was rejected, and otherwise offers "Transcribe now" (a `transcribe` re-run). A re-run without a key leaves an earlier transcript as it was (ADR-0091).

Spoken language, first match wins (`features/transcription/language.ts`):

1. the project's `language` setting when it isn't `auto`;
2. the language the video's page reports (yt-dlp `language`, stored as `projects.source_language`);
3. detection: 7 windows of 30 s spread across the recording, each cut with `ffmpeg -ss <t> -t 30 -c copy` and sent to the Transcriber without a language; the majority wins. Recordings under a minute use one window at the start.

The transcript stores the language and how it was chosen (`language_source`: setting, source, detected, whisper).

Then the configured Transcriber:

- **groq** (`features/transcription/groq.ts`): Whisper `whisper-large-v3-turbo` on Groq's OpenAI-compatible `POST /openai/v1/audio/transcriptions`, `response_format=verbose_json`, `timestamp_granularities[]=word` and `segment`, `temperature=0`. The audio goes in 10-minute FLAC chunks (16 kHz mono, about 1 MB a minute, under the free tier's 25 MB) that reach 5 s into their neighbours; each keeps only the words starting in its own span (`planChunks`, `chunkTokens`). The word list has no punctuation, so each word takes its spelling from the segment text when the two match (`punctuate`). The first chunk's language is sent with the rest, so a recording isn't split across languages. Progress is per chunk. Output is normalized (see BUSINESS_LOGIC → Transcription). About $0.04 per audio hour on the workspace's own Groq account.
- **fake** (`features/transcription/fake.ts`): deterministic sentences from `features/transcription/fake-transcript.json` (timed to the 20 s fixture), repeated every 20 s for longer media and cut at the media duration. Words are spread evenly across each sentence. Used whenever `TRANSCRIBER=fake`, key or not.

Failure modes: Groq rejects the key (`UNAUTHORIZED`) or rate limits (429): the step is skipped right away, keeping what was transcribed; 5xx or no connection (`EXTERNAL`) is retried and skipped the same way on the last attempt; a chunk too large (`TOO_LARGE`) or a 4xx (`VALIDATION`) skips at once; empty transcript (succeeds with zero words; selection falls back to loudness only).

## 3. analyze (`analyzing → selecting`)

```sh
ffmpeg -i <audio.wav> -af silencedetect=noise=-35dB:d=0.5,ebur128=metadata=0 -f null -
```

Both filters log to stderr. Pure parsers (`features/analysis/silence.ts`, `loudness.ts`) read:

- `silence_start: 12.345` / `silence_end: 14.5 | silence_duration: 2.155`. An unmatched trailing `silence_start` closes at media duration.
- ebur128 lines `t: 1.2  TARGET:-23 LUFS  M: -18.4 S: -20.1 ...`. Momentary loudness (`M`) is bucketed to 250 ms (max within bucket). `-inf`, `nan` and anything below −70 (ffmpeg reports about −120 for digital silence) clamp to −70. The UI and scoring use `normalizeLoudness`: audible buckets scaled 0–1 between the quietest and loudest audible values, floor → 0.

Speech density is computed from transcript words (words per second, 10 s window, 5 s step).

A second pass finds hard camera cuts on the proxy (the source when there is no proxy):

```sh
ffmpeg -i <proxy.mp4> -an -vf "fps=10,scale=160:90,select='gt(scene,0.25)',metadata=print" -f null -
```

`features/analysis/cuts.ts` reads the `pts_time` of each selected frame into `signals.cuts` (ms). It takes about 10 s per hour of proxy. Progress is 0–80% for the audio pass and 80–95% for this one.

## 4. select (`selecting → ready_for_review`)

The configured HighlightSelector returns raw candidates. Shared post-processing (`features/highlights/postprocess.ts`) snaps, bounds, de-overlaps and sorts them (rules in BUSINESS_LOGIC). Clips are inserted with status `candidate` and a starting layout from the workspace default (`features/layout/defaults.ts`), with no webcam box yet.

- **anthropic** (`features/highlights/anthropic.ts`): Messages API with structured outputs (`output_config.format` from the zod schema), `effort: "high"`, server-side refusal fallbacks (`fallbacks: "default"`). `stop_reason` is checked before parsing. An unparseable or truncated reply gets one repair turn; a refusal, API error or second bad reply falls back to HeuristicSelector, and each clip's reason starts with "Claude unavailable (…)" so the editor can see it.
- **visual review** (anthropic only, when the project has a proxy; `features/highlights/review.ts`): the first pass asks for 3× the clip count (at most 40). After post-processing, each candidate gets 12 frames from the proxy, from 3 s before its start to its end (`features/highlights/frames.ts`, one ffmpeg call per candidate with an input seek per frame, ~300 tokens per 640 px frame). Batches of 6 candidates go to `ANTHROPIC_REVIEW_MODEL` (default `ANTHROPIC_MODEL`) at `effort: "medium"`, in parallel. Claude re-scores each clip from what's on screen and moves its start to the payoff; post-processing runs again with `payoffStarts`. If the review fails, the top first-pass candidates are kept and each reason starts with "Not checked against the video (…)". Progress: first pass 10–60%, review 60–90%.
- The prompt (`features/highlights/prompt.ts`) contains the timestamped transcript (lines in another language marked `(game)`), the 15 loudest 250 ms buckets, silences, game dialogue stretches, runs of camera cuts, the niche's "look for" list and the length/count limits. Manual mode shows the same prompt plus a JSON reply format.
- **manual**: the step finishes with zero candidates and sets `awaitingManualSelection`; the Clips page shows the prompt and accepts pasted JSON (prose around the JSON is ignored), which goes through the same post-processing.
- **heuristic** (`features/highlights/heuristic.ts`): windows anchored at every sentence start and every 5 s, at the minimum length and at the midpoint of min/max. Loudness is the 90th percentile of normalized loudness in the window; density is words per second; keywords count hype phrases; question/answer is 1 when a question is followed by a non-question.
- **effects** (`features/effects/planner.ts`, pure): with the project's `autoEffects` on (default), every new clip gets a track planned from loudness, speech rate and the review's beats (`clips.beats`, kept so a reset never calls Claude again), using the clip's starting layout. It has no webcam box yet, so webcam effects wait until the editor finds the webcam and the save re-plans the un-edited track. Rules in BUSINESS_LOGIC. Heuristic and manual clips get audio-only placement.

## 5. webcam detection (per clip, in the editor)

Client-side (`features/layout/detect-webcam.ts`), not a pipeline step. The first time a clip whose layout uses the webcam but has no webcam box opens in the editor, an off-screen `<video>` seeks to 8 evenly spaced frames inside the clip's range of the proxy. "Find webcam" on the Layout tab runs it again for the current trim.

- **Border heuristic** (`border-heuristic.ts`, pure): frames are scaled to 320 px wide and grayscaled. For each pixel the second-smallest vertical/horizontal gradient across frames is kept (one frame may disagree, e.g. a scene cut), so only static edges survive. Rows and columns are ranked by their longest run of strong edge pixels; every pair of top rows × pair of top columns that forms a plausible overlay (2–35% of the frame, aspect 0.75–2.4) is scored by how much of its perimeter is edge. Among boxes within 0.12 of the best score that contain the best box, the largest wins, so an outer frame beats an inner detail but an unrelated static outline elsewhere (a HUD panel) can't.
- **Face detection**: MediaPipe Tasks Vision `blaze_face_short_range` (CPU, WASM served from `public/vendor/mediapipe`, installed by `pnpm run setup:vision`). It runs on the border box crop first (webcam faces are tiny in the full frame), then on the whole frame. If the assets are missing it is skipped and the border result stands.
- **Combining** (`detection.ts`, pure): border score ≥ 0.6 with a face inside → `cam-top` at ≥ 0.9 confidence; border alone → 0.8 × score; no border but a steady small face in ≥ half the frames → a 16:9 box around the face; otherwise `no-cam-blur-fill`.

`withDetection` (`features/layout/geometry.ts`, pure) applies the result: a found webcam keeps the clip's webcam mode and position and refits the gameplay box to it; no webcam switches the clip to `no-cam-blur-fill`. The editor autosaves it like any other edit, which re-plans an un-edited effect track. A clip rendered before it was opened renders its webcam mode as `no-cam-fill` (`renderableLayout`).

## 6. render_clip (`ready_for_review → rendering → done`)

Inputs: clip range, layout, caption pages → ASS file. Output: `render` asset.

Crop values are computed in TypeScript as even integers from normalized rects and the source size, so the filtergraph is a plain golden-testable string. Every graph ends with `fps=<fps>,format=yuv420p` and, when captions are enabled, `ass=<subs.ass>`.

### cam-top (and split-50 with 960/960)

```
[0:v]trim=start=2.000:end=31.500,setpts=PTS-STARTPTS,split=2[top_src][bottom_src];
[top_src]crop=346:216:1520:832,scale=1080:672,setsar=1[top];
[bottom_src]crop=934:1080:492:0,scale=1080:1248,setsar=1[bottom];
[top][bottom]vstack=inputs=2,fps=30,format=yuv420p,ass=filename=…c1.ass:fontsdir=…/assets/fonts[v];
[0:a]atrim=start=2.000:end=31.500,asetpts=PTS-STARTPTS[a]
```

"Cover" is done in TypeScript: `planLayout()` → `coverCrop()` shrinks each region to the output aspect (even integers) before scaling, so the graph never needs `force_original_aspect_ratio`. For the gameplay region the leftover width is distributed by `gameplayFocusX` (0 = left edge, 1 = right edge), which matters for 21:9. The same `planLayout()` drives the layout editor's canvas preview.

### no-cam-blur-fill

```
[0:v]trim=…,setpts=PTS-STARTPTS,split=2[bgsrc][fg];
[bgsrc]crop=606:1080:656:0,scale=1080:1920,boxblur=20:2,eq=brightness=-0.15,setsar=1[bg];
[fg]scale=1080:606,setsar=1[fgs];
[bg][fgs]overlay=(W-w)/2:(H-h)/2,fps=29.97,format=yuv420p,ass=…[v];
[0:a]atrim=…,asetpts=PTS-STARTPTS[a]
```

Golden copies of all three graphs and the edit graph live in `features/render/__golden__`.

### Effects

A clip with effect events renders through `effectsGraph` (`features/render/effects-graph.ts`) instead of `verticalGraph` (ADR-0053). `effectCommands` samples `frameAt` (`features/effects/frame.ts`, the same function the canvas preview draws) once per output frame and writes a `sendcmd` file: each region crops its layout rect, `scale@eN` resizes it so the zoomed or shaken crop lands at the destination size, and a fixed `crop@eN` picks the offset. Focus overlays a full-frame branch per target in use (the webcam, or the gameplay cover crop for full game) with `enable='between(t,…)'`. Captions are burned on top of the final frame, so effects never move them. Clips with no effects (`effects` null or empty) keep the plain graph and its goldens.

### Music and on-screen text

Each music clip in `audioMix.music` gets its track as another input, input-seeked to the clip's in-point (`-ss … -i <track>` after the source; a track used twice is copied locally once). `planAudio()` (`features/music/envelope.ts`) turns the mix, each track's duration, the clip length and the clip's transcript words (made clip-relative with `wordsInRange`) into one plan per music clip, and `audioGraph()` writes them as branches `[m0]`, `[m1]`… delayed to their start with `adelay` (golden `features/render/__golden__/audio-*.txt`, `cam-top-music.txt`, `effects-music.txt`):

```
[0:a]atrim=start=2.000:end=17.000,asetpts=PTS-STARTPTS,volume=-3dB,aformat=sample_rates=48000:channel_layouts=stereo[src];
[1:a]atrim=end=15.000,asetpts=PTS-STARTPTS,aformat=…,volume=-16dB,
  volume='pow(10,-0.5*(clip((t-0.800)/0.200,0,1)*clip((2.700-t)/0.200,0,1)+…))':eval=frame,
  afade=t=in:st=0:d=0.500,afade=t=out:st=13.500:d=1.500,adelay=0:all=1[m0];
[src][m0]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0:latency=1[a]
```

Each branch's `atrim` ends at the shorter of the music clip and what's left of the track, so a short track stops early with its fade-out fitted inside it, and `duration=first` keeps the output at the clip length. The `volume` expression is the duck envelope in the music clip's own time (−10 dB under each merged speech interval, 200 ms ramps; omitted when ducking is off or nobody speaks). `normalize=0` keeps every level as set, and the limiter only stops clipping. A muted original audio gets `volume=0`. A null `audioMix`, or one without music or narration, keeps the plain `[0:a]atrim` chain, with `volume=` when `sourceDb` isn't 0 and the limiter when it's above 0. `render_edit` never gets music. An AI video's narration (`narrationFor`: the voiceover of the latest approved script, its asset in the project) is one more input after the music, from 0 s, planned by `planAudio` as the `voice` track: 0 dB, no fades, never ducked, cut at the clip's end. The voiceover is mono, so its branch copies it to both sides with `pan=stereo|c0=c0|c1=c0` before `aformat`, whose own up-mix would put it 3 dB under what the browser plays. A voiceover whose file is gone fails the render like a missing narration. The browser preview plays it through the same plan.

Every caption lane writes its pages on its own layer (the lane's index) at its own `\pos` height. Every text in `textOverlays` adds one `Dialogue` above the caption layers in the `Title` style, from its start to its end, wrapped by libass (`\q0`) inside 90 px side margins, 240 px from the top or centred (`\an5`). They're burned with the captions, or alone when captions are off (golden `features/captions/__golden__/overlay.ass`).

### Output encoding

```sh
ffmpeg -ss <S−2s> -i <source> -/filter_complex <graph.txt> -map [v] -map [a] \
  -c:v libx264 -preset veryfast -crf 20 -c:a aac -b:a 160k -movflags +faststart \
  -progress pipe:1 -nostats <out.mp4>
```

Input seeking (`-ss` before `-i`) jumps to the nearest keyframe 2 s before the clip, and `trim` inside the graph cuts accurately relative to that point (the builder subtracts the pre-roll from `S`/`E`). The graph is written to a file and passed with `-/filter_complex` (ffmpeg ≥ 7 syntax; `-filter_complex_script` is deprecated) so long graphs never hit argv limits. Paths inside the graph (`ass=filename=…:fontsdir=…`) go through `escapeFilterPath()`, which escapes for both the filter-option and the graph level.

- Encoder: `VIDEO_ENCODER` (default `libx264 -preset veryfast -crf 20`). `auto` picks the first hardware H.264 encoder ffmpeg reports (`h264_videotoolbox -q:v 65`, `h264_nvenc -cq 23`, `h264_qsv -global_quality 23`) and falls back to libx264. `pnpm run doctor` shows which one will be used.
- ffmpeg writes into `projects/<id>/work/` and the file is moved into `renders/` only after a clean exit, so a crash or cancel never leaves a half-written render. The work ASS and graph files are always removed.
- Before starting, the step checks free space on `DATA_DIR` (`statfs`): it needs 2 × the estimate (8 Mb/s video + 160 kb/s audio at 1080×1920, scaled by pixel count) + 500 MB.
- A joined clip (ADR-0081) opens the source once per part, each with its own `-ss`, so parts an hour apart cost no more than neighbours. `joinedSource` trims each input and `concat`s them into `[vjoin]` and `[ajoin]`; the layout, effects, subtitle and audio graph runs on those as if they were the source. Words are remapped onto the clip's timeline before the ASS file is built, and a music input's index moves up by the number of extra inputs.
- A missing source file fails fast with `NOT_FOUND` (not retried).
- A clip whose music track was deleted, or belongs to another workspace, fails with `CONFLICT` ("This clip's music track was deleted. Pick another track or remove the music."). `CONFLICT` is retried with backoff before the clip turns `failed`.
- An on-screen text needs libass even with captions off. Without it the render fails with `DEPENDENCY_MISSING` ("This ffmpeg can't burn in on-screen text (no libass). Install one with libass or remove the text.").
- When a `render_clip` job ends (success, final failure or cancel), `settleRendering()` checks for other queued/running render jobs; when none are left the project moves `rendering → done` if any clip is rendered, otherwise back to `ready_for_review`. The worker's `onSucceeded` hook runs it after the job row is marked complete, so the job being settled isn't counted as active.
- Re-rendering a clip replaces its render asset and deletes the old file.

### Horizontal clips

A clip whose parts each name a file (`isMultiSource`) renders at 1920×1080 in two passes. First, `segmentArgs` (`features/render/segments.ts`, golden `segment.txt`) turns every part into a segment of the same shape: cover-cropped to 16:9, scaled to 1080p, 30 fps, 48 kHz stereo, with audio padded or trimmed to the part's length and silence from `anullsrc` for a file with no audio:

```sh
ffmpeg -ss 2.000 -t 3.000 -i <file> -filter_complex \
  "[0:v]crop=1440:810:0:134,scale=1920:1080,setpts=PTS-STARTPTS,fps=30,setsar=1,format=yuv420p[v];
   [0:a]aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=end=3.000[a]" \
  -map [v] -map [a] <encoder at crf 18> -c:a aac -b:a 192k <seg-0.mp4>
```

Then `concatList` writes the segments into a concat demuxer file, each with a `duration` line set to its part's length. Without it the demuxer places each file by its container length, which runs a frame past a part that isn't whole frames, and the picture drifts later than the captions by about a frame per part. The final pass reads it as one input and runs the usual graph with the full-frame fill layout, captions, text and music on top:

```sh
ffmpeg -f concat -safe 0 -i <list.txt> [-i <music>…] -/filter_complex <graph.txt> \
  -map [v] -map [a] -c:v <encoder> … <out.mp4>
```

- Each file is copied locally once, however many parts use it. Segments take 2–60% of the progress, the final pass 60–98%.
- The free-space check doubles the render estimate for the segments, which are removed when the job ends, whether it succeeded or not.
- The project's transcript words are already on the clip's timeline, so they go into the captions and the duck envelope without a remap.
- An AI video reads its words and voiceover only through `narrationFor`; without a narration for the latest approved script it fails with `CONFLICT` ("The narration is missing for this script").
- A part whose file was deleted, or belongs to another project, fails with `CONFLICT` ("A shot in this clip is missing. Remove or replace it, then render again.").

## 7. render_edit (horizontal silence-cut edit)

Started on demand (`startEditRender`), independent of the project status machine; one at a time per project. Output is an `edit` asset at the source resolution. Captions use the project's caption style scaled to the source height (font × height/1920 × 1.3) with the baseline at 90%.

Keep ranges = complement of silences longer than 1000 ms, each cut shrunk by 150 ms padding on both sides, adjacent ranges merged. Built as trim/atrim + concat:

```
[0:v]trim=start=A0:end=B0,setpts=PTS-STARTPTS[v0];[0:a]atrim=start=A0:end=B0,asetpts=PTS-STARTPTS[a0];
[0:v]trim=start=A1:end=B1,setpts=PTS-STARTPTS[v1];[0:a]atrim=start=A1:end=B1,asetpts=PTS-STARTPTS[a1];
...
[v0][a0][v1][a1]...concat=n=K:v=1:a=1[vc][ac];
[vc]format=yuv420p,ass='edit.ass'[v]
```

Why concat instead of `select`/`aselect`: `aselect` works on whole audio frames (~21–23 ms), so error accumulates across hundreds of cuts and drifts A/V sync. `atrim` is sample-accurate. Subtitle timings are remapped onto the cut timeline before generating the ASS file (ADR-0019).

## 8. sweep (maintenance, no project)

The worker enqueues one `sweep` on start and every 6 h (never two at once). It deletes partial uploads older than 24 h, files of projects that no longer exist, `work/` leftovers older than 7 h, and render files (`renders/`) and AI media (`media/`) no asset points to; voiceovers written at the project's top level before ADR-0109 are swept the same way. It also deletes relay tasks older than a day and expired `provider_cache` rows. Projects with queued or running jobs are skipped. The rules are the pure `planSweep` in `features/pipeline/sweep-plan.ts`.

## 9. sync_stats (no project)

Enqueued by the worker every 30 min for Nimbus publications whose age has passed 1, 2, 7 or 28 days since `publishedAt` without a snapshot for that age (`statsSyncDue`), and by "Refresh stats" in the clip dialog. It runs with `projectId: null` and never twice at once for one publication, counting batches too. The step calls `videos.list` (booked as quota kind `stats`) and then the per-publication sync shared with `sync_stats_batch` (`syncPublication`): the YouTube Analytics API for totals and the retention curve (not booked), the Short's daily views into `publication_daily` (from the publish day, or the last stored day minus 3) stamping `dailySyncedAt`, and a `publication_stats` snapshot. A failing Analytics read doesn't fail the sync; a failing daily read is retried at most once a day. Imported Shorts get the same reads, and also take their title and privacy from `videos.list`; a private or deleted imported Short becomes `removed`. A deleted video (empty `items` or a 404) marks the publication `removed`. An empty retention curve is stored as empty. When the daily quota is spent the job re-enqueues itself for after the reset. Access tokens are refreshed per call (`withGoogleToken`).

The same 30-minute timer runs `sweepStaleYouTubeData` at most once a day (tracked in memory): it deletes `publication_stats` snapshots fetched more than 30 days ago, a Short's latest included, so its numbers read "—" until the next refresh, and blanks the title of an imported Short that was imported over 30 days ago and has no snapshot from the last 30 days; the UI calls it "Untitled Short". `publication_daily`, `channel_daily` and `channel_top_videos` are Analytics data and are kept (Developer Policies III.E.4).

## 10. sync_stats_batch (no project)

Imported Shorts due a refresh are grouped per channel into batches of at most 50 (`enqueueStatsBatches`), skipping any already in an active `sync_stats` or batch job; `sync_uploads` enqueues batches the same way for the rows it imports. The step makes one `videos.list` call for all ids (1 unit, kind `stats`), treats an id missing from the response as removed, and runs `syncPublication` for each Short with its numbers. When the unit can't be spent, or Google reports the quota exceeded, the whole batch is re-enqueued for the reset. Stall timeout 10 min.

## 11. sync_uploads (no project)

Enqueued by "Import past Shorts" and, once a channel has been imported, by the worker's due sweep when the last pass is over a day old; never twice at once for one channel (`lockChannelJob`). It reads the uploads playlist (`channels.list`, then `playlistItems.list` pages and `videos.list` for ids not yet known), keeps Shorts (duration, or the `creatorContentType` probe when it answers) and stores them as `imported` publications. Every Data API call is booked under quota kind `import`. A first run walks the whole playlist. Timer runs skip known ids and stop after the first page that holds a video older than the last sync minus 7 days; a manual import (`full: true`) skips known ids but reads every page. Any probe error other than an authorization failure switches detection to duration for the rest of the run. When the quota is spent it re-enqueues itself for the reset with its page token and `passStartedAt`, which becomes `uploadsSyncedAt` when the pass finishes; when the worker shuts down between pages it hands the same payload to a new job that runs right away. New imports enqueue `sync_stats_batch` jobs. Publishing a clip takes the same channel lock before it deletes an imported row with its video id, so an import and a publish of one video never leave it listed twice.

## 12. sync_channel (no project)

Enqueued by the due sweep when the channel has never synced or the last sync is over a day old, and when the overview is opened in that state; the overview polls every 5 s while it runs. The due sweep skips a channel job type whose latest job failed less than 6 h ago. The step reads channel daily metrics from the Analytics API (not booked) for the range from the last stored day minus 3 (90 days back on the first run) through today in Pacific time, and replaces `channel_daily` for that range in one transaction, so a split read never sits beside an older unsplit one. It falls back to an unsplit read (`other`) only when YouTube rejects the `creatorContentType` dimension; any other error fails the job. It then reads the 50 most viewed videos of each period (7, 28 and 90 days ending at the last day with data) into `channel_top_videos`, which feeds "Top Shorts this period", and refreshes the daily curve of every published Short on the channel up to 31 days old (Analytics only: no unit, no snapshot; a Short whose read fails is skipped). Switching the workspace to another YouTube channel cancels its queued `sync_uploads`, `sync_channel` and `sync_stats_batch` jobs.

## 13. analyze_performance (no project)

Enqueued by "Find patterns" on the Insights tab, never twice at once for one channel. It runs with `projectId: null` and needs enough published clips with stats a few days old (`INSIGHTS_MIN_CLIPS`, `INSIGHTS_MIN_AGE_DAYS`). The step sends their stats and retention to Claude (`features/insights/prompt.ts`), records one `claude_run` with no project, cleans the suggestions (limits, evidence ids) and replaces the channel's pending ones, keeping rejected ones. Nothing changes the playbook until a person approves a suggestion.

## 14. probe_music (no project)

Enqueued with `payload: { trackId }` in the same transaction that inserts a music track as `processing`, once its upload completes. The step runs ffprobe on a local copy (`parseAudioProbe`) and decodes it once to 8 kHz mono for 240 waveform peaks, then stores `durationMs` and `peaks` and marks the track `ready`. A track that's gone or no longer `processing` makes it a no-op. A file without an audio stream, or one ffprobe can't read, fails at once (`UNSUPPORTED_MEDIA`); other errors retry up to 3 attempts. Only the final failure marks the track `failed` with the user message ("This file has no audio"), and the file stays stored until the track is deleted. The music library and the clip editor poll `router.refresh()` every 3 s while a track is processing; the track picker lists processing and failed tracks but only `ready` ones can be picked, and saving or rendering a clip with a track that isn't ready is refused.

## 15. research (`researching → awaiting_angle`, AI videos)

`createAiProject` creates the project in `researching` and enqueues `research` in one transaction; "Research again" (`researchAgain`) and a retry enqueue it again. The step (`features/pipeline/steps/research.ts`, logic in `features/ai/research.ts`, ADR-0100):

1. Queries are the topic, the angle and the AI writer's suggestions, de-duplicated without case and capped at 5 (`RESEARCH`).
2. Each query runs through the Downloader as one argument, `ytsearch25:<query>`, relayed through the creator's browser on hosted instances. Progress 5–35%.
3. Up to 150 unique ids go to `videos.list` 50 at a time.
4. The 15 channels with the most hits get `channels.list` for their uploads playlist, one `playlistItems.list` page each for their 15 latest uploads, and `videos.list` for those not yet known. Progress 35–60%. Every Data API call first books 1 unit of kind `list` (`spendQuota`); a refused booking, or YouTube's own quotaExceeded, fails the run at once, without a retry, with "Today's YouTube quota is used up. Research again after the reset."
5. `scoreOutliers` keeps the 10 best long videos; with none it fails with "YouTube has no long videos on this topic yet. Try a broader topic."
6. The top 5 get their captions' first 90 s in the brief's language, each in its own scratch directory; a failure leaves the opening empty and is logged. Progress 60–75%.
7. The AI writer proposes angles. Evidence ids not among the outliers are dropped, and an angle left with none; with no angle left the run fails ("Claude's angles didn't cite the videos found"). Progress 75–95%.

One transaction then upserts the project's `ai_research` row (incrementing `runs`), records a `claude_run` when `researchBilled(runs - 1)`, and moves the project to `awaiting_angle`. A cancel that lands first makes that transition fail, so nothing is saved or billed. The step reports `{ kind: "research", phase, done, total }` as its detail. Relay tasks left by the job are deleted when it ends. Stall timeout 15 min.

## 16. write_script (`scripting → awaiting_script`, AI videos)

`chooseAngle` checks the index against the research's angles ("Pick an angle first") and the project's Claude scripts against `SCRIPT_WRITES_PER_VIDEO` (5), then, in one transaction under the project's row lock, saves the chosen angle, moves to `scripting` and enqueues `write_script`. The step (`features/pipeline/steps/write-script.ts`, ADR-0102) hands the AI writer the brief, the chosen angle and the outliers it cites. Claude may answer up to 4 times (2 attempts for valid JSON, each again when the length is off by more than 25%), and each reply reports progress. Each scene gets a random id, and one transaction adds the script as the next `claude` version and moves the project to `awaiting_script`; a cancel that lands first makes that fail, so nothing is saved. Writing a script counts no usage. Stall timeout 30 min, which covers one 64k-token streamed reply at about 36 tokens a second. Known limitation: progress comes only between replies, so a slower reply times out; the proper fix is reporting liveness on stream events inside `request()`.

## 17. voice (`voicing → sourcing`, AI videos)

Go (`startAiVideo`) enqueues it in the transaction that charges the AI video and moves the project to `voicing`; a retry of a failed `voicing` checks Go's rules again (`chargeRetry`: approved script, the plan's length cap) and charges again before it enqueues, in the same transaction as the resume. The step (`features/pipeline/steps/voice.ts`, logic in `features/ai/voiceover.ts`, ADR-0104):

1. The latest script must be approved ("Press Go on the script first"). When the project's voiceover is for this script (`voiceoverFor`) and in the brief's voice, a Go after a cancel, the step logs "narration already voiced", moves to `sourcing` and enqueues `source` without asking the synth (ADR-0108). Otherwise the voice is `briefVoice(brief)`, sent as its `STOCK_VOICES` ElevenLabs id; a server that can't voice fails with `DEPENDENCY_MISSING`.
2. `voiceScript` sends each scene's narration to the `VoiceSynth` with the previous and next scene's narration as context, `VOICE_CONCURRENCY` (3) at a time, and writes the clips in scene order to `narration.pcm` in the job's scratch with 300 ms of silence (`SCENE_PAUSE_MS`) between them. Only the next 3 scenes are requested ahead of the last one written, so memory holds at most 3 clips. A `VALIDATION` from the synth fails the run as "ElevenLabs couldn't voice scene 3" (1-based); any other error passes through with its own retry rule, and the requests still in flight are aborted. Progress 5–90% and the detail `{ kind: "voice", done, total }` come after every scene.
3. The scene timeline (`layoutScenes`) is measured from the PCM bytes written so far, so rounding never drifts from the joined audio. Each scene's words come from its character alignment (`usableAlignment`), or the narration spread evenly over the clip when the alignment is missing or broken (`evenAlignment`), shifted to the scene's start (`wordsFromAlignment`).
4. ffmpeg encodes the PCM (s16le, 24 kHz, mono) to AAC 128k with `+faststart` as `projects/<id>/media/voiceover-<stamp>.m4a` (`produceFile`, ADR-0109).
5. One transaction checks the job is still running (`lockRunning`, else `CANCELLED`, so a cancel followed by a new Go can't let this run land), creates the `voiceover` asset (`audio/mp4`), upserts the project's `ai_voiceovers` row (script, asset, voice, duration, characters voiced, scene timeline), deletes the previous voiceover asset row, saves the words as the project's transcript (the brief's language, `languageSource: "setting"`), moves to `sourcing` and enqueues `source`. A cancel that lands first makes the transition fail: the new file is removed and nothing is saved. After the commit the previous voiceover's file is removed, logging a failure instead of failing the step.

Its final failure (`AI_DRAFT_JOB_TYPES` in `onJobFinalFailure`) refunds the AI video (`refundAiVideo`) and marks the project failed in one transaction. A cancel doesn't refund; it returns the project to `awaiting_script` and the next Go reuses the charge. A retry voices every scene again. Stall timeout 5 min: progress comes after every scene.

## 18. source (`sourcing`, AI videos)

Voicing moves the project to `sourcing` and enqueues `source` (`features/pipeline/steps/source.ts`, ADR-0110).

1. The latest script must be approved ("Press Go on the script first") and voiced: `voiceoverFor(projectId, script.id)`, or the step fails without a retry with "The narration is missing for this script". Relay tasks left by an earlier attempt of the job are deleted first, and the worker, or `recoverExpired` for a dead worker's job, deletes the job's relay tasks when it ends, as for `research` and `download`. Sources are created per run, so their caches never cross runs or workspaces: `ownMediaSource(db)`, then `youtubeSource` over `getDownloader({ relayUserId: project.importedBy, jobId, firstPickupMs: FOOTAGE.relayProbeMs })` (tiers 2–3, below), then `stockSource` when a `StockLibrary` is configured (`getStockLibrary(db)`: Pixabay by default with `PIXABAY_API_KEY`, Pexels with `STOCK_FOOTAGE=pexels` and `PEXELS_API_KEY`, ADR-0115). Stock matches are keyed `<library>:<id>` (`pixabay:125`), the key the 15% share check reads from the origin. Pixabay searches go through `provider_cache` for 24 h, as Pixabay's API terms require (`providerCacheRepository`, keyed by a hash of the provider and the URL without its `key`, no workspace data); the cache is best effort, so a database error reading or writing it is logged with the provider only and the search goes on uncached; a search that fails with `EXTERNAL` or `UNAUTHORIZED` (a refused key, a 429 after one wait of at most 10 s, a 5xx) skips the rest of tier 4. Stock photos are tier 5's first still source (`photosSource(stock)`, ADR-0116), not a tier 4 match. Commons images are the second (`commonsSource(getCommonsLibrary())`, `COMMONS_LIBRARY=wikimedia` by default, no key): the first two search terms, each searched once a run and at most 30 searches (`FOOTAGE.commonsSearches`), through the MediaWiki API in the File namespace with `maxlag=5`, one request at a time, under `User-Agent: NimbusFootageBot/1.0 (+COMMONS_CONTACT) bot` (without the contact when unset). A file is kept only when `commonsLicence` passes (CC0, public domain or CC BY, no `Restrictions`, not `NonFree`), it is a JPEG or PNG at least 1280 px wide and 1.3:1, and its 16:9 crop at 1920 px is clean; the artist's HTML is stored as text with one https link (`plainArtist`). The chosen file is downloaded at 1920 px from `upload.wikimedia.org` or `thumb.wikimedia.org` only; the origin keeps the file page, title, author, `licenceName` and `licenceUrl`, keyed `commons:<pageid>`. A `maxlag` error, a 429 or a 503 waits once (`Retry-After`, at most 10 s); any other failure skips the rest of Commons for the run. The judge (`getShotJudge`) and the card designer (`getCardDesigner`, `CARD_DESIGNER=anthropic` by default) are null without `ANTHROPIC_API_KEY`.
2. `sourceFootage` cuts the voiceover's scene timeline into slots (`shotSlots`); only scenes the voiceover has are sourced. One vision budget (`FOOTAGE.visionCalls`, 40) is shared by the tiers. Each source's `matches` runs in tier order and reports its phase; an `AppError` other than `CANCELLED` is logged and that source contributes nothing. A source that answers `skipped` (YouTube when the relay is gone) contributes nothing either, so no fetch round is spent on matches it can't fetch.
   - YouTube (`features/footage/youtube-source.ts`, ADR-0113), only with a judge: up to 6 Creative Commons searches (`ccSearchUrl`, the topic first, then the scenes' search terms by how many scenes share them) and, for each official channel matching the topic (`officialChannelsFor`, at most 3), its search for the top 2 queries, at most 12 in all (`FOOTAGE.youtubeSearches`), each listing `FOOTAGE.youtubePerSearch` hits through `Downloader.listing` (`yt-dlp --flat-playlist`). Hits outside 10 s–30 min are dropped; the pool is ranked per scene on shared title words (`rankPool`, best 3 a scene) and judged most-wanted first (`judgeOrder`). Each video's `details` must pass the rights check (tier 2: its own licence is CC BY; tier 3: its handle is one the official list searched) and have a storyboard; the storyboard sheets holding up to 48 evenly spread frames are fetched from `ytimg.com` (`fetchImage`, relay `fetch` tasks when relayed), cut into one contact sheet (`storyboardSheetArgs`, frame times from the storyboard's frame rate) and judged under the shared vision budget. `fetch` downloads only each window plus its 2 s handles (`downloadSection`, ≤ 10 s, at most `FOOTAGE.youtubeDownloads` videos a run); the relay transfers one ≤ 720p video-only file per video instead and cuts on the worker.
   - On the hosted app the relay gets `FOOTAGE.relayProbeMs` (20 s) to pick up a request. If the first listing isn't picked up in time the YouTube tiers are skipped for the run (`skipped: true`, every later call declines at once); if the relay goes away while judging, the tiers are skipped the same way and nothing judged is kept. A run never waits longer for the browser.
3. Up to 3 rounds: `assignShots` picks each slot's chosen match and up to 2 alternatives, then every chosen pick is fetched, sequentially and grouped by match (one `fetch` per match with all its windows). A fetch that resolves null adds the match to the excluded set and the round repeats; picks already fetched are reused. After the last round, the alternatives of the slots that have footage are fetched once; one that fails is dropped.
4. Scenes with empty slots go through `fillStills` (`features/footage/stills.ts`, ADR-0116), only with a judge. Per still source in order (stock photos, then Commons), over the scenes not yet filled: each scene's candidates (at most 6, keys already used this run dropped; a failed search skips the rest of that source) are judged 8 scenes a sheet (`photoSheetArgs`, previews under generated scratch names, only tiles holding a photo listed, a sheet with none not sent) by `choosePhotos`, which ranks up to 3 tiles a scene, best first, under its own budget (`FOOTAGE.stillVisionCalls`, 10, taken right before each call; a failed judgement leaves its scenes to the next source). Choices scoring at least 0.6 are tried best first, at most 3 a scene and source: the image is downloaded under a generated name and staged as a Ken Burns clip (`stageKenBurns`, seed = the scene's index in the script, length = its empty slots' span), origin tier 5 with the library's licence, page and author. A failed download or ffmpeg run drops that candidate only. A filled scene's slots take consecutive picks along its clip (`slot.startMs - firstSlot.startMs`), clamped to its probed length (a clip too short for them gives the title card instead); at most `FOOTAGE.stills` images a run. Scenes left over, at most `FOOTAGE.cards` (40), go to the card designer 20 a call (`FOOTAGE.cardScenesPerCall`), at most 4 calls (`FOOTAGE.cardCalls`), each taken right before the call; briefs in a language outside `CARD_LANGUAGES` (every brief language but ru) aren't sent. The brief's language picks the card fonts (`cardFontSet`): Oxanium for display and Nunito Sans for body, or for ja, ko and zh the language's Noto Sans CJK file for both (ADR-0120). A ja, ko or zh brief on a worker without that file fails the step before anything is searched, designed or staged, with `DEPENDENCY_MISSING` and no retry ("This video needs the Japanese, Korean or Chinese caption font. Run pnpm fonts:cjk on the server."), so the AI video is given back; `stageCard` and `stageTitleCard` refuse the same way. Each layout is re-checked with `cardLayoutSchema`, `cardFontsRender` (every character must be one every font of the set draws, `CARD_FONT_METRICS` in `card-glyphs.ts`) and `cardTexts`, which wraps each text to its box by the fonts' advance widths (also in `card-glyphs.ts`, without kerning; every code point from U+2E80 up counts as the set's widest there, 1 em for CJK, so Hangul's 0.92 em measures as 1) and shrinks it in 10% steps down to 60% of its size until it fits its lines; a line breaks between CJK characters (Han, kana, Hangul, full-width forms), never before closing punctuation or after an opening bracket, while a Latin or digit run stays whole unless it alone is wider than the line. A layout that still overflows gets a title card. It is then drawn by `stageCard`: one `drawtext` per text, each read from its own file with `expansion=none` (origin `designed_card` with `card`). A scene with no layout, or whose card fails to render, gets `stageTitleCard(scene.narration)` (origin `title_card`): `fitTitleCard` wraps the narration the same way into a 1760 px box of at most 4 lines at 72 px, shrinking in the same steps, and cuts it with "…" only at 60%; a Latin title card measures by Nunito Sans alone (`TITLE_CARD_METRICS`, so Cyrillic counts at its own width), and a character the font lacks counts as 1 em. A designer error other than a cancel is logged and its scenes get title cards. The "footage sourced" log counts these calls as `stillVisionCalls`, apart from `visionCalls`.
5. Picks are mapped to the staged file's time (`startMs - offsetMs`) and clamped to its probed length (`clampPick`), since a stock API's duration can run past the file: a pick that runs past the end moves back to end there, keeping its length when the file allows. A file probed at 0 ms or less, or a clamped pick shorter than half its slot, counts as a failed fetch in step 3: its match is excluded and the next round plans the slot again (other candidates, under the same share and exclusion rules); after the last round a slot still without a usable pick takes a still (4), and the unused file is removed with the other unused staged files. An alternative that clamps too short is dropped. A kept pick can still be shorter than its slot, so composing fills the gap (`features/footage/timeline.ts`): `shotTargets` gives each shot the time from its start to the next shot's (the first from 0, the last to the narration's end), merging a shot under 1 s into the one before it; `fitTimeline` runs a short pick on in its own file, carries what the file can't give to the next shot, then back to the earlier ones, and last repeats the longest file, the final repeat padded to 1 s, so the clip may run up to 999 ms past the narration. A file under 1 s can't hold a part, so its whole shot carries on. With no file of at least 1 s, or more than 300 parts, there is no timeline (`null`); `swapPart` answers `null` the same way, and for a file under 1 s, and the parts stay as they were. Files staged for picks that lost their slot in a later round are removed. `pendingSlots` marks a shot `youtubePending` unless its final pick is tier 1, 2 or 3: every other shot when YouTube was skipped, otherwise one that the first plan, before any fetch, gave a tier 2 or 3 pick (its YouTube footage couldn't be fetched). The workspace's own footage outranks YouTube, so a tier 1 shot is never pending. Progress: own 5–30, YouTube 30–60, stock 60–80 (fetching 70–80, the phase naming the source being fetched), photos 80–87, Commons 87–92, cards 92–95, saving 95, with the detail `{ kind: "source", phase, done, total }`.
6. On any throw, everything staged so far is removed and the error rethrown.
7. `saveFootage` runs one transaction: the job must still be running (`lockRunning`, else `CANCELLED`), every staged asset is created with its origin, `replaceShots` writes the shots, footage and still assets no shot uses (`assetIdsInUse`) are deleted, and the project moves to `composing` and enqueues `compose`. If the transaction throws, every staged file is removed. After the commit the replaced assets' files are removed, logging a failure instead of failing the step.

The step logs the shots by tier, the pending shots, the stock files and stills used and the vision calls. `sourcing` is in `AI_DRAFT_STEPS`, so its final failure refunds the AI video in the transaction that marks the project failed. The job runs once (`SINGLE_ATTEMPT_JOB_TYPES`): its budgets live in the run, and a provider fault is already absorbed by its tier, so what fails the job is local. A person's retry charges again and sources everything again with fresh budgets, without voicing. Stall timeout 15 min: progress comes after every judged sheet, search, fetch and still.

## 19. compose (`composing → ready_for_review`, AI videos)

Sourcing moves the project to `composing` and enqueues `compose` (`features/pipeline/steps/compose.ts`), which runs `composeDraft` (`features/ai/compose.ts`, ADR-0119):

1. The narration comes from `narrationFor` (the approved latest script, its voiceover and the transcript words), or the step fails without a retry with "The narration is missing for this script". The script's shots (`shotsFor`) must not be empty, or it fails without a retry with "No footage was found for this script. Go again from the script."
2. Each `still` asset any shot picks (chosen or alternative: designed and title cards) is copied to scratch and held as a 1080p, 30 fps H.264 mp4 without audio (`stageHeldStill`, `heldStillArgs`: `-loop 1`, scaled up and cropped to 1920×1080, `-tune stillimage`, `+faststart`), as long as its longest pick plus `COMPOSE.stillHandleMs` (2 s) on each side. The mp4 is a `footage` asset with the still's origin unchanged, and the still's picks shift by 2 s onto it.
3. `fitTimeline(shotTargets(shots after the shift, voiceover.durationMs), durationOf)` lays the shots out over the narration (step 18.5). No timeline (`null`: no file of at least 1 s, or more than 300 parts) fails the step like an empty shot list.
4. Zooms come from `narrationEffects(narrationBeats(…), length)`: a scene's first word, at most every `COMPOSE.beatGapMs`, plus scenes with on-screen text, never on a tier 5 part (photos and cards already move or are flat), at most `COMPOSE.maxEffects`. Music is `narrationMusic` over the workspace's newest `ready` track of at least `COMPOSE.musicMinTrackMs` (`latestReady`), looped and faded at `COMPOSE.musicDb`, with the source audio muted and ducking on; with no such track the mix has no music. Captions take the workspace's caption style (`getAppSettings`) with `position: "bottom"`.
5. One transaction: the job must still be running (`lockRunning`, else `CANCELLED`); the held mp4s are created, `remapPicks` moves every pick of a held still onto its mp4, the JPEG assets no shot uses any more are deleted, the project's existing clips are deleted (a retried compose replaces its draft), the music track is share-locked (a track deleted meanwhile leaves the mix without music), and the draft is created: one `horizontal` `candidate` clip from `storedParts(parts)`, titled with the project's name (100 characters), no hook, `FILL_LAYOUT`, the effects, the audio mix and the caption overrides. The project moves to `ready_for_review`. If anything throws, the held files are removed. After the commit the deleted JPEGs' files are removed, logging a failure instead of failing the step.

Progress: holding stills 5–85 with the detail `{ kind: "compose", phase: "stills", done, total }` ("Preparing cards · 2 of 5"), then 90 with `{ kind: "compose", phase: "assembling", done: 0, total: 0 }` ("Assembling the video"). The step logs the clip, its part count, the stills held and whether it has music. `composing` is in `AI_DRAFT_STEPS`, so its final failure refunds the AI video as for `voice` and `source`; a retry charges again the same way and enqueues only `compose`. A project failed at `composing` can also go back to the script (`backToScript`, `failed → awaiting_script`), keeping the approved script, the voiceover and the shots; the next Go charges and counts as any Go. Stall timeout 5 min: progress comes after every still.

## 20. refind_footage (AI drafts)

The editor's "Search again" and "Fetch YouTube matches" enqueue `refind_footage` through `requestRefind` (`features/footage/refind.ts`, ADR-0121) while the project stays where it is. Under the project's row lock the request needs the project at `ready_for_review` or `done` ("Footage can change while the draft waits for review"), no queued or running `refind_footage` or `revoice` ("Wait for the footage or narration update to finish") or `render_clip` ("Wait for the render to finish"), and `projects.ai_searches` under `FOOTAGE.searchesPerVideo` (30, "You've searched 30 times for this video."). Fetch needs a `youtubePending` shot the person hasn't edited ("No shot is waiting for YouTube footage"); Search again needs the shot in this project (`NOT_FOUND` "Shot not found"). The request adds one to `ai_searches` and enqueues; a failed job doesn't give it back. The payload is `{ mode: "youtube" }` or `{ mode: "search", shotId }`.

The step (`features/pipeline/steps/refind.ts`) runs `sourceFootage` (step 18) on the approved latest script's narration with a `scope`: only the scenes of the shots it works on are searched, and in search mode matches whose source key one of the shot's current picks has are dropped. A scoped run designs no cards and makes no title cards; a slot it can't fill is left out. New shots map back to `ai_shots` by `(sceneId, slot)`; a slot with no row is ignored.

- **youtube**: only the YouTube source (the relay probe as in step 18: 20 s, never waiting for the browser), no stills, for the pending shots with no `editedAt`. When YouTube was skipped the job saves nothing, removes its files and ends with the detail `{ kind: "refind", outcome: "no_browser" }`. Otherwise one transaction (`lockRunning`): for each of those shots whose new chosen pick is tier 2 or 3, the clip's parts of that shot become one part (its later parts give their time to its first) that takes the pick through `swapShot` → `swapPart`; the old chosen pick goes first in the alternatives. A swap that can't refit or would bring a source over its 15% share (`newSourceShareProblem`, against the narration's end) is skipped. Every attempted shot gets `youtubePending = false`, and a `rendered` clip goes back to `approved`.
- **search**: every source as in step 18 and the stills (photos, then Commons), for the one shot. The slot's new chosen pick and its alternatives, up to `FOOTAGE.alternatives + 1` (3), replace the shot's alternatives; the chosen pick and the clip don't change. No new pick leaves the shot as it was.

The save locks the draft clip first and reads the shots again under it: a youtube run works only on the shots still pending and unedited, a search compares against the shot's chosen pick as it is now. The source keys excluded in search mode are `footageSource`'s, so a pick stored without a `sourceKey` falls back to its URL or licence and title like the share rule. A run that changes no shot ends with the detail `{ kind: "refind", outcome: "no_matches" }`; a swap bumps `clips.version`. `cancelDraftEdit` (`features/ai/draft-lock.ts`) cancels a queued or running `refind_footage` or `revoice` under the project's row lock; a running one finds out at `lockRunning` and saves nothing. Its relay tasks go when it ends or its lease is recovered (`RELAY_JOB_TYPES`).

Only the new files a shot now picks become assets; the rest are removed, and footage no shot or clip part uses any more is deleted with its file after the commit. Progress and detail are step 18's, then 95 while saving. `SINGLE_ATTEMPT_JOB_TYPES` holds it (its search budgets live in memory), its final failure leaves the project as it is, and its stall timeout is 15 min. While it's queued or running, `updateClip` on an AI project and `startClipRenders` answer `CONFLICT` "Wait for the footage or narration update to finish" (`assertDraftIdle`).

## 21. revoice (AI drafts)

The editor's "Re-voice" on a selected scene enqueues `revoice` through `requestRevoice` (`features/ai/revoice-service.ts`, ADR-0123) while the project stays where it is. The narration is trimmed and must be 1–600 characters ("Write the narration before re-voicing", "Keep the narration to 600 characters"). Under the project's row lock the request needs the project at `ready_for_review` or `done` ("Narration can change while the draft waits for review"), no queued or running draft update or render (as in step 20), the scene in the approved script and its narration (`NOT_FOUND` "Scene not found"), a narration that differs from the scene's ("Change the narration before re-voicing"), and room under the cap: `ai_voiceovers.revoiced_characters` plus the new narration's characters (code points, `narrationCharacters`) at most `Math.floor(COMPOSE.revoiceShare × characters)` (half the script; `CONFLICT` "Re-voicing is capped at half the script: {left} characters left."). It adds the characters to `revoiced_characters` and enqueues `{ sceneId, narration }`; a failed or cancelled job doesn't give them back. `saveVoiceover` resets the count to 0 for a new script and keeps it for the same one.

The step (`features/pipeline/steps/revoice.ts`) ends at once when the script's scene already has the payload's narration (a retry after its commit). It decodes the current voiceover to s16le 24 kHz mono in scratch first (AAC's priming is trimmed on decode, so the PCM is the encoded length; checked with ffmpeg 8), so a missing file fails it before ElevenLabs is paid (`CONFLICT` "The narration is missing for this script", no retry). Then it synthesises the scene with the voiceover's voice, the previous and next scenes' narration as context, and replaces the bytes between the scene's start and end (`pcmBytesAt`) with the new PCM. `spliceTimeline` keeps earlier scenes and words, places the new words (`usableAlignment`, else `evenAlignment`, `wordsFromAlignment`) at the scene's start, and moves later scenes and words by `deltaMs`, the new length minus the old. The PCM is encoded as in step 17 (`encodeNarration`). The whole voiceover is held in memory while it's spliced: about 2.9 MB a minute, 58 MB for 20 minutes.

One transaction (`lockRunning`, then the draft clip's lock): the scene's narration changes in place in the approved script (no new version, so the charge, the shots and `voiceoverFor` stay put), a new `voiceover` asset, `saveVoiceover` with the new scenes and duration (`characters` unchanged), the transcript, the scene's shots rescaled inside it and later shots moved by `deltaMs` (`shiftShots`), and the clip through `shiftClipEdit`. The part that ends the scene (or spans its end) gets `deltaMs` more, a cut longer than it comes out of the parts before it, a part left under 1 s gives its time to its neighbour, and `fitTimeline` refits them; a scene that ends past the clip leaves the parts alone. When they can't be refit the job fails before saving anything ("The draft's shots can't be fitted to the new narration. Try a different length.", no retry). Captions added by hand and on lanes, on-screen text and effect events are moved by the same map as the shots: inside the scene they keep their share of it, after it they move by `deltaMs` (an item that ends up empty goes); caption page edits are dropped; everything is clipped to the new length. Music that is still compose's untouched bed (`narrationMusic` for the old length) is laid again for the new one; otherwise each lane's back-to-back copies stay back to back, none runs past its track, and music that reached the clip's end is extended, or repeated from the track's start, to the new end with its fade-out on the last copy (at most 8 clips). The clip's version goes up and a `rendered` clip goes back to `approved`. The old voiceover asset is deleted, and its file after the commit; a failed or cancelled save removes the new file and changes nothing.

Progress is 30 after decoding, 60 after the voice, 90 after encoding. It's not a relay job, keeps the default attempts, has no project status (`statusForJob` null), its final failure leaves the project as it is, and its stall timeout is 5 min. `assertDraftIdle` and `cancelDraftEdit` treat it like step 20.

## Progress

`-progress pipe:1` emits `key=value` blocks ending in `progress=continue|end`. The pure parser (`features/render/progress-parser.ts`) reads `out_time_us` (or `out_time_ms`, which is also microseconds) and returns `min(100, out_time / expected_duration · 100)`. The runner throttles DB writes to at most one per 500 ms.

## Cancellation and timeouts

The runner accepts an `AbortSignal`. Abort sends `SIGTERM`, then `SIGKILL` after 3 s. Jobs fail when they stop making progress, not after a fixed time, so a 7-hour recording isn't killed for being long: any `reportProgress` or `reportDetail` call resets the watchdog. Limits without progress (`jobStallTimeoutMs`): download, transcribe, edit renders, publishing and script writing 30 min; highlights 20 min; probe, analysis, clip renders, uploads imports, research, sourcing and finding footage again 15 min (downloads report progress per file); sweep and stats batches 10 min; stats and channel syncs, music probes, voicing, composing and re-voicing 5 min. Every job is also capped at 24 h in total. The worker re-queues jobs whose lease expired (their worker died) on startup and every lease interval after that. A job that died on its last attempt fails through `onFinalFailure` with `TIMEOUT` "Worker stopped while running this job", like any other final failure, and its project fails only while it is still in that job's step (ADR-0106). The last 4 KB of stderr is stored in `jobs.error` on failure.

## Captions (`features/captions`)

`wordsInRange()` takes the transcript words starting inside the clip (times made relative to the clip start), `buildCaptionPages()` groups them (rules in BUSINESS_LOGIC), `editCaptionPages()` applies the editor's text and timing edits and the clip offset, and `buildAss()` writes a 1080×1920 ASS file. With highlighting on, each page becomes one `Dialogue` per word, all identical except for a `{\c&H…&}` color override on the current word, positioned with `{\an2\pos(540,Y)}` where Y = baseline × 1920. Text is uppercased per style and `{`, `}` and `\` are replaced with full-width forms so transcript text can't inject override tags.

Presets (`styles.ts`): `punch` (Oxanium ExtraBold 92, uppercase, 7 px outline, 3 words), `clean` (Nunito Sans ExtraBold 72, outline + shadow, 4 words), `boxed` (Nunito Sans ExtraBold 68 on a 75% opaque box). Colors are the `background` (text), `foreground` (outline/box) and `primary` (highlight) tokens. The `font` override picks any font from `CAPTION_FONTS` (Oxanium, Nunito Sans, Pricedown). Font files live in `assets/fonts` and are passed to libass with `ass=…:fontsdir=assets/fonts`, so renders don't depend on system fonts. The OFL fonts are committed; Pricedown must be installed locally (ADR-0048).

Japanese, Korean and Chinese captions and on-screen text use Noto Sans JP, KR or SC Bold whatever the style's font (`SCRIPT_FONTS`, `captionFace`), picked by the AI brief's language or the transcript's. The ASS names the family (`Noto Sans JP`, not the full name: libass doesn't match a CFF font's full name) with Bold on, so a host's regular cut can't win. `pnpm fonts:cjk` downloads the three files into `assets/fonts` and checks their size and SHA-256; they aren't committed. Without the language's file, `render_clip` and `render_edit` fail with `DEPENDENCY_MISSING` when captions or text are on; other languages and caption-free renders don't need it. The editor preview loads the same files from `/api/fonts/noto-jp|noto-kr|noto-sc` (ADR-0120).

## Caption burn-in requires libass

`ass=` needs an ffmpeg built with `--enable-libass`. `pnpm run doctor` checks `ffmpeg -filters` for `ass`. Without it, renders fail fast with `DEPENDENCY_MISSING` unless captions are disabled for that render and the clip has no on-screen text (see PROGRESS → Blockers).
