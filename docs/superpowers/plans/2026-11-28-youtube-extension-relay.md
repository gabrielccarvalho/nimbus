# YouTube imports through a browser extension: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hosted YouTube imports work: the importer's browser extension makes YouTube's requests and moves the video to R2, while yt-dlp keeps running on the worker.

**Architecture:** The worker runs yt-dlp through a local relay proxy. Each request becomes a row in `relay_tasks`; the importer's extension claims it through `/api/extension/tasks`, performs it with `credentials: "omit"` and posts the response. Once yt-dlp has resolved the format URLs, the worker opens multipart uploads and hands the extension `transfer` tasks; the extension streams ranges from googlevideo into presigned part URLs. The worker completes the uploads, merges video and audio with ffmpeg and returns a local file, so the download step stays the same shape.

**Tech Stack:** Next.js 16 route handlers, Drizzle + Postgres (PGlite in tests), Vitest, yt-dlp standalone binary, ffmpeg, WebExtension Manifest V3 (Chrome + Firefox).

**Spec:** `docs/superpowers/specs/2026-11-28-youtube-extension-relay-design.md`

## Global Constraints

- Only the person who pasted the link: relay tasks route to `projects.imported_by` and nobody else.
- The extension fetches only `*.youtube.com`, `*.googlevideo.com`, `*.ytimg.com`, `youtubei.googleapis.com`, the Nimbus origin and the R2 endpoint, always with `credentials: "omit"`.
- Video bytes never pass through a function or the worker's network until they are in R2.
- `YOUTUBE_VIA_EXTENSION=never|fallback|always`, default `fallback`.
- Relay needs `STORAGE_BACKEND=s3`; with `local` the relay path is never taken.
- The extension polls only while the page has told it its user has a YouTube import queued or running.
- Wait for the first task pickup: 10 minutes, then fail with `Open Nimbus in a browser with the Nimbus extension installed, then try again.`
- Extension token: HMAC with `NIMBUS_SECRET_KEY`, valid 12 h, carries only `userId` and `exp`.
- Part size at least 5 MiB; each part retried 3 times by the extension.
- Relay rows are deleted when their job settles; the 6-hour sweep removes rows older than 24 h.
- Hosted app only: `externally_connectable` origins are `https://heycamps.dev` and `http://localhost:3000`.
- Repo rules from CLAUDE.md: `features/*` never imports `app/` or `components/`; server modules start with `import "server-only"` (worker-only modules excepted); person-facing text in en-US and pt-BR in the same commit; `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` pass before each commit; Conventional Commits, no AI trailers.

## Review Focus

1. The browser closes mid-transfer: the step fails with the relay error, not a hang, and a retry starts the transfer again cleanly (Task 6).
2. A token for user A can't claim, read or complete user B's tasks: those ids answer `NOT_FOUND` (Task 3).
3. A fetch task for a host outside the allowlist (for example `169.254.169.254`) is refused by the extension and reported as an error, and the relay proxy never creates one (Tasks 4 and 8).
4. A project imported before this change (`imported_by` null) in relay mode fails at once with the relay error instead of waiting 10 minutes (Task 5).
5. The resolved formats add up to more than `MAX_UPLOAD_BYTES`: `TOO_LARGE` before any transfer task exists (Task 5).

---

### Task 1: Record who imported a link

**Files:**

- Modify: `lib/db/schema.ts` (`projects`: add `importedBy: text("imported_by").references(() => user.id, { onDelete: "set null" })`)
- Create: migration via `pnpm db:generate` in `lib/db/migrations/`
- Modify: `features/projects/repository.ts` (`create` accepts `importedBy?: string | null`)
- Modify: `features/downloads/service.ts`, `features/downloads/actions.ts`
- Test: `tests/integration/import-from-url.test.ts` (create)

**Interfaces:**

- Produces: `importFromUrl(db, input, options, workspaceId, userId: string | null = null)`; `project.importedBy: string | null`.

- [ ] **Step 1: Write the failing test** `records the importer`: call `importFromUrl(db, "https://www.youtube.com/watch?v=aqz-KE-bpKQ", {}, workspace.id, user.id)`, then `expect((await projectRepository(db).get(projectId))?.importedBy).toBe(user.id)`. A second case without `userId` expects `null`.
- [ ] **Step 2: Run** `pnpm vitest run tests/integration/import-from-url.test.ts` and expect FAIL (no `importedBy`).
- [ ] **Step 3: Implement** the column, migration (`pnpm db:generate`), repository field and parameter. `importFromUrlAction` passes `(await requireViewer()).user.id`.
- [ ] **Step 4: Run** the test and expect PASS; run `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(downloads): record who imported a link`

### Task 2: Relay task store

**Files:**

- Modify: `lib/db/schema.ts` (`relayTasks` table), migration via `pnpm db:generate`
- Create: `features/relay/schema.ts`, `features/relay/repository.ts`
- Test: `features/relay/repository.test.ts` (PGlite, like the other repository tests)

**Interfaces:**

- Produces, in `features/relay/schema.ts`:
  - `type RelayRequest = { method: string; url: string; headers: Record<string, string>; body: string | null }` (body base64)
  - `type RelayResponse = { status: number; headers: Record<string, string>; body: string }` (body base64)
  - `type TransferRequest = { url: string; bytes: number; partSize: number; parts: Array<{ partNumber: number; url: string }> }`
  - `type TransferResult = { parts: UploadedPart[] }`
  - `type RelayTask = { id: string; jobId: string; userId: string; kind: "fetch" | "transfer"; request: RelayRequest | TransferRequest; status: "pending" | "claimed" | "done" | "failed"; result: RelayResponse | TransferResult | null; error: string | null; createdAt: Date; claimedAt: Date | null; finishedAt: Date | null }`
- Produces, in `features/relay/repository.ts` (`relayRepository(db)`):
  - `create(input: { jobId: string; userId: string; kind; request }): Promise<RelayTask>`
  - `claim(userId: string, limit: number): Promise<RelayTask[]>`: pending tasks for that user only, marked `claimed`, oldest first
  - `finish(id: string, userId: string, outcome: { result } | { error: string }): Promise<boolean>`: false when the id isn't that user's claimed task
  - `get(id: string): Promise<RelayTask | null>`
  - `hasPending(userId: string): Promise<boolean>`: pending or claimed tasks exist
  - `deleteForJob(jobId: string): Promise<void>`
  - `deleteOlderThan(before: Date): Promise<number>`

- [ ] **Step 1: Write the failing tests:** `claim returns only the caller's pending tasks`; `finish refuses another user's task` (`expect(await repo.finish(task.id, otherUser.id, { error: "x" })).toBe(false)`); `claimed tasks are not claimed twice`; `deleteOlderThan removes rows created before the cutoff`.
- [ ] **Step 2: Run** `pnpm vitest run features/relay/repository.test.ts` and expect FAIL.
- [ ] **Step 3: Implement** the table (`relay_tasks`, `jsonb` for request/result, index on `(user_id, status, created_at)`) and the repository with `server-only`.
- [ ] **Step 4: Run** and expect PASS.
- [ ] **Step 5: Commit** `feat(relay): task store for browser-relayed requests`

### Task 3: Extension token and task routes

**Files:**

- Create: `features/relay/token.ts`, `features/relay/actions.ts`
- Create: `app/api/extension/tasks/route.ts` (GET), `app/api/extension/tasks/[id]/route.ts` (POST)
- Modify: `proxy.ts` matcher (exclude `api/extension`, with a one-line reason like the existing ones)
- Test: `features/relay/token.test.ts`, `tests/integration/extension-routes.test.ts`

**Interfaces:**

- Consumes: `relayRepository` (Task 2).
- Produces:
  - `signRelayToken(userId: string, now?: number): string` (exp = now + 12 h); `verifyRelayToken(token: string, now?: number): { userId: string }`, which throws `AppError("UNAUTHORIZED", "Sign in to Nimbus again")` on a bad or expired token. Same HMAC shape as `features/uploads/token.ts`.
  - `relayTokenAction(): Promise<ActionResult<{ token: string }>>` for the signed-in viewer.
  - `GET /api/extension/tasks` with `Authorization: Bearer <token>` long-polls up to 25 s, re-checking every 1 s. It answers `{ tasks: RelayTask[], pending: boolean }` as soon as tasks exist, or `{ tasks: [], pending }` at the deadline. At most 4 tasks per answer.
  - `POST /api/extension/tasks/:id` with body `{ result } | { error }` answers 204, or 404 when `finish` returns false.

- [ ] **Step 1: Write the failing tests:**
  - `verifyRelayToken rejects an expired token`
  - `GET returns only the caller's tasks`
  - `POST for another user's task answers 404` (Review Focus 2)
  - `GET without a token answers 401`
  - `GET answers pending:false when the user has nothing waiting`
- [ ] **Step 2: Run** both files and expect FAIL.
- [ ] **Step 3: Implement** the token, action and routes. Use the deadline loop with the request's `signal` so a closed connection ends the poll.
- [ ] **Step 4: Run** and expect PASS; `pnpm check:guidelines`.
- [ ] **Step 5: Commit** `feat(relay): extension token and task routes`

### Task 4: Relay proxy for yt-dlp

**Files:**

- Create: `features/relay/proxy.ts` (worker-only, no `server-only`, as for worker modules in ARCHITECTURE)
- Test: `features/relay/proxy.test.ts`

**Interfaces:**

- Produces: `startRelayProxy(options: { allowHost: (host: string) => boolean; perform: (request: RelayRequest, signal: AbortSignal) => Promise<RelayResponse>; signal: AbortSignal }): Promise<{ url: string; close(): Promise<void> }>`. It listens on `127.0.0.1:0`. CONNECT to an allowed host is answered by a TLS server using a per-host certificate the proxy generates. Each decrypted request becomes `perform(...)`, and the response is written back. CONNECT or plain requests to other hosts answer 403 and never call `perform`.
- `RELAY_HOSTS`, exported allowlist matcher `isRelayHost(host)`: `youtube.com` and subdomains, `googlevideo.com` and subdomains, `ytimg.com` and subdomains, `youtubei.googleapis.com`.

- [ ] **Step 1: Write the failing tests:**
  - `relays an https GET through perform`: undici `ProxyAgent` with `requestTls: { rejectUnauthorized: false }`, then `expect(perform).toHaveBeenCalledWith(expect.objectContaining({ method: "GET", url: "https://www.youtube.com/watch?v=x" }), expect.anything())` and the body matches.
  - `relays a POST body`.
  - `refuses hosts outside the allowlist` (`https://169.254.169.254/` gets 403 and `perform` is not called; Review Focus 3).
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.** Certificate generation is the builder's call (spec). Add any dependency with `pnpm add` and check the installed version's docs first.
- [ ] **Step 4: Run** and expect PASS.
- [ ] **Step 5: Commit** `feat(relay): local proxy that hands yt-dlp's requests to the relay`

### Task 5: Relay downloader

**Files:**

- Create: `features/downloads/relay.ts`
- Modify: `features/downloads/yt-dlp.ts` (constructor option `proxy?: string`, which adds `--proxy <url> --no-check-certificates`; a `resolve(url, signal)` method using today's format rules with `--print` of the selected formats' `url`, `filesize`/`filesize_approx`, `vcodec`, `acodec`)
- Modify: `features/downloads/yt-dlp-parse.ts` (`describeYtDlpError` adds `details: { botCheck: true }` on the bot-check error)
- Modify: `features/downloads/index.ts` (`getDownloader(options?: { relayUserId?: string | null; jobId?: string })`)
- Modify: `lib/env.ts` (`YOUTUBE_VIA_EXTENSION: z.enum(["never", "fallback", "always"]).default("fallback")`), `.env.example`
- Modify: `lib/storage/index.ts` (`storageKeys.relayStream(projectId: string, index: number)`, under `tmp/`)
- Modify: `lib/i18n/errors-pt-br.ts`
- Test: `features/downloads/relay.test.ts` (fake yt-dlp script like `yt-dlp.test.ts`, a fake extension that claims and finishes tasks, an in-memory or MinIO-backed storage fake)

**Interfaces:**

- Consumes: `relayRepository` (Task 2), `startRelayProxy` and `isRelayHost` (Task 4), `StorageAdapter.uploadTarget / signUploadParts / completeUpload / abortUpload / localCopy / remove`.
- Produces:
  - `class RelayDownloader implements Downloader` with `constructor(options: { db: Db; userId: string; jobId: string; ytDlp: YtDlpOptions; storage: StorageAdapter; scratchDir: string; firstPickupMs?: number })`. `firstPickupMs` defaults to `600_000`.
  - `info(url, signal)` runs yt-dlp through the proxy.
  - `download(input)`, in order:
    1. Resolve the formats.
    2. Throw `TOO_LARGE` if the summed bytes exceed `input.maxBytes` (Review Focus 5).
    3. For each stream: `uploadTarget(storageKeys.relayStream(...), { bytes, contentType: "application/octet-stream" })`, which must be `multipart`; sign all parts; create one `transfer` task.
    4. Await both; `completeUpload`.
    5. `localCopy` both into `input.dir` and merge with `runFfmpeg(["-i", v, "-i", a, "-c", "copy", out])`.
    6. Remove the temp keys and return `out`.
    7. On any failure, `abortUpload` the open uploads.
  - `class FallbackDownloader implements Downloader`: tries direct and retries through relay only when the error has `details.botCheck`.
  - Relay errors: `RELAY_UNAVAILABLE = "Open Nimbus in a browser with the Nimbus extension installed, then try again."` (AppError `"DEPENDENCY_MISSING"`), with pt-BR in `errors-pt-br.ts`. It's thrown when no task is claimed within `firstPickupMs`, when a claimed task fails, and at once when `userId` is null (Review Focus 4).
  - `getDownloader` picks:
    - YouTube URL (`parseVideoUrl` host) and `STORAGE_BACKEND=s3`: `always` → relay, `fallback` → Fallback(direct, relay), `never` → direct.
    - Anything else: direct.
  - Progress: `onProgress` is fed from transfer results as parts finish (`percent` = finished bytes / total).

- [ ] **Step 1: Write the failing tests:**
  - `relays info through the extension`: the fake extension answers fetch tasks; info returns the title.
  - `transfers both streams and merges them`: the output file exists, and the storage fake saw `completeUpload` twice.
  - `fails with RELAY_UNAVAILABLE when nobody claims a task` (`firstPickupMs: 50`).
  - `fails at once without an importer` (`userId: null` through `getDownloader`).
  - `refuses formats over maxBytes before creating transfer tasks` (`expect(await repo.claim(user.id, 10)).toEqual([])`).
  - `aborts open uploads when a transfer task fails` (Review Focus 1).
  - `fallback retries through relay only on the bot check`.
  - `getDownloader returns the direct downloader for Twitch and with local storage`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(downloads): relay YouTube downloads through the importer's browser`

### Task 6: Pipeline wiring and cleanup

**Files:**

- Modify: `features/pipeline/steps/download.ts` (`getDownloader({ relayUserId: project.importedBy, jobId: job.id })`; report `{ kind: "download", waitingForBrowser: true }` while no task has been claimed)
- Modify: `features/pipeline/detail.ts` (`waitingForBrowser?: boolean` on the download detail)
- Modify: `features/jobs/worker-loop.ts` or the job settle path (call `relayRepository(db).deleteForJob(job.id)` when a job succeeds, fails or is aborted)
- Modify: `worker/index.ts` sweep (`deleteOlderThan(24 h ago)`)
- Modify: `components/projects/overview-steps.ts` and its messages (en-US + pt-BR: "Waiting for your browser" / "Aguardando seu navegador")
- Test: `tests/integration/relay-download-step.test.ts`, `components/projects/overview-steps.test.tsx`

**Interfaces:**

- Consumes: `getDownloader` options (Task 5), `relayRepository.deleteForJob / deleteOlderThan` (Task 2).

- [ ] **Step 1: Write the failing tests:**
  - `download step relays for the importer and saves the source`: a fake extension serves the job end to end, and the project reaches `probe`.
  - `relay rows are gone after the job settles`.
  - `a failed relay leaves the step failed with RELAY_UNAVAILABLE and the job retryable` (Review Focus 1).
  - `the overview shows waiting for your browser`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test` and expect PASS.
- [ ] **Step 5: Commit** `feat(pipeline): wait for the importer's browser during YouTube downloads`

### Task 7: Pairing and import UI

**Files:**

- Create: `components/projects/nimbus-extension.ts` (client hook, shadcn-free logic module)
- Modify: `components/projects/import-card.tsx` and its `messages.ts` (en-US + pt-BR)
- Modify: the app shell or project list client component that knows about running projects (send `pending` to the extension)
- Modify: `lib/env.ts` (`NEXT_PUBLIC_NIMBUS_EXTENSION_IDS`, comma-separated Chrome and Firefox ids, optional)
- Test: `components/projects/import-card.test.tsx`, `components/projects/nimbus-extension.test.ts`

**Interfaces:**

- Consumes: `relayTokenAction` (Task 3).
- Produces: `useNimbusExtension(): { status: "connected" | "missing" | "unsupported"; notifyPending(pending: boolean): void }`.
  - On mount it sends `{ type: "nimbus:pair", token, origin }` to each configured id with `chrome.runtime.sendMessage` (or `browser.runtime` on Firefox) and treats a `{ ok: true }` reply as connected.
  - `unsupported` when neither runtime exists (Safari, mobile).
- Import card:
  - Shown only when the pasted link is YouTube, the instance relays (`YOUTUBE_VIA_EXTENSION !== "never"`, passed from the server) and status isn't `connected`.
  - Copy: "Install the Nimbus extension to import from YouTube" with links per browser. `unsupported` shows "Import YouTube links from Chrome or Firefox, or upload the file".
  - Follow `docs/UX_PATTERNS.md` and end with its checklist.

- [ ] **Step 1: Write the failing tests:**
  - `shows the install prompt for a YouTube link without the extension`
  - `hides it once connected`
  - `hides it for a Twitch link`
  - `notifyPending sends nimbus:pending to the extension`
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS; `pnpm check:guidelines` and `pnpm lint`.
- [ ] **Step 5: Commit** `feat(projects): pair the Nimbus extension and prompt for it on YouTube links`

### Task 8: The extension

**Files:**

- Create: `extension/manifest.json`, `extension/src/background.ts`, `extension/src/allowlist.ts`, `extension/src/tasks.ts`, `extension/src/transfer.ts`, `extension/privacy.md`
- Create: `scripts/build-extension.ts`, and `package.json` script `extension:build` (outputs `extension/dist/chrome` and `extension/dist/firefox` plus zips; gitignore `extension/dist`)
- Modify: `vitest.config.ts` (include `extension/src/**/*.test.ts` in the unit project), `eslint.config.mjs` if globals are needed
- Test: `extension/src/allowlist.test.ts`, `extension/src/tasks.test.ts`, `extension/src/transfer.test.ts`

**Interfaces:**

- Consumes: the route contract (Task 3), `RelayTask` / `RelayRequest` / `TransferRequest` shapes (Task 2), copied as types; the extension doesn't import from `features/`.
- Produces:
  - Messages accepted from Nimbus pages: `nimbus:pair { token, origin }` answers `{ ok: true }`; `nimbus:pending { pending: boolean }`.
  - `isAllowed(url: string, nimbusOrigin: string, storageOrigin: string): boolean`.
  - `runTask(task, deps: { fetch }): Promise<{ result } | { error }>`.
  - `transfer(request: TransferRequest, deps: { fetch, onPart }): Promise<TransferResult>`, which downloads each part's byte range (`Range: bytes=start-end`) and PUTs it.
  - Manifest: MV3, `host_permissions` per Global Constraints, `externally_connectable.matches` = `["https://heycamps.dev/*", "http://localhost:3000/*"]`, `browser_specific_settings.gecko` for Firefox. The build script rewrites the background key per browser (service worker for Chrome, scripts for Firefox).

- [ ] **Step 1: Write the failing tests:**
  - `isAllowed refuses 169.254.169.254 and other hosts` (Review Focus 3)
  - `runTask fetches with credentials omit and base64-encodes the body`
  - `runTask reports an error for a disallowed host without fetching`
  - `transfer retries a failed part three times then fails`
  - `transfer reports ETags in part order`
  - `polling stops when the server answers pending:false`
- [ ] **Step 2: Run** `pnpm vitest run extension` and expect FAIL.
- [ ] **Step 3: Implement.** MV3 keep-alive is the builder's call (spec).
- [ ] **Step 4: Run** and expect PASS; `pnpm extension:build` produces both zips.
- [ ] **Step 5: Commit** `feat(extension): Nimbus browser extension for YouTube imports`

### Task 9: Docs, decisions and end-to-end check

**Files:**

- Modify: `docs/DECISIONS.md`:
  - ADR-0096 "YouTube downloads relay through the importer's browser": the why, the rejected proxy, WARP and cookie routes with the 2026-11-28 test, the store risk.
  - ADR-0097 "Projects record who imported a link".
- Modify: `docs/DEPLOY.md` (env table: `YOUTUBE_VIA_EXTENSION` = `always` on Vercel, `NEXT_PUBLIC_NIMBUS_EXTENSION_IDS`; replace the YTDLP_COOKIES_TEXT advice for hosted YouTube), `docs/PIPELINE.md` (download step), `docs/ARCHITECTURE.md` (relay module and `extension/`), `docs/COMPONENTS.md` if a new component landed, `docs/PROGRESS.md`
- Modify: `features/downloads/yt-dlp-parse.ts` bot-check copy for hosted instances ("Install the Nimbus extension to import from YouTube"), with pt-BR

- [ ] **Step 1: Run** `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test` and expect all to pass.
- [ ] **Step 2: Manual end-to-end on production:**
  - Load `extension/dist/chrome` unpacked.
  - Set `YOUTUBE_VIA_EXTENSION=always` and the extension id in Vercel; deploy.
  - Start the worker (`vercel daemons scale worker iad1=1`), sign in at https://heycamps.dev, paste `https://www.youtube.com/watch?v=aqz-KE-bpKQ`.
  - Expect the project to reach probe, with the source in R2 and no relay rows left.
- [ ] **Step 3: Commit** `docs: YouTube imports through the Nimbus extension`
