# Architecture

Nimbus is one Next.js app plus one long-running Node worker process. They share a Postgres database and media storage: a data directory on local disk (`STORAGE_BACKEND=local`, the default) or an S3-compatible bucket (`STORAGE_BACKEND=s3`). Run locally, nothing leaves the machine except optional calls to the Anthropic API and the Google (YouTube) APIs used for publishing and insights.

The web side never spawns a binary, so it can run on Vercel functions. The worker is one image (`Dockerfile.worker`, with ffmpeg and yt-dlp) that runs as a Vercel Daemon in production or under Docker Compose when self-hosted, and on the host with `pnpm dev`. See ADR-0070 and [DEPLOY.md](DEPLOY.md).

## System diagram

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI<br/>RSC + client leaves]
    WD[Webcam detector<br/>MediaPipe WASM + border heuristic]
  end

  subgraph Next[Next.js: Vercel functions or a container]
    RSC[Server Components<br/>features/*/queries.ts]
    SA[Server Actions<br/>features/*/actions.ts<br/>upload start/complete]
    UP[/api/uploads/token<br/>PUT, local driver only/]
    MD[/api/media/...path<br/>signed redirect or Range/]
    SSE[/api/projects/id/events<br/>SSE/]
    ZIP[/api/projects/id/export<br/>streamed zip/]
  end

  subgraph Worker[worker/index.ts: Daemon, container or host]
    WL[Worker loop<br/>lease → run → complete<br/>heartbeat]
    H[Job handlers<br/>probe · transcribe · analyze · select · render · probe_music]
    SC[(SCRATCH_DIR<br/>per-job dirs + S3 input cache)]
  end

  DB[(Postgres)]
  ST[(StorageAdapter<br/>DATA_DIR or S3 bucket)]
  FF[ffmpeg / ffprobe]
  WH[Groq Whisper API]
  AN[Anthropic API]

  UI --> RSC & SA & MD & SSE
  UI -- PUT file --> UP
  UI -- presigned PUT / signed GET --> ST
  WD --> SA
  RSC & SA & SSE --> DB
  SA & UP & MD & ZIP --> ST
  WL --> DB
  WL --> H
  H --> SC
  H --> FF & WH & AN & ST & DB
```

## Request vs worker boundary

| Runs in a request (Next)             | Runs in the worker                             |
| ------------------------------------ | ---------------------------------------------- |
| Reading projects, clips, transcripts | ffprobe, audio extraction, thumbnails, proxies |
| Validating and persisting user edits | Transcription (Groq, workspace key)            |
| Enqueuing jobs                       | silencedetect / ebur128 analysis               |
| Signing upload targets, completing   | Highlight selection (LLM or heuristic)         |
| Serving media (signed URL or Range)  | Rendering clips and the horizontal edit        |
| Streaming job progress over SSE      | Probing music and its waveform peaks           |
| Reading worker heartbeat in settings | Orphan sweeping, temp cleanup, disk checks     |
| Creating an AI video, research again | AI video research (yt-dlp search, Claude)      |
| Asking for a search or a re-voice    | Composing, refinding and re-voicing a draft    |

A request never waits on ffmpeg, a transcription or an LLM call. Mutations that kick off work insert a row into `jobs` and return. The one exception is the Manual LLM selector, where the user pastes JSON that is validated and post-processed synchronously (pure code, milliseconds).

The web process never spawns ffmpeg, ffprobe or yt-dlp and never checks disk space. Modules that do (anything importing `lib/process/run`, such as `features/render/ffmpeg-runner.ts`, `features/transcription/whisper-cpp.ts`, `features/downloads/yt-dlp.ts` and their callers like `features/highlights/frames.ts`) are reached only from job handlers in the worker, plus `scripts/doctor.ts`. The settings page reads ffmpeg capabilities from the worker's row in `worker_heartbeats` and shows "No worker online" when it is more than 3 minutes old.

## Uploads and media

- Uploads go from the browser straight to storage, at the file's final key (`projects/<id>/source.<ext>` or `music/<workspace>/<track>.<ext>`; the id is minted when the upload starts). On S3, `startUploadAction` starts a multipart upload (parts of 64 MiB or more, at most 10,000) and the browser asks `signUploadPartsAction` for part URLs in batches, PUTs up to four parts at a time and retries a failed part twice with a fresh URL. On the local driver the target is `/api/uploads/[token]`, which streams the body to the final key through a `.part` temp. The token's `exp` (1 h) gates the local PUT; its `completeBy` (24 h) gates part signing and completion. `completeUploadAction(token, parts)` assembles the parts, checks the size and that the first bytes match the claimed format, then creates the project or music track; on failure it removes the object or aborts the multipart upload. The sweep removes final keys whose row never appeared after 24 h and aborts multipart uploads older than 24 h.
- Music tracks stay `processing` until a `probe_music` job has probed them and computed their peaks.
- `/api/media`, `/api/music` and `/api/avatars` redirect to a signed GET URL (4 h) when the driver has one, and stream with `Range` when it doesn't (local).

## Worker scratch

Each job gets `SCRATCH_DIR/<jobId>-<attempt>` (`ctx.scratch`), removed when the handler settles. Steps take inputs with `storage.localCopy(key, scratch)` and hand outputs back with `putFile` (or `produceFile`); they never build paths into storage. On the local driver `localCopy` returns the stored file and `putFile` renames into place, so it costs nothing. The S3 driver downloads into a shared cache under `SCRATCH_DIR/cache`, keyed by key and ETag, bounded by `SCRATCH_CACHE_BYTES` with least-recently-used eviction, and hard-links entries into the job's scratch so eviction never removes a file in use.

## Pipeline data flow

```mermaid
sequenceDiagram
  participant U as User
  participant N as Next
  participant D as Postgres
  participant W as Worker
  U->>N: start upload (Server Action) → signed PUT target
  U->>N: complete upload (after the PUT to storage)
  N->>D: project(uploaded) + asset(source) + job(probe)
  W->>D: lease probe
  W->>D: asset metadata, thumbnail, proxy, status=transcribing, job(transcribe)
  W->>D: transcript, status=analyzing, job(analyze)
  W->>D: signals, status=selecting, job(select)
  W->>D: clips(candidate, layout from workspace default), status=ready_for_review
  U->>N: open a clip: webcam found in the browser, layout autosaved
  U->>N: approve clips, render
  N->>D: status=rendering, job(render_clip) × N
  W->>D: assets(render), clip status, status=done
  N-->>U: SSE progress throughout
```

Each step handler is responsible for: reading its inputs, doing the work, writing outputs, transitioning the project through the state machine and enqueuing the next job, in that order. Transition and enqueue happen in one transaction.

## Folder structure

```
app/                 routes only: pages, layouts, route handlers, loading/error UI
  (app)/             app shell with sidebar
  (editor)/          full-height clip editor: the sidebar without the header
  dev/components/    component gallery (404 in production)
  api/               uploads, media, SSE
components/
  ui/                shadcn + shadcn-style primitives
  app-shell/         sidebar, page header, command palette
  <domain>/          app-specific composites (projects, clips, captions, layout-fields…)
                     each with its messages.ts: the en-US and pt-BR text of that area
features/<name>/     domain logic per feature
                     features/relay: the YouTube relay (proxy, tasks, session, extension token)
extension/           the Nimbus browser extension (Chrome and Firefox), built by `pnpm extension:build`
lib/                 db, env, logger, storage, sse, result/errors, i18n, utils
worker/              worker entry point
scripts/             doctor, fixtures, migrations, storage push
tests/               integration, contracts, e2e, fixtures, utils
docs/
```

Import direction: `app → components → features → lib`. `features` never imports `app` or `components`. `lib` never imports runtime code from `features`; the one exception is `lib/db/schema.ts`, which imports domain _types_ (`import type`) for JSON columns.

## YouTube relay

On hosted instances YouTube answers datacenter addresses with a bot check, so the worker doesn't download YouTube links itself (ADR-0096). `features/downloads/relay.ts` runs yt-dlp through the local proxy in `features/relay/proxy.ts`, which writes each request as a `relay_tasks` row. The browser extension of the user who imported the link (`projects.imported_by`) picks the rows up from `GET /api/extension/tasks`, performs them from the user's connection and posts the result to `POST /api/extension/tasks/[id]`; for the media itself it uploads each 16 MiB part to the bucket with a presigned URL, signed as the part's task is created. It runs up to 4 tasks and asks for another as each one finishes; a claim hands out page fetches before part transfers. Worker and extension never talk directly: Vercel Daemons take no inbound connections, so everything goes through the web app and Postgres.

The extension authenticates with a token (`features/relay/token.ts`): an HMAC of the user id and expiry, 12 hours, domain-separated from the upload tokens although both use `NIMBUS_SECRET_KEY`. It is not a cookie, and a 401 makes the extension forget it. The page mints a new one once its token is 11 hours old, before it next tells the extension an import is waiting or answers its hello. Pairing is a content script on `https://heycamps.dev` and `http://localhost:3000`: the page posts a message with `window.postMessage`, the content script checks `event.source` and origin and passes it on. `externally_connectable` would need no content script but Firefox doesn't support it. The page re-checks every 60 seconds, through a server action, whether an import is waiting, so the extension polls only then and Neon can sleep. The extension needs no cookies and fetches only the hosts it lists (`*.youtube.com`, `*.googlevideo.com`, `*.ytimg.com`, `youtubei.googleapis.com`) with `credentials: "omit"`.

## AI video draft

Composing runs in the worker as the last of the draft steps (`voicing`, `sourcing`, `composing`). `features/pipeline/steps/compose.ts` calls `composeDraft` (`features/ai/compose.ts`): it reads the narration through `narrationFor` (`features/ai/narration.ts`), the only way to an AI project's voice file and caption words (compose, `getClipEditor`, `render-clip` and the draft jobs never read `transcripts` directly), holds every still a shot picks as a still-frame mp4, fits the shots to the narration with `shotTargets` and `fitTimeline` (`features/footage/timeline.ts`, pure), plans zooms and music, and writes one `candidate` horizontal clip whose parts carry their `shotId`. The project then moves to `ready_for_review` and the clip editor is its review page (ADR-0118, ADR-0119).

Two job types change a draft while the editor is open, and only one runs at a time (`DRAFT_EDIT_JOB_TYPES`):

- `refind_footage` (`features/footage/refind.ts`, step `refind.ts`): `requestRefind` counts one of the project's 30 searches under its row lock and enqueues; the job searches again for one shot or fetches YouTube matches for pending shots, and `saveRefound` swaps parts through `swapShot` → `swapPart` (ADR-0121). It is single-attempt and its relay tasks go when it ends.
- `revoice` (`features/ai/revoice-service.ts`, `revoice.ts`, step `revoice.ts`): `requestRevoice` counts the new narration's characters under the row lock and enqueues it; the job voices that scene, splices it into the decoded voiceover (`spliceTimeline`), and `saveRevoiced` writes the narration into the approved script, moves later words, shots and timeline items (`shiftShots`, `shiftClipEdit`) and refits the parts, or fails before saving when they can't be refit (ADR-0123).

The draft-edit lock is the jobs table: while either job is queued or running, `assertDraftIdle` (`features/ai/draft-lock.ts`) refuses clip saves and renders of the draft, neither job starts while the clip renders or the other runs, and `cancelDraftEdit` cancels them without giving back what they counted. `clips.version` counts content changes: `updateClip` and a draft job that changes parts add one, status changes and renders don't; every editor save names the version it loaded and a mismatch answers `STALE`, so the editor reloads instead of saving over the job's change (ADR-0122).

## Adapter interfaces

All external capabilities sit behind interfaces so tests can swap them and the stack can change later.

```ts
interface StorageAdapter {
  // LocalStorage (DATA_DIR) or S3Storage, picked by STORAGE_BACKEND
  write(
    key: string,
    body: Readable,
    opts?: { maxBytes?: number; transforms?: Transform[] }
  ): Promise<{ bytes: number }>
  writeBuffer(key: string, data: Buffer | string): Promise<void>
  stat(key: string): Promise<{ bytes: number; mtimeMs: number } | null>
  read(key: string, range?: ByteRange): Readable
  remove(key: string): Promise<void>
  removePrefix(prefix: string): Promise<void>
  list(prefix: string): Promise<string[]>
  listWithInfo(prefix: string): Promise<StoredEntry[]> // key, bytes, mtimeMs from the listing
  localCopyCost(bytes: number): number // scratch bytes a localCopy needs (0 on local)
  localCopy(
    key: string,
    scratchDir: string,
    signal?: AbortSignal
  ): Promise<string> // read-only: on local it is the stored file itself
  putFile(file: string, key: string): Promise<{ bytes: number }> // consumes the file
  readUrl(key: string, opts?: { download?: string }): Promise<string | null>
  uploadTarget(
    key: string,
    opts: { bytes: number; contentType: string }
  ): Promise<UploadTarget | null> // S3: starts a multipart upload; local: null (the app's PUT route)
  signUploadParts(
    key: string,
    upload: { uploadId: string; bytes: number; partSize: number },
    partNumbers: readonly number[]
  ): Promise<Array<{ partNumber: number; url: string }>>
  completeUpload(
    key: string,
    uploadId: string,
    parts: readonly UploadedPart[]
  ): Promise<void>
  abortUpload(key: string, uploadId: string): Promise<void>
  abortStaleUploads(before: Date): Promise<number> // no-op on local
  usage(prefix?: string): Promise<{ bytes: number; files: number }>
}

interface Transcriber {
  readonly id: string
  transcribe(input: {
    audioPath: string
    language?: string
    signal?: AbortSignal
    onProgress?: (pct: number) => void
  }): Promise<RawTranscript>
}

interface HighlightSelector {
  readonly id: "anthropic" | "manual" | "heuristic"
  select(input: SelectionInput): Promise<HighlightCandidate[]> // raw; post-processing is shared
}

interface Downloader {
  // yt-dlp, through the relay on hosted instances, or the fake
  info(url: string, signal?: AbortSignal): Promise<VideoInfo>
  download(input: DownloadInput): Promise<string>
  search(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]> // ytsearchN:<query>
  captions(
    videoId: string,
    language: string,
    dir: string,
    signal?: AbortSignal
  ): Promise<string | null> // the opening, plain text
}

interface AiWriter {
  readonly id: "anthropic" | "fake" // AI_WRITER
  queries(brief: AiBrief, signal?: AbortSignal): Promise<string[]>
  angles(
    input: { brief: AiBrief; outliers: Outlier[] },
    signal?: AbortSignal
  ): Promise<Angle[]>
  script(
    input: { brief: AiBrief; angle: Angle; outliers: Outlier[]; hint?: string },
    signal?: AbortSignal
  ): Promise<Omit<Scene, "id">[]>
}

interface VoiceSynth {
  readonly id: "elevenlabs" | "fake" // VOICE_SYNTH
  synthesize(request: {
    text: string
    voiceId: string // ElevenLabs id
    language: Language
    previousText?: string // the neighbouring scenes, for continuity
    nextText?: string
    signal?: AbortSignal
  }): Promise<{ pcm: Buffer; alignment: CharAlignment | null }> // s16le mono at VOICE_SAMPLE_RATE
}

// features/footage: an AI video's footage, one tier per source (ADR-0110)
interface FootageSource {
  readonly id: "own" | "youtube" | "stock" // created per run
  matches(input: MatchInput): Promise<{ matches: Match[]; skipped: boolean }>
  fetch(input: {
    match: Match
    windows: readonly { startMs: number; endMs: number }[]
    projectId: string
    scratch: string
    signal: AbortSignal
  }): Promise<FetchedWindow[] | null> // null: drop the candidate, try the next
}

interface StockLibrary {
  readonly id: "pixabay" | "pexels" | "fake" // STOCK_FOOTAGE
  readonly licence: "pixabay" | "pexels"
  videos(query: string, signal?: AbortSignal): Promise<StockVideo[]>
  photos(query: string, signal?: AbortSignal): Promise<StockPhoto[]>
  download(
    fileUrl: string,
    file: string,
    kind: "video" | "image",
    signal?: AbortSignal
  ): Promise<void>
}

// tier 5's images, judged on photo sheets and staged as Ken Burns clips (ADR-0116)
interface StillSource {
  readonly id: "photos" | "commons" // created per run
  candidates(scene: Scene, signal: AbortSignal): Promise<StillCandidate[]> // ≤ 6
  download(
    candidate: StillCandidate,
    file: string,
    signal: AbortSignal
  ): Promise<void>
  downloadPreview(
    candidate: StillCandidate,
    file: string,
    signal: AbortSignal
  ): Promise<void>
}

// wikimedia | fake | off (COMMONS_LIBRARY), behind commonsSource
interface CommonsLibrary {
  search(term: string, signal?: AbortSignal): Promise<CommonsFile[]> // reusable licences only
  fileUrl(title: string, signal?: AbortSignal): Promise<string> // ≤ 1920 px
  download(fileUrl: string, file: string, signal?: AbortSignal): Promise<void>
}

interface ShotJudge {
  readonly id: "anthropic" | "fake" // SHOT_JUDGE
  judge(
    input: {
      title: string
      sheet: ContactSheet
      scenes: readonly JudgeScene[]
    },
    signal?: AbortSignal
  ): Promise<JudgeMatch[]> // a frame range and a score per scene
}

// tier 5's last resort before a title card: a layout per scene, drawn by ffmpeg (ADR-0117)
interface CardDesigner {
  readonly id: "anthropic" | "fake" // CARD_DESIGNER, null without ANTHROPIC_API_KEY
  design(
    input: {
      topic: string
      language: AiLanguage
      scenes: readonly CardScene[]
    },
    signal?: AbortSignal
  ): Promise<Map<string, CardLayout>> // sceneId → a layout cardLayoutSchema accepted
}
```

`ProcessRunner` wraps `child_process.spawn` for ffmpeg/ffprobe/yt-dlp with timeout, abort and stderr-tail capture. Pure builders (`features/render/filtergraph.ts`, `features/captions/ass.ts`) produce argument arrays and file contents; only the runner touches processes.

## Persistence

- Postgres 17 via `pg` + Drizzle (`lib/db`). `docker-compose.yml` runs it on port 5442; `DATABASE_URL` points at it. JSON columns are `jsonb`, times are `timestamptz`.
- Every repository method is async. `withTransaction(db, async (tx) => …)` runs a transaction; code inside must use `tx`, not `db`, or it runs outside the transaction.
- The job queue claims work with `SELECT … FOR UPDATE SKIP LOCKED` inside a transaction, so any number of workers can lease without double-claiming.
- Repositories (`features/*/repository.ts`) are the only modules that issue queries, apart from the sweep step's three key lookups.
- Files live under `DATA_DIR` or in the bucket with the same keys, like `projects/<projectId>/source.mp4`, `projects/<projectId>/renders/<clipId>-<stamp>.mp4`, `projects/<projectId>/media/voiceover-<stamp>.m4a`. The DB stores keys, never absolute paths, so `pnpm storage:push` can move a local install to S3 without touching rows.
- An AI video keeps one row per project in `ai_research` and `ai_voiceovers` (the voiceover asset, its script, voice, characters voiced and scene timeline), and a versioned row per script in `ai_scripts`. Its footage is one `ai_shots` row per shot slot (the chosen pick and alternatives, each an asset and a range in it), and every `footage` or `still` asset records where it came from in `assets.origin`. Its voiceover's words go in `transcripts` like a recording's, so captions read one table.

## Realtime

The worker writes `jobs.progress`, `jobs.detail` and project status to Postgres. `detail` is a small step-specific JSON object (`features/pipeline/detail.ts`: download bytes and speed, the transcript's last few hundred characters, a 240-point waveform, candidates found so far), written with the heartbeat at most every 500 ms, flushed before the job completes and cleared when it's leased again. The snapshot only includes it for running jobs. `/api/projects/[id]/events` polls the DB every 500 ms (the next poll starts after the previous one finishes) within the request and emits SSE events only when the snapshot changes, with a heartbeat comment every 15 s. The client falls back to `router.refresh()` polling if `EventSource` errors repeatedly.

## server-only in the worker

Server modules start with `import "server-only"`. That package throws unless resolved under the `react-server` export condition, so the worker runs as `tsx --conditions=react-server worker/index.ts` and Vitest aliases `server-only` to an empty module. See ADR-0016.
