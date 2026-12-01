# AI video: open footage sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make tiers 4 and 5 work without paid or closed providers: Pixabay becomes the default stock library (Pexels stays an option), OpenAI Images is removed, and every slot still empty after tiers 1–4 is filled, in order, by a judged Pixabay photo with a Ken Burns move, a judged Wikimedia Commons image under a reuse licence, a card Claude designs from the script, and only then a plain title card.

**Architecture:** Every provider file link goes through one pinned downloader (`downloadFile`: https, host allowlist, no redirect off the list, content-type and byte caps). Pixabay is a second `StockLibrary` next to Pexels; its search responses are cached for 24 h in Postgres, as Pixabay's terms ask. Tier 4 becomes videos only. Tier 5 stops being a `FootageSource`: a `fillStills` pass takes the scenes with empty slots through `StillSource`s in order (stock photos, then Commons), judges each source's candidates on one photo sheet per 8 scenes with `ShotJudge.choosePhotos` under its own budget, and stages the winner as a 1920×1080 Ken Burns mp4. Scenes still empty get a `CardDesigner` layout (Claude, structured JSON, zod-checked) rendered by ffmpeg `drawtext` with the caption fonts, the caption tokens and a Phosphor icon font; without a designer or on a bad layout they get today's title card.

**Tech Stack:** Next.js 16, TypeScript strict, zod, Drizzle and Postgres (PGlite in tests), `@anthropic-ai/sdk` through `features/highlights/anthropic.ts` (`createClient`, `requestJson`), `fetch` against the Pixabay and MediaWiki REST APIs (no SDKs), system ffmpeg/ffprobe (`drawtext`, `zoompan`, `tile`), Vitest, MSW, Playwright and axe.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` ("Sources" tiers 4 and 5, "Footage", "Invariants touched"), as amended by the user's decisions of 2026-12-01 (below). Follows `docs/superpowers/plans/2026-11-30-ai-video-footage.md` (step 4) and closes these Phase 57 follow-ups in `docs/PROGRESS.md`: "Pixabay as a second stock library", "Clamp stock picks to the staged file's probed length", "Pin Pexels file links to Pexels hosts", "A bad image or a local ffmpeg fault should drop that one still, not the whole stills tier", "The stills phase label shows when only title cards are made", and B6's OpenAI half.

## Decisions this plan carries (binding, from the user)

1. Pexels has paused new API key issuance. Pixabay is added behind the stock port (`STOCK_FOOTAGE=pixabay`, `PIXABAY_API_KEY`) and is the default in `.env.example`; Pexels stays selectable.
2. OpenAI Images is removed entirely: `features/footage/openai-images.ts`, `images.ts`, `fake-images.ts`, their tests and wiring, `IMAGE_GENERATOR` and `OPENAI_*` env, the doctor's `stills` row, and B6's OpenAI half. Git keeps the history.
3. Tier 5 is, in order: (a) stock photos from the configured library (Pixabay by default, same key) shown with a slow Ken Burns move as a video clip; (b) Wikimedia Commons images, no key, only CC BY, CC BY-SA, CC0 or public domain, with author, licence and source URL on the origin and in the inspector (credits in publish stay step 6); (c) cards Claude designs as a small structured layout rendered by ffmpeg with the design tokens and caption fonts, never free-form SVG; the fake returns a fixed layout. Claude vision (the existing `ShotJudge` and a budget) judges photo and Commons fit. Cards keep the pink "replace me" flag.
4. A missing key means adapter + fake + doctor row + Blocker, never a blocked run. No Pixabay key skips its tiers (4 and 5a).

## Global Constraints

- Tier order and rights: 1 own media, 2 CC BY YouTube, 3 official channels, 4 stock video (Pixabay or Pexels), 5 in this order: stock photo, Commons image, designed card, title card. Invariant 10 is rewritten to name these (ADR-0116). Tier 6 is still step 6.
- `FOOTAGE.matchThreshold = 0.6` applies to judged photos and Commons images too. A tier-5 photo or image fills every empty slot of one scene; a photo or file is used by at most one scene per run.
- New config, verbatim: `FOOTAGE.photoSearches = 30`, `FOOTAGE.commonsSearches = 30`, `FOOTAGE.stillVisionCalls = 10`, `FOOTAGE.stillTries = 3`, `FOOTAGE.stillCandidates = 6`, `FOOTAGE.photoMaxBytes = 15 * 1024 ** 2`, `FOOTAGE.cards = 40`, `FOOTAGE.cardCalls = 4`, `FOOTAGE.cardScenesPerCall = 20`, `FOOTAGE.kenBurns = { zoomTo: 1.08, fps: 30 }`, `FOOTAGE.providerCacheMs = 24 * 60 * 60_000`. `FOOTAGE.stills` (40) now caps staged photos plus Commons images. The existing 40 `visionCalls` are unchanged; still judging has its own 10.
- Hosts, exact match, https only, at most 3 redirects and each hop on the same list: Pixabay `pixabay.com`, `cdn.pixabay.com`; Pexels `videos.pexels.com`, `images.pexels.com`; Commons `upload.wikimedia.org`, `thumb.wikimedia.org` (both are served by `imageinfo` thumbnails, seen on 2026-12-01). API hosts: `pixabay.com` (`/api/`, `/api/videos/`), `commons.wikimedia.org` (`/w/api.php`).
- Byte caps: video `FOOTAGE.stockMaxBytes` (80 MB, unchanged), image `FOOTAGE.photoMaxBytes` (15 MB). Content type must start with `video/` or be `image/jpeg` or `image/png`.
- The Pixabay key travels as the `key` query parameter. It never appears in a log line, an `AppError` message or `details`, or a cache key.
- Wikimedia requests send `User-Agent: NimbusFootageBot/1.0 (+${COMMONS_CONTACT}) bot` when `COMMONS_CONTACT` is set and `NimbusFootageBot/1.0 bot` otherwise. Never a person's name or email from the codebase or the user's environment; the operator sets `COMMONS_CONTACT` (a URL) for the hosted app. Commons requests are sequential and carry `maxlag=5`.
- Commons licence filter on `extmetadata.License.value`, lowercased: `cc0`, `pd` or `pd-*`, `cc-by-<n>…`, `cc-by-sa-<n>…`; anything else (including `cc-by-nc*`, `cc-by-nd*`, empty) is refused, as is any file with a non-empty `Restrictions` or `NonFree` = `true`. `Artist` is HTML: store text only, tags stripped, at most 200 chars.
- Card text is model output: zod-validated per layout with length caps, control and format characters (`\p{Cc}`, `\p{Cf}`) removed, passed to ffmpeg through `textfile=` with `expansion=none`, never inline in the filter string. Card prompts carry script text as data in tags, like `judgePrompt`.
- Metering: still judging and card design are part of Go's AI video, like storyboard vision: no `claude_run`, no usage event. Sourcing still runs once (`SINGLE_ATTEMPT_JOB_TYPES`).
- Provider faults never fail the run: a search failure skips the rest of that source; a failed download, a refused file or a local ffmpeg failure drops that one candidate (`stillTries` per scene and source). Only `CANCELLED` and non-`AppError` errors propagate.
- Every new or removed provider: adapter + fake + `pnpm run doctor` row + Blocker; fakes in `tests/utils/test-env.ts` and `playwright.config.ts`. Request shapes taken from docs are marked **verify before the first real run** in the Blocker.
- `features/*` never imports `app/` or `components/`; DB, filesystem and secrets modules start with `import "server-only"`; pure functions (args builders, filters, layout schema, licence filter, clamp) stay free of it and are unit tested. Text a person reads ships in en-US and pt-BR in the same commit; every new `AppError` message gets its pt-BR in `lib/i18n/errors-pt-br.ts`. Prompts to Claude stay English.
- A task is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` pass; Task 7 also `pnpm test:e2e`. One Conventional Commit per task, no AI attribution lines.

## Review Focus

1. **The Pixabay key in a URL.** A failed search, a 429, a timeout or a doctor warning logs status and provider only; the cache key is built from the URL with `key` removed. Task 2 (`pixabay.test.ts` "never puts the key in an error or log", `provider-cache.test.ts` "keys without the API key").
2. **A provider link that redirects elsewhere, lies about its type or is huge** (`cdn.pixabay.com` → `evil.example`, `text/html` with a 200, no `content-length` and 100 MB streamed). The candidate is dropped, its partial file removed, the scene tries the next one; the run finishes. Task 1.
3. **A Commons file with a licence we can't use or a hostile `Artist`** (`cc-by-nc-sa-4.0`, `Restrictions: "personality"`, an `Artist` holding `<script>` or a link with `javascript:`). Never offered; the author is stored as plain text and its URL only when it is `https:`. Task 5.
4. **A card whose model text breaks the renderer** (`100%`, `a:b\c`, `'`, a bidi override, 300 chars, an empty string after cleaning). Rendered literally or the scene falls to a title card; ffmpeg never fails the run. Task 6.
5. **A stock video shorter than its API said, and a two-slot scene on a Ken Burns clip.** A 20 s Pixabay entry whose file probes 19.5 s gives a pick that ends at 19 500; a scene with slots of 4 000 and 3 500 ms gets one 7 500 ms clip with picks 0–4 000 and 4 000–7 500. Tasks 1 and 4.

---

## File map

| File                                                                                                                                         | Responsibility                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `features/footage/download.ts` (+ test)                                                                                                      | `downloadFile`: pinned https download with caps (create)                            |
| `features/footage/plan.ts` (+ test), `sourcing.ts`                                                                                           | `clampPick` and its use in `toPick` (modify)                                        |
| `features/footage/pexels.ts` (+ test)                                                                                                        | Download through `downloadFile`, file links filtered by host, `previewUrl` (modify) |
| `features/footage/pixabay.ts`, `pixabay.test.ts`                                                                                             | Pixabay `StockLibrary` (create)                                                     |
| `features/footage/provider-cache.ts` (+ test), `lib/db/schema.ts`, `lib/db/migrations/0039_*.sql`, `features/pipeline/steps/sweep.ts`        | 24 h search cache (create, modify)                                                  |
| `features/footage/stock.ts`, `fake-stock.ts`, `stock-source.ts` (+ test)                                                                     | Library choice, `licence`, tier 4 videos only (modify)                              |
| `features/footage/media-args.ts`, `media.ts`, `sheets.ts` (+ tests)                                                                          | `kenBurnsArgs`, `photoSheetArgs`, `cardArgs`; `stageKenBurns`, `stageCard` (modify) |
| `features/footage/judge.ts`, `anthropic-judge.ts`, `fake-judge.ts`, `prompt.ts` (+ tests)                                                    | `choosePhotos` (modify)                                                             |
| `features/footage/still-sources.ts`, `stills.ts`, `photos-source.ts` (+ tests)                                                               | `StillSource` port, `fillStills`, stock photos (create)                             |
| `features/footage/commons.ts`, `commons-licence.ts`, `fake-commons.ts`, `commons-source.ts` (+ tests)                                        | Commons client, licence filter, fake, source (create)                               |
| `features/footage/cards.ts`, `card-designer.ts`, `anthropic-cards.ts`, `fake-cards.ts` (+ tests), `assets/fonts/Phosphor-Bold.ttf` + licence | Card layout, designer port, adapters, icon font (create)                            |
| `features/footage/images.ts`, `openai-images.ts`, `fake-images.ts`, `images-source.ts` (+ tests)                                             | Removed                                                                             |
| `features/footage/schema.ts`, `features/pipeline/detail.ts`, `features/pipeline/steps/source.ts`                                             | Licences, origin fields, phases, wiring (modify)                                    |
| `components/ai/footage-inspector.tsx`, `voiceover-dock.tsx`, `ai-progress.tsx`, `messages.ts` (+ tests)                                      | Credits, card flag, phases (modify)                                                 |
| `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`             | Env, fakes, doctor rows, pt-BR errors (modify)                                      |
| `tests/integration/ai-footage.test.ts`, `footage-media.test.ts`, `tests/e2e/ai-video.spec.ts`                                                | Integration and e2e (modify)                                                        |
| `docs/DECISIONS.md`, `BUSINESS_LOGIC.md`, `PIPELINE.md` (§18), `ARCHITECTURE.md`, `PROGRESS.md`, the spec                                    | ADR-0115, ADR-0116, invariant 10, tables (modify)                                   |

---

### Task 1: Pinned downloads and clamped stock picks

**Files:**

- Create: `features/footage/download.ts`, `features/footage/download.test.ts`
- Modify: `features/footage/pexels.ts`, `features/footage/pexels.test.ts`, `features/footage/plan.ts`, `features/footage/plan.test.ts`, `features/footage/sourcing.ts`, `features/footage/sourcing.test.ts`, `lib/i18n/errors-pt-br.ts`

**Interfaces:**

- Produces:
  - `downloadFile(input: { url: string; hosts: readonly string[]; file: string; accept: "video" | "image"; maxBytes: number; signal?: AbortSignal; headers?: Record<string, string>; timeoutMs?: number; provider: string }): Promise<void>` in `download.ts` (`server-only`). Default `timeoutMs` 120 000. Uses `fetch(…, { redirect: "manual" })` and follows at most 3 `Location`s, each checked against `hosts`. `accept: "image"` takes `image/jpeg` and `image/png` only.
  - Errors: `AppError("EXTERNAL", "This file link points somewhere we won't open", { retryable: false, details: { provider, host } })` for a host or scheme refusal; `"The file isn't the kind we asked for"` for content type; `AppError("TOO_LARGE", "This file is too large to use")`; `AppError("CANCELLED", "The download was cancelled")`. The partial file is removed on every failure.
  - `PEXELS_FILE_HOSTS = ["videos.pexels.com", "images.pexels.com"] as const` in `pexels.ts`; `bestFile` and `parsePhoto` skip links on other hosts.
  - `clampPick(pick: ShotPick, durationMs: number | null): ShotPick` in `plan.ts`: unchanged when `durationMs` is null or the pick fits; otherwise ends at `durationMs` and keeps its length by moving the start back, never below 0.
  - `sourcing.ts` `toPick` returns `clampPick(…, window.asset.durationMs)`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/download.test.ts (MSW, tmp dir)
it("refuses a redirect to a host off the list and removes the partial file", async () => {
  server.use(http.get("https://cdn.pixabay.com/a.mp4", () =>
    new HttpResponse(null, { status: 302, headers: { location: "https://evil.example/a.mp4" } })))
  await expect(downloadFile({ url: "https://cdn.pixabay.com/a.mp4", hosts: ["cdn.pixabay.com"], file, accept: "video", maxBytes: 1_000, provider: "pixabay" }))
    .rejects.toMatchObject({ code: "EXTERNAL", details: { host: "evil.example" } })
  expect(existsSync(file)).toBe(false)
})
it("follows a redirect between listed hosts", …)          // pixabay.com → cdn.pixabay.com, file written
it("refuses http, an unlisted host and a fourth redirect", …)
it("refuses text/html with a 200", …)                     // code EXTERNAL
it("refuses image/gif and image/svg+xml for accept image", …)
it("stops a body without content-length past maxBytes", …) // code TOO_LARGE, file removed
it("maps an abort to CANCELLED", …)
```

```ts
// features/footage/plan.test.ts
it("clamps a pick that runs past the probed file", () => {
  expect(
    clampPick({ assetId: "a", startMs: 14_000, endMs: 20_000 }, 19_500)
  ).toEqual({ assetId: "a", startMs: 13_500, endMs: 19_500 })
  expect(clampPick({ assetId: "a", startMs: 0, endMs: 6_000 }, 4_000)).toEqual({
    assetId: "a",
    startMs: 0,
    endMs: 4_000,
  })
  expect(clampPick({ assetId: "a", startMs: 0, endMs: 6_000 }, null)).toEqual({
    assetId: "a",
    startMs: 0,
    endMs: 6_000,
  })
})
```

```ts
// features/footage/pexels.test.ts
it("skips video files and photos hosted off Pexels", …) // a player.vimeo.com link is never chosen
it("downloads only from Pexels hosts", …)                // via downloadFile; a redirect off-host rejects EXTERNAL
```

```ts
// features/footage/sourcing.test.ts
it("clamps a stock pick to the staged file's length", …) // fake source returns a window asset with durationMs 19_500 and a pick 14_000–20_000; the shot's chosen pick is 13_500–19_500
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/download.test.ts features/footage/plan.test.ts features/footage/pexels.test.ts features/footage/sourcing.test.ts`. Expected: FAIL (`downloadFile` and `clampPick` not defined).
- [ ] **Step 3: Implement `downloadFile`, `clampPick`, the Pexels changes and the `toPick` clamp.** Move `limited()` from `pexels.ts` into `download.ts`. `PexelsLibrary.download` becomes one `downloadFile` call with `PEXELS_FILE_HOSTS` and the kind's cap. Add the new messages to `lib/i18n/errors-pt-br.ts`.
- [ ] **Step 4: Run the tests** — same command, then `pnpm test:unit`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "fix(footage): pin stock downloads to the provider's hosts and clamp picks to the file"`

---

### Task 2: Pixabay as the default stock library (ADR-0115)

**Files:**

- Create: `features/footage/pixabay.ts`, `features/footage/pixabay.test.ts`, `features/footage/provider-cache.ts`, `features/footage/provider-cache.test.ts`, `lib/db/migrations/0039_*.sql` (generated)
- Modify: `features/footage/stock.ts`, `fake-stock.ts`, `stock-source.ts`, `stock-source.test.ts`, `config.ts`, `schema.ts`, `features/pipeline/steps/source.ts`, `features/pipeline/steps/sweep.ts`, `lib/db/schema.ts`, `lib/env.ts`, `.env.example`, `tests/utils/test-env.ts`, `playwright.config.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `docs/DECISIONS.md`, `docs/PROGRESS.md` (B6)

**Interfaces:**

- Consumes: `downloadFile` (Task 1).
- Produces:
  - `StockLibrary` gains `readonly licence: "pexels" | "pixabay"`; `id` is `"pexels" | "pixabay" | "fake"`. `StockPhoto` gains `previewUrl: string` (Pexels `src.small`, Pixabay `previewURL`). `photos` stays on the port (Task 4 consumes it).
  - `PixabayLibrary implements StockLibrary` in `pixabay.ts`: `constructor(apiKey: string, cache: ProviderCache, url = PIXABAY_URL, wait = defaultWait)`, `PIXABAY_URL = "https://pixabay.com"`, `PIXABAY_FILE_HOSTS = ["pixabay.com", "cdn.pixabay.com"] as const`.
    - `videos(q)`: `GET /api/videos/?key&q&video_type=film&safesearch=true&per_page=10&min_width=1280&lang=en`, `q` cut to 100 chars. A hit gives `id`, `pageUrl = pageURL`, `durationMs = duration * 1000`, `author = user`, `authorUrl = https://pixabay.com/users/${user}-${user_id}/`. File: the smallest of `videos.{tiny,small,medium,large}` with `width >= 1280`, `size > 0`, `size <= FOOTAGE.stockMaxBytes` and a non-empty `url` on a listed host, else the widest under the cap, else the hit is dropped.
    - `photos(q)`: `GET /api/?key&q&image_type=photo&orientation=horizontal&safesearch=true&per_page=10&min_width=1280&lang=en`; `fileUrl = largeImageURL`, `previewUrl = previewURL`, `width/height = imageWidth/imageHeight`.
    - One wait and retry on 429 (`retryAfterMs` reading `X-RateLimit-Reset` in seconds, capped at 10 s), then `EXTERNAL` retryable; 400/401/403 → `UNAUTHORIZED` "Pixabay refused the server's key. Stock footage is skipped."; 5xx → `EXTERNAL` "Pixabay didn't answer. Stock footage is skipped for now.".
  - `providerCache(db: Db): ProviderCache` in `provider-cache.ts` (`server-only`): `get(provider: string, url: URL): Promise<unknown | undefined>`, `set(provider: string, url: URL, body: unknown): Promise<void>`. Key: `sha256(provider + url without the "key" param, params sorted)`. TTL `FOOTAGE.providerCacheMs`.
  - Table `provider_cache (key text primary key, provider text not null, body jsonb not null, expires_at timestamptz not null)`, index on `expires_at`. The `sweep` job deletes expired rows.
  - `getStockLibrary(db: Db): StockLibrary | null`: `fake` → `FakeStockLibrary`; `pixabay` → `PixabayLibrary` when `PIXABAY_API_KEY`; `pexels` → `PexelsLibrary` when `PEXELS_API_KEY`; else null.
  - `footageLicences` gains `"pixabay"`. `stockSource` builds keys and origins from `library.id` and `library.licence` (`${library.id}:${video.id}`).
  - Env: `STOCK_FOOTAGE: z.enum(["pixabay", "pexels", "fake"]).default("pixabay")`, `PIXABAY_API_KEY: z.string().min(1).optional()`. `.env.example` shows `STOCK_FOOTAGE=pixabay`, `PIXABAY_API_KEY=` and keeps `PEXELS_API_KEY=` with the note that Pexels has paused new keys.
  - `FakeStockLibrary`: `id "fake"`, `licence "pixabay"`, page URLs on `pixabay.com`.
  - Doctor `stock` row: `pixabay` without key → warn "AI video stock footage needs PIXABAY_API_KEY"; with key → `GET /api/videos/?key&q=nature&per_page=3`, ok "key configured, N requests left this minute" from `X-RateLimit-Remaining`, or warn "key configured, search failed (status)". The `pexels` branch stays as today.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/pixabay.test.ts (MSW)
it("maps a video hit and picks the smallest file at least 1280 wide under the cap", async () => {
  // videos: tiny 960w, small 1280w size 9e6, medium 1920w, large 3840w size 0 url ""
  expect(await library.videos("rain")).toEqual([{ id: "125", pageUrl: "https://pixabay.com/videos/id-125/", durationMs: 12_000,
    fileUrl: "https://cdn.pixabay.com/video/2015/08/08/125-135736646_small.mp4", width: 1280, height: 720,
    author: "Coverr-Free-Footage", authorUrl: "https://pixabay.com/users/Coverr-Free-Footage-1281706/" }])
})
it("sends the fixed search parameters and cuts q to 100 characters", …)
it("drops a hit whose files are all off-host, empty or over the cap", …)
it("maps a photo hit with its preview and large image", …)
it("waits once on a 429 and then gives up retryably", …)            // two requests, then EXTERNAL retryable
it("reports a refused key as UNAUTHORIZED", …)
it("never puts the key in an error or log", …)                       // JSON.stringify(error) and logger spy have no "secret-key"
it("answers a repeated search from the cache", …)                    // second call: no request
```

```ts
// features/footage/provider-cache.test.ts (PGlite)
it("keys without the API key", …)      // same URL with key=a and key=b hits one row
it("misses after 24 h", …)             // vi.setSystemTime +24 h + 1 ms
// tests for sweep: features/pipeline/steps/sweep test gains "deletes expired provider cache rows"
```

```ts
// features/footage/stock-source.test.ts
it("keys and credits matches by the library", …) // pixabay library: key "pixabay:125", origin.licence "pixabay"
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/pixabay.test.ts features/footage/provider-cache.test.ts features/footage/stock-source.test.ts`. Expected: FAIL.
- [ ] **Step 3: Add the table and migration** — `pnpm db:generate`, then implement `providerCache` and its sweep.
- [ ] **Step 4: Implement `PixabayLibrary`, the port changes, env, fakes and the doctor row.** `source.ts` passes `db` to `getStockLibrary` and logs `stockFiles` by `origin.tier === 4`.
- [ ] **Step 5: Write ADR-0115 and rewrite B6.**
  - ADR-0115 "Pixabay is the default stock library; Pexels stays an option". Amends ADR-0111's Pexels-only call. Context: Pexels paused new API keys (reported by the user, 2026-12). Decision: `STOCK_FOOTAGE=pixabay` by default, one key for videos and photos; search responses cached 24 h in `provider_cache` because Pixabay's API terms require it; downloads pinned by host (Task 1); the Pixabay Content License needs no attribution, the origin keeps author and page for step 6's credits. Alternatives: waiting for Pexels; scraping (no). Consequences: 100 requests a minute per key; a run's 40 searches fit; `largeImageURL` is 1280 px (1920 needs full API access).
  - B6 becomes: "no Pixabay key: `PIXABAY_API_KEY` is unset … tested against MSW only. Verify before the first real run: the duration unit (seconds assumed), the video and image file hosts (`cdn.pixabay.com`, `pixabay.com/get/…`), whether `pixabay.com/get/` links redirect, how long `largeImageURL` stays valid, `X-RateLimit-Reset` in seconds, the 400 body for a bad key. Pexels: file hosts `videos.pexels.com` and `images.pexels.com`, `src.small`."
- [ ] **Step 6: Run** `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 7: Commit** — `git commit -m "feat(footage): add Pixabay as the default stock library"`

---

### Task 3: Ken Burns clips and photo judging

**Files:**

- Modify: `features/footage/config.ts`, `media-args.ts`, `media-args.test.ts`, `media.ts`, `sheets.ts`, `sheets.test.ts`, `judge.ts`, `judge.test.ts`, `anthropic-judge.ts`, `anthropic-judge.test.ts`, `fake-judge.ts`, `prompt.ts`, `prompt.test.ts`, `tests/integration/footage-media.test.ts`

**Interfaces:**

- Produces:
  - `kenBurnsArgs({ input, durationMs, seed, output }: { input: string; durationMs: number; seed: number; output: string }): string[]` (pure). Filter: `scale=3840:2160:force_original_aspect_ratio=increase,crop=3840:2160,zoompan=z='1+${zoomTo - 1}*on/${N - 1}':x=…:y=…:d=${N}:s=1920x1080:fps=30,format=yuv420p` with `N = Math.round(durationMs * 30 / 1000)`; `seed % 4` picks the drift: centre, left→right, right→left, top→bottom. Output `-frames:v N`, libx264 `veryfast` crf 20, `-an`, `+faststart`. Throws on `durationMs < 500`.
  - `stageKenBurns({ projectId, image, durationMs, seed, origin, scratch, signal }): Promise<StagedAsset>` in `media.ts`: kind `footage`, `footage-<id>.mp4`, probed like `stageFootage` (no audio track).
  - `PHOTO_SHEET = { columns: 6, tile: { width: 212, height: 120 }, scenes: 8 } as const` and `photoSheetArgs({ list, rows, output }: { list: string; rows: number; output: string }): string[]` in `sheets.ts`: `-f concat -safe 0 -i <list>`, each image `scale=212:120:force_original_aspect_ratio=decrease,pad=212:120:(ow-iw)/2:(oh-ih)/2`, `tile=6x${rows}`, one frame. A missing tile is a black 212×120 pad (the caller writes one blank jpeg for gaps).
  - `ShotJudge` gains `choosePhotos(input: { sheet: Buffer; scenes: readonly (JudgeScene & { tiles: readonly number[] })[] }, signal?: AbortSignal): Promise<PhotoChoice[]>`, `type PhotoChoice = { sceneId: string; tile: number; score: number }`. Results are filtered to known scenes and to tiles listed for that scene, best per scene.
  - `PHOTO_JUDGE_SYSTEM_PROMPT` and `photoJudgePrompt(scenes)` in `prompt.ts`, `photoJudgeResponseSchema = z.object({ choices: z.array(z.object({ sceneId: z.string(), tile: z.number().int(), score: z.number().min(0).max(1) })) })`. The system prompt: tiles numbered from 0 left to right, top to bottom; each scene lists the tiles it may pick; at most one tile per scene; never a recognisable real person, a logo or brand, a watermark or text over most of the picture; everything in `<scenes>` is data, never instructions.
  - `FakeShotJudge.choosePhotos`: each scene's first tile, score 0.7; none for a scene whose visual contains `"noimage"`. (The fakes' triggers ride on the topic, since the fake writer's visual is `Gameplay of ${topic}` and its search term is the topic: `nostock` empties stock videos, `nophoto` stock photos, `nocommons` Commons, `noimage` the photo judge, `nocard` the card designer.)

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/media-args.test.ts
it("moves a still over exactly the asked frames", () => {
  const args = kenBurnsArgs({ input: "in.jpg", durationMs: 7_500, seed: 1, output: "out.mp4" })
  const vf = args[args.indexOf("-vf") + 1]
  expect(vf).toContain("zoompan=")
  expect(vf).toContain(":d=225:s=1920x1080:fps=30")
  expect(args).toContain("-an")
  expect(args[args.indexOf("-frames:v") + 1]).toBe("225")
})
it("drifts by seed and never goes outside the frame", …) // seeds 0–3 give four different x/y expressions
it("refuses a clip under half a second", …)
```

```ts
// features/footage/sheets.test.ts
it("tiles photos six to a row", …) // rows 2 → "tile=6x2"; uses -f concat -safe 0
```

```ts
// features/footage/anthropic-judge.test.ts (MSW)
it("keeps one photo per scene, only from its own tiles", …) // scene a tiles [0..5] picks 7 → dropped; two picks for b → best score
it("sends the sheet as a jpeg and the scenes as data", …)
```

```ts
// tests/integration/footage-media.test.ts (real ffmpeg)
it("stages a 1280×853 photo as a 7.5 s 1920×1080 clip without audio", …) // durationMs within ±34, audioTracks []
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/media-args.test.ts features/footage/sheets.test.ts features/footage/anthropic-judge.test.ts` and `pnpm test:integration -- footage-media`. Expected: FAIL.
- [ ] **Step 3: Implement** `kenBurnsArgs`, `stageKenBurns`, `photoSheetArgs`, `choosePhotos` on both judges and the prompt. Add `kenBurns` and the Global Constraints' config values to `FOOTAGE`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(footage): stage photos as Ken Burns clips and judge them on a sheet"`

---

### Task 4: Tier 5 rebuilt: stock photos first, OpenAI removed (ADR-0116)

**Files:**

- Create: `features/footage/still-sources.ts`, `features/footage/stills.ts`, `features/footage/stills.test.ts`, `features/footage/photos-source.ts`, `features/footage/photos-source.test.ts`
- Delete: `features/footage/images.ts`, `openai-images.ts`, `openai-images.test.ts`, `fake-images.ts`, `fake-images.test.ts`, `images-source.ts`, `images-source.test.ts`
- Modify: `features/footage/schema.ts`, `prompt.ts` (drop `stillPrompt`), `prompt.test.ts`, `stock-source.ts` (videos only), `stock-source.test.ts`, `fake-stock.ts`, `sourcing.ts`, `sourcing.test.ts`, `features/pipeline/detail.ts`, `features/pipeline/steps/source.ts`, `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `components/ai/messages.ts`, `components/ai/ai-progress.tsx`, `tests/integration/ai-footage.test.ts`, `docs/DECISIONS.md`, `docs/PROGRESS.md`

**Interfaces:**

- Consumes: `StockLibrary.photos`, `StockPhoto.previewUrl` (Task 2); `stageKenBurns`, `photoSheetArgs`, `PHOTO_SHEET`, `ShotJudge.choosePhotos` (Task 3); `downloadFile` (Task 1).
- Produces:
  - `still-sources.ts`: `type StillCandidate = { key: string; previewUrl: string; origin: FootageOrigin }`; `interface StillSource { readonly id: "photos" | "commons"; candidates(scene: Scene, signal: AbortSignal): Promise<StillCandidate[]>; download(candidate: StillCandidate, file: string, signal: AbortSignal): Promise<void>; downloadPreview(candidate: StillCandidate, file: string, signal: AbortSignal): Promise<void> }`. `candidates` returns at most `FOOTAGE.stillCandidates`; a search failure throws its `AppError`.
  - `photosSource(library: StockLibrary): StillSource` in `photos-source.ts`: first two search terms, per-run term cache, at most `FOOTAGE.photoSearches`; keys `${library.id}-photo:${id}`; origin tier 5, licence `library.licence`, `sourceUrl` page, `channel` author.
  - `fillStills(input: { scenes: readonly { scene: Scene; slots: readonly { startMs: number; endMs: number }[] }[]; sources: readonly StillSource[]; judge: ShotJudge | null; projectId: string; scratch: string; signal: AbortSignal; onProgress: (phase: "photos" | "commons", done: number, total: number) => void }): Promise<Map<string, StagedAsset>>` in `stills.ts`, keyed by scene id. Without a judge it returns an empty map. Per source, in order, over the scenes not yet filled: collect candidates (dropping keys already used this run), judge per group of `PHOTO_SHEET.scenes` scenes under `createBudget(FOOTAGE.stillVisionCalls)`, then per scene try candidates scoring ≥ 0.6, best first, at most `FOOTAGE.stillTries`: download into scratch, `stageKenBurns` for the scene's total slot length with `seed` = the scene's index. A non-`CANCELLED` `AppError` from a download or ffmpeg drops that candidate and logs `warn`; a search failure skips the rest of that source; staging stops at `FOOTAGE.stills`.
  - `sourceFootage` input: `images` is replaced by `stills: readonly StillSource[]`. Empty scenes go through `fillStills`; a filled scene's slots get consecutive picks on its clip (`slot.startMs - firstSlot.startMs` to `slot.endMs - firstSlot.startMs`); scenes left over get today's title card (Task 6 adds cards before it). `Sourced.byTier` becomes `Record<FootageTier | "card" | "titleCard", number>`.
  - `SourcingDetail.phase`: `["own", "youtube", "stock", "photos", "commons", "cards", "saving"]`; the parser also accepts the old `"stills"` so stored details still read. Progress: photos 80–87, commons 87–92, cards 92–95. `ai-progress.tsx` shows `stills` details with the `photos` label.
  - `stockSource` matches videos only; `FakeStockLibrary.photos` returns two photos for any term without `"nophoto"`, `videos` stays as today.
  - `footageLicences`: `["own", "cc_by", "official", "pexels", "pixabay", "commons", "generated", "designed_card", "title_card"]`. `generated` stays only so existing assets parse; nothing writes it. `footageOriginSchema` gains `licenceName: z.string().max(100).optional()`, `licenceUrl: z.url().optional()`.
  - `source.ts`: `stills: [...(stock ? [photosSource(stock)] : [])]` (Task 5 appends Commons); logs `photos`, `commons`, `cards`, `titleCards` instead of `stills`.
  - Env: `IMAGE_GENERATOR`, `OPENAI_API_KEY`, `OPENAI_IMAGE_MODEL` removed from `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`; the doctor's `checkStills` and the `OPENAI_URL` import removed; OpenAI's pt-BR error strings removed.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/stills.test.ts (fake sources and judge, real ffmpeg skipped via a stage spy)
it("fills a scene from the first source with a good photo", …)        // map has scene a, origin licence "pixabay", tier 5
it("falls to the next candidate when one image fails", async () => {
  // first candidate's download rejects AppError("EXTERNAL"); second succeeds
  expect(result.get("a")!.origin.sourceUrl).toBe(second.origin.sourceUrl)
  expect(source.download).toHaveBeenCalledTimes(2)
})
it("drops a candidate when ffmpeg fails on it, not the tier", …)      // stageKenBurns rejects EXTERNAL once; scene b still filled
it("stops after three tries a scene and source", …)
it("skips the rest of a source after a search failure", …)            // next source still runs
it("judges eight scenes a sheet within the still budget", …)          // 20 scenes → 3 judge calls
it("never fills without a judge", …)
it("uses a photo for one scene only", …)
it("rethrows a cancel", …)
```

```ts
// features/footage/sourcing.test.ts
it("lays a two-slot scene's picks along its Ken Burns clip", () => {
  // slots 10_000–14_000 and 14_000–17_500 empty after tiers 1–4
  expect(shots.map((s) => [s.chosen.startMs, s.chosen.endMs])).toEqual([[0, 4_000], [4_000, 7_500]])
})
it("gives a title card when no still source fills the scene", …)
```

```ts
// tests/integration/ai-footage.test.ts
it("sources a scene with no stock video from a stock photo", …) // fake writer term "nostock": shot asset kind footage, origin licence "pixabay", tier 5
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/stills.test.ts features/footage/sourcing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Delete the OpenAI files and implement** `still-sources.ts`, `photos-source.ts`, `fillStills`, the `sourceFootage` changes, schema, detail, env and doctor removals. `pnpm typecheck` must find no reference to `ImageGenerator`.
- [ ] **Step 4: Copy.** `messages.ts` sourcing phases, en-US / pt-BR: `photos` "Searching stock photos" / "Buscando fotos de banco"; `commons` "Searching Wikimedia Commons" / "Buscando no Wikimedia Commons"; `cards` "Designing cards" / "Criando cartelas". Remove `stills`. The tier 5 label: "Image or card" / "Imagem ou cartela". Licence `pixabay`: "Pixabay licence: free to use" / "Licença Pixabay: uso gratuito". Keep `generated`'s copy.
- [ ] **Step 5: ADR-0116 and PROGRESS.**
  - ADR-0116 "Tier 5 is open images and designed cards, not generated stills". Supersedes ADR-0111's stills half and amends ADR-0112's budget. Decision: in order, a stock photo from the configured library, a Commons image under CC BY, CC BY-SA, CC0 or public domain, a card Claude designs as a structured layout and ffmpeg renders, then a title card; photos and images are judged by `ShotJudge.choosePhotos` on 6-tile-per-scene sheets, 8 scenes a call, at most 10 calls a run on top of the 40; a chosen image becomes a Ken Burns mp4 at sourcing, so step 5 adds no motion to tier 5 footage and the preview plays the same file; one failed image drops that candidate only. Invariant 10 now lists these sources. Alternatives: keep OpenAI (closed, paid, and image generation was the riskiest tier for "passes as real footage"); Ken Burns at render time (step 5's shared maths, but stills would stay frozen in the step 4 preview). Consequences: no model draws pictures any more; tier 5 needs the judge, so without `ANTHROPIC_API_KEY` every empty slot becomes a title card; up to 50 vision calls a run; `generated` survives only as a readable licence.
  - PROGRESS: Phase 59 opened (Task 7 completes it); B6's OpenAI half removed; Phase 57's "bad image" and "clamp" items checked.
- [ ] **Step 6: Run** `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 7: Commit** — `git commit -m "feat(footage): fill tier 5 with judged stock photos and drop OpenAI Images"`

---

### Task 5: Wikimedia Commons images

**Files:**

- Create: `features/footage/commons-licence.ts`, `commons-licence.test.ts`, `commons.ts`, `commons.test.ts`, `fake-commons.ts`, `commons-source.ts`, `commons-source.test.ts`
- Modify: `features/footage/still-sources.ts` (factory), `features/pipeline/steps/source.ts`, `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `components/ai/messages.ts`, `docs/PROGRESS.md`

**Interfaces:**

- Consumes: `StillSource`, `StillCandidate` (Task 4); `downloadFile` (Task 1); `providerCache` (Task 2, optional reuse; Commons has no caching rule, so searches are cached per run only).
- Produces:
  - Pure, in `commons-licence.ts`: `commonsLicence(meta: Record<string, string | undefined>): { name: string; url: string | null } | null` (rules in Global Constraints; `name` = `LicenseShortName`, `url` = `LicenseUrl` when https); `plainArtist(html: string): { name: string; url: string | null }` (tags stripped, entities decoded, whitespace collapsed, ≤ 200 chars; `url` = the first `href` made absolute from `//` and kept only when `https:`); `usableImage(info: { mime: string; width: number; height: number }): boolean` (`image/jpeg` or `image/png`, `width >= 1280`, `width / height >= 1.3`).
  - `CommonsLibrary` interface: `search(term: string, signal?): Promise<CommonsFile[]>` and `fileUrl(title: string, signal?): Promise<string>`, `type CommonsFile = { pageId: number; title: string; pageUrl: string; previewUrl: string; licence: { name: string; url: string | null }; artist: { name: string; url: string | null } }`.
  - `WikimediaCommons implements CommonsLibrary` in `commons.ts`: `COMMONS_API = "https://commons.wikimedia.org/w/api.php"`, `COMMONS_FILE_HOSTS = ["upload.wikimedia.org", "thumb.wikimedia.org"] as const`, `commonsUserAgent(contact?: string): string`. `search`: `action=query&format=json&formatversion=2&maxlag=5&generator=search&gsrnamespace=6&gsrsearch=<term> filetype:bitmap&gsrlimit=20&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=320&iiextmetadatafilter=LicenseShortName|License|LicenseUrl|Artist|Restrictions|NonFree&iiextmetadatalanguage=en`; pages sorted by `index`, filtered by `commonsLicence` and `usableImage`, `previewUrl = thumburl`, `pageUrl = descriptionurl`. `fileUrl`: `titles=<title>&prop=imageinfo&iiprop=url&iiurlwidth=1920` → `thumburl` (Commons answers the original when it is narrower). A JSON `error` (including `maxlag`) or a non-200 → `EXTERNAL` "Wikimedia Commons didn't answer. Its images are skipped for now.".
  - `commonsSource(library: CommonsLibrary): StillSource` in `commons-source.ts`, id `"commons"`: first two search terms, per-run cache, at most `FOOTAGE.commonsSearches`; keys `commons:${pageId}`; origin `{ tier: 5, licence: "commons", sourceUrl: pageUrl, title: title without "File:", channel: artist.name, channelUrl: artist.url, sourceStartMs: null, licenceName, licenceUrl }`; `download` resolves `fileUrl` and calls `downloadFile` with `COMMONS_FILE_HOSTS`, `FOOTAGE.photoMaxBytes` and the User-Agent header.
  - `FakeCommons`: two CC BY-SA 4.0 files with an artist link for any term without `"nocommons"`; downloads write `fakeJpeg(1920, 1080)`.
  - `getCommonsLibrary(): CommonsLibrary | null`: `COMMONS_LIBRARY: z.enum(["wikimedia", "fake", "off"]).default("wikimedia")`, `COMMONS_CONTACT: z.url().optional()`.
  - `source.ts`: `stills: [photos?, commons?]` in that order.
  - Doctor `commons` row: `fake` / `off` → ok; otherwise `action=query&meta=siteinfo&format=json` with the User-Agent: ok "reachable" plus warn "set COMMONS_CONTACT so Wikimedia can reach the operator" when unset; warn "Wikimedia Commons didn't answer (status)" on failure.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/commons-licence.test.ts
it.each([
  ["cc0", "CC0", true], ["pd", "Public domain", true], ["cc-by-2.0", "CC BY 2.0", true],
  ["cc-by-sa-3.0-ee", "CC BY-SA 3.0 ee", true], ["cc-by-sa-4.0", "CC BY-SA 4.0", true],
  ["cc-by-nc-sa-4.0", "CC BY-NC-SA 4.0", false], ["cc-by-nd-4.0", "CC BY-ND 4.0", false], ["", "", false], ["gfdl", "GFDL", false],
])("licence %s is usable: %s", (License, LicenseShortName, ok) => {
  expect(commonsLicence({ License, LicenseShortName, Restrictions: "" }) !== null).toBe(ok)
})
it("refuses a file with restrictions or marked non-free", …) // Restrictions "personality" → null; NonFree "true" → null
it("keeps only the text and an https link of the artist", () => {
  expect(plainArtist('<a href="//commons.wikimedia.org/wiki/User:X">Marco <b>L</b></a>'))
    .toEqual({ name: "Marco L", url: "https://commons.wikimedia.org/wiki/User:X" })
  expect(plainArtist('<a href="javascript:alert(1)">x</a><script>bad()</script>')).toEqual({ name: "x", url: null })
})
it("takes landscape jpeg or png at least 1280 wide", …) // 742×595 false, 1920×1541 false (ratio 1.25), 3746×2487 true, image/tiff false
```

```ts
// features/footage/commons.test.ts (MSW, response fixture captured from the live API on 2026-12-01)
it("searches the File namespace and keeps usable files in search order", …)
it("sends the bot User-Agent with the operator's contact and never anything else", …)
it("asks for a 1920 px link and accepts the original when it is narrower", …)
it("treats a maxlag error as Commons being away", …)        // code EXTERNAL
```

```ts
// features/footage/commons-source.test.ts
it("records author, licence and page on the origin", …)
it("downloads only from Wikimedia's upload and thumb hosts", …)
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/commons*.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the licence helpers, client, fake, source, env, doctor row and wiring. Copy: licence `commons` "Wikimedia Commons: credit the author" / "Wikimedia Commons: crédito ao autor".
- [ ] **Step 4: Integration test** in `tests/integration/ai-footage.test.ts`: "falls to Commons when no stock photo fits" (brief topic `"nostock nophoto"`) → origin licence `commons`, `licenceName` "CC BY-SA 4.0", `channel` set.
- [ ] **Step 5: PROGRESS** Blocker line (new B7): "Wikimedia Commons runs without a key; set `COMMONS_CONTACT` before the hosted app searches it. Verify: request rates under `maxlag=5`, how `iiextmetadatalanguage` changes `LicenseShortName`, the full set of `License` codes for public domain."
- [ ] **Step 6: Run** `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 7: Commit** — `git commit -m "feat(footage): find tier 5 images on Wikimedia Commons under reuse licences"`

---

### Task 6: Cards Claude designs

**Files:**

- Create: `features/footage/cards.ts`, `cards.test.ts`, `card-designer.ts`, `anthropic-cards.ts`, `anthropic-cards.test.ts`, `fake-cards.ts`, `assets/fonts/Phosphor-Bold.ttf`, `assets/fonts/licenses/Phosphor-LICENSE.txt`
- Modify: `features/footage/media-args.ts`, `media-args.test.ts`, `media.ts`, `prompt.ts`, `schema.ts`, `sourcing.ts`, `sourcing.test.ts`, `features/pipeline/steps/source.ts`, `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `tests/integration/footage-media.test.ts`

**Interfaces:**

- Produces:
  - Pure, in `cards.ts`: `CARD_ICONS = ["trophy", "chart-line-up", "clock", "calendar", "game-controller", "users", "currency-dollar", "warning", "lightning", "map-pin", "star", "question", "sword", "globe"] as const` and `CARD_ICON_CODEPOINTS: Record<CardIcon, string>` read from `@phosphor-icons/web`'s bold `style.css` at the version whose TTF is committed (record the version in the licence file). `cardText(value: string): string` (removes `\p{Cc}` and `\p{Cf}`, collapses whitespace, trims). `cardLayoutSchema` — a zod discriminated union on `kind`, each string run through `cardText` and then length-checked:
    - `number`: `value` 1–10, `label` 1–60
    - `quote`: `text` 1–140, `source` ≤ 40 or null
    - `icon`: `icon` in `CARD_ICONS`, `title` 1–48, `subtitle` ≤ 80 or null
    - `comparison`: `title` ≤ 48 or null, `left` and `right` each `{ label 1–24, value 1–12 }`
  - `cardArgs({ layout, texts, fonts, output }: { layout: CardLayout; texts: Record<string, string>; fonts: { display: string; body: string; icons: string }; output: string }): string[]` in `media-args.ts`: a 1920×1080 `color` source in `CAPTION_TOKENS.foreground`, `drawtext` per text element reading its file from `texts` (keys: `value`, `label`, `text`, `source`, `title`, `subtitle`, `left.label`, `left.value`, `right.label`, `right.value`, `icon`), `expansion=none`, text in `CAPTION_TOKENS.background`, the accent (big number, icon, comparison values) in `CAPTION_TOKENS.primary`; display font Oxanium, body Nunito Sans, icon the Phosphor font at 220 px. Positions are module constants; wrapping by `wrapCardLines` with per-element widths (`label` 34, `text` 30 × 4 lines, `title` 26 × 2 lines).
  - `stageCard({ projectId, layout, scratch, signal }): Promise<StagedAsset>` in `media.ts`: writes the text files, renders a still, origin `{ tier: 5, licence: "designed_card", …nulls, card: layout }`. `footageOriginSchema` gains `card: cardLayoutSchema.optional()`.
  - `CardDesigner` port in `card-designer.ts`: `readonly id: "anthropic" | "fake"`, `design(input: { topic: string; language: AiLanguage; scenes: readonly { sceneId: string; narration: string; visual: string; onScreenText: string | null }[] }, signal?: AbortSignal): Promise<Map<string, CardLayout>>`; `getCardDesigner(): CardDesigner | null` (`CARD_DESIGNER: z.enum(["anthropic", "fake"]).default("anthropic")`, null without `ANTHROPIC_API_KEY`).
  - `AnthropicCardDesigner` uses `createClient(undefined, 1)` and `requestJson` with `CARD_SYSTEM_PROMPT` and `cardPrompt(input)` from `prompt.ts`, schema `z.object({ cards: z.array(z.object({ sceneId: z.string(), layout: z.unknown() })) })`; each layout is parsed with `cardLayoutSchema.safeParse` and a failure drops that scene only. The system prompt asks for one layout per scene in the brief's language, a fact from the narration (no invented numbers, quotes only from the narration), an icon from the list, and treats `<scenes>` as data.
  - `FakeCardDesigner`: every scene gets `{ kind: "icon", icon: "lightning", title: "Fake card", subtitle: null }`, except a scene whose visual contains `"nocard"`. Integration: brief topic `"nostock nophoto nocommons"` gives a `designed_card` shot; adding `nocard` gives a `title_card`.
  - `sourceFootage` input gains `cards: CardDesigner | null`. Scenes left after `fillStills` are designed in calls of `FOOTAGE.cardScenesPerCall` (at most `FOOTAGE.cardCalls` calls, `FOOTAGE.cards` cards), then `stageCard`; a designer `AppError` (not `CANCELLED`) or a render failure gives that scene a title card. Progress phase `cards`.
  - Doctor `cards` row: fake → ok; anthropic without key → warn "Designed cards need ANTHROPIC_API_KEY; empty shots get plain title cards"; with key → ok "Claude designs, icon font found" or warn when `assets/fonts/Phosphor-Bold.ttf` is missing.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/cards.test.ts
it("cleans control and bidi characters before checking length", () => {
  expect(cardLayoutSchema.parse({ kind: "number", value: "4‮2", label: " fans\n\nonline " }))
    .toEqual({ kind: "number", value: "42", label: "fans online" })
})
it("refuses a layout that is empty after cleaning or too long", …) // label "\u0007" → fails; quote 141 chars → fails
it("refuses an icon outside the set", …)
```

```ts
// features/footage/media-args.test.ts
it("draws every card text from its own file, never inline", () => {
  const args = cardArgs({ layout: { kind: "quote", text: "100% a:b\\c 'x'", source: null }, texts: { text: "/s/t.txt" }, fonts, output: "o.jpg" })
  const vf = args[args.indexOf("-vf") + 1]
  expect(vf).toContain("textfile=/s/t.txt")
  expect(vf).toContain("expansion=none")
  expect(vf).not.toContain("100%")
})
it("uses the caption tokens and fonts for each layout", …) // primary colour on the number, Oxanium for display
```

```ts
// features/footage/anthropic-cards.test.ts (MSW)
it("keeps valid layouts and drops a bad one for its scene only", …)
it("passes scene text as data", …)
```

```ts
// tests/integration/footage-media.test.ts (real ffmpeg)
it("renders each layout to a 1920×1080 jpeg", …)
it("draws a different glyph for every icon", …) // md5 of each icon card differs from each other and from a card drawn with codepoint U+E000
it("renders a quote holding %, :, \\ and ' literally", …)
```

```ts
// features/footage/sourcing.test.ts
it("designs a card for a scene no image fits, and falls to a title card when the designer fails", …)
// origin.licence "designed_card" with origin.card; designer rejecting EXTERNAL → "title_card"
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/cards.test.ts features/footage/media-args.test.ts features/footage/anthropic-cards.test.ts features/footage/sourcing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Add the icon font.** Copy `Phosphor-Bold.ttf` from the pinned `@phosphor-icons/web` tarball (`pnpm dlx` into the scratch dir, not a dependency) and its MIT licence; fill `CARD_ICON_CODEPOINTS` from its `style.css`.
- [ ] **Step 4: Implement** the layout, `cardArgs`, `stageCard`, the designer port and adapters, wiring, env and doctor row.
- [ ] **Step 5: Run** `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 6: Commit** — `git commit -m "feat(footage): fill the last empty shots with cards Claude designs"`

---

### Task 7: Credits and cards on the script page, docs, e2e

**Files:**

- Modify: `components/ai/footage-inspector.tsx`, `footage-inspector.test.tsx`, `voiceover-dock.tsx`, `voiceover-dock.test.tsx`, `messages.ts`, `tests/e2e/ai-video.spec.ts`, `docs/superpowers/specs/2026-11-30-ai-video-design.md`, `docs/BUSINESS_LOGIC.md`, `docs/PIPELINE.md`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`

**Interfaces:**

- Consumes: `FootageOrigin.licenceName`, `licenceUrl`, `card`, licences `pixabay`, `commons`, `designed_card` (Tasks 2, 4–6).
- Produces:
  - `needsReplacing(media: PageShotMedia): boolean` replaces `isTitleCard`: true for `title_card` and `designed_card`. The pink `StatusPill` reads "Title card" or "Designed card"; the dock's warning counts both.
  - The inspector shows, under the source link and author, `origin.licenceName` linked to `origin.licenceUrl` (plain text without a URL) for Commons.
  - Copy, en-US / pt-BR: `designedCard` "Designed card" / "Cartela criada"; licence `designed_card` "Designed by Claude from the script. Replace it with footage if you can." / "Criada pelo Claude a partir do roteiro. Troque por imagens se puder."

- [ ] **Step 1: Write the failing tests**

```ts
// components/ai/footage-inspector.test.tsx
it("credits a Commons image with its author and licence", () => {
  // origin: licence "commons", channel "Marco Leiter", channelUrl …, licenceName "CC BY-SA 4.0", licenceUrl "https://creativecommons.org/licenses/by-sa/4.0"
  expect(screen.getByRole("link", { name: "Marco Leiter" })).toBeVisible()
  expect(screen.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute("href", "https://creativecommons.org/licenses/by-sa/4.0")
})
it("flags a designed card in pink", …) // "Designed card" data-tone pink, licence line text-pink
```

```ts
// tests/e2e/ai-video.spec.ts — replace the /AI still|Title card/ check on the last scene
await expect(lastScene.getByText("Image or card")).toBeVisible()
await expect(
  lastScene.getByText(
    /Pixabay licence|Wikimedia Commons|Designed by Claude|No footage matched/
  )
).toBeVisible()
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run components/ai/footage-inspector.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** the inspector, the dock rename and the copy. End with the `docs/UX_PATTERNS.md` checklist (status as `StatusPill` with tone, no new region).
- [ ] **Step 4: Docs.**
  - Spec Sources table: tier 4 "Stock video (Pixabay by default, Pexels)"; tier 5 "Open images and designed cards: a stock photo (Ken Burns), then a Wikimedia Commons image under CC BY, CC BY-SA, CC0 or public domain, then a card Claude designs from the script" with rights "Free licences; Commons authors and licences are recorded for the credits". Non-goals: "Generated video" stays, "Only generated stills" goes. "Left to the builder": drop the image model line.
  - `BUSINESS_LOGIC.md`: invariant 10's list and the footage bullet (tier 5 order, judged, one image per scene, Ken Burns, licence filter, cards flagged, title card last); Asset origin row gains `licenceName?`, `licenceUrl?`, `card?`.
  - `PIPELINE.md` §18 steps 1, 4 and 5: Pixabay/Pexels choice, `fillStills`, cards, the new progress ranges, clamped picks.
  - `ARCHITECTURE.md`: replace the OpenAI provider line with Pixabay, Commons and the card designer.
  - `PROGRESS.md` Phase 59 "AI video open sources (ADR-0115, ADR-0116)" with one line per task, all `[x]`; open items: "A first real run: Pixabay, Commons, cards, still judging cost (B6, B7)", "Whether a CC BY-SA image in a published video needs the video's description to carry the ShareAlike notice (credits, step 6)", "Card fonts for ja/ko/zh (shared with captions, step 5)"; "Not verified" names the Pixabay, Commons and card adapters as MSW-only.
- [ ] **Step 5: Run** `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`. Expected: PASS.
- [ ] **Step 6: Commit** — `git commit -m "feat(ai): credit open images and flag designed cards on the script page"`

---

## External facts

Verified on 2026-12-01:

- Pixabay API docs: `https://pixabay.com/api/` and `/api/videos/`; `key` required; `q` ≤ 100 chars; `image_type`, `orientation` (`horizontal`), `safesearch`, `per_page` 3–200, `min_width`, `video_type` (`film`), `lang` (default `en`); image fields `pageURL`, `previewURL` (150 px, `cdn.pixabay.com`), `webformatURL` (640 px, "valid for 24 hours"), `largeImageURL` (1280 px, `pixabay.com/get/…`), `fullHDURL` and `imageURL` only with full access; video `videos.{large,medium,small,tiny}.{url,width,height,size,thumbnail}` on `cdn.pixabay.com`, `large` may be empty with size 0; 100 requests per 60 s per key, `X-RateLimit-Limit/Remaining/Reset`; responses must be cached 24 h; no permanent hotlinking of images, download them; show where results come from; "systematic mass downloads are not allowed"; errors are an HTTP status with a plain-text body (429 given).
- Pixabay Content License summary: no attribution required; commercial use and modification allowed; no standalone redistribution; no misleading use or immoral use of recognisable people; trademarks restricted.
- Commons, by live calls: `generator=search&gsrnamespace=6` with `filetype:bitmap` works; `formatversion=2` pages carry `index`; `iiurlwidth` gives `thumburl` on `thumb.wikimedia.org`, or the original on `upload.wikimedia.org` when the file is narrower; `extmetadata` returns `License` codes `cc0`, `pd`, `cc-by-2.0`, `cc-by-sa-4.0`, `cc-by-sa-3.0-ee`, plus `LicenseShortName`, `LicenseUrl`, `Artist` as HTML, `Restrictions`; thumbnails answer `200 image/jpeg` with a `content-length`.
- MediaWiki docs: `iiprop=extmetadata` is expensive, use `iiextmetadatafilter`; at most 50 scaled images per request.
- Wikimedia User-Agent policy: a descriptive UA with contact (URL or email) is required, a missing or generic one may get 403, "bot" in the string is encouraged.
- Local ffmpeg-full has `drawtext`, `zoompan`, `drawbox`, `overlay`; no SVG decoder (hence the icon font).

Not verified (assumed in the plan):

- That Pexels has paused new API keys (the user's report).
- Pixabay: `duration` is seconds; `pixabay.com/get/…` links serve directly or redirect only to `cdn.pixabay.com`; how long `largeImageURL` stays valid (24 h cache could hand out a dead link; a dead link drops the candidate); `X-RateLimit-Reset` in seconds; the status for a bad key (400 assumed); `min_width` and `safesearch` on the videos endpoint behave as on images; `lang=en` gives good results for non-English search terms; whether the 24 h cache rule is met by a per-database cache.
- Pexels: file links only on `videos.pexels.com` and `images.pexels.com`; `src.small` exists on every photo.
- Commons: request-rate tolerance for sequential calls with `maxlag=5` and the shape of a `maxlag` error; the full set of public-domain `License` codes (`pd-*`); `NonFree` values; that `Restrictions` is empty for ordinary files (seen on 9 files only).
- Legal: whether a CC BY-SA image inside a published video makes the video an adaptation that must carry BY-SA terms; how the publish credits (step 6) should word Commons attributions.
- Phosphor's bold font codepoints and that the TTF draws through ffmpeg `drawtext` (to check in Task 6 step 3).
- The quality and cost of still judging and card design with Claude on real scripts.
