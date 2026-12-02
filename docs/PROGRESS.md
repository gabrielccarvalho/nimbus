# Progress

Legend: `[x]` done · `[~]` in progress · `[ ]` not started. Resume from the first non-`[x]` item.

## Recon (Phase 0, 2026-11-22)

| Item                 | Version / result                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Node                 | 22.22.1                                                                                                                                     |
| pnpm                 | 11.24.0                                                                                                                                     |
| Next.js              | 16.4.6 (docs in `node_modules/next/dist/docs/`)                                                                                             |
| React / React DOM    | 19.3.1                                                                                                                                      |
| Tailwind             | v4 (`@tailwindcss/postcss`), `tw-animate-css`                                                                                               |
| shadcn CLI           | 4.23.x, style `base-nova`, base color `neutral`, CSS variables, RTL on                                                                      |
| Component primitives | `@base-ui/react` 1.9 (Base UI, not Radix)                                                                                                   |
| Icons                | `@phosphor-icons/react`                                                                                                                     |
| `cn`                 | from the `cn` package, re-exported by `lib/utils.ts`                                                                                        |
| Fonts                | Geist and Geist Mono from the `geist` package (since Phase 29; was Archivo)                                                                 |
| Theming              | One dark heycamps theme, `dark` always on `<html>` (since Phase 29; was `next-themes`)                                                      |
| ESLint               | 9 flat config, `eslint-config-next` 16.4.6                                                                                                  |
| Prettier             | 3 + `prettier-plugin-tailwindcss`, no semicolons                                                                                            |
| ffmpeg / ffprobe     | 9.0.1 (Homebrew). libx264 ✅, videotoolbox ✅, `silencedetect` ✅, `ebur128` ✅, **libass ❌ (no `ass`/`subtitles` filter), no `drawtext`** |
| whisper.cpp          | **not installed** (`whisper-cli` not on PATH, no model)                                                                                     |

## Blockers

- ~~B1, libass missing from ffmpeg~~ Resolved 2026-11-22: `ffmpeg-full` 9.0.2 installed (keg-only) and set via `FFMPEG_PATH`/`FFPROBE_PATH` in `.env.local` (ADR-0028).
- ~~B2, whisper.cpp missing~~ Resolved 2026-11-22: `whisper-cpp` 1.9.5 and `models/ggml-base.en.bin` installed; the heavy test passes. Moot since Phase 50: transcription is on Groq.
- ~~B3, no Anthropic credentials~~ Resolved 2026-11-22: `ANTHROPIC_API_KEY` set in `.env.local`.
- B4, Google OAuth verification and YouTube API audit not started (needed before public launch).
- B5, no ElevenLabs key: `ELEVENLABS_API_KEY` is unset, so voicing runs on the fake (`VOICE_SYNTH=fake`) and the adapter is tested against MSW only. `pnpm run doctor` warns until it is set. Verify before the first real run: that `pcm_24000` is signed 16-bit little-endian mono, the 401 body for an exhausted quota (`detail.status === "quota_exceeded"`), the stock voice ids (the doctor's `voice` row looks each one up), and the concurrency limit of the ElevenLabs plan.
- B6, no Pixabay key: `PIXABAY_API_KEY` is unset, so stock footage and stock photos run on fakes (`STOCK_FOOTAGE=fake`) and the Pixabay and Pexels adapters are tested against MSW (Pixabay's shapes were also checked by hand, below). `pnpm run doctor` warns until the key is set; tier 4 is skipped without it and a run never waits on it. Verified on a real Pixabay key on 2026-12-01: the videos endpoint accepts `min_width` and `safesearch`; `duration` is whole seconds; `X-RateLimit-Limit` is 100 and `X-RateLimit-Reset` is in seconds (60); a bad key answers HTTP 400; video files come from `cdn.pixabay.com` (200 `video/mp4`, no redirect) in `large`, `medium`, `small` and `tiny` renditions with `width`, `height` and `size`; photo `largeImageURL` and `webformatURL` are served directly from `https://pixabay.com/get/…` (200 `image/jpeg`, no redirect). Still to verify: how long `pixabay.com/get/` links stay valid (a search cached for 24 h may hand out links that have expired), how good `lang=en` results are for non-English terms, and whether our database cache satisfies Pixabay's caching rule. A photo's size is estimated before download from the providers' documented resize rules: Pixabay's `largeImageURL` has a long side of 1280 px (seen on the real key), Pexels' `large2x` fits a 1880×1300 box (from docs, unverified). Pexels: file hosts `videos.pexels.com` and `images.pexels.com`, `src.small`, the `large2x` box.
- B7, Wikimedia Commons runs without a key; set `COMMONS_CONTACT` before the hosted app searches it (`pnpm run doctor` warns until then). Verify: request rates under `maxlag=5`, how `iiextmetadatalanguage` changes `LicenseShortName`, the full set of `License` codes for public domain. Seen on the live API on 2026-12-01: a `maxlag` error answers HTTP 200 with `Retry-After: 5`; `imageinfo` thumbnails come from `thumb.wikimedia.org`, originals from `upload.wikimedia.org`; most landscape hits are CC BY-SA, which is refused (ADR-0116), so few searches find a usable file.

## Phases

### Phase 0: Recon

- [x] Read configs and record versions
- [x] Check system deps
- [x] CLAUDE.md and PROGRESS.md

### Phase 1: Documentation

- [x] ARCHITECTURE.md
- [x] DEVELOPMENT_GUIDELINES.md
- [x] BUSINESS_LOGIC.md
- [x] DESIGN_SYSTEM.md
- [x] COMPONENTS.md
- [x] TESTING.md
- [x] PIPELINE.md
- [x] DECISIONS.md (ADR-0001…)
- [x] README.md

### Phase 2: Tooling and quality gates

- [x] TS strict flags (`noUncheckedIndexedAccess` etc.)
- [x] Prettier scripts, lint-staged + husky
- [x] Vitest projects (unit jsdom/node, integration), RTL, MSW
- [x] Playwright config
- [x] `scripts/make-fixtures.ts`, `scripts/doctor.ts`
- [x] `lib/env.ts` + `.env.example`
- [x] GitHub Actions CI
- [x] Trivial test per layer green

### Phase 3: Data layer and domain core

- [x] Drizzle schema + migrations + db singleton (WAL, FKs)
- [x] Repositories
- [x] Pipeline state machine + exhaustive tests
- [x] Shared zod schemas
- [x] Result / AppError

### Phase 4: Storage, upload, media

- [x] StorageAdapter (local) + contract tests
- [x] Streaming upload route
- [x] Range media route
- [x] Integration tests

### Phase 5: Job queue and worker

- [x] Queue ops (enqueue, lease, heartbeat, complete, fail/backoff, cancel, recover)
- [x] Worker loop (concurrency, shutdown, timeout)
- [x] Progress → SSE (`lib/sse.ts`)
- [x] `pnpm dev` runs Next + worker
- [x] Integration tests

### Phase 6: App shell and components

- [x] Install shadcn components
- [x] App layout (sidebar, header, breadcrumbs, theme toggle)
- [x] EmptyState, StatCard, Dropzone
- [x] `/dev/components`
- [x] Component tests + first e2e

### Phase 7: Projects flow

- [x] Dashboard (upload, list, delete)
- [x] Probe step (ffprobe, aspect, thumbnail, proxy)
- [x] Project overview + PipelineStepper + SSE
- [x] e2e

### Phase 8: Transcription

- [x] Transcriber interface, WhisperCpp, Fake
- [x] Audio extraction
- [x] VideoPlayer
- [x] Transcript page
- [x] Tests (contract, normalize, heavy, e2e)

### Phase 9: Audio analysis

- [x] silencedetect + ebur128 parsers, speech density
- [x] Signals stored, Timeline loudness strip
- [x] Tests

### Phase 10: Highlight selection

- [x] Post-processing (snap, bounds, overlap, sort)
- [x] Anthropic, Manual and Heuristic selectors
- [x] Clips page
- [x] Tests (MSW, heuristic, e2e)

### Phase 11: Webcam detection and layout editor

- [x] border-heuristic (pure) + detect-webcam (client)
- [x] CropRegionEditor
- [x] Layout editor page + presets
- [x] Tests

### Phase 12: Captions

- [x] line-breaking + ASS generation + style presets
- [x] CaptionPreview
- [x] Tests (golden, property-style)

### Phase 13: Render engine

- [x] filtergraph builders + golden tests
- [x] ffmpeg runner (progress, timeout, cancel)
- [x] Render jobs + assets
- [x] Hardware encoder detection
- [x] Integration tests

### Phase 14: Review, clip editor, export

- [x] Clip editor (trim, title/hook, caption text per page, style, re-render) at `/projects/[id]/clips/[clipId]` (ADR-0035)
- [x] Render panel on the clips page (render approved clips, horizontal edit, live progress)
- [x] Per-clip download + streamed zip export with `clips.json` (ADR-0034)
- [x] Golden-path e2e: upload → detect → confirm layout → approve → render → download → zip → edit

### Phase 15: Settings

- [x] Settings persisted (env defaults, saved values win; ADR-0036) + `/settings` page: language, selector, clip lengths and count, captions, render quality, hardware encoding
- [x] Render quality and hardware encoding applied in clip and edit renders
- [x] e2e: save, reload, validation error, axe

### Phase 16: Hardening

- [x] `ReadableStream is already closed`: reproduced with any rejected upload. Next's body adapter enqueues after cancel; uploads now drain instead of cancelling (ADR-0038, workaround until fixed upstream).
- [x] Error/empty states: global 404 and `global-error`; boundaries use `retry()` (re-fetches) instead of `reset()`; expected action errors log at debug, real failures at error.
- [x] Disk check before storing uploads (and renders); orphan sweeper job scheduled by the worker; render work files removed in `finally`.
- [x] Performance + bundle: largest client chunk is react-dom (71 KB gz); MediaPipe (43 KB gz) loads only on the layout editor; zod (30 KB gz) reaches the client through caption style schemas, acceptable for a local app.
- [x] A11y: axe on every screen in e2e (dashboard, project, transcript, layout, clips, clip editor, settings, 404); keyboard-only clip approval in e2e.
- [x] Security: media allowlist (ADR-0037), traversal and upload-limit tests, e2e asserts the configured Anthropic key and `sk-ant-` strings never appear in client chunks.

### Phase 17: Final QA

- [x] Clean-clone run via README (2026-11-22): `pnpm install --frozen-lockfile`, `.env.local` from `.env.example` plus the `ffmpeg-full` paths, `db:migrate`, `setup:vision`, `doctor` all green except the expected missing Anthropic key; lint, typecheck, 320/320 tests, heavy whisper test and 17/17 e2e pass. The README now documents `ffmpeg-full` (what was actually verified) instead of the homebrew-ffmpeg tap.
- [x] Real run through the production build with whisper.cpp `base.en`, libass and the Claude selector on speech versions of both fixtures (macOS `say` over the fixture video): transcript word-accurate, webcam found (16:9 at 66%, 21:9 at 90%, border heuristic only since the fixtures have no face), Claude picked and titled a clip, renders are 1080×1920 with audio and burned-in captions, per-clip download and zip export work. Found and fixed nested `<main>` landmarks on the way; axe now enforces landmark rules.
- [x] Docs match reality
- [x] 10-minute recording through the real pipeline (2026-11-22): upload to highlights in 30 s (whisper `base.en` + Claude), transcript page with 1,029 words loads in ~0.4 s, three clips rendered in 7 s, zip export 34 MB. The full transcript is sent to Claude (no truncation); with looped speech it returned 3 distinct moments instead of 12 duplicates.
- [x] Claude API failures fall back to the heuristic with a readable reason (bad key, rate limit, transcript too long, overloaded) instead of the raw SDK message.

### Phase 18: Shorts from any landscape recording

- [x] 4:3 and 16:10 classified; every landscape source goes through webcam detection and the layout step (ADR-0039)
- [x] `no-cam-fill` layout mode ("Fill, no webcam"): full-screen 9:16 gameplay crop with the focus slider; blur-fill now fits tall sources
- [x] "Approve all" on the clips page
- [x] Border heuristic only prefers a larger box when it encloses the best one (a static outline elsewhere used to win)
- [x] Tests: 4:3 fixture (probe, detection in Node, fill render 1080×1920), fill golden graph, decoy-outline unit test, Shorts e2e (4:3 → Fill → Approve all → render → download)
- Known issue: on the synthetic 4:3 fixture, browser detection scores the webcam border just under the 0.6 threshold (Node, same frames: 0.66), so it proposes "no webcam". Pixel data matches ffmpeg's closely; the margin is simply thin for this fixture. Real webcams usually get confirmed by face detection; worth re-checking on a real 4:3 recording.

### Phase 19: Import from a link

- [x] `downloading` status and `download` job before probe; `projects.source_url` (migration `0001_source_url`); ADR-0040
- [x] `features/downloads`: link validation, yt-dlp adapter (info, ≤1080p download, progress, readable errors), fake downloader; `doctor` check
- [x] Dashboard "Or import from a link" field; project takes the video title
- [x] Sweep clears stale `tmp/downloads`
- [x] Tests: link validation and yt-dlp parsing units, integration (import → download → highlights, private video failure and retry, live stream refusal), e2e (import from link, readable failure)
- [x] Verified by hand against YouTube with yt-dlp 2026.10.26: 10-minute video downloaded and merged to H.264/AAC MP4 with progress to 100%; removed video and playlist links fail with readable reasons in ~2 s

### Phase 20: Quick wins

- [x] Live project page: the snapshot carries a `revision` (name, source and thumbnail assets, aspect) and the page refreshes when it changes, not only on status changes. Fixes the stale title after a link import and the empty stat cards
- [x] Thumbnail early: link imports save the site's thumbnail (ffmpeg reads the URL from yt-dlp's details, ~0.6 s) before the download starts; probe keeps an existing thumbnail. Uploads show a frame captured in the browser while uploading; the project's own thumbnail comes from probe a few seconds after the upload ends (sending the browser frame to the server wasn't worth an extra endpoint). Empty thumbnails show a placeholder
- [x] Cancel button uses an X instead of the square stop icon
- [x] Renamed Auto-Clipper → Nimbus (title, sidebar, README, CLAUDE.md, architecture doc, temp dir prefixes)
- [x] Verified by hand with yt-dlp against YouTube: title set ~3 s after import, YouTube thumbnail saved and kept through probe

### Phase 21: Postgres + Docker for local development

- [x] `docker-compose.yml` with Postgres 17 (volume, healthcheck, port 5442); `pnpm dev` starts it and migrates first. Next and the worker stay on the host, because VideoToolbox and whisper's Metal acceleration don't work inside Docker on macOS
- [x] Drizzle pg schema and migrations; all repositories and their callers become async; transactions via `db.transaction`. `no-floating-promises` and `no-misused-promises` are on so a missing `await` fails lint
- [x] Job queue claims with `SELECT … FOR UPDATE SKIP LOCKED`, with a four-connection race test against real Postgres
- [x] Dropped: `LISTEN/NOTIFY` for SSE. Each event still has to read the snapshot, so it would only save one cheap query per open tab every 500 ms (ADR-0041)
- [x] Tests: PGlite (in-process Postgres) for unit and integration tests so they don't need Docker; e2e against a fresh `nimbus_e2e` database on the compose server
- [x] One-off script to copy existing SQLite projects into Postgres (`pnpm db:import-sqlite`; the GTA 6 stream came over with its 12 clips); `doctor` checks the database connection
- [x] ADR: why Postgres (concurrent workers, NOTIFY, standard tooling, path to hosting) and what it costs (Docker needed to run)

### Phase 22: Per-project settings and spoken language

- [x] Every setting is per project: spoken language, voice track, selector, clip length range, clip count, captions and style, render quality. Global settings are "defaults for new projects"; hardware encoding stays global (it's a property of the machine). A migration fills the new fields on existing projects
- [x] Upload and link import start straight away with the defaults; "Import options" on the home page sets language and selector up front (an `x-import-options` header for uploads, a second action argument for links)
- [x] Project Settings tab; changing a setting offers to re-run only what it affects (language or voice track → transcribe onward, selector or clip length → find highlights, captions or quality → re-render rendered clips). Re-runs keep approved and rendered clips
- [x] Spoken-language detection that ignores the game: 7 windows of 30 s across the recording, probability-weighted majority; yt-dlp's `language` field is used first for link imports; an explicit choice always wins. Checked on the 3 h GTA 6 stream: 2 of 5 windows said English (game dialogue), 3 said Portuguese, Portuguese won, ~0.7 s per window. whisper-cli's `-dl` ignores `-ot`, so each window is cut to its own file first
- [x] Default model is now multilingual (`ggml-large-v3-turbo-q5_0.bin`); English-only models can't detect or transcribe other languages, and `doctor` and Settings warn about them
- [x] Voice track picker: probe records every audio track; when there's more than one, the project settings offer a picker and transcription uses that track; analysis keeps using the full mix
- [x] Moved to Phase 23: down-weighting low-confidence segments is scoring, which Phase 23 rewrites

### Phase 23: Highlights that adapt to the language

- [x] Segments that don't match the spoken language (low-confidence game dialogue) are down-weighted: window score × (0.4 + 0.6 × mean word confidence); Claude sees them marked `(unclear)`
- [x] Hard-coded English keywords removed. Signals that work in any language, each against the surrounding 2 minutes: loudness spike, speech-rate jump, laughter and exclamations, repeated words, a pause before the peak
- [x] Reaction phrase lists as data (`features/highlights/phrases/{en,pt,es}.json`), picked by the transcript's language, plus per-project catchphrases (Settings → Highlights). Phrases count only above 1.5× the streamer's own rate, so verbal tics ("mano") don't dominate
- [x] Claude selector: told the spoken language, writes titles and hooks in it, and long transcripts are split into overlapping parts sent in parallel
- [~] Tuning: checked against the Portuguese transcript of the 3 h GTA 6 stream (top picks: "Corre, corre, corre…", "Meu Deus do céu… Não é possível", "Caralho, irmão, se você bater no meu carro de novo…"; the old scorer's 12-minute cluster around one sub-thanks segment is gone). The regression tests are synthetic (`heuristic.test.ts`); a real tuning set needs streams with known good moments, and the stream content isn't committed
- [x] Rejected clips leave the clip list, with Undo in the toast and a "Show rejected" toggle
- [x] "Find more highlights" adds candidates that don't overlap any existing clip, rejected ones included, without replacing anything

### Phase 24: Overview that changes with each step

- [x] The worker publishes step details (`jobs.detail`, validated by `stepDetailSchema`, pushed in the SSE snapshot for running jobs), not just a percentage
- [x] Downloading: size so far, speed and time left from yt-dlp; title and thumbnail were already there. Channel isn't shown (not stored)
- [~] Probing: the metadata cards fill in when probe saves the source (existing revision refresh). Preview frames: not done, probe takes under a second on local files
- [x] Transcribing: phase (extracting, detecting language, transcribing), language and how it was chosen, word count, words per minute, position, and the latest words as whisper prints them. Checked with real whisper on an 11-minute video
- [x] Analyzing: the loudness waveform and silences draw as ffmpeg reads the audio; the part not read yet is greyed out
- [x] Finding highlights: candidates with scores appear as Claude's parts come back (the built-in selector finishes at once)
- [x] Rendering: a grid of the clips being rendered, each with its own progress and a poster frame from the proxy
- [x] Elapsed time and an estimate for the running step

### Phase 25: Highlights that hook (ADR-0052)

- [x] Per-project niche (GTA, open world, horror, shooter, racing, general, auto from the title), in Settings → Highlights; changing it offers to re-run selection
- [x] Both Claude prompts list what hooks viewers in the niche; bugs and glitches rank first; clips start on the payoff
- [x] Visual review: the transcript pass over-fetches, Claude re-scores each candidate from 12 proxy frames and moves its start to the payoff; `ANTHROPIC_REVIEW_MODEL` overrides the model
- [ ] Check on a real GTA stream: compare picks with and without the review, and the token cost
- [ ] Tune frame count, pool size and the rubric once posted clips have retention numbers (unblocked by Phase 31 stats and Phase 32 insights)

### Phase 26: Clip effects and clips grid (ADR-0053, ADR-0054)

- [x] Effects per clip (focus, zoom, shake) at absolute source ms, `null` renders as before; pure `frameAt` shared by the canvas preview and the render
- [x] Planner places effects at selection (Claude, heuristic and pasted clips) from loudness, speech rate and review beats; `autoEffects` project setting (default on)
- [x] Visual review marks reaction and weird beats, stored on the clip so planning again doesn't call Claude
- [x] Render burns effects through `sendcmd`-driven scale and crop; clips without effects keep the plain graph and its goldens
- [x] Editor effects lane: add at playhead, drag, resize, delete, zoom scale and focus point, shake intensity; Tab from a selected block reaches its controls; "Reset to auto" plans locally (`planClipEffectsAction`, not saved until Save)
- [x] Clips page: grid of 9:16 tiles (rendered tiles play on hover), a dialog player per clip with Approve/Reject, Previous/Next and ←/→, Edit and Download; the source timeline opens a clip
- [x] e2e: grid → dialog → Approve, reject/show rejected, add a zoom in the editor and keep it after reload
- [x] Final review fixes: confirming the layout re-plans un-edited tracks (selection only had the probe placeholder); weird-beat focus mapped through the zoomed gameplay crop; a trim re-plans with the layout being saved and never creates a track over null
- [x] Hand check on the 16:9 e2e fixture, by a Playwright script rather than by eye in a browser: tiles render and a rendered tile plays on hover; the dialog plays the clip and its canvas is non-blank and changing (looping at the clip's end wasn't watched); a zoom added on the lane shows in the editor preview; the rendered MP4 (1080×1920, decodes cleanly) shows the same zoom framing as the preview at the same time
- [x] Full game effect: `focus` has a `target` (cam or game); full game shows the gameplay cover-cropped over the whole frame in the preview and the render, with its own lane row; stored tracks without a target read as cam
- [ ] Hand check by eye on a real project with `pnpm dev`
- [ ] Check auto effects on a real GTA stream and tune `PLANNER` constants

### Phase 27: Editable gameplay box (ADR-0055)

- [x] `CropRegion` supports several regions per editor, with its own controlled value and an aspect-locked resize
- [x] Geometry: slot aspect per mode, the effective gameplay box, fitting a rect to an aspect, refitting on a mode switch
- [x] Gameplay box draggable and resizable in the clip editor (clip layout override) and the layout step; "Gameplay focus" slider removed
- [x] e2e: drag the gameplay box in the clip editor, save, and keep it after reload
- [x] Review fixes: a mode switch leaves untouched layouts' crops alone; changing a clip's layout re-plans its auto effects; read-only crop regions are inert
- [ ] Hand check the gameplay box by eye on a real stream

### Phase 28: YouTube cookies from Dia (ADR-0056)

- [x] `YTDLP_COOKIES_FROM_BROWSER=dia[:profile]`: Nimbus decrypts Dia's YouTube/Google cookies (Keychain key, Chromium v10 format) into a temporary cookies.txt for each yt-dlp call and deletes it afterwards; other browsers still go to yt-dlp; doctor checks the profile's cookie DB
- [x] Unit tests: spec parsing, key derivation and decryption (schema 23 and 24), Chromium timestamps, Netscape output
- [x] Verified by hand: a real YouTube import that had failed the bot check downloads with `dia`

### Phase 29: Redesign and accounts (ADR-0057)

Spec: Claude Design handoff (`~/Downloads/nimbus-redesign-handoff/design/`). Auth: Better Auth. Sidebar links without a designed screen (Clip library, Exports, Caption styles) are left out; Channels goes to `/settings/channels`.

- [x] 1. Heycamps tokens, Geist, one dark theme; Button, Badge, Tabs, Input, Select, Switch, Dialog, Sheet, DropdownMenu, Popover, Tooltip, Kbd and Command restyled; StatusPill, SignalDot, DotMeter
- [x] 2. App shell: Sidebar (nav, recent, collapse) and ProjectHeader (breadcrumb, ⌘K, tabs, project settings sheet); command palette (ADR-0058). Workspace switcher, usage card, account menu and Channels land with step 3
- [x] 3. Better Auth (Google, Twitch, email/password, 2FA, sessions), `/login` and `/signup`, protected routes, user and workspace models, projects scoped to the workspace, Playwright login fixture (ADR-0059). Sidebar gets the workspace, render-minute meter and account menu; settings gain Profile, Plan & usage, Connected channels, Sign-in & security and Workspace pages
- [x] 4. Projects home (one import card with overrides, needs-you banner, filtered grid), then Overview (one-line meta, paused-pipeline action card, stepper). The proxy no longer sees uploads (it truncated bodies past 10 MB, ADR-0059)
- [x] 5. Layout & captions at `/projects/[id]/layout` with the live 9:16 preview: source frame card with Detect again and jump-to points across the recording, mode cards, caption style cards with a sample, sticky preview with the confirm action
- [x] 6. Clips review: export bar (approve all, render approved, horizontal edit in the ⋯ menu), To review / Approved / Rejected filters with counts, best-first or in-order sort, 9:16 tiles with inline approve and reject, A / X on a focused tile and ←/→ between tiles. Clip editor: toolbar with previous/next clip and approve/reject, trim card, output panel with Render this clip, Details / Layout / Captions inspector tabs, autosave (ADR-0060)
- [x] 7. Transcript: player card with playback speed and clip ranges on the waveform, the spoken line over the video, search, follow playback, lines headed by the clip they start, click and shift-click to select lines, then Make a clip (`createClipAction`, a new candidate titled from its words) opens it in the editor
- [x] 8. Settings: Project defaults (language and niche side by side, selector cards, lengths, catchphrases, auto effects) and Captions & rendering (captions, style, quality, hardware encoding) as two sections, with Captions & rendering in the sub-nav. Project settings stay in the ProjectHeader sheet (step 2). The Claude selector now points to the workspace key in Sign-in & security
- [x] Sidebar: no New project button (N still opens the import card), the plan name in the usage card, Channels goes to a coming-soon page
- [x] Profile photo and workspace logo (ADR-0062)
- [x] Connected channels with their logos and no per-row blurb; sessions as a list with Sign out on each. Session tokens no longer reach the browser: sessions are revoked by id on the server
- [x] Settings under the workspace: General (name, logo, Claude key), Plan & usage, Project defaults, Captions (font, position, preview), Rendering (ADR-0063)
- [x] Drag captions to a custom height in every preview, keyboard accessible (ADR-0064)
- [x] Sidebar: no usage card. The plan belongs to the workspace; it shows under the workspace name and in Workspace › Plan & usage
- [x] Clip editor kept edits made while a save was in flight: the page keyed the editor by `updatedAt`, so each refresh after an autosave remounted it from the server copy. Keyed by clip id now; the save returns the stored effects and the editor adopts them (trims re-plan auto effects)
- [x] Caption Position sits on its own row so its five options never run under the Size slider
- [x] Admin plan: accounts on `@nimbus.dev` get a workspace on the Admin plan with no limits (ADR-0061); migration 0010 moves existing ones over
- [x] Admin plan narrowed to `gabe@nimbus.dev` (ADR-0084); migration 0024 moves every other Admin workspace to Free

### Phase 30: YouTube publishing (ADR-0065)

Spec: `docs/superpowers/specs/2026-11-24-youtube-publishing-and-insights-design.md`. Plan: `docs/superpowers/plans/2026-11-24-youtube-publishing.md`.

- [x] 1. Google's rules checked, ADR-0065 and docs
- [x] 2. Schema, migration and repository
- [x] 3. Pure metadata and quota-day logic
- [x] 4. Google access tokens
- [x] 5. YouTube client adapter
- [x] 6. Channel connection and the Channels pages
- [x] 7. Description drafted at selection
- [x] 8. The `publish_clip` job
- [x] 9. Server actions and queries
- [x] 10. Publishing defaults and plan usage
- [x] 11. Publish dialog and status on clips
- [x] 12. End to end and phase close

### Phase 31: Published clip stats (ADR-0066)

Spec: `docs/superpowers/specs/2026-11-24-youtube-publishing-and-insights-design.md`. Plan: `docs/superpowers/plans/2026-11-24-youtube-stats-and-insights.md`.

- [x] 1. Pure stats logic (sync ages, early flag, retention markers, relative performance)
- [x] 2. Schema, migration 0013 (`publication_stats`, uploaded clip range) and repository
- [x] 3. YouTube client: video statistics and analytics
- [x] 4. The `sync_stats` job, scheduler and `withGoogleToken`
- [x] 5. Stats in the clip dialog and the refresh action
- [x] 6. Published clips table on `/channels`
- [x] 7. End to end and phase close; the clip dialog re-polls every 5 s while a refresh runs

Not verified: stats from a real channel (the fake returns fixed numbers), retention for Shorts, and how long YouTube's developer policies allow analytics to be stored (an audit item under B4).

### Phase 32: Insights and the channel playbook (ADR-0066)

Spec: `docs/superpowers/specs/2026-11-24-youtube-publishing-and-insights-design.md`. Plan: `docs/superpowers/plans/2026-11-24-youtube-stats-and-insights.md`.

- [x] 8. Playbook schema, migration 0014 and pure rule logic
- [x] 9. Playbook in the selection and review prompts; clips record `playbookRuleIds`
- [x] 10. The `analyze_performance` job and its prompt
- [x] 11. Service, actions and queries: approve, reject, edit, retire, restore
- [x] 12. Insights tab: suggestion cards and the playbook
- [x] 13. End to end and phase close

Not verified: insights from a real channel (e2e seeds a suggestion; the analysis is tested against a mocked Claude).

### Phase 33: Analytics (ADR-0067)

Spec: `docs/superpowers/specs/2026-11-24-analytics-and-music-design.md`. Plan: `docs/superpowers/plans/2026-11-24-analytics.md`.

- [x] 1. Pure analytics logic: periods, summaries, same-age ratio
- [x] 2. Clip-less publications (`origin`), nullable `clip_id`, cascading `channel_id`
- [x] 3. Repositories and services for imported Shorts
- [x] 4. YouTube client: uploads, details, content type probe, daily reads; fake uploads
- [x] 5. The `sync_uploads` job
- [x] 6. The `sync_channel` job and daily curves in `sync_stats`
- [x] 7. Scheduling: due imports, 28-day re-sync, daily backfill
- [x] 8. Analytics queries: overview, Shorts, Insights evidence
- [x] 9. `/analytics` overview with the views chart
- [x] 10. Shorts table, growth chart, import button, Insights tab; `/channels` keeps the connection
- [x] 11. End to end and phase close
- [x] 12. Final review fixes: content type fallback only on a dimension rejection and replaced day ranges, young Shorts' curves refreshed by the channel sync, Top Shorts from YouTube's top videos (`channel_top_videos`, migration 0017), `sync_stats_batch` for imported Shorts, a daily 30-day retention sweep, full manual rescans, shutdown hand-off, probe fallback, 6 h backoff for failed channel jobs, overview polling, channel-switch job cancel, and the publish/import lock

Not verified: import and daily analytics from a real channel (the fake returns fixed uploads and daily numbers), the top-videos report and a 50-id `videos.list` batch against the real APIs.

### Phase 34: Music and on-screen text (ADR-0068)

Spec: `docs/superpowers/specs/2026-11-24-analytics-and-music-design.md`. Plan: `docs/superpowers/plans/2026-11-24-music-and-text.md`.

- [x] 1. Pure music logic: speech intervals, ducking envelope, audio plans, track media helpers
- [x] 2. The audio filtergraph: music input, envelope, fades, `amix` and `alimiter`
- [x] 3. The text overlay as its own ASS event
- [x] 4. Music library: `music_tracks` (migration 0018), streamed upload with probe and waveform peaks, file route, rename and delete
- [x] 5. Saving a clip's `audioMix` and `textOverlay`
- [x] 6. `render_clip` renders the music and the overlay
- [x] 7. Settings › Music
- [x] 8. The "Audio & text" tab, the Web Audio preview and the overlay preview
- [x] 9. Content ID warning in the publish dialog
- [x] 10. End to end and phase close
- [x] 11. Final review fixes: the selected effect survives a save that reorders effects, preview hardening (resume, buffering, disconnect), empty overlay text, the Ctrl+K e2e race, fixtures version bump reverted

Not verified: how YouTube's Content ID treats the mixed audio, and the music preview by ear in a real browser (Chrome, Safari, Firefox). The tests fake `AudioContext`, and e2e Chromium plays no sound.

### Phase 35: Trending music (ADR-0069)

- [x] 1. `trendingMusic` on the YouTube client (`videos.list`, `chart=mostPopular`, Music category) and a cached, quota-booked service
- [x] 2. "Trending on YouTube" list in the "Audio & text" tab, streamed in after the editor

Not verified: the real chart through the Data API (tested against MSW and the fake), and the YouTube app's Add sound flow for a downloaded clip.

### Phase 36: Ready for Vercel, still self-hostable (ADR-0070)

Plan: `docs/superpowers/plans/2026-11-25-vercel-ready.md`.

- [x] 1. Storage contract without file paths: `localCopy`, `putFile`, `readUrl`, `uploadTarget`; contract suite on `LocalStorage`
- [x] 2. Per-job scratch directories; pipeline steps, downloads and the export zip stop using `resolve`
- [x] 3. `S3Storage`, `STORAGE_DRIVER`, MinIO in compose, contract suite on MinIO (`pnpm test:s3`)
- [x] 4. Direct uploads: signed upload targets, the local PUT route, completion actions for videos and music
- [x] 5. `probe_music` job: tracks are `processing` until the worker has probed them
- [x] 6. Media served through signed URLs when the driver has them
- [x] 7. Worker heartbeat and capabilities in Postgres; settings reads them
- [x] 8. Hosted config: `YTDLP_COOKIES_TEXT`, pool size, auth origins, doctor checks
- [x] 9. Containers: `Dockerfile.worker`, `Dockerfile.web`, compose `selfhost` profile, worker health endpoint, `vercel.json` daemon
- [x] 10. `pnpm storage:push`, docs and phase close

Not verified: Daemon CPU time for a whisper large-v3-turbo transcription and a 1080p render; whether a function can stream an export zip over 4.5 MB; R2 presigned PUT with a signed `Content-Length`; CORS on a real R2 or S3 bucket (MinIO has no bucket CORS); how the liveness probe behaves while a daemon terminates; whether the daemon's `root: "./"` affects the web build's static assets; a multipart upload over 5 GiB against hosted storage (MinIO tested with 64 MiB and 5 MiB parts); a real browser upload on the S3 driver against hosted storage.

Follow-ups from the final review:

- [ ] If a job's lease was reclaimed while the worker was draining, shutdown can cancel the job another worker now runs (`worker-loop.ts`: the release miss falls through to `queue.cancel`). In the shutdown branch, never cancel; only report a cancel the row already has.
- [ ] Shutdown hands a job back only when its error is `CANCELLED`. Abort errors that come back as something else (Anthropic `APIUserAbortError`, fetch `AbortError`) still use an attempt, so DEPLOY.md overstates the guarantee.
- [ ] Music uploads whose extension doesn't match the sniffed format (an ID3-tagged `.aac`, an M4A named `.mp3`) are rejected now that uploads go straight to the final key. For music only, copy to the sniffed key instead.
- [ ] Two concurrent `completeUpload` calls with one token can delete the winner's source: the loser's insert fails and its cleanup removes the shared key.

### Phase 37: Caption control per clip (ADR-0071)

- [x] Captions on or off per clip; renders and previews follow the clip
- [x] Captions lane in the clip editor: drag or resize a caption, click to edit or delete it, shift all captions
- [x] Sidebar tidy: tabs on one row, presets three across, caption position on one row
- [x] Captions lane zooms (fit up to 400 px/s), scrolls, follows the playhead and has a click-to-seek ruler
- [x] Track picker is a searchable combobox with the library and trending songs; a trending pick is saved as the clip's sound to add in the YouTube app (ADR-0069 amended)
- [x] "Search YouTube for …" in the track picker when the library and chart don't match
- [ ] Hand check by eye on a real clip with `pnpm dev`

### Phase 38: Multi-track clip timeline (ADR-0072)

One timeline under the video replaces the Trim, Effects, Captions, Text and Music cards: a shared ruler, playhead and zoom; a header per track; tracks added from the toolbar.

- [x] Lanes in the data: effects carry `lane` (no overlap within a lane, the upper lane wins for the same kind); caption lanes beyond the transcript with their own captions and screen position, plus captions added to the transcript lane; on-screen texts as a list with start/end/lane; music as clips with start, end, in-point, volume, fades and lane; original audio volume and mute. Migration 0021 converts stored text and music.
- [x] Render: every caption lane at its own height, every text in its window, every music clip mixed at its offset with its own volume and fades
- [x] Pure lane helpers (fit in a lane, first free lane, pack, move, music re-timing, caption moves between lanes) shared by every track type
- [x] Timeline UI: video track with trim handles and trim-to-playhead, effect/caption/text/music tracks with blocks to drag, resize and move between lanes of the same type, original audio and music waveforms scaled by volume, one zoom for every track
- [x] Preview plays every music clip, shows every caption lane and text, and places each caption lane by dragging
- [x] Unit, integration and e2e coverage; checked by hand on the e2e recording (screenshots of the timeline, the inspector, caption overflow and Fit)

### Phase 39: A layout per clip (ADR-0073)

The project layout step and the "Layout & captions" page are gone. Every clip keeps its own layout, starting from the workspace default.

- [x] `clips.layout` replaces `layout_override`; the `layouts` and `layout_presets` tables and the `awaiting_layout` status are dropped. Migration 0022 copies each project's layout onto its clips (a clip override wins) and moves waiting projects to review.
- [x] Settings › Layout: default mode and webcam position for new clips. Selection, manual paste and new clips from the transcript start from it with no webcam box.
- [x] The clip editor finds the webcam inside the clip the first time it opens and autosaves it; "Find webcam" runs it again for the current trim
- [x] A webcam mode without a webcam box renders and previews as a gameplay fill; webcam effects wait for the box
- [x] Render, effects planning and clip review no longer wait on a confirmed layout
- [x] Unit, integration and e2e coverage

### Phase 40: Clip editor v2 (ADR-0074)

Spec: Claude Design handoff (`~/Downloads/nimbus-clip-editor-v2/design/`). A UI rewrite over the same data, autosave, render and publish calls.

- [x] Full-height `(editor)` route group next to the usual sidebar (expanded or collapsed as the person left it; the design's fixed 56 px rail was dropped on request); clip tiles and the source strip open the editor directly, and the player dialog is removed
- [x] Top bar: back, project · clip n of m · in → out, title with the save state, previous/next, Reject | Approve, render status, Render / Re-render with the export menu (last render, watch, download, publish, render quality)
- [x] Stage: source pane with the restyled webcam and gameplay boxes and Reset crop, 9:16 output pane with Shorts safe zones, transport (back/forward 1 s, play, loop, mute)
- [x] Inspector tabs Details, Captions (style, on/off, timing) and Layout; a drawer under 1180 px. The caption list and the Effects tab were removed on request: both are edited on the timeline (ADR-0075)
- [x] Timeline dock: Add menu, split, set in/out, delete, zoom slider and Fit, thumbnails on the video track, the recording's waveform, snapping, the playhead's time, click empty space to seek
- [x] Timeline navigation (ADR-0075): opens at the clip's start, no scrollbar, wheel zooms around the pointer, a handle above the ruler pans; effects get their popover back and "Reset effects to auto" moves to Add › Effect
- [x] Hover an empty part of a text, captions or effects track for a one-second ghost; a press adds there (effects ask which kind). The toolbar hint is gone
- [x] The dock fills the space under the stage and resizes from its top edge
- [x] Keys: Space, ←/→ (Shift for 1 s), I, O, S, Delete, A, X, [ and ], ⌘Z and ⇧⌘Z, listed in the shortcuts dialog
- [x] `Segmented` in `components/ui`; `TimelineBlock` tones and snapping; `CropRegion` variants
- [x] Unit and e2e coverage for the new flow

Left out because nothing stores them (ADR-0074): hashtags, effect ease, "Use project layout", webcam height, publishing to another channel.

### Phase 41: One page frame (ADR-0077)

Spec: `docs/UX_PATTERNS.md` and the "Nimbus pages redesign" canvas. The clip editor is the reference; each page below moves to its frame.

- [x] `docs/UX_PATTERNS.md`, Invariants in `docs/BUSINESS_LOGIC.md`, page rule and non-negotiables in `CLAUDE.md`
- [x] `pnpm check:guidelines` with a unit test, in pre-commit and CI
- [x] Shared page header (context line, title, state, `Segmented` tabs, one primary action) in `components/app-shell/`, replacing the breadcrumb bar and `PageTitle`; the editor uses it too and search moved to the sidebar (ADR-0078)
- [ ] Clips review: select into a 340 px inspector, `StatusPill` on every tile, "Horizontal edit" as a button, timeline in a dock
- [ ] Transcript: "Make a clip" in the header, timeline dock with a legend that matches its colours
- [ ] Project overview: pipeline and project settings as inspector tabs, real thumbnails in Top picks
- [ ] Projects home: one-row import once projects exist, a "Failed" filter, "Done" instead of "Exported"
- [ ] Analytics and Insights: period in the header, sparkline and comparison on stat cards, Reject | Approve on suggestions, playbook in the inspector
- [ ] Channels: merge with Settings › Connected channels
- [ ] Settings: one header Save with "Unsaved changes", the 9:16 preview beside caption and layout forms
- [ ] Migrate the `track-picker` footer rule off `border-t` and drop its exception

### Phase 42: Retention rules in the Claude prompts (ADR-0080)

- [x] Selection and review prompts: promise kept by the opening, strongest true wording, rarity, one-sentence clarity, no dull stretch, abrupt end, variety, no sponsor reads, outcome-in-doubt starts
- [x] Insights prompt reads the retention curve and sees each clip's length

### Phase 43: Clips joined from parts (ADR-0081)

- [x] `clips.parts`, the clip timeline and its pure mapping (`features/clips/parts.ts`), validation in `updateClip`
- [x] Render: one input per part, concat, then the usual graph; captions on the clip's timeline
- [x] Selection and review: candidates with `parts`, frames from every part
- [x] Editor: a block per part on the video track, split, trim, reorder, add, delete; the player plays the parts back to back

### Phase 44: Landing page (ADR-0083)

- [x] `Landing` and `HeroEdit` in `components/marketing/`, route `/welcome`, signed-out `/` rewritten to it in `proxy.ts`
- [x] Plan limits from `PLANS`, languages from `components/settings/languages.ts`
- [x] Unit tests, `tests/e2e/landing.spec.ts` (front door, axe, phone width), `auth.spec.ts` updated
- [ ] Real gameplay footage or frames in the hero stage instead of the dotted placeholder
- [x] A checkout for Creator once billing exists (Phase 49: "Choose Creator" signs up into Plan & usage, which opens the AbacatePay checkout)
- [ ] A larger hero stage on phones

### Phase 45: Landing page prices and motion (ADR-0085)

- [x] `StreamToClips`: How it works as a 12 s loop of a stream becoming clips, over the four steps
- [x] Prices in reais: Free R$ 0, Creator R$ 67,69 a month (recommended), Studio custom with a contact link
- [x] The closing horizon moves
- [x] `tests/e2e/landing.spec.ts` run against the new sections (Phase 46: it failed axe on `StreamToClips`; the meta text is now readable, a rejected clip dims its picture only, and on a phone the nine clips sit in three rows instead of a strip that scrolls sideways)

### Phase 46: Landing page motion on scroll (ADR-0086)

- [x] `InView`: the loops start when their stage is scrolled to and rewind when it leaves
- [x] Chapters reveal as they are reached; the editor timeline, the chart and the suggested rule animate
- [x] Everything resets when it leaves the screen and plays again on the way back, the hero's entrance included
- [x] `Thread`: the amber playhead between chapters, driven by scroll
- [ ] The thread in Firefox and Safari (checked in Chrome only; without scroll timelines it is a static line)
- [ ] The motion and the three-row clips on a phone (e2e passes at 390 px with reduced motion; not looked at by eye)

### Phase 47: Streamers and clippers (ADR-0087)

- [x] "Who it is for" in `docs/BUSINESS_LOGIC.md`; invariant 10 renamed
- [x] Landing page copy speaks to both and leads with the link; a question for clippers

### Phase 48: English and Portuguese (ADR-0088)

- [x] Locale from the cookie, then the browser's language; `user.locale` restores it at sign-in (migration 0025)
- [x] Typed dictionaries per area, `useMessages` / `getMessages`, dates and numbers in the active locale
- [x] Every page, dialog, toast and label in pt-BR
- [x] Server errors translated at the request boundary and where stored errors are shown, with a coverage test
- [x] Language selector on the landing page header and in Settings › Profile
- [ ] A Portuguese speaker reading every screen: the translation was written and type-checked, not proofread in the app
- [ ] `hreflang` or a `/pt` landing page if Portuguese search traffic matters

### Phase 49: Plans as the landing page sells them (ADR-0089)

- [x] Render minutes, storage and Claude picks enforced where the work is asked for; selection over the limit falls back to the built-in selector
- [x] Limit errors in pt-BR; Plan & usage no longer says usage isn't limited
- [x] Creator checkout through AbacatePay, the webhook that moves the workspace, the customer portal, and the worker downgrading lapsed plans (ADR-0090, migration 0026)
- [ ] A real AbacatePay test-mode run: key, `pnpm billing:product`, webhook through a tunnel, payment with the test card (only the fake was exercised)

### Phase 50: Transcription on Groq with the workspace's key (ADR-0091)

- [x] whisper.cpp, its model and the `WHISPER_BIN`/`WHISPER_MODEL`/`WHISPER_THREADS` settings removed; the worker image no longer builds whisper or downloads a model
- [x] `GroqTranscriber`: `whisper-large-v3-turbo`, 10-minute FLAC chunks with 5 s overlap, word timestamps, punctuation from segments, error codes per status (contract and integration tests on MSW)
- [x] Groq key per workspace in Settings › Workspace, encrypted with a hint (migration 0027)
- [x] Without a key the step finishes as skipped: the overview links to Settings or offers "Transcribe now", and the transcript page says why it is empty
- [ ] A real Groq run on a long recording (`pnpm test:heavy` with `GROQ_API_KEY`; nothing has been sent to Groq yet)

### Phase 51: Claude on the server's key (ADR-0092)

- [x] Workspace Claude key, its settings row and actions removed; selection and Find patterns use `ANTHROPIC_API_KEY`; landing copy updated
- [ ] Drop `workspaces.anthropic_key` / `anthropic_key_hint` (kept for now so no saved key is deleted without a decision)

### Phase 52: A refused transcription is skipped and keeps what it got (ADR-0093)

- [x] Groq 401/403, 429 and last-attempt API errors finish the transcribe step as skipped with a reason; the overview shows it in amber with the reason and the right next action, and the transcript page explains it
- [x] The transcript is saved after every chunk; a skipped run keeps the words received, and never replaces a transcript that reaches further
- [x] Resume from the last saved chunk on a retry or re-run, unless the audio track or language setting changed (migration 0028)

### Phase 53: YouTube imports through the Nimbus extension (ADR-0096, ADR-0097)

- [x] `projects.imported_by` records who imported a link; relay tasks route to that user only
- [x] Local proxy hands yt-dlp's requests to `relay_tasks`; the importer's browser performs them and uploads the streams to the bucket in parts; the worker merges and goes on to probe
- [x] `YOUTUBE_VIA_EXTENSION` (`never | fallback | always`), a waiting state on the overview with timeouts, hosted bot-check copy that points at the extension
- [x] Extension in `extension/` for Chrome and Firefox (content-script pairing, host allowlist, no cookies), `pnpm extension:build`, icons
- [x] Import card prompts for the extension on YouTube links and links the store pages
- [ ] Production end to end on https://heycamps.dev with the unpacked extension, `YOUTUBE_VIA_EXTENSION=always` and the worker scaled up
- [ ] Extension reviewed and published on the Chrome Web Store and Firefox Add-ons (needs the owner's developer accounts; Chrome may reject it, see ADR-0096)

### Phase 54: Horizontal clips from many files (ADR-0098)

- [x] Parts carry an `assetId`, `clips.format`, asset kind `footage`, horizontal limits (300 parts, 20 min)
- [x] The output frame is a parameter (`FRAMES`) for captions, effects, layout and render
- [x] Render: one segment per part, concat with a `duration` line per part, then the clip graph
- [x] Save and load horizontal clips with workspace-scoped file checks
- [x] Player with two video elements and music routed to the active part
- [x] Editor: 16:9 stage, Shots lane, Shot inspector, `{` and `}`; layout, focus and Auto effects hidden
- [x] End to end: approve and render a three-file clip, ADR and docs
- [x] Before step 2 (AI project): adapt the single-recording consumers to horizontal clips: the exclusion in `features/pipeline/steps/select.ts`, the review list in `components/projects/clips-review.tsx`, `features/insights/service.ts` and the `publications.clipParts` type in `lib/db/schema.ts`
- [x] Before step 2: the Shots lane mounts one `<video preload="metadata">` per shot; load thumbnails only for visible blocks, or one frame per file, before 300-shot clips ship
- [x] Before step 2: an unrendered horizontal clip shows a blank card in the clips grid
- [ ] Safari: seeking before metadata loads on the second element
- [ ] The hidden idle element doesn't flash at a cut
- [ ] iOS: `play()` on the second element after a cut
- [ ] Shot thumbnails with `#t=` on real footage
- [ ] The brief music pause after a swap is acceptable

### Phase 55: AI video research and script (ADR-0099 to ADR-0103)

- [x] Horizontal clips kept out of the recording-only consumers: selection, the review list, insights and `publications.clipParts`
- [x] Shot thumbnails mount only in view; a horizontal clip's card shows its first shot
- [x] `projects.kind` (`stream` | `ai`), `projects.brief` and the `researching`, `awaiting_angle`, `scripting`, `awaiting_script` and `voicing` statuses, kept per kind in `assertTransition`
- [x] AI videos metered per month (Free 1, Creator 4, Studio 15, Admin unlimited), Free capped at 5 minutes, a failed run before the draft given back
- [x] YouTube search through yt-dlp `ytsearch` and subtitles; public stats from `videos.list`, `channels.list` and `playlistItems.list` booked against the daily quota
- [x] Outlier score against the channel's median recent upload, both age-corrected
- [x] Scenes, their edits and a length estimate per language (`SPEECH_RATES`)
- [x] `ai_research` and versioned `ai_scripts`, the AI video charged on Go and refunded once
- [x] `AiWriter` port: queries, angles and a streamed script from Claude, with a fake for tests and e2e
- [x] Create an AI video and run research, with two free re-runs
- [x] Pick an angle, write the script, save edits with a version, Go
- [x] AI video in the sidebar and the brief form at `/ai/new`
- [x] Research page with outliers and angles
- [x] Script page with scene edits, a live length and Go
- [x] End to end: sidebar, brief, research, an angle, a saved script edit, Go, the voicing stub fails and the AI video comes back on the plan page
- [x] Voicing is real since Phase 56 (was a stub that failed and refunded)
- [ ] Research detail `waitingForBrowser`: hosted research can't yet tell the person to open their browser with the extension
- [ ] Real `ytsearch` and subtitles through the extension relay
- [ ] Real Claude output: the prompts, and whether a 15-minute script fits the 64k-token stream
- [ ] `write_script`'s 30-minute stall timeout is a stopgap; the fix is liveness on stream events
- [x] `saveEdit` updates in place don't bump the version, so a fast Research → Script remount can overwrite the save sent on unmount (each save now gives the edit row the next version)
- [ ] Tune the outlier constants and the speech rates on real runs
- [x] Step 3: `recoverExpired` marks exhausted jobs failed without `onFinalFailure`, so a stalled voice job would never refund
- [x] Step 3: `retryProject` from `voicing` doesn't check the plan's length cap again

### Phase 56: AI video voice (ADR-0104 to ADR-0107)

- [x] An AI video held at sourcing until footage exists, with the failure refunded
- [x] A failed job whose worker died on its last attempt goes through `onFinalFailure`, so a stalled voice job refunds
- [x] A charged step retried checks the plan's length cap again
- [x] Stock voices and the narration timeline
- [x] Splitting ja and zh narration into words, and rounding the scene offset
- [x] ElevenLabs text to speech behind a port, with a fake
- [x] Pick the narration voice before Go
- [x] Voice the approved script into a narration with word timings
- [x] Pick the voice and hear the narration on the script page
- [x] End to end: pick a voice, Go, the narration plays in the dock, footage fails and the video is refunded
- [x] Step 4 replaces the footage stub; until then every Go ends failed and refunded at sourcing, so don't deploy this phase to the hosted app alone
- [x] Re-voicing one scene (and its 50% cap) lands with the editor's voice lane in step 5
- [ ] Voice previews before Go, and native voices per language once verified
- [ ] A first real ElevenLabs run: `pcm_24000`, the quota error body, the cost per video (B5)
- [x] Index the foreign keys `ai_voiceovers.asset_id` and `script_id`
- [x] An odd-length or malformed ElevenLabs response should fail as a provider error
- [ ] The dock should match rows by scene id
- [x] Cancel after Go should land somewhere resumable, back at the script, or refund (step 4, ADR-0108 supersedes ADR-0107)
- [ ] Cap ElevenLabs requests across jobs before a real run: two voice jobs make 6 at once; check the plan's concurrency limit (B5)
- [x] Voiceover files under `projects/<id>/` aren't swept; move them under `renders/` or teach the sweep about them
- [x] Step 4 matches the voiced transcript to `ai_voiceovers.scriptId`
- [x] Step 5's captions read the transcript only with `voiceoverFor`
- [x] `characters` counts UTF-16 units; settle code points or units before step 5's 50% re-voice cap
- [ ] `setVoice` should read the brief from the locked row
- [ ] The doctor reports a 429 from ElevenLabs as a missing voice

### Phase 57: AI video footage, part 1 (ADR-0108 to ADR-0112)

- [x] Cancel after Go returns to the script and keeps the video, and every Go is capped per video
- [x] AI media lives under `media/` and is swept when unreferenced
- [x] A sourced AI video holds at composing, and its shots are stored
- [x] The narration is cut into shot slots and matched to candidates
- [x] Footage, stills and title cards are staged with their probe
- [x] Stock footage from Pexels behind a port, with a fake
- [x] Generated stills behind an image generator port, with a fake
- [x] Claude vision judges contact sheets against scenes
- [x] Tier 1: shots found in the workspace's own recordings
- [x] The source job: each shot slot takes the first tier with a good match, stills then title cards fill the rest, and the video holds at composing (ADR-0110)
- [x] Footage on the script page: a Footage lane in the dock, the selected scene's shots with their source, tier and licence in the inspector, and a swap for an alternative that re-checks the 15% share
- [x] End to end: Go to sourced footage, a swap that survives a reload, and the video ends failed at composing
- [x] YouTube tiers 2 and 3 (part 2, Phase 58)
- [x] Composition replaces the compose stub (step 5); until then every Go ends failed and refunded at composing
- [x] Swap and trim in the editor's shots lane, and the shot keys (step 5)
- [ ] Tier 3's workspace allowlist and its settings (step 6)
- [ ] A first real run: Pixabay, stock photos, Claude vision cost per video (B6)
- [x] Pixabay as the default stock library, Pexels kept as an option, searches cached 24 h (ADR-0115)
- [x] Store the plan's sourceKey on footage origins (needed before YouTube tiers rely on the swap share check)
- [ ] A swap can repeat seconds already used by another shot from the same source
- [x] Fetch progress names the source being fetched
- [x] The stills phase label shows when only title cards are made
- [x] The first moments before scene 1 have no shot (compose, step 5)
- [x] ja/ko/zh captions and on-screen text burn in Noto Sans CJK, fetched by `pnpm fonts:cjk` and pinned (ADR-0120)
- [x] ja/ko/zh title cards need the CJK font too; Hangul advances 0.92 em in Noto Sans KR, not 1 em (measured as 1 em, the set's widest)
- [x] Clamp stock picks to the staged file's probed length, since Pexels rounds durations to whole seconds; an empty file or a pick under half its slot is dropped
- [x] Pin stock file links to the provider's hosts (https, no userinfo, no port)
- [ ] Hide or refuse "research again" once an AI video has used its 3 Gos, so nobody pays research and a script for a Go that will be refused
- [ ] A failed swap should roll back only its own shot, not a later swap that saved
- [ ] An optimistic swap is lost on a very fast reload, and the e2e's wait for the swap is broad
- [ ] `lockRunning` ignores the lease owner, so a duplicate run of one job wastes work before the guard rolls it back
- [ ] The voice skip path doesn't check the job is still running (a late finish after a cancel is a no-op today)
- [ ] Test the `ai_shots` unique index and cascade, and refuse a `ShotPick` whose end isn't after its start
- [ ] `shotSlots` should break ties between scenes with the same start
- [x] A bad image or a local ffmpeg fault should drop that one still, not the whole stills tier (with the Pixabay and Commons stills)
- [ ] Source job tests: a pruned round-1 pick, a deterministic `lockRunning` refusal, a non-`AppError` from `matches`

### Phase 58: AI video footage, part 2 (ADR-0113)

- [x] The downloader lists YouTube searches and channel pages, reads a video's licence, channel and storyboard, fetches `ytimg.com` images and cuts sections, relayed on the hosted app
- [x] Tiers 2 and 3: one pool of yt-dlp searches per source run, rights checked on each video, judged on its storyboard, and only the chosen seconds fetched
- [x] The source job runs the YouTube tiers between own media and stock, gives the relay at most 20 s while matching and 20 s while fetching, then skips YouTube for the run, and marks shots `youtubePending` (never a tier 1 shot) with a "YouTube footage pending" pill in the inspector
- [x] Fetch YouTube matches from the editor (step 5)
- [ ] Real storyboards, CC search and section downloads through the relay
- [ ] Check the official channel handles
- [ ] `downloads/` shouldn't import `footage/config`; pass the byte caps and format as options
- [ ] A failed YouTube download still uses one of the 15 download slots
- [ ] Clamp the listing limit at the downloader port, and narrow the topic seed words

### Phase 59: AI video open footage sources (ADR-0115, ADR-0116)

- [x] Stock downloads pinned to the provider's hosts, with byte caps, and stock picks clamped to the staged file
- [x] Pixabay as the default stock library (ADR-0115)
- [x] Photos staged as Ken Burns clips and judged on photo sheets
- [x] Tier 5 rebuilt: judged stock photos first, one bad image drops only that candidate, OpenAI Images removed (ADR-0116)
- [x] Wikimedia Commons images (B7)
- [x] Cards Claude designs (ADR-0117)
- [x] Credits and cards on the script page: Commons author and licence links, designed and title cards flagged pink, docs and the end-to-end run
- [ ] A first real run: Pixabay, Commons, cards, still judging cost (B6, B7)
- [ ] Whether CC BY-SA images can come back: does ShareAlike reach a published video that uses one, and how the description carries the notice (ADR-0116; credits, step 6)
- [x] Card fonts for ja/ko/zh (shared with captions, step 5)
- [ ] Stop the Commons source after its first `away` from `fileUrl`, so sustained maxlag doesn't cost 5 s a candidate
- [ ] Report an abort during a Pixabay or Commons body read as a cancel, not EXTERNAL (it logs one misleading warning)
- [ ] Tell a Pixabay 400 apart from a refused key in the log
- [ ] Credit a CC BY Commons image with no Artist (its channel is null), with the step 6 credits
- [ ] Send `maxlag` in the doctor's Commons probe
- [ ] Dock thumbnails for designed cards
- [x] Fit plain title card text by the font's advance widths, as designed cards do (long all-caps narration can clip)

### Phase 60: AI video composition (ADR-0118 to ADR-0123)

- [x] A composed AI video waits for review in the clip editor: `ready_for_review`, `rendering` and `done` for the `ai` kind, `/ai/{id}` opens the draft and the editor's back goes to the script (ADR-0118)
- [x] The narration is the clip's audio: `narrationFor` is the only way to the voice file and its words, and `planAudio` mixes it at full level in the preview and the render
- [x] Shots fit the narration's timeline (`shotTargets`, `fitTimeline`): the first shot covers the lead-in, short picks run on, carry over or repeat, at most 300 parts
- [x] Zooms on narration beats and a music bed under the narration, planned at compose
- [x] Compose the draft: cards held as still mp4s, a `candidate` horizontal clip with captions at the bottom, and a failed compose goes back to the script (ADR-0119)
- [x] ja, ko and zh captions in Noto Sans CJK, fetched and pinned (ADR-0120)
- [x] Cards and title cards in every brief language, fitted by the fonts' advance widths
- [x] Swap and trim an AI draft's shots in the editor, with `W` and the shot keys, the 15% share checked for the sources a save brings time to
- [x] Search again and Fetch YouTube matches (`refind_footage`), 30 searches a video, one draft job at a time with Cancel update (ADR-0121), and clip saves that name their version (`clips.version`, ADR-0122)
- [x] Re-voice one scene in place, capped at half the characters voiced, counted in code points (`revoice`, ADR-0123)
- [x] End to end: brief, angle, script, Go lands in the editor, a swap that survives a reload, Search again, a re-voice that moves the next scene, Approve; the script page of a draft opens it as its primary and says footage changes in the editor
- [ ] Probe and store a music track's channels, so a mono upload isn't 3 dB down in the render (older than this phase)
- [ ] Sweep held still mp4s and JPEGs left behind when the worker dies during a compose
- [ ] zh uses the Simplified Chinese subset; Traditional text needs the TC one
- [ ] The caption style settings preview and `/dev/components` don't know the language, so they show the Latin font for ja, ko and zh
- [ ] The card width model measures Hangul at 1 em; it advances 0.92 em, so per-range advances would fit Korean cards tighter
- [ ] `tests/integration/ai-footage.test.ts` is very slow on its own
- [ ] A shot swapped onto a still keeps the zoom beats planned for the footage it replaced
- [ ] The editor's Voice lane has no legend
- [ ] The effects writers don't bump `clips.version`, so an open editor can save over an effects change
- [ ] A trim and a swap in one autosave leave the trimmed shot unmarked as edited
- [ ] A re-voice decodes the whole voiceover into memory (about 58 MB for 20 minutes); splice it as a stream before long videos
- [ ] Sweep voiceover files left behind when the worker dies during a re-voice
- [ ] Hide Retry when the failed step's error isn't retryable (store the flag on the project); today a compose with no footage charges, fails and refunds again
- [ ] `outputFileTracingExcludes` for `NotoSans*` outside `/api/fonts` (check the function sizes on the next deploy first)
- [ ] Serve the CJK fonts `public` with a long max-age, and `immutable` once the URL carries the pin's hash
- [ ] `pnpm fonts:cjk` and the doctor check each font by size and hash, not only that the file exists
- [ ] Map `yue` and zh-Hant to a Traditional Chinese font instead of falling back to SC
- [ ] `MAX_COPIES` duplicates `audioMixSchema`'s max of 8
- [ ] `narrationBeats` assumes the scenes are sorted
- [ ] `zoomAround`'s 1.4 default in the stream planner (older than this phase)
- [ ] `getAiProject` loads full clip rows
- [ ] `markFailed` and `resumeFailed` bypass `assertTransition` (older than this phase)

Not verified: libass picking Noto Sans CJK by family on the Linux worker (checked with ffmpeg-full on macOS only); how ElevenLabs counts characters (we count code points; it only changes how fair the re-voice cap feels); real YouTube, Commons and card designer runs behind compose, Search again and Fetch YouTube matches, including storyboards, CC search and `--download-sections` through the relay.

### Phase 50: Link previews (ADR-0091)

- [x] One 1200×630 preview image from `next/og`, Open Graph and Twitter tags in the request's language, crawlers let through the proxy
- [ ] Checked in the real apps: WhatsApp, Discord, X, LinkedIn (needs the production URL; LinkedIn's Post Inspector and X's card validator refresh their caches)

### Not verified

- AI video footage: the Pexels, Pixabay and Wikimedia Commons adapters, tested against MSW only; the Pixabay adapter's request shapes were checked by hand on a real key (B6) but not in a real run, and the Commons ones on live calls (B7); how long Pixabay's `pixabay.com/get/` photo links stay valid; whether Claude's frame ranges fit the scenes on real footage. The official channels' handles and topics in `features/footage/official-channels.ts` are unchecked: open each channel page before the first real run. Storyboard frame times come from yt-dlp's storyboard `fps` and assume the sheets fill row by row at that rate, which is checked against a captured fixture only, not a real sheet; the CC search filter `sp=EgIwAQ%253D%253D`, the channel search pages listed by `--flat-playlist`, and `--download-sections` through the relay are untested against real YouTube.
- AI video cards: the card designer, tested against MSW only; whether Claude keeps to facts the narration states on real scripts, and how long Portuguese and Spanish labels wrap on the card.
- AI video voice: the ElevenLabs adapter, tested against MSW only; how the premade voices sound in Portuguese and the other non-English languages.
- AI video composition: libass matching Noto Sans CJK on the Linux worker; how ElevenLabs counts characters against the re-voice cap; a draft composed from real YouTube, Commons and card designer runs.
- The relay against real YouTube from Vercel: tested with a fake extension client against the real routes and with unit tests only, no import has gone through a real browser extension yet.
- AI video research and script: `ytsearch` and subtitles through the extension relay; the outlier constants and the speech rates on real runs; whether Claude's angles and scripts are good, which was only tested against parsing and the fake.

- Joined clips on a real recording: rendering was checked with real ffmpeg on the 20 s fixture, and the editor through component tests, not by hand in a browser. How long the preview stalls at a cut on a multi-hour proxy is unknown.
- Whether Claude proposes good joined clips: the prompt change was tested against parsing and post-processing only, no real selection was run.
- The Phase 42 prompts on a real stream: no selection, review or analysis was run with them, so whether picks or titles improve is unmeasured.
- The v2 editor next to the rendered design: it was built from the handoff's markup and CSS and checked on Playwright screenshots at 1440 × 900 with the e2e colour-bar fixture, not side by side with the design open in a browser or on a real recording.
- Wheel zoom and the pan handle on a real mouse and trackpad: checked with Playwright's synthetic wheel and drag only, so the zoom speed per notch or swipe is a guess.
- Video thumbnails on the timeline with a long recording (each tile is a seek on a hidden video; only the 20 s fixture was tried).

- The clip timeline on a long real recording (checked on the 20 s e2e fixture only, so autosave didn't touch real clips).
- Opening a clip of a real recording: detection now runs per clip, so on a long recording it seeks inside a 15–60 s range instead of the whole video (only the 20 s fixture was tried).
- MediaPipe face detection on a real face (fixtures have none; the code path is unit tested and the model loads in e2e).
- Real multi-hour recordings end to end (a 3 h stream was transcribed and scored; rendering from it wasn't). Claude's chunking of long transcripts is tested against a mocked API only.
- Hardware encoders other than VideoToolbox.
- Linux and Windows.
- A real upload to YouTube (needs a Google project with the YouTube Data API enabled).
