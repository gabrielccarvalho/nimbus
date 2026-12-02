# Business logic

The product creates **drafts for human review**. Nothing is auto-published. Rendering finals always requires explicit clip approval. YouTube demonetizes templated, mass-produced content, so the review step and per-clip titles/hooks keep output varied.

## Who it is for

Two kinds of people, one product:

- **Streamers** who want Shorts out of their own streams.
- **Clippers** who cut other people's streams and post the clips on their own channels.

The offer is the same for both: paste a YouTube or Twitch link (or upload a file), Nimbus selects the clips and edits them, and the person can step in and change anything it did. The last word is theirs. So copy speaks to both: say "the stream", "the webcam", "the streamer", not "your stream" or "your webcam"; "your" is for what every user has, which is their clips, their channel and their decisions. Never describe the product as for streamers only.

## Invariants

These hold everywhere. A change that breaks one is a product decision, not a refactor: it needs an ADR first. Each names where it is enforced, so a change to the rule and a change to the code land together.

1. **Nothing leaves without a person.** No render, publish or playbook change happens without an explicit approval in the UI. Only `approved` clips render; only `rendered` clips publish; Claude's suggestions stay `pending` until decided. (`features/clips/service.ts`, `features/publishing/service.ts`, `features/insights/service.ts`)
2. **A stale render can't be published.** Any edit to a rendered clip returns it to `approved`; publishing refuses with "Render the latest edit first". (`features/clips/service.ts`, `features/publishing/service.ts`)
3. **Every clip is its own.** Each clip has its own title, hook, layout, captions and effects, and the UI shows them before export. No template is stamped across clips.
4. **The project moves only through the state machine.** Every status change goes through `assertTransition`; an illegal one throws `INVALID_TRANSITION`. (`features/pipeline/state-machine.ts`)
5. **Long work runs in the worker.** A request validates, writes and enqueues a job; it never runs ffmpeg, a transcription, a download or an upload to YouTube. (`features/jobs/queue.ts`, checked by `pnpm check:guidelines`)
6. **A workspace sees only its own data.** Every read and write of a project, clip, track, channel or publication is scoped to the viewer's workspace; a foreign id answers `NOT_FOUND`, never `FORBIDDEN`. (`features/accounts/session.ts`: `assertProjectAccess`, `forProject`; `tests/e2e/isolation.spec.ts`)
7. **Input is parsed at the edge.** Every Server Action and route parses its input with zod and returns `Result<T, AppError>`; nothing throws to the client. (`lib/server-action.ts`)
8. **Secrets stay on the server.** The Claude key lives only in the server's env; a workspace's Groq key is stored encrypted and only its last four characters are shown again; OAuth tokens never reach the client. (`features/accounts/crypto.ts`)
9. **The preview is the render.** Captions, layout, text and effects are computed by the same pure functions for the browser preview and for the ffmpeg filtergraph. A look that exists only in one of them is a bug. A clip joined from many files is covered too: the preview and the render crop each part with the same `coverCrop` and `frameAt` into the same output frame. (`features/captions`, `features/layout`, `features/effects`)
10. **Only videos you have the rights to.** A streamer's own stream, or someone else's with their permission. Imports and music are the user's responsibility and the UI says so where they are added; Nimbus doesn't check rights. AI video footage comes only from tiers with rights (the workspace's own media, Creative Commons BY YouTube, official publisher channels, Pixabay or Pexels stock videos and photos, Wikimedia Commons images under CC BY, CC0 or public domain, cards designed from the script, title cards; ADR-0116), and every footage asset records its origin. (`features/footage`)

## Entities

| Entity       | Key fields                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project      | id, workspaceId, name, kind (`stream` · `ai`), brief (AI only: topic, angle?, lengthMinutes 5 · 10 · 15, language), aiGoes (AI only: Gos pressed, capped at 3), sourceAssetId, sourceUrl, importedBy, sourceLanguage, awaitingManualSelection, status, failedStep, error, settings snapshot (captionStyle, clipMinMs, clipMaxMs, selectorMode, targetClipCount), createdAt, updatedAt |
| Asset        | id, projectId, kind (`source` · `footage` · `audio` · `thumbnail` · `proxy` · `render` · `edit` · `subtitle` · `voiceover` · `still`), storageKey, mime, bytes, durationMs, width, height, fps, codec, origin (footage and stills: tier, licence, sourceUrl, title, channel, channelUrl, sourceStartMs, sourceKey?, prompt?, licenceName?, licenceUrl?, card?)                        |
| Transcript   | projectId, language, words[] `{text, startMs, endMs, confidence}`, segments[] `{text, startMs, endMs, firstWord, lastWord}`                                                                                                                                                                                                                                                           |
| Signals      | projectId, silences[] `{startMs, endMs}`, loudness[] (LUFS, 1 sample / 250 ms), speechDensity[] (words per second per 10 s window)                                                                                                                                                                                                                                                    |
| Clip         | id, projectId, format (`vertical` · `horizontal`), startMs, endMs, parts (`{assetId?, startMs, endMs}`), title, hook, reason, score 0–1, status (`candidate` · `approved` · `rejected` · `rendering` · `rendered` · `failed`), layout, captionOverrides, effects, audioMix, textOverlays, playbookRuleIds, renderAssetId, error, version                                              |
| CaptionStyle | presetId + overrides (font, fontSize, primary/highlight color token, outline, position, maxWordsPerPage, maxCharsPerLine, uppercase)                                                                                                                                                                                                                                                  |
| Job          | id, projectId, type, payload, status (`queued` · `running` · `succeeded` · `failed` · `cancelled`), attempts, maxAttempts, runAfter, leasedUntil, leaseOwner, progress 0–100, error, timestamps                                                                                                                                                                                       |
| Setting      | key, value (JSON, zod-validated per key)                                                                                                                                                                                                                                                                                                                                              |
| Workspace    | id, name, plan (`free` · `creator` · `studio` · `admin`), image, anthropicKey (encrypted) + hint, billing customer / checkout / subscription ids, planPaidThrough, planCancelledAt; members `{userId, role: owner · member}`. Owns projects, music tracks and one YouTube channel                                                                                                     |
| MusicTrack   | id, workspaceId, title, storageKey, mime, bytes, status, durationMs, peaks[], error                                                                                                                                                                                                                                                                                                   |
| Channel      | id, workspaceId (unique: one channel per workspace), channelId, title, status (`ok` · `needs_reconnect`), uploadsSyncedAt, analyticsSyncedAt                                                                                                                                                                                                                                          |
| Publication  | id, clipId, channelId, origin (`nimbus` · `imported`), renderAssetId, metadata, status (`queued` · `waiting_quota` · `uploading` · `processing` · `published` · `failed` · `removed`), videoId, url                                                                                                                                                                                   |
| PlaybookRule | id, channelId, target (`selection` · `review`), text, status (`active` · `retired`), supersedesId, sourceSuggestionId                                                                                                                                                                                                                                                                 |
| Suggestion   | id, channelId, target, kind, ruleId, text, rationale, evidenceFor[], evidenceAgainst[], confidence 0–1, status (`pending` · `approved` · `rejected`)                                                                                                                                                                                                                                  |
| UsageEvent   | id, workspaceId, projectId, kind (`render_seconds` · `claude_run`), amount                                                                                                                                                                                                                                                                                                            |

## Project state machine

```mermaid
stateDiagram-v2
  [*] --> downloading: link import
  [*] --> uploaded: file upload
  downloading --> uploaded
  uploaded --> probing
  probing --> transcribing
  transcribing --> analyzing
  analyzing --> selecting
  selecting --> ready_for_review
  ready_for_review --> rendering
  rendering --> done
  rendering --> ready_for_review: re-review after renders
  done --> rendering: re-render
  done --> ready_for_review: edit clips
  downloading --> failed
  probing --> failed
  transcribing --> failed
  analyzing --> failed
  selecting --> failed
  rendering --> failed
  downloading --> cancelled
  probing --> cancelled
  transcribing --> cancelled
  analyzing --> cancelled
  selecting --> cancelled
  rendering --> cancelled
  failed --> transcribing: re-run
  failed --> selecting: re-run
  cancelled --> transcribing: re-run
  cancelled --> selecting: re-run
  ready_for_review --> transcribing: settings changed
  ready_for_review --> selecting: settings changed
  done --> transcribing: settings changed
  done --> selecting: settings changed
```

An AI video (`kind: ai`, ADR-0099) is created in `researching` and takes its own branch of the same machine:

```mermaid
stateDiagram-v2
  [*] --> researching: AI video brief
  researching --> awaiting_angle
  awaiting_angle --> scripting: angle picked
  awaiting_angle --> researching: research again
  scripting --> awaiting_script
  scripting --> awaiting_angle: back to the angles
  awaiting_script --> voicing: Go
  awaiting_script --> awaiting_angle: back to the angles
  voicing --> sourcing
  sourcing --> composing
  voicing --> awaiting_script: cancel
  sourcing --> awaiting_script: cancel
  composing --> awaiting_script: cancel
  composing --> ready_for_review
  ready_for_review --> rendering: Approve + Render
  rendering --> done
  rendering --> ready_for_review: cancel
  done --> rendering
  done --> ready_for_review
  researching --> failed
  scripting --> failed
  voicing --> failed
  sourcing --> failed
  composing --> failed
  researching --> cancelled
  scripting --> cancelled
  failed --> researching: re-run
  failed --> awaiting_angle: back to the angles
  failed --> awaiting_script: back to the script (failed compose)
  cancelled --> researching: re-run
```

The source of truth is `features/pipeline/state-machine.ts` (`forward`, `RUNNING_STATUSES`, `KIND_STATUSES`, `RERUN`); its unit test covers every pair for each kind. Change the code, the test and these diagrams together.

- Every transition is checked against the project's `kind`: `assertTransition(from, to, kind)`. A kind only moves between its own statuses (`KIND_STATUSES`): a recording never enters an AI status and an AI video never enters a recording one; `ready_for_review`, `rendering`, `done`, `failed` and `cancelled` belong to both. A composed AI video waits for review in the clip editor on its horizontal clip and renders through the recording's flow; `/ai/{id}` opens that clip from `ready_for_review`, `rendering` and `done` (`aiPageFor` → `draft`), and the research page is locked from there (ADR-0118).
- Illegal transitions throw `AppError("INVALID_TRANSITION")`.
- "Running" states: `downloading`, `probing`, `transcribing`, `analyzing`, `selecting`, `rendering`, `researching`, `scripting`, `voicing`, `sourcing`, `composing`. Only these can go to `failed` or `cancelled`, except that an AI video's `voicing`, `sourcing` and `composing` never go to `cancelled`: their cancel returns to `awaiting_script`. `awaiting_angle` and `awaiting_script` wait for a person and show as "Needs you".
- On failure the project stores `failedStep`. Retry is legal only from `failed` and returns to `failedStep`.
- Re-run: from `ready_for_review`, `done`, `failed` or `cancelled` a recording can go back to `transcribing` or `selecting`, which is how a settings change ("Transcribe again?", "Find highlights again?") takes effect. An AI video re-runs only from `failed` or `cancelled`, and only into `researching`; from `ready_for_review`, `rendering` and `done` it never re-runs, goes back to the angles or gives the AI video back.
- Cancel (`cancelTarget`): `rendering` returns to `ready_for_review` for both kinds; any other step of a recording goes to `cancelled`. An AI video's `scripting` returns to `awaiting_angle`, `researching` does too when it already has angles and otherwise goes to `cancelled`, and `voicing`, `sourcing` and `composing` return to the script (`awaiting_script`, ADR-0108).
- Back to the angles (`backToAnglesAllowed`): an AI video returns to `awaiting_angle` from `awaiting_script`, or from `failed` when its research has angles (a failed script, a failed voicing, or a failed research re-run that kept the last angles). It is free; `scripting → awaiting_angle` is the cancel's move.
- Back to the script (`backToScriptAllowed`): an AI video failed at `composing` returns to `awaiting_script`, keeping the approved script and the voiceover, so "Go again from the script" doesn't mean picking an angle again. It is free: the failed compose already gave the AI video back, and the next Go charges and counts against the Go cap like any Go, and sources again, replacing the shots (ADR-0119).
- `done → rendering` covers re-rendering an edited clip. `done → ready_for_review` covers approving more clips.
- A manual selection pauses in `selecting` with `awaitingManualSelection` set; the UI shows it as "Needs you".

### Clip status

`candidate` (shown as "To review") → `approved` or `rejected` by the person, and back. `approved` → `rendering` → `rendered` or `failed` by the worker. Editing a `rendered` clip returns it to `approved`. A `rejected` clip never renders.

## Rules and defaults

### Link imports

- Accepted: `http`/`https` links with a public hostname. `localhost`, `*.local`, `*.localhost`, `*.internal`, IP literals in private ranges and IPv6 literals are rejected ("Paste a link to a video"). The fragment is dropped; max 2048 characters.
- The project is named `<site> <video id>` until yt-dlp returns the title, then renamed to the title (first 120 characters).
- The same `MAX_UPLOAD_BYTES` limit applies, checked against yt-dlp's size estimate and enforced with `--max-filesize`. Disk space is checked against the estimate.
- Only import videos you own or have rights to; the dashboard says so.

### Probing

- Accepted containers: mp4, mov, mkv, webm. Must contain at least one video stream and one audio stream. Otherwise fail with a human-readable message ("This file has no audio track").
- Max upload: `MAX_UPLOAD_BYTES` (default 20 GiB).
- Aspect classification on display aspect ratio `r = w / h` (after rotation/SAR):
  - `16:9`, `16:10`, `4:3` when within 2% of that ratio
  - `21:9` when `r ∈ [2.33 × 0.98, 2.40 × 1.02]` (covers 2.33–2.40 plus 2% tolerance)
  - `other` otherwise
- Thumbnail at 10% of duration (JPEG, 640 px wide). Proxy: 640 px wide H.264 `-crf 30 -preset veryfast`, AAC 96k, `+faststart`.

### Transcription

- Only with the workspace's own Groq key (ADR-0091). The transcript is saved after every chunk. Without a key, or when Groq rejects the key, answers with its rate limit, or keeps failing on the job's last attempt (ADR-0093), the step finishes as skipped with the reason (`no_key`, `rejected`, `rate_limited`, `api_error`) and the pipeline goes on with the words received so far: highlights and captions cover that part, the rest comes from the audio alone. The next run (a job retry or "Transcribe now") continues after the last saved chunk, in the saved language, when the transcript was made from the same audio track and the language setting doesn't contradict it; otherwise it starts over. A run that starts over never replaces a transcript that reaches further until it has passed it. `TRANSCRIBER=fake` always transcribes.
- Audio: 16 kHz mono PCM WAV, sent to Groq as 10-minute FLAC chunks that overlap 5 s on each side. A chunk keeps only the words that start in its own 10 minutes, so each word appears once. Timed words take their spelling and punctuation from the segment text when the two match.
- Word normalization (pure, `features/transcription/normalize.ts`):
  1. Trim whitespace; drop empty tokens.
  2. Merge tokens that are only punctuation into the previous word (`"hello" "," → "hello,"`).
  3. Merge sub-word tokens that don't start with a space into the previous word.
  4. Sort by `startMs`, clamp `endMs ≥ startMs`.
  5. Fix overlaps: if `word[i].startMs < word[i-1].endMs`, set `word[i-1].endMs = word[i].startMs`.
  6. Confidence clamped to `[0, 1]` (missing → 1, non-numeric → 0). A merged word's confidence is the mean of its parts.
  7. Tokens with non-finite times are dropped; negative times clamp to 0. Words starting at or after the media duration are dropped.
- Segments: split on sentence-final punctuation (`.` `?` `!` `…`) or on gaps ≥ 1000 ms.

### Analysis

| Setting                  | Default                                          |
| ------------------------ | ------------------------------------------------ |
| silence noise threshold  | −35 dB                                           |
| silence min duration     | 500 ms                                           |
| loudness sample interval | 250 ms (ebur128 momentary loudness, downsampled) |
| speech density window    | 10 s, step 5 s                                   |
| camera cut detection     | proxy at 10 fps, 160×90, scene score > 0.25      |

### Selection

| Setting                   | Default                                                             |
| ------------------------- | ------------------------------------------------------------------- |
| candidates                | 8–15 (target 12)                                                    |
| clip length               | 15–60 s                                                             |
| boundary snap window      | ±1.5 s to the nearest sentence boundary, else nearest word boundary |
| max overlap between clips | 20% of the shorter clip                                             |
| LLM repair retries        | 1, then heuristic fallback (logged)                                 |

Post-processing applies to every selector, in this order: clamp to media bounds → snap start/end to sentence boundaries within ±1.5 s, else to the nearest word boundary (after the visual review, starts only snap to a word start within 400 ms, so a payoff start isn't pulled back to the sentence before it) → enforce length bounds (extend or shrink at the end, on word boundaries) → drop if still out of bounds → multiply the score by `1 − 0.6 × share covered by game dialogue` → remove overlaps greedily by score → sort by score desc → cap at max count.

Clips are meant to be action and loud reactions, not story. Game dialogue stretches (`features/highlights/game-dialogue.ts`) are likely cutscenes: the transcript is cut into 5 s bins, and a bin is game dialogue when it has at least two function words exclusive to another language and more of them than function words of the streamer's language (the lists from ADR-0046). Runs of such bins, bridging one-bin gaps, that last 20 s or more are stretches. They only exist when the game's language differs from the streamer's.

HeuristicSelector (`features/highlights/heuristic.ts`) scores windows that start at every sentence and every 5 s, at the minimum and middle clip lengths. Each signal is measured against the 2 minutes either side of the window, so a loud game section or a fast-talking streamer doesn't drown everything else:

| Signal              | Weight | Measure                                                                                                             |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| loudness spike      | 0.30   | 90th-percentile loudness minus the surrounding mean                                                                 |
| speech rate         | 0.15   | streamer words per second over the surrounding rate, minus 1 (capped at 2)                                          |
| excitement          | 0.15   | streamer laughter tokens (`hahaha`, `kkkk`, `jajaja`, `rsrs`, `[laughs]`…) and `!`, above 1.5× the surrounding rate |
| reaction phrases    | 0.15   | phrases from `phrases/<language>.json` plus the project's catchphrases, above 1.5× the surrounding rate             |
| repeated words      | 0.10   | the streamer says the same word three times within 3 s ("vai vai vai")                                              |
| pause before peak   | 0.10   | a silence ends in the 3 s before the window's loudest moment                                                        |
| question and answer | 0.05   | a question followed by a non-question                                                                               |
| YouTube replays     | 0.20   | the replay heatmap over the window minus its median, full weight at +0.5; only when the video has one               |

Streamer words are the transcript without game dialogue and hallucination loops (`speakerWords`, the same filter captions use), so a cutscene's dense dialogue doesn't read as the streamer talking fast. Each signal except YouTube replays is divided by its 95th percentile across all windows and capped at 1 (the heatmap is already 0–1 per video, and rescaling it would give a flat heatmap's noise full weight). The weighted sum is divided by the total weight of the signals in use, so projects without a heatmap score exactly as before. The weighted sum is multiplied by `0.4 + 0.6·mean word confidence`, so unclear speech (usually game dialogue in another language) scores lower. Phrases are matched without accents or case.

"Find more highlights" re-runs selection with every existing clip, rejected ones included, as excluded ranges: the same overlap rule applies against them, and Claude is told not to pick them again. New candidates are added; nothing is replaced.

The Claude selector is told to rank action with a loud reaction first, then big reactions, then heated rants, and never to pick cutscenes, menus, shops, calm exploring or chat talk. It is told the spoken language (titles and hooks are written in it), sees segments in another language marked `(game)` and low-confidence ones `(unclear)`, the game dialogue stretches, runs of three or more camera cuts at most 10 s apart (a hint, since chases and fail screens cut too) and, when there is a heatmap, the eight most replayed ranges above its median. Each project has a niche (`features/highlights/niches.ts`: GTA, open world, horror, shooter, racing, general, or auto). Auto matches keywords in the project name, which is the video title for imports, and falls back to general. The niche adds a list of what hooks viewers in that game (for GTA: bugs and glitches, physics chaos, chases, NPC weirdness, stunts) to both Claude prompts. Clips start at most a second or two before the payoff.

Both prompts also carry retention rules taken from MrBeast's production handbook and cut down to what applies to a 15–60 s clip (ADR-0080). Within a kind of moment, the rarer one, the one a stranger gets in a sentence, a plan falling apart and a real reaction rank higher. Sponsor reads, giveaways, shout-outs and sign-offs are never picked. A moment whose outcome is in doubt (a chase, a clutch, rising stakes) is the one exception to starting on the payoff: it starts where the stakes are clear and ends on the result. A clip is the shortest range that holds the moment, ends abruptly with no wind-down, and near-identical moments in one list are scored down. Title and hook are a promise the first seconds keep: the strongest wording that is still true, nothing the clip doesn't show.

The visual review scores each candidate from its frames: 0.8–1 only for something visually striking with a reaction, under 0.3 for menus, cutscenes, calm driving or frames that don't match the transcript's excitement. Its score replaces the first pass's. A start or end more than 5 s outside the candidate (8 s before the start, given the lead-in) is ignored and the original range kept. A candidate the reviewer leaves out keeps half its first-pass score.

Transcripts over ~60k characters are split into parts with a minute of overlap, sent in parallel, each asking for its share of the clips plus two; post-processing merges them.

### Joined clips

A clip can be joined from up to 12 parts of the recording (`features/clips/parts.ts`, ADR-0081): a compilation, a setup with its payoff from later, or a start, middle and end. `parts` is the ordered list of ranges, in play order, which doesn't have to be the order they happened in. `null` means one part.

- Each part is at least 1 s long, inside the recording, and no two parts overlap. Parts that continue each other are merged, so two halves of one stretch are an ordinary clip again.
- The clip lives on its own timeline: it starts at the first part's start and runs for the sum of the parts. `startMs` and `endMs` hold that range, which for a one-part clip is the range in the recording. Effects, caption edits, on-screen texts and music are placed on this timeline; beats stay in recording time.
- The 3 s to 3 min edit limit applies to the total length.
- Changing the parts resets per-page caption edits, like a trim does, and moves each effect with the part it sat on. An effect on a removed part goes with it.
- The first selector pass may return `parts` for a candidate (2–6 ranges, each 2 s or more). Post-processing snaps every part to sentence boundaries, drops parts that are too short or overlap an earlier one, trims from the end over the maximum length, and merges parts less than 1 s apart. Overlap between clips is measured part by part, so a compilation spread over an hour doesn't block the clips in between.
- A horizontal clip (`format`, ADR-0098) is joined from files, not from the recording: every part carries an `assetId`, parts may repeat a file, overlap and run in any order, and the limits are 300 parts and 20 minutes. Its timeline starts at 0 and its transcript words are in clip time. It renders at 1920×1080 with no webcam layout, focus effect or Auto effects.
- The visual review samples frames from every part, in proportion to its length, and scores the clip as one. It can't move a joined clip's parts.
- Webcam detection looks at the first part.

### Layout

- Every clip has its own layout (`clips.layout`): webcamRect `{x,y,w,h}` normalized 0–1 or null, gameplayRect, gameplayFocusX 0–1, mode (`cam-top` · `split-50` · `no-cam-fill` · `no-cam-blur-fill`), camPosition. There is no project layout.
- A new clip starts from the workspace default (Settings › Layout: mode and webcam position, default `cam-top` on top) with no webcam box and the full frame as gameplay. Square and portrait sources (`w < 1.2 h`) start as `no-cam-blur-fill`.
- A webcam mode without a webcam box renders and previews as `no-cam-fill` until the box is set.
- The editor detects the webcam inside the clip's range the first time such a clip opens. Detection proposes a rect plus confidence; below 0.5 confidence or with no face the clip becomes `no-cam-blur-fill`. A found webcam keeps the clip's mode and position.
- In webcam modes the webcam goes on top by default; `camPosition: "bottom"` swaps the two stacked regions, and "auto" captions move with the gameplay so they stay off the face.
- The editor's Layout tab edits the clip's mode and webcam position; the source view edits its webcam and gameplay boxes. Caption position (auto, top, middle, bottom) is a per-clip caption style override.
- Gameplay box: in every mode but `no-cam-blur-fill`, the gameplay crop is a dashed box on the source that can be dragged and resized like the webcam box. Its shape is locked to the slot it fills (1080×1248 in cam-top, 1080×960 in split-50, 1080×1920 in no-cam-fill). It starts at the current crop, `coverCrop(gameplayRect, slot, gameplayFocusX)`; an edit stores the box as `gameplayRect` and sets `gameplayFocusX` to 0.5, so the crop is the box itself. Switching mode refits an edited box to the new slot around its centre, with the same area where it fits, inside the frame (a box at full size stays at full size); an untouched layout keeps its rect and focus, so its crop is the same as before.
- Keyboard nudge: arrow = 0.5% of the frame, Shift+arrow = 5%.

### Rendering

- One job per approved clip. A failed clip doesn't fail the project. The project goes to `done` when no render jobs are queued or running, and at least one succeeded.
- Vertical profile: 1080×1920, fps = source fps if ≤ 60 else 30 (sources under 24 fps keep theirs), H.264 `-preset veryfast -crf 20`, `yuv420p`, AAC 160k, `+faststart`.
- `cam-top`: webcam crop covers the top 35% (1080×672), gameplay crop covers the bottom 65% (1080×1248), horizontal focus point `gameplayFocusX` (default 0.5).
- `split-50`: same as cam-top with a 50/50 split (1080×960 each).
- `no-cam-fill`: a 9:16 crop of the gameplay rect scaled to 1080×1920, positioned by `gameplayFocusX`. The usual Shorts look when there's no webcam.
- `no-cam-blur-fill`: source scaled to cover 1080×1920, boxblur 20, darkened; the whole source fitted inside 1080×1920 (contain), centered on top.
- Horizontal edit: source resolution, silences longer than 1000 ms removed, 150 ms of padding kept on each side of every cut, subtitles burned in.
- A joined clip renders its parts back to back with hard cuts, picture and sound together, then gets the same layout, effects, captions and music as any other clip.
- Disk check: refuse to start a render when free space < 2× the estimated output size (bitrate × duration) + 500 MB.

### Effects

A clip's `effects` is `{ events, edited }` or null. Null renders and previews exactly as before effects existed. Event times are absolute source ms, so a trim keeps them where they are in the recording; saving drops events outside the clip and clips the ones crossing its edges.

| Kind    | What it does                                                                                                                                                                                     | Defaults                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `focus` | `target: "cam"` (full cam): the webcam fills 9:16. `target: "game"` (full game): the 9:16 cover crop of the gameplay rect at `gameplayFocusX` fills the frame, the same framing as `no-cam-fill` | `target` cam; ignored (kept, greyed out in the editor) with no webcam |
| `zoom`  | punches in on the gameplay region                                                                                                                                                                | `scale` 1.1–2.0 (1.4), `focus` x/y 0–1 (centre), 150 ms ease in/out   |
| `shake` | jitters the frame at ~12 Hz, slightly zoomed in                                                                                                                                                  | `intensity` light (1.06×) or strong (1.12×), 300–800 ms               |

Same-kind events never overlap; a shake can overlap anything; a zoom inside full cam has no effect, and inside full game it zooms the full-frame gameplay (its `focus` is relative to that crop). `frameAt` (`features/effects/frame.ts`) turns the layout, source size, events and a time into crop rects, and both the canvas preview and the render use it. Captions are drawn on the final frame and never move.

Planner (`features/effects/planner.ts`, constants in `PLANNER`), in priority order:

- **Review beats**: a `reaction` beat → full cam focus from 300 ms before to 1.5 s after (webcam layouts only); a `weird` beat → 1.5 s zoom centred on it, at the beat's x/y (a share of the full frame) converted to the gameplay crop that zoom scales, i.e. the cover crop `planLayout` cuts from the gameplay rect. Beats snap to the loudest loudness window within ±2.5 s and inside the clip (unless tied), else to the fastest speech-rate window, else stay put. Beats may start in the lead-in.
- **Screams**: windows ≥ 8 LU over the clip's median loudness and above −18 LUFS → a 500 ms shake (strong at +14 LU) plus a focus when there's a webcam and no focus already covers it.
- **Jumps** (only without beats): a window ≥ 10 LU above the 1.5 s before it → a 1.5 s centre zoom.

The planner only ever creates full cam; full game is added by hand. Caps: at most one effect start per 3 s (shakes included), focus at most 40% of the clip (over budget, a scream keeps only its shake), at most 4 shakes, and nothing starts in the first 500 ms except beats.

When tracks change:

- Selection plans a track for every new clip when the project's `autoEffects` is on (default), Claude, heuristic and pasted clips alike. Beats are stored on the clip so planning again never calls Claude.
- Turning `autoEffects` on plans every track that isn't `edited`; turning it off sets them to null. Edited tracks are never touched. If clips are rendered, the settings form offers a render re-run.
- Selection runs before webcam detection, so a new clip's track has no webcam effects; the save that stores the detected webcam re-plans it (below).
- Saving a trim or a different clip layout re-plans an existing track that isn't `edited` over the clip's range, with the layout being saved. A null track stays null. Any change to the events sets `edited: true`; an edited track only has out-of-range events dropped on trim.
- "Reset to auto" / "Add effects automatically" in the editor call `planClipEffectsAction`, which returns a fresh plan for the range and layout on screen without saving it. It's saved with the rest of the clip.

### Captions

| Setting                   | Default                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| max lines per page        | 2                                                                                                                                                            |
| max chars per line        | 28                                                                                                                                                           |
| words per page            | 1–4                                                                                                                                                          |
| never cross a silence gap | > 500 ms                                                                                                                                                     |
| highlight                 | current word                                                                                                                                                 |
| safe area (9:16)          | baseline at 72% of the height in cam-top (inside the gameplay area, clear of the webcam band), 80% in no-cam-blur-fill, 72% in no-cam-fill                   |
| page breaks               | after a sentence end (`.`, `!`, `?`, `…`), before a gap > 500 ms, at the word limit, or when the words no longer fit the lines                               |
| page timing               | a page stays up until the next page starts or 300 ms after its last word, whichever is first                                                                 |
| line breaking             | one line if it fits, otherwise the split that minimizes the widest line; a single word longer than the limit gets its own line                               |
| word length               | a word stays lit at most 300 ms + 80 ms per character (max 1.2 s); longer whisper timings are cut so captions clear during pauses                            |
| who is captioned          | only the streamer's language: segments whose function words belong to another language are dropped, and repeats of a line said 3+ times in a row are dropped |
| page text edits           | replace the page's words; the new words share the page's time evenly                                                                                         |
| page timing edits         | a page dragged or resized in the clip editor keeps its words in proportion to the new time; it can't overlap its neighbours or get shorter than 200 ms       |
| clip offset               | shifts every page by up to ±5 s after per-page edits; pages pushed outside the clip are dropped, and edges are clamped to the clip                           |
| per-clip switch           | a clip can turn captions on or off; without a choice it follows the project setting                                                                          |

### Music and on-screen text

Tracks belong to the workspace's music library: MP3, M4A/AAC, WAV, OGG or FLAC up to 50 MB, with an audio stream. The title starts as the file name and can be renamed. A clip's `audioMix` holds the original audio's volume and mute plus a list of music clips, each with its start and end in the clip, an in-point in the song, a volume and fades; `textOverlays` is a list of texts with a start and an end. Both live on lanes of the clip timeline (ADR-0072). The track picker filters the library and YouTube's top 20 music videos for the region together, and can search YouTube's Music category on request (101 quota units a search, cached for an hour). A trending song is saved on the clip as `audioMix.youtubeSound` and isn't mixed in: the render keeps the original audio, the editor links the song and explains adding it with Add sound in the YouTube app, and the publish dialog says the upload won't have it.

| Setting        | Default                        | Range                                                |
| -------------- | ------------------------------ | ---------------------------------------------------- |
| music start    | the playhead                   | inside the clip; at least 0.5 s long                 |
| start in track | 0                              | before the track's end                               |
| music volume   | −16 dB                         | −30 to 0 dB, whole dB                                |
| original audio | 0 dB                           | −30 to +6 dB, whole dB                               |
| ducking        | on                             | on or off                                            |
| fade in / out  | 0 s / 1.5 s                    | 0–5 s each                                           |
| on-screen text | the hook, else the title       | 1–80 characters; a longer hook is cut at a word, "…" |
| text position  | top (240 of 1920 from the top) | top or centre                                        |
| text on screen | 3 s from the playhead          | at least 0.5 s, inside the clip; up to 20 texts      |

- **Ducking**: speech comes from the clip's transcript words, each ended where its caption would clear (`spokenEnd`), so a long Whisper word doesn't keep the music down through a pause. Gaps under 400 ms are merged, and the music drops 10 dB under speech with 200 ms ramps. No speech means no ducking. An AI video's narration is speech too: its words duck the music, while the narration itself plays at 0 dB and is never ducked.
- **Lanes**: a lane never holds two items at once. Adding something at the playhead uses the first lane of its type with room and opens a new lane when none has room (up to 6 effect lanes, 4 caption lanes, 4 text lanes, 4 music lanes). Moving an item onto a lane where it doesn't fit is refused. For two effects of the same kind at the same time, the upper lane wins.
- **Caption lanes**: the first lane holds the transcript (edits by page index, shift all) and captions written by hand; each extra lane has its own captions and its own height on screen, starting 0.15 away from the style's height. An empty extra lane can be removed.
- **Music clips**: moving one keeps its in-point; trimming its left edge moves the in-point with it, and it can't run past the end of the song.
- **Track runs out**: a music clip stops at the end of the song, and both fades are fitted inside the music that plays. The track never loops.
- **Mix**: the original audio and every music clip are summed as set, without normalisation. A limiter only stops the sum from clipping. Muting the original audio keeps only the music.
- **Trim**: hand-written captions, texts and music keep their times in the clip and are cut at the new end; a music clip or text left shorter than 0.5 s is removed.
- **Delete**: a track can't be deleted while any clip uses it. The message names up to two clips ("This track is under “A” and “B”. Remove it from those clips first.", or "… and N more clips"). Saving a clip with a track and deleting that track wait on each other, so neither slips past the other.
- **Stale render**: any change to the music or the text makes a rendered clip `approved` again, like other edits, and it can't be published until it's rendered again ("Render the latest edit first"). A clip with a track shows a Content ID warning in the publish dialog; Nimbus doesn't check rights.
- Music is only mixed into the vertical clips, never the horizontal edit.

### Channel playbook

- A rule is a short instruction (max 200 characters) for one target: `selection` (picking clips) or `review` (editing clips). A channel holds at most 12 active rules per target.
- Rules are immutable. Editing creates a new rule that supersedes the old one; retiring sets its status to `retired`. A retired rule can be restored, which flips its status back and still has to fit the cap, otherwise a rule must be retired in its place.
- Claude only suggests. A suggestion to add, edit or retire stays pending until a person approves or rejects it. A new analysis replaces pending suggestions and keeps rejected ones.
- Rule changes on a channel run one at a time, and a suggestion can be decided once.
- Active rules reach the prompts only when the channel has any, and each clip stores the rule ids it was picked under.
- The analysis is told how to read retention: average percentage viewed is compared between clips of similar length (each clip's length is in the prompt), the first-seconds drop is compared by size rather than treated as a failure, a rise is a rewatch, a dip a skip, a drop near the end a clip that signalled it was over, and a kind of clip that keeps declining is a selection matter, not an editing one.

### Analytics

- A publication is `nimbus` (published from a clip) or `imported` (found on the channel). Imported Shorts have no clip or transcript, so their retention moments come without words, beats or effects.
- A video is a Short when `0 < duration <= 180 s`, unless a per-video `creatorContentType` probe answered, in which case `SHORTS` decides (`VIDEO_ON_DEMAND` is long, anything else other). Only Shorts are imported.
- Same-age ratio: a Short's cumulative views at age N (its age capped at 28 days) over the median of the other Shorts' cumulative views at the same age. Under 2 days of age, or with fewer than 3 peers, there is no ratio.
- Data lags 48 to 72 hours, so ages and periods end at the last day with data. A Short's data ends at `min(dataThrough, max(lastStoredDay, pacificDay(dailySyncedAt) - 3))`; days a successful read omits inside that range count as 0 views.
- Refresh cadence: Nimbus Shorts sync at days 1, 2, 7 and 28. After 28 days, and for every imported Short, a sync is due every 28 days, which keeps `videos.list` data inside the 30-day rule; imported Shorts sync 50 to a `videos.list` call. Uploads and channel totals sync daily, and each channel sync also refreshes the daily curves of Shorts up to 31 days old. A channel job that failed waits 6 hours before the next try.
- 30-day rule on failure paths: once a day, snapshots older than 30 days are deleted (the Short shows "—" until it refreshes) and an imported Short not refreshed in 30 days loses its title ("Untitled Short"). Daily and channel Analytics rows are kept.
- Top Shorts this period come from YouTube's 50 most viewed videos of the period, keeping the channel's published Shorts, five at most.
- Periods are 7, 28 or 90 days. Each total is compared with the previous period of the same length; the change is empty when the previous period has no data.
- A private or deleted imported Short is `removed`. A Nimbus upload that turns private stays `published`.

### Accounts, workspaces and plans

- Signing up creates a personal workspace with the user as `owner`. Everything a person makes belongs to the workspace, not the user.
- Plans: Free (60 render minutes, 25 GB, 10 Claude runs a month, 2 publishes a day, 1 AI video a month of up to 5 minutes), Creator (300, 100 GB, 40, 5, 4 AI videos), Studio (1200, 500 GB, 200, 15, 15 AI videos), Admin (no limits; given to `gabe@nimbus.dev` at sign-up and to no other address).
- Usage (`render_seconds`, `claude_run`, `ai_video`) is recorded per workspace and summed per calendar month in UTC. Every limit is enforced where the work is asked for, in `features/accounts/usage.ts` (ADR-0089):
  - Render minutes: starting clip renders, the horizontal edit or a retry is refused when this month's minutes, plus the clips already rendering, plus the clips asked for, go past the plan. The edit is checked against what's already used.
  - Storage: an upload is refused when it doesn't fit in what's left (source media, renders and music all count); a link import is refused when storage is full, and its download fails when the size estimate doesn't fit.
  - Claude runs: "Find more", re-running selection with Claude and Find patterns are refused once the month's runs are used. A pipeline that reaches selection over the limit uses the built-in selector and says why in each clip's reason.
  - AI videos (ADR-0101): Go counts one `ai_video` for the month and covers every later model call, so writing the script counts nothing. Go re-checks the allowance under a per-workspace lock in the transaction that records the event, so two Go clicks can't both take the last one. The event's id is stamped on the approved script (`ai_scripts.usage_event_id`). A run that fails before the draft gives it back by deleting that event; a cancel after Go doesn't, and keeps the AI video for the next Go on this video (ADR-0108): that Go moves the event to the newly approved script instead of charging again, and a Go on a script that still holds it just resumes. Go is capped at 3 per video, counting every Go, refunded ones included, so one charge pays for at most 3 narrations (plus a voicing job's own retries). Free videos are capped at 5 minutes. Creating one checks the allowance and charges nothing.
  - Research: the first run counts one Claude run, the next two re-runs of a project are free, and every re-run after that counts again.
  - Publishes per day are counted in Pacific time (below).
- Creator is bought in Settings › Plan & usage as an AbacatePay card subscription at R$ 67,69 a month (ADR-0090). Only a Free workspace is offered it; Studio and Admin are set by hand and no payment event changes them.
  - The plan changes only on AbacatePay's webhook, never on the return from the payment page: `subscription.completed` and `subscription.renewed` set Creator and pay it through a month after the payment plus 4 days (AbacatePay retries a failed renewal for 3); each event is applied once, keyed by its id.
  - `subscription.cancelled` from the customer portal (`NEXT_CYCLE`) keeps Creator until the paid month ends; an immediate cancel (or a refund) moves the workspace to Free at once. A cancel for a subscription other than the workspace's current one is ignored.
  - The worker moves a Creator workspace whose paid month has passed to Free. Usage beyond Free's limits is then refused as usual; nothing is deleted.
- Claude features use the workspace's own API key and are unavailable without one. The heuristic and manual selectors need no key.

### Language

- Nimbus speaks en-US and pt-BR. A browser gets the language it chose with the selector; without a choice, the best match of its `Accept-Language` (any Portuguese is pt-BR); otherwise English.
- A signed-in choice is saved on the account and brought to any browser at its next sign-in. Each browser otherwise keeps its own.
- The interface language never changes a recording: transcription language, captions, titles and what Claude writes follow the project's own settings.
- Prices are in reais in both languages.

### Publishing

- Preconditions, checked in one transaction with the clip row locked: the clip is `rendered` and has a render; the workspace has a channel and its status is `ok` (otherwise "Reconnect YouTube"); the clip has no publication already in flight ("This clip is already publishing"); the workspace is under its plan's publishes for the Pacific day.
- Publishing creates a `queued` publication with a snapshot of the title, description, tags and privacy, and enqueues `publish_clip`. The upload runs in the worker.
- Days are counted in Pacific time because YouTube's quota resets at Pacific midnight. A publish that hits the quota waits as `waiting_quota` and resumes after the reset; it isn't failed.
- Only a `failed` publication can be retried.
- Privacy starts from the workspace default (Settings › Project defaults › Publishing) and can be changed per publish. A scheduled video stays private until it goes live.

### AI video

- The brief (`aiBriefSchema`): a topic of 2–120 characters, an optional angle of up to 200, a length of 5, 10 or 15 minutes, the narration language and an optional stock voice (`briefVoice`: the language's default when none was picked, or when the brief holds a voice retired from the set, ADR-0114). The project is named after the angle, or the topic when there is none.
- Creating one (`createAiProject`) needs a connected YouTube channel ("Connect a YouTube channel in Settings › Connected channels to research a topic") and Claude on the server, then checks the plan's length cap, the month's AI videos (nothing is charged) and Claude runs. The creator goes in `projects.imported_by`, so research relays through their browser.
- Research (ADR-0100) searches YouTube with yt-dlp for the topic, the angle and Claude's 2–3 queries (at most 5, 25 results each), reads the videos' and their channels' public stats from the Data API against the shared daily quota, and keeps the 10 best-scoring long videos (over 3 minutes, 1 day to 2 years old). A video's score is its views over its channel's median recent-upload views, both corrected for age. The captions of the top 5 give Claude their openings. Claude then proposes angles, each citing at least one of those videos; a cited id that isn't among them is dropped, and so is an angle left with none.
- Research fails with a message that says what to do: no long videos on the topic ("Try a broader topic"), today's YouTube quota used up ("Research again after the reset"), or angles that cite nothing found.
- Research again works from the angles, after a failure or after a cancel, and replaces the project's research. Cancelling it with angles already found returns to them.
- Billing: the first research run counts one Claude run, the next two re-runs of the project are free, and each one after that counts again (`researchBilled`). A run counts only once it saves, in the transaction that saves it, with the count taken from that save. Research again and a retry check the month's Claude runs first only when the run would count.
- Picking an angle (`chooseAngle`) works from `awaiting_angle` with an index among the research's angles ("Pick an angle first"), and Claude writes the script from it. A video gets at most 5 Claude scripts (`SCRIPT_WRITES_PER_VIDEO`); the sixth is refused with "You've written 5 scripts for this video. Edit this one or start a new video." Writing them counts nothing, since Go's AI video covers them. Back to the angles works from `awaiting_script`; cancelling the writing returns to the angles too.
- A script (ADR-0102) is a list of 1–300 scenes, each with narration (up to 600 characters), a visual (1–300), 1–5 search terms and optional on-screen text. Every Claude script is a new version. Edits save as an `edit` version, and a burst of edits updates the same row, with the next version on every save, until Claude writes again or the script is approved. Saving works only in `awaiting_script`, and otherwise says why ("This script was sent to voicing and can't change now", "Claude is writing a new script. Wait for it to finish.", "This video is back at the angles. Pick one to write a script."). A save carries the version it was edited from and is refused when a newer one exists ("This script changed since you opened it. Reload to see the latest."); it returns the version it wrote, which the next save carries. Saves run under the project's row lock so overlapping saves can't collide; a scene over a limit (narration, visual, on-screen text, search terms) is refused with the scene's number ("Scene 2's narration is over 600 characters. Split the scene.").
- Length is estimated from narration with a per-language speech rate (`SPEECH_RATES`): words a minute for most languages, characters a minute for Japanese and Chinese. Claude is asked once more when its script is more than 25% off the target, and the editor shows on target within 10%.
- Go (`startAiVideo`), under the project's row lock: the move to `voicing` must be legal, the version the viewer saw must still be the latest (same refusal as a stale save), every scene needs narration, and the estimate must run 1 minute to the smaller of 20 minutes and the plan's cap × 1.1 (5.5 minutes on Free), or Go is refused with the estimate ("The script runs about 6.7 min. Keep it between 1 and 5.5 minutes."). The fourth Go on a video is refused before charging (`projects.ai_goes` against `AI_GOES_PER_VIDEO`: "You've pressed Go 3 times on this video. Start a new video to make another."); every Go counts, a resumed or refunded one too, and the count goes up in the transaction that moves to `voicing`. It then charges one AI video on the latest script (`chargeAiVideo`), moves to `voicing` and enqueues `voice`. A video holds one charge: Go on the script that holds it resumes without charging, and Go on a newer script after a cancel moves the charge to it, without checking the allowance again.
- The voice (`setVoice`) is one of `voicesFor(language)` ("Pick one of the listed voices") and changes only in `awaiting_script`, or in `failed` after voicing failed ("The voice can only change before Go or after voicing fails"), under the project's row lock. Go and a retry of `voicing` refuse first, before charging, when the server can't voice ("Voicing isn't available on this server yet"); a retry of `sourcing` doesn't ask, since the voicing is done.
- Voicing (ADR-0104) voices the approved script with the brief's voice, one ElevenLabs request per scene with its neighbours as context, 3 at a time, joined with 300 ms pauses into one `.m4a` voiceover. The voice's character alignment becomes the project's transcript (spread evenly over a scene when it's missing or broken), so captions read the script's own spelling. `ai_voiceovers` keeps the scene timeline (`VoicedScene`: scene id, start and end in the voiceover), the voice and the characters voiced, for step 5's re-voice cap. A project has one voiceover: voicing a new script replaces it and its file. A rate-limited scene is asked again up to 3 times, after the `Retry-After` it gets (at most 30 s) or 1, 2 and 4 s, before it fails the run as retryable, as does a reply without readable audio. A scene ElevenLabs refuses fails the run with its number ("ElevenLabs couldn't voice scene 3") and gives the AI video back; voicing adds no usage event. A retry of `voicing` or `sourcing` charges it again after checking Go's rules once more (the script must be approved and fit the plan's length cap as it stands now, so a downgrade refuses the retry and the project stays failed; only a `voicing` retry also needs the server to voice, and a `sourcing` retry needs the script's narration, "The narration is missing for this script"), and the next failure gives it back again; a second retry racing the first is refused as not failed. The refund and the failure land in one transaction. A cancel after Go doesn't refund; it returns to the script, where the script and voice can change before the next Go. A Go whose script and voice match the saved voiceover (`voiceoverFor`) skips voicing and goes straight to `sourcing`.
- `AI_DRAFT_STEPS` (`voicing`, `sourcing`, `composing`) are the running steps after Go: their final failure gives the AI video back. A script in `sourcing`, or failed there, can't change ("This script was voiced and can't change now"). `composing` locks the script the same way, and a retry of it charges again after the same checks and enqueues only `compose`, never voicing or sourcing again (ADR-0110). A cancel from either returns to the script, which can change again (ADR-0108); a project failed at `composing` can go back to the script too. `ai_shots` keeps each scene's shots (`FootageRepository`): the chosen pick, its alternatives and the span of narration it covers; on the script page shots are editable only on a project failed at `composing` (`shotsEditable`), and from the draft on they change in the clip editor.
- Composing (ADR-0119) turns the shots into the draft: one horizontal `candidate` clip, so nothing renders before a person approves it (Invariant 1). Cards and title cards become held mp4s with their origin (2 s of handle on each side of their longest pick), the shots are fitted to the narration (`fitTimeline`; the clip can run up to 999 ms past it), the source audio is muted under the narration, the workspace's newest ready track of at least 30 s plays under it at −20 dB with ducking (none without such a track), zooms land on scene openings at most every 15 s and on scenes with on-screen text but never on photos or cards, and captions use the workspace's style at the bottom. The draft is saved in one transaction with the move to `ready_for_review`; a retried compose replaces it. A script with no shots, or shots no timeline can be made of, fails without a retry ("No footage was found for this script. Go again from the script.") and gives the AI video back.
- Footage (ADR-0110) is sourced per shot slot: each scene of the voiceover's timeline is cut into slots of at most 6 s (`shotSlots`, `FOOTAGE.shotMaxMs`), and a scene with no narration time has none. Each slot takes the first tier that has a match scoring at least 0.6 (`FOOTAGE.matchThreshold`): 1 the workspace's own finished recordings (seconds copied into the AI project), 2 Creative Commons BY YouTube, 3 official publisher channels, 4 stock video (Pixabay by default, or Pexels; ADR-0115), 5 a still image as a Ken Burns clip (ADR-0116). Tier 2 takes a video only when its own licence says Creative Commons, whatever the search filter returned, and tier 3 only when its channel handle is one the checked-in official list searched (`features/footage/official-channels.ts`); neither tier takes any other YouTube video. YouTube footage comes from one pool of at most 12 yt-dlp searches a source run, judged on storyboards, and spends no YouTube Data API units (ADR-0113). Sourcing never waits for the browser: on the hosted app the relay gets 20 s (`FOOTAGE.relayProbeMs`) to answer, or tiers 2 and 3 are skipped for the run and every shot not filled from the workspace's own footage is marked `youtubePending`; a shot planned from tier 2 or 3 whose YouTube footage couldn't be fetched is marked too (`pendingSlots`). A tier 1 shot is never pending, since own footage outranks YouTube. A pending shot keeps its tier 4 or 5 pick (or title card), so the draft is complete; fetching the YouTube matches is the editor's job (step 5). At most 6 s of a shot come from one source and at most 15% of the video from any one source video (`FOOTAGE.sourceMaxShare`), counted by the source's key saved in the footage's origin, so one YouTube video under different links counts once. A shot keeps the chosen pick and up to 2 alternatives from other sources (`FOOTAGE.alternatives`), all fetched, so a swap needs no new search; alternatives reserve nothing. A candidate whose file can't be fetched is dropped and the slot takes the next one, over at most 3 rounds; a failed alternative is dropped. A tier without its key or judge is skipped, and a provider problem skips that tier, never the run. Slots still empty get one image per scene, judged on photo sheets (at most 10 calls a run on top of the 40) and staged as a Ken Burns clip whose seconds the scene's slots take in turn: a stock photo first, then a Commons image (at most 40 a run, each image used by one scene). Only a choice scoring at least 0.6 is used; a bad image drops only that candidate, and without a judge there is no tier 5 image. A scene with no image gets a card Claude designs from its narration (one of four fixed layouts, at most 40 a run in calls of 20 scenes, at most 4 calls; ADR-0117), and a title card with its narration when there is no designer, the design is refused or the card fonts can't draw it. Designed and title cards are flagged pink in review as shots to replace. Commons images record their author and licence (`licenceName`, `licenceUrl`) for the credits. Only a cancel or an unexpected error fails sourcing. Every budget (vision calls, searches, downloads, stills) is per source run, and the source job runs once without an automatic retry, so one charge covers at most 3 source runs (one per Go) plus a person's retries.
- Sourcing saves in one transaction that the job must still be running for (a cancel and a new Go can't let an old run land): the footage and still assets with their origin, the shots (replacing the project's previous ones), the removal of footage and still assets no shot uses any more, and the move to `composing`. A failed save or a cancel removes every file the run staged. A retry of `sourcing`, or a Go after a cancel whose voiceover still matches, sources everything again without voicing again, and sourcing adds no usage event.
- Swapping a shot (`chooseShot`) puts one of its alternatives in place of the chosen pick and the old pick among the alternatives, and marks the shot edited. It runs under the project's row lock, through `forProject`: a shot of another project answers "Shot not found", a project not failed at `composing` refuses with "Footage can only change once it's found", and an asset that isn't one of the shot's alternatives with "Pick one of this shot's alternatives". The 15% share is checked again, since alternatives reserve nothing: footage whose source would then cover more than `FOOTAGE.sourceMaxShare` of the narration is refused ("At most 15% of the video can come from one source"). Sources are told apart by their URL; a recording's copied seconds carry none, so they count by the recording's name. Stills aren't limited by share. The page shows the shots only when the voiceover and the shots belong to the latest script.
- In the clip editor an AI draft's shots change as edits of the clip, saved and undone with it: "Use this" or `W` puts one of the selected shot's picks in its part through `swapPart`, the refit compose uses. A save (`updateClip`) locks the clip and needs every part of an AI clip to name its shot ("Every part of an AI video needs its shot"); a shot of another project answers "Shot not found". A part whose file its shot didn't play before is a swap, and its file must be the shot's chosen pick or one of its alternatives ("Pick one of this shot's alternatives"). In the clip's transaction, `syncShotEdits` makes a swapped shot take that file as its chosen pick, with the old pick in the alternative's place, and marks it edited. A save without a swap marks the shots whose parts changed range edited; a save with one doesn't, since a refit moves the shots around it. The 15% share is checked, against the narration's length like `chooseShot`, for every source a swap brings time to (`newSourceShareProblem`), whether or not the draft already used it; a trim never brings a source time, so it never fails on a share the draft had when composed. A refused save leaves the clip and its shots as they were. An edited rendered draft goes back to `approved` like any clip. An AI video has no recording, so cutting clips from it (pasted highlights, a transcript range) and rendering the edit are refused, and its YouTube upload takes the brief's language.
- The editor can also look for a draft's footage again (ADR-0121). "Search again" replaces the selected shot's alternatives with up to 3 fresh picks from sources none of its picks came from, and never changes its chosen pick or the clip. "Fetch YouTube matches" swaps a tier 2 or 3 match into each `youtubePending` shot the person hasn't edited (a shot with `editedAt` is theirs), refitting its parts and keeping the 15% share; every shot it tried stops being pending, and a `rendered` draft goes back to `approved`. If the browser doesn't answer, it changes nothing and says to open Nimbus with the extension. Both count against 30 searches a video (`FOOTAGE.searchesPerVideo`, `projects.ai_searches`), counted under the project's row lock when the request is made and not given back when the job fails ("You've searched 30 times for this video."). They need the draft at `ready_for_review` or `done`.
- A scene's narration can be re-voiced from the editor (ADR-0123): selecting a scene on the Voice lane shows its narration, and "Re-voice" voices the new text, splices it into the voiceover in place of the scene's old audio, and moves everything after it (later scenes, words, shots, captions, on-screen text, effects and music) by the difference, while what sits inside the scene keeps its share of it; the part that ends the scene takes the difference, music keeps reaching the end without gaps, and a rendered draft goes back to `approved`. When the shots can't be refit to the new length, nothing changes and the job fails. The new text replaces the scene's narration in the approved script itself, so the charge, the shots and the voiceover stay with that script, and the old text isn't kept. Re-voicing is capped at half the script: the characters re-voiced (`ai_voiceovers.revoiced_characters`) plus the new narration's may not pass `Math.floor(0.5 × characters voiced)` (`COMPOSE.revoiceShare`; "Re-voicing is capped at half the script: 40 characters left."). Characters are counted as code points (`narrationCharacters`, so "𠮷野家" is 3), the same way for the script and the cap; they're counted when the request is made and stay counted if the job fails or is cancelled. A new script starts the count at 0. The narration must change ("Change the narration before re-voicing") and the draft must wait for review, like a search.
- One editor job at a time (ADR-0121): while a `refind_footage` or `revoice` job is queued or running, a save of the AI clip and a render are refused ("Wait for the footage or narration update to finish", `assertDraftIdle`), neither job starts while a clip renders ("Wait for the render to finish") or while the other runs, and the editor is read-only until the job ends, then reloads the clip. A person can cancel the job from the editor ("Nothing is updating" when none is queued or running); its search or characters stay counted. A job's shots are read again under the clip's lock when it saves, so a shot edited while it ran is left alone. A search that changes nothing ends with `{ kind: "refind", outcome: "no_matches" }` and the editor says so; a failed one shows its error.
- A clip save names the version it was made from (ADR-0122). Every save and every footage job that changes the clip adds one to `clips.version`; a save must name it, and one from an older version is refused with `STALE` "This clip changed since you opened it. Reload to keep editing." and the editor reloads the clip. The editor sends one save at a time, each from the version the last one returned. Status changes and renders don't change the version.

### Originality guardrail

- No "auto-render all" without approval. "Render approved" renders only clips with status `approved`.
- Every clip carries its own title and hook. The UI surfaces both and invites editing before export.
