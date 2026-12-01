# AI video: footage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After voicing, Nimbus fills every few seconds of the narration with footage from the most legally safe source that matches (the workspace's own recordings, Creative Commons and official YouTube channels, Pexels stock, generated stills, and a title card as the last resort), records where each shot came from, keeps up to 2 fetched alternatives per shot that the person can swap in on the script page, and holds the project at `composing` until step 5 assembles the draft.

**Architecture:** A new `features/footage/` module. The voiceover's scene timeline is cut into shot slots of at most 6 s (`shotSlots`, pure). Each tier is a `FootageSource` that returns scored `Match`es (a source range for a scene) and later fetches the chosen ones: own media from transcript search plus Claude vision on frames of the matched ranges, YouTube from one candidate pool searched with yt-dlp and judged on storyboard sprites, Pexels by search term. `assignShots` (pure) picks per slot by tier, then score, under the per-shot and per-source limits. The chosen matches and their alternatives are cut with ffmpeg into `footage` / `still` assets under `projects/<id>/media/`, probed with ffprobe and stamped with an `origin`; unfilled slots get a generated still or a title card. One transaction saves the assets and the `ai_shots` rows and moves `sourcing → composing`, where a stub fails at once and gives the AI video back (as ADR-0099 and ADR-0105 did). Cancelling after Go now returns to the script and keeps the AI video for the next Go.

**Tech Stack:** Next.js 16 App Router (Server Actions), React 19, TypeScript strict, zod, Drizzle and Postgres (PGlite in tests), `@anthropic-ai/sdk` (image blocks), `fetch` against the Pexels and OpenAI REST APIs (no SDKs), yt-dlp, system ffmpeg/ffprobe, Vitest, RTL, MSW, Playwright and axe.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` (step 4 of "Build order", plus "Sources" tiers 1–5, "Footage", "No browser, no wait", "Data model changes", "Editor", "Invariants touched"). Also closes Phase 56's follow-ups on cancel after Go, voiceover sweeping and matching the voiced script in `docs/PROGRESS.md`.

## Size and split

This step is 15 tasks, so it ships in two parts:

- **4a (Tasks 1–12)** is shippable on its own: cancel after Go, the media layout, `composing`, shot planning, tiers 1 (own media), 4 (Pexels) and 5 (stills, title cards), swap on the script page, e2e. The YouTube tiers aren't built, so no shot is marked `youtubePending`. Deploying 4a to the hosted app is safe: every Go ends failed and refunded at `composing`, as step 3 did at `sourcing`.
- **4b (Tasks 13–15)** adds tiers 2 and 3: the yt-dlp pool, storyboards through the relay, partial downloads, `youtubePending` when the browser isn't there.

Where step 4 stops: shots exist per slot with times on the narration timeline, each pointing at a fetched asset range, with alternatives. No clip, no parts, no effects, no music, no captions: that is step 5 (composition), and so is the editor's "Fetch YouTube matches" job, because the horizontal editor isn't wired to AI projects yet. Swapping happens on the script page in step 4, and step 5 moves it into the editor's shots lane.

## Global Constraints

- Tier order and rights, from the spec's Sources table: 1 own media ("the user's own", seconds **copied** into the AI project), 2 Creative Commons YouTube (CC BY), 3 official publisher channels (press-kit use), 4 stock (free licences, credit where requested), 5 AI-generated stills ("generic and illustrative only: no real people, no game characters"). Tier 6 is step 6 and never runs here. Invariant 10 stays true: every tier here has rights.
- "Each shot takes the first tier that yields a good match." Threshold `FOOTAGE.matchThreshold = 0.6`.
- Limits, verbatim: "at most N seconds per shot from one source (default 6) and at most M% of the video from any one source video (default 15%). Both live in config." (`FOOTAGE.shotMaxMs = 6_000`, `FOOTAGE.sourceMaxShare = 0.15`.)
- "A scene keeps its top 3 candidates": the chosen shot plus up to **2** alternatives, all fetched, so a swap needs no new search.
- "If nothing matches above a threshold in tiers 1–5, the shot falls through to an AI still. If image generation fails, it becomes a title card with the narration line, flagged in review."
- "Sourcing never waits for the browser." On the hosted app the relay gets **20 s** (`FOOTAGE.relayProbeMs`) to answer the first YouTube request; otherwise the YouTube tiers are skipped and the slots are marked `youtubePending` (4b).
- YouTube searches run through yt-dlp, never `search.list`. Footage spends **0** YouTube Data API units.
- Metering, verbatim: "Go counts one AI video, and that covers every model call after it: the script, storyboard vision, voice and image generation. Storyboard vision does not touch `claudeRuns`." "A run that fails before the draft gives the AI video back." Sourcing adds no usage event.
- Per-source-run bounds (config, ADR-0111/0112; the source job runs once, so one charge covers at most 3 Gos plus a person's retries): ≤ 40 Claude vision calls, ≤ 40 Pexels searches, ≤ 60 stock downloads, ≤ 40 generated stills, ≤ 12 yt-dlp pool searches, ≤ 15 YouTube downloads.
- Source audio is kept in the footage file when it has one and probed (`assets.audio_tracks`), so the render's `segmentArgs` takes its `anullsrc` path for a file without audio. Muting is step 5's.
- Any read of the voiceover goes through `aiRepository.voiceoverFor(projectId, scriptId)` with the latest approved script's id. Page reads go through `getAiProject` (workspace-checked) or a `forProject` action.
- Every new provider is an adapter plus a fake plus a `pnpm run doctor` row plus a Blocker; a missing key skips its tier, it never fails the run. Request shapes taken from docs are marked **verify before the first real run**.
- Every status change goes through `assertTransition`. Text a person reads ships in **en-US and pt-BR** in the same commit; every new `AppError` message gets its pt-BR in `lib/i18n/errors-pt-br.ts` (`lib/i18n/errors.test.ts` enforces it). Prompts to Claude and OpenAI stay English.
- `features/*` never imports `app/` or `components/`. DB, filesystem and secrets modules start with `import "server-only"`. Long work runs in the worker.
- Pages follow `docs/UX_PATTERNS.md` and end with its checklist. A phase is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:e2e` pass. One Conventional Commit per task, no AI attribution lines.

## Review Focus

1. **A scene longer than the 6 s cap, and the 300 ms pauses between scenes.** Slots cover the narration from 0 to its end with no gap and no overlap: a 13 s scene is 3 slots, each pause belongs to the scene before it, the last slot ends at `durationMs`. Task 4.
2. **One source that matches everything** (a single Pexels video found for every scene's term, or one long recording). It covers at most 15% of the video and never the same seconds twice; the next slots fall to the next source, then to stills. Task 4.
3. **No stock key, no image key, or every still refused.** Sourcing still finishes: the slots become title cards with the narration line, the inspector flags them in pink, and the run moves to `composing`. Task 10.
4. **A cancel while footage is being fetched.** Nothing is saved (no `ai_shots`, no new `footage`/`still` rows), the files already uploaded are removed, the project is back at the script with the AI video still counted once, and Go again re-sources without re-voicing. Tasks 1 and 10.
5. **Footage with and without an audio stream in one video** (a recording with audio next to a video-only YouTube cut or a silent stock clip). Each asset's `audio_tracks` says which, and `segmentArgs` gets `hasAudio` right for both. Task 5.

---

## File map

| File                                                                                                                                | Responsibility                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `features/pipeline/state-machine.ts`, `features/ai/{schema,service,metering,repository,queries}.ts`, `features/projects/service.ts` | Cancel to the script, charge carry, Go cap, `chargeRetry(step)`, `voiceoverFor` (modify) |
| `lib/storage/index.ts`, `features/pipeline/sweep-plan.ts`                                                                           | `media/` keys and their sweep (modify)                                                   |
| `features/projects/schema.ts`, `lib/db/schema.ts`, `lib/db/migrations/0036_*.sql`                                                   | `still` kind, `assets.origin`, `ai_shots` (modify, generate)                             |
| `features/pipeline/steps/compose.ts`, `features/jobs/schema.ts`, `features/pipeline/handlers.ts`                                    | `composing` and its stub (create, modify)                                                |
| `features/footage/config.ts`, `schema.ts`, `plan.ts`                                                                                | Limits, origin, slots and assignment, pure (create)                                      |
| `features/footage/media-args.ts`, `media.ts`, `sheets.ts`                                                                           | ffmpeg args (pure) and staging of footage, stills, title cards (create)                  |
| `features/footage/sources.ts`, `stock.ts`, `pexels.ts`, `fake-stock.ts`, `stock-source.ts`                                          | The `FootageSource` port; tier 4 (create)                                                |
| `features/footage/images.ts`, `openai-images.ts`, `fake-images.ts`, `fake-jpeg.ts`, `prompt.ts`                                     | Tier 5 stills (create)                                                                   |
| `features/footage/judge.ts`, `anthropic-judge.ts`, `fake-judge.ts`                                                                  | Claude vision on contact sheets (create)                                                 |
| `features/footage/own-media.ts`, `own-source.ts`                                                                                    | Tier 1 (create)                                                                          |
| `features/footage/repository.ts`, `sourcing.ts`, `service.ts`, `actions.ts`; `features/pipeline/steps/source.ts`                    | Shots, the source job, swap (create, replace)                                            |
| `features/downloads/{downloader,yt-dlp,yt-dlp-parse,relay,fake,index}.ts`                                                           | 4b: listing, details, storyboards, sections (modify)                                     |
| `features/footage/youtube.ts`, `official-channels.ts`, `youtube-source.ts`                                                          | 4b: pool, ranking, tiers 2–3 (create)                                                    |
| `components/ai/footage-inspector.tsx`, `voiceover-dock.tsx`, `script-editor.tsx`, `ai-progress.tsx`, `messages.ts`                  | Footage on the script page (create, modify)                                              |
| `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`                                | Providers, fakes, doctor rows (modify)                                                   |
| `tests/integration/ai-footage.test.ts`, `ai-voice.test.ts`, `ai-script.test.ts`; `tests/e2e/ai-video.spec.ts`                       | Integration and e2e (create, modify)                                                     |
| `docs/DECISIONS.md`, `BUSINESS_LOGIC.md`, `PIPELINE.md`, `ARCHITECTURE.md`, `UX_PATTERNS.md`, `PROGRESS.md`                         | ADR-0108 to ADR-0113 and doc updates (modify)                                            |

---

## Part 4a

### Task 1: Cancel after Go goes back to the script

**Files:**

- Modify: `features/pipeline/state-machine.ts`, `features/ai/schema.ts`, `features/ai/metering.ts` (`chargeAiVideo`), `features/ai/repository.ts`, `features/ai/service.ts` (`chargeRetry`, `startAiVideo`), `features/ai/queries.ts`, `features/projects/service.ts` (`retryProject`), `features/pipeline/steps/voice.ts`, `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md`, `docs/PIPELINE.md` (§17), `docs/DECISIONS.md`
- Test: `features/pipeline/state-machine.test.ts`, `tests/integration/ai-voice.test.ts`, `tests/integration/ai-metering.test.ts`

**Interfaces:**

- Produces:
  - `forward.voicing = ["sourcing", "awaiting_script"]`, `forward.sourcing = ["awaiting_script"]`; `cancelTarget("ai", "voicing" | "sourcing", …)` returns `"awaiting_script"`.
  - `type AiDraftStep = (typeof AI_DRAFT_STEPS)[number]` in `features/ai/schema.ts`.
  - `aiRepository(db).voiceoverFor(projectId: string, scriptId: string): Promise<AiVoiceover | undefined>`: the row only when its `scriptId` matches. `getVoiceover` is removed; every caller moves to `voiceoverFor`.
  - `aiRepository(db).moveCharge(fromScriptId: string, toScriptId: string): Promise<void>`: copies `usageEventId` to the target, stamps its `approvedAt`, clears the source's `usageEventId`.
  - `aiRepository(db).countApproved(projectId: string): Promise<number>`.
  - `chargeRetry(tx: Db, project: Project, step: AiDraftStep): Promise<void>`; `retryProject` passes its `target`.
  - `AI_GOES_PER_VIDEO = 3` and `GO_CAP_MESSAGE = "You've pressed Go 3 times on this video. Start a new video to make another."` in `features/ai/service.ts`.
  - `NARRATION_MISSING_MESSAGE = "The narration is missing for this script"` in `features/ai/service.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/state-machine.test.ts
it("cancels an AI video after Go back to its script", () => {
  for (const step of ["voicing", "sourcing"] as const) {
    expect(cancelTarget("ai", step, { hasAngles: true })).toBe(
      "awaiting_script"
    )
    expect(canTransition(step, "awaiting_script", "ai")).toBe(true)
  }
})
```

```ts
// tests/integration/ai-voice.test.ts
it("cancels voicing back to the script and keeps the AI video for the next Go", async () => {
  const { version } = await writeScript()
  await startAiVideo(db, projectId, version)
  await cancelProject(db, projectId)
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "awaiting_script",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)

  await startAiVideo(db, projectId, version)
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)

  await cancelProject(db, projectId)
  const edited = await saveScript(db, projectId, editedScenes, version)
  await startAiVideo(db, projectId, edited.version)
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  const ai = aiRepository(db)
  expect((await ai.latestScript(projectId))!.usageEventId).not.toBeNull()
  expect(
    (await ai.getScript(projectId, firstScriptId))!.usageEventId
  ).toBeNull()
})

it("resumes a cancelled sourcing without voicing again", async () => {
  await voiceToSourcing() // Go, run "voice"; the project is at sourcing
  const before = await aiRepository(db).voiceoverFor(projectId, scriptId)
  await cancelProject(db, projectId)
  const synth = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
  await startAiVideo(db, projectId, version)
  await runJobs(db, ["voice"])
  expect(synth).not.toHaveBeenCalled()
  expect(await aiRepository(db).voiceoverFor(projectId, scriptId)).toEqual(
    before
  )
  expect((await projectRepository(db).getOrThrow(projectId)).status).toBe(
    "sourcing"
  )
})

it("voices again when the voice changed after a cancel", async () => {
  await voiceToSourcing()
  await cancelProject(db, projectId)
  await setVoice(db, projectId, "elara")
  await startAiVideo(db, projectId, version)
  await runJobs(db, ["voice"])
  expect(
    (await aiRepository(db).voiceoverFor(projectId, scriptId))!.voice
  ).toBe("elara")
})

it("refuses a fourth Go on one video", async () => {
  for (let go = 0; go < 3; go++) {
    const saved = await saveScript(db, projectId, variant(go), latestVersion())
    await startAiVideo(db, projectId, saved.version)
    await cancelProject(db, projectId)
  }
  const saved = await saveScript(db, projectId, variant(3), latestVersion())
  await expect(
    startAiVideo(db, projectId, saved.version)
  ).rejects.toMatchObject({
    message:
      "You've pressed Go 3 times on this video. Start a new video to make another.",
  })
})
```

The existing "This script was already counted" test in `ai-metering.test.ts` becomes "Go on a script that is still counted resumes without a second charge" (`aiVideosThisMonth` stays 1). A retry of a failed `sourcing` with `VOICE_SYNTH=elevenlabs` and no key still succeeds (only a `voicing` retry asks for the synth).

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/pipeline/state-machine.test.ts && pnpm test:integration tests/integration/ai-voice.test.ts tests/integration/ai-metering.test.ts`
Expected: FAIL. A cancel lands at `cancelled`; the second Go is refused as already counted.

- [ ] **Step 3: Implement**

- State machine: the forward entries and `cancelTarget` above (`scripting` keeps going to `awaiting_angle`).
- `chargeAiVideo`, after the advisory lock and the script lookup: `held = await ai.chargedScript(project.id)`. `held?.id === scriptId` → return (a resume). `held` → `ai.moveCharge(held.id, scriptId)` and return, without the allowance check. Otherwise check the allowance and record, as now. The "already counted" branch goes.
- `startAiVideo`, before charging: when the latest script has no `approvedAt` and `countApproved >= AI_GOES_PER_VIDEO`, throw `CONFLICT` `GO_CAP_MESSAGE`.
- `chargeRetry(tx, project, step)`: `step === "voicing"` → `assertCanVoice()`; otherwise `voiceoverFor(project.id, script.id)` must exist, or `CONFLICT` `NARRATION_MISSING_MESSAGE`. The rest is unchanged. `retryProject` calls `chargeRetry(tx, project, target)` when `target` is an `AiDraftStep`.
- `voiceStep`, after loading the script: when `voiceoverFor(id, script.id)?.voice === voice`, log "narration already voiced", `completeStep(db, id, "sourcing", "source")` and return.
- `getAiProject` reads `ai.voiceoverFor(id, script.id)` (no script, no voiceover) and drops its own `scriptId` comparison.
- pt-BR: `GO_CAP_MESSAGE` → "Você já apertou Go 3 vezes neste vídeo. Comece um novo vídeo para fazer outro."; `NARRATION_MISSING_MESSAGE` → "A narração deste roteiro não foi encontrada".
- Docs: the AI state diagram gains `voicing --> awaiting_script: cancel` and `sourcing --> awaiting_script: cancel` and loses their `--> cancelled`; the Cancel and Billing bullets say a cancel after Go returns to the script, keeps the AI video for the next Go on this video, Go is capped at 3 per video, and an unchanged script and voice skip voicing. Add **ADR-0108: Cancelling an AI video after Go returns to the script and keeps the AI video for the next Go** (supersedes ADR-0107). Context: ADR-0107 ended such a cancel at `cancelled` with no way back but research. Decision: cancel from any step after Go lands at `awaiting_script`; the charge stays on the project and moves to the next approved script instead of a second charge; a resumed Go whose script and voice match the voiceover skips voicing; Go is capped at 3 per video so cancel-edit-Go can't re-voice for free forever. Alternatives: refund on cancel (voicing paid by us would be free to repeat); keep ADR-0107 (a person loses the video for pressing Cancel). Consequences: up to 3 narrations per AI video are paid by one charge; a cancel never refunds.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib docs tests
git commit -m "feat(ai): cancel after Go returns to the script and keeps the video"
```

---

### Task 2: AI media under `media/`, swept when unreferenced; `origin` and `still`

**Files:**

- Create: `features/footage/schema.ts`, `features/footage/schema.test.ts`
- Modify: `lib/storage/index.ts` (`storageKeys`, `SERVABLE_KEY`), `features/pipeline/sweep-plan.ts`, `features/projects/schema.ts` (`assetKinds`), `lib/db/schema.ts` (`assets.origin`), `docs/PIPELINE.md` (§8, §17), `docs/DECISIONS.md`
- Generate: `lib/db/migrations/0036_*.sql` (`pnpm db:generate`)
- Test: `features/pipeline/sweep-plan.test.ts`, `lib/storage/index.test.ts`, `tests/integration/ai-voice.test.ts`

**Interfaces:**

- Produces:
  - `storageKeys.media(projectId: string, name: string) => "projects/<id>/media/<name>"`; `storageKeys.voiceover` returns `media(projectId, "voiceover-<stamp>.m4a")`.
  - `SERVABLE_KEY = /^projects\/[\w-]+\/(?:renders\/|media\/)?[\w.-]+\.(?:mp4|mov|mkv|webm|wav|m4a|jpg)$/`.
  - `assetKinds` gains `"still"`.
  - In `features/footage/schema.ts`:

```ts
export const FOOTAGE_TIERS = [1, 2, 3, 4, 5] as const
export type FootageTier = (typeof FOOTAGE_TIERS)[number]
export const footageLicences = [
  "own",
  "cc_by",
  "official",
  "pexels",
  "generated",
  "title_card",
] as const
export type FootageLicence = (typeof footageLicences)[number]
export const footageOriginSchema = z.object({
  tier: z.literal(FOOTAGE_TIERS),
  licence: z.enum(footageLicences),
  sourceUrl: z.url().nullable(),
  title: z.string().max(300).nullable(),
  channel: z.string().max(200).nullable(),
  channelUrl: z.url().nullable(),
  // Where the asset starts in its source, for credits and for trimming later.
  sourceStartMs: z.number().int().nonnegative().nullable(),
  prompt: z.string().max(1000).optional(),
})
export type FootageOrigin = z.infer<typeof footageOriginSchema>
```

- `assets.origin: jsonb("origin").$type<FootageOrigin>()` (nullable).

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/sweep-plan.test.ts
it("sweeps AI media no asset points at, and old top-level voiceovers", () => {
  const old = NOW - SWEEP_MIN_AGE_MS.orphan
  expect(
    planSweep({
      ...base,
      files: [
        { key: "projects/p1/media/footage-a.mp4", mtimeMs: old },
        { key: "projects/p1/media/still-b.jpg", mtimeMs: old },
        { key: "projects/p1/media/footage-new.mp4", mtimeMs: NOW },
        { key: "projects/p1/voiceover-1.m4a", mtimeMs: old },
        { key: "projects/p1/voiceover-2.m4a", mtimeMs: old },
      ],
      projectIds: new Set(["p1"]),
      referencedKeys: new Set([
        "projects/p1/media/still-b.jpg",
        "projects/p1/voiceover-2.m4a",
      ]),
    })
  ).toEqual(["projects/p1/media/footage-a.mp4", "projects/p1/voiceover-1.m4a"])
})
// A busy project's media is kept, as for renders.
```

```ts
// lib/storage/index.test.ts
expect(isServableKey("projects/p1/media/footage-x.mp4")).toBe(true)
expect(isServableKey("projects/p1/media/still-x.jpg")).toBe(true)
expect(isServableKey("projects/p1/media/../source.mp4")).toBe(false)
```

```ts
// features/footage/schema.test.ts
it("refuses an origin with an unknown tier or licence", () => {
  expect(footageOriginSchema.safeParse({ ...origin, tier: 6 }).success).toBe(
    false
  )
  expect(
    footageOriginSchema.safeParse({ ...origin, licence: "fair_use" }).success
  ).toBe(false)
})
```

`ai-voice.test.ts`'s storage-key assertion becomes `/^projects\/[\w-]+\/media\/voiceover-\d+\.m4a$/`.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/pipeline/sweep-plan.test.ts lib/storage/index.test.ts features/footage && pnpm test:integration tests/integration/ai-voice.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `planSweep`: `parts[2] === "media"` is treated like `renders` (unreferenced and older than `orphan`); a three-part key matching `/^voiceover-\d+\.m4a$/` is too, so voiceovers written before this change are swept once nothing points at them.
- Schema, migration (`pnpm db:generate`; check the SQL adds one nullable `origin` column and nothing else), keys.
- Docs: PIPELINE §8 lists `media/` with `renders/`; §17 names the new key. Add **ADR-0109: AI media lives under `projects/<id>/media/` and is swept once no asset points at it**. Context: voiceovers sat at the project's top level, which the sweep never touches, and footage adds hundreds of files per video. Decision: voiceover, footage and still files go under `media/`, swept like `renders/` (unreferenced for an hour, project not busy); legacy top-level voiceovers are swept the same way; `assets.origin` records where footage came from, and `still` joins the asset kinds. Alternatives: deleting files inline only (a crash between upload and commit leaks them); one prefix per kind (more sweep rules for no gain). Consequences: a file is safe only once its asset row exists, so writers commit the row in the same step that uploads it or remove the file on failure.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib docs tests
git commit -m "feat(storage): keep AI media under media/ and sweep it when unreferenced"
```

---

### Task 3: `composing`, its stub, and the shots table

**Files:**

- Create: `features/pipeline/steps/compose.ts`, `features/footage/repository.ts`
- Modify: `features/projects/schema.ts` (`projectStatuses`), `features/jobs/schema.ts`, `features/pipeline/state-machine.ts`, `features/pipeline/handlers.ts`, `features/ai/schema.ts` (`AI_DRAFT_STEPS`, `SCRIPT_STATUSES`), `features/ai/service.ts` (`lockedScriptMessage`), `features/footage/schema.ts`, `lib/db/schema.ts`, `components/projects/status-badge.tsx`, `components/projects/messages/overview.ts`, `components/ai/messages.ts`, `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md`, `docs/PIPELINE.md`
- Generate: `lib/db/migrations/0037_*.sql`
- Test: `features/pipeline/state-machine.test.ts`, `features/ai/schema.test.ts`, `tests/integration/ai-footage.test.ts` (create)

**Interfaces:**

- Produces:
  - Status `"composing"` (running, AI only), job `"compose"` (payload `z.object({})`). `forward.sourcing = ["composing", "awaiting_script"]`, `forward.composing = ["awaiting_script"]`; cancel from `composing` → `awaiting_script`.
  - `AI_DRAFT_STEPS = ["voicing", "sourcing", "composing"]`; `AI_PIPELINE_STEPS` gains `{ id: "compose", label: "Assemble the video", statuses: ["composing"] }` after `footage`.
  - `COMPOSING_STUB_MESSAGE = "Assembling the video isn't built yet. Your footage is saved and this AI video wasn't counted."` in `steps/compose.ts`.
  - `shotsEditable(project: Pick<Project, "status" | "failedStep">): boolean` in `features/footage/schema.ts`: `status === "failed" && failedStep === "composing"`. Step 5 widens it.
  - `ShotPick = { assetId: string; startMs: number; endMs: number }` (a range in the asset's own time) in `features/footage/schema.ts`.
  - Table `ai_shots`: `id`, `project_id` (cascade), `script_id` (→ `ai_scripts`, cascade), `scene_id`, `slot` int, `start_ms`, `end_ms` (narration time), `chosen` jsonb `ShotPick`, `alternatives` jsonb `ShotPick[]`, `youtube_pending` bool default false, `edited_at` nullable, timestamps; unique `(project_id, scene_id, slot)`, index `script_id`.
  - `footageRepository(db)`: `replaceShots(projectId: string, scriptId: string, shots: NewShot[]): Promise<void>` (deletes the project's rows, inserts), `shotsFor(projectId: string, scriptId: string): Promise<AiShot[]>` ordered by `start_ms`, `getShot(projectId: string, shotId: string): Promise<AiShot | undefined>`, `swap(shotId: string, chosen: ShotPick, alternatives: ShotPick[]): Promise<void>` (sets `edited_at`), `assetIdsInUse(projectId: string): Promise<Set<string>>`.
  - `NewShot = { sceneId: string; slot: number; startMs: number; endMs: number; chosen: ShotPick; alternatives: ShotPick[]; youtubePending: boolean }`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/state-machine.test.ts — aiForward gains ["sourcing", "composing"]
it("maps composing to the compose job", () => {
  expect(jobTypeForStep("composing")).toBe("compose")
  expect(cancelTarget("ai", "composing", { hasAngles: true })).toBe(
    "awaiting_script"
  )
})
// features/ai/schema.test.ts
expect(aiPageFor("failed", "composing")).toBe("script")
```

```ts
// tests/integration/ai-footage.test.ts
it("fails composing at once and gives the AI video back", async () => {
  await goAndHoldAt("composing") // Go, then transition voicing → sourcing → composing
  await jobQueue(db).enqueue({ type: "compose", projectId })
  await runJobs(db, ["compose"])
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "failed",
    failedStep: "composing",
    error:
      "Assembling the video isn't built yet. Your footage is saved and this AI video wasn't counted.",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})

it("replaces a project's shots", async () => {
  const shots = footageRepository(db)
  await shots.replaceShots(projectId, scriptId, [shot("s1", 0), shot("s1", 1)])
  await shots.replaceShots(projectId, scriptId, [shot("s2", 0)])
  expect(
    (await shots.shotsFor(projectId, scriptId)).map((row) => row.sceneId)
  ).toEqual(["s2"])
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/pipeline/state-machine.test.ts features/ai/schema.test.ts && pnpm test:integration tests/integration/ai-footage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `compose.ts`: `beginStep(db, job.projectId, "composing")`, then throw `AppError("DEPENDENCY_MISSING", COMPOSING_STUB_MESSAGE)`. Register it; `jobStallTimeoutMs`: `compose` 5 min, `source` moves to 15 min (downloads report progress per file).
- `lockedScriptMessage`: `composing` (status or failed step) answers "This script was voiced and can't change now". `SCRIPT_STATUSES` gains `composing`. `PROJECT_TONES.composing = "lav"`.
- Copy:

| Key                                    | en-US                       | pt-BR                                                                                                     |
| -------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `overview.status.project.composing`    | Assembling the video        | Montando o vídeo                                                                                          |
| `overview.status.stepFailed.composing` | Assembling the video failed | Falha ao montar o vídeo                                                                                   |
| `aiVideo.progress.steps.compose`       | Assemble the video          | Montar o vídeo                                                                                            |
| error `COMPOSING_STUB_MESSAGE`         | (above)                     | A montagem do vídeo ainda não está pronta. Suas imagens estão salvas e este vídeo com IA não foi contado. |

- Docs: BUSINESS_LOGIC diagram gains `sourcing --> composing`, `composing --> failed`, `composing --> awaiting_script: cancel`; PIPELINE "## 19. compose (`composing`, AI videos)" describes the stub, and "Cancellation and timeouts" moves sourcing to 15 min and adds composing at 5 min. The ADR is ADR-0110 (Task 10).

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features components lib docs tests
git commit -m "feat(ai): hold a sourced AI video at composing, and store its shots"
```

---

### Task 4: Shot slots and assignment

**Files:**

- Create: `features/footage/config.ts`, `features/footage/plan.ts`, `features/footage/plan.test.ts`

**Interfaces:**

- Produces:

```ts
// config.ts
export const FOOTAGE = {
  shotMaxMs: 6_000,
  sourceMaxShare: 0.15,
  matchThreshold: 0.6,
  alternatives: 2,
  handleMs: 2_000,
  stockScore: 0.65,
  stockSearches: 40,
  stockDownloads: 60,
  stockMaxBytes: 80 * 1024 ** 2,
  stills: 40,
  visionCalls: 40,
  ownVisionCalls: 15,
  sheetFrames: 48,
  ownProjects: 20,
  ownMomentMaxMs: 20_000,
  youtubeSearches: 12,
  youtubePerSearch: 20,
  youtubeMinVideoMs: 10_000,
  youtubeMaxVideoMs: 30 * 60_000,
  youtubeMaxBytes: 300 * 1024 ** 2,
  youtubeDownloads: 15,
  relayProbeMs: 20_000,
} as const

// plan.ts
export type ShotSlot = {
  sceneId: string
  slot: number
  startMs: number
  endMs: number
}
export type Match = {
  key: string // unique per run, e.g. "pexels:123", "own:<projectId>:<startMs>"
  sourceKey: string // what the share limit counts against: a project, a video, a stock item
  tier: FootageTier
  kind: "footage" | "still"
  sceneId: string
  startMs: number // source time
  endMs: number
  score: number // 0..1
  origin: FootageOrigin
}
export type Pick = { matchKey: string; startMs: number; endMs: number } // source time
export type Assignment = {
  sceneId: string
  slot: number
  chosen: Pick | null
  alternatives: Pick[]
}
export function shotSlots(
  scenes: readonly VoicedScene[],
  durationMs: number
): ShotSlot[]
export function assignShots(input: {
  slots: readonly ShotSlot[]
  matches: readonly Match[]
  totalMs: number
  excluded?: ReadonlySet<string> // match keys that failed to fetch
}): Assignment[]
```

- [ ] **Step 1: Write the failing tests**

```ts
describe("shotSlots", () => {
  it("covers the narration without gaps, pauses going to the scene before", () => {
    const slots = shotSlots(
      [
        { sceneId: "a", startMs: 0, endMs: 13_000 },
        { sceneId: "b", startMs: 13_300, endMs: 17_000 },
      ],
      17_000
    )
    expect(slots).toEqual([
      { sceneId: "a", slot: 0, startMs: 0, endMs: 4_433 },
      { sceneId: "a", slot: 1, startMs: 4_433, endMs: 8_866 },
      { sceneId: "a", slot: 2, startMs: 8_866, endMs: 13_300 },
      { sceneId: "b", slot: 0, startMs: 13_300, endMs: 17_000 },
    ])
  })
})

describe("assignShots", () => {
  it("takes the first tier above the threshold over a better score lower down", () => {
    const [shot] = assignShots({
      slots: [slot("a", 0, 5_000)],
      matches: [
        m({ key: "stock", tier: 4, score: 0.95 }),
        m({ key: "own", tier: 1, score: 0.7 }),
      ],
      totalMs: 60_000,
    })
    expect(shot!.chosen!.matchKey).toBe("own")
    expect(shot!.alternatives.map((p) => p.matchKey)).toEqual(["stock"])
  })
  it("ignores matches under the threshold or shorter than the slot", () => {
    const [shot] = assignShots({
      slots: [slot("a", 0, 5_000)],
      matches: [
        m({ key: "weak", score: 0.59 }),
        m({ key: "short", endMs: 4_000 }),
      ],
      totalMs: 60_000,
    })
    expect(shot!.chosen).toBeNull()
  })
  it("caps one source at 15% of the video and never reuses its seconds", () => {
    const slots = Array.from({ length: 20 }, (_, i) =>
      slot(`s${i}`, i * 5_000, (i + 1) * 5_000)
    )
    const shots = assignShots({
      slots,
      matches: slots.map((s) =>
        m({
          key: `v:${s.sceneId}`,
          sourceKey: "v",
          sceneId: s.sceneId,
          startMs: 0,
          endMs: 60_000,
        })
      ),
      totalMs: 100_000,
    })
    const used = shots.filter((s) => s.chosen)
    expect(used).toHaveLength(3) // 15 s of 100 s
    expect(used.map((s) => s.chosen!.startMs)).toEqual([0, 5_000, 10_000])
  })
  it("gives a scene's slots consecutive windows of one match", () => {})
  it("offers at most 2 alternatives, from other sources, best first", () => {})
  it("uses a still match once and for any slot length", () => {})
  it("skips excluded match keys", () => {})
  it("breaks ties by key, so the same input picks the same shots", () => {})
})
```

The four last tests assert exactly what their names say, with the `m()` and `slot()` helpers above.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/plan.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

`shotSlots`: a scene spans from its `startMs` to the next scene's `startMs` (the last to `durationMs`); `n = ceil(span / shotMaxMs)`; slot `i` runs `startMs + floor(i·span/n)` to the next boundary, the last ends at the span's end. `assignShots` walks slots in order, keeping per `sourceKey` the used ranges and the used total:

```
eligible(slot) = matches for slot.sceneId, not excluded, score ≥ matchThreshold
order: tier asc, score desc, key asc
window for a footage match = first [s, s + slotLen] inside the match not overlapping that
  source's used ranges (scan from match.startMs, jumping to each overlap's end)
chosen = first eligible with a window and sourceUsed + slotLen ≤ sourceMaxShare · totalMs;
  record its range and length
still matches: window [0, slotLen], used once (by key) across the run, no share check
alternatives = next eligible matches with a window, distinct sourceKey from chosen and
  each other, up to FOOTAGE.alternatives; they reserve nothing
```

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run features/footage/plan.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/footage
git commit -m "feat(footage): cut the narration into shot slots and assign matches"
```

---

### Task 5: Staging footage, stills and title cards

**Files:**

- Create: `features/footage/media-args.ts`, `media-args.test.ts`, `features/footage/media.ts`
- Modify: `scripts/doctor.ts` (ffmpeg filter rows)
- Test: `features/footage/media-args.test.ts`, `tests/integration/footage-media.test.ts` (real ffmpeg, like the render integration tests)

**Interfaces:**

- Consumes: `storageKeys.media` (Task 2), `FootageOrigin` (Task 2), `CAPTION_TOKENS`/`oklchToRgb` (`features/captions/styles.ts`), `captionFontPath` (`features/render/fonts.ts`), `parseProbe` (`steps/probe-parse.ts`), `runFfmpeg`, `runFfprobe`, `produceFile`.
- Produces:

```ts
// media-args.ts (pure)
export function cutArgs(input: {
  input: string
  startMs: number
  endMs: number
  output: string
}): string[]
export function stillArgs(input: { input: string; output: string }): string[]
export function wrapCardLines(
  text: string,
  maxChars?: number /* 34 */,
  maxLines?: number /* 4 */
): string[]
export function titleCardArgs(input: {
  textFile: string
  font: string
  output: string
}): string[]

// media.ts (server-only)
export type StagedAsset = {
  id: string
  kind: "footage" | "still"
  storageKey: string
  mime: "video/mp4" | "image/jpeg"
  bytes: number
  durationMs: number | null
  width: number
  height: number
  fps: number | null
  codec: string | null
  audioTracks: AudioTrack[]
  origin: FootageOrigin
}
// input: a local path, or a signed URL ffmpeg reads by range
export function stageFootage(input: {
  projectId: string
  input: string
  startMs: number
  endMs: number
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
}): Promise<StagedAsset>
export function stageStill(input: {
  projectId: string
  image: Buffer | string
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
}): Promise<StagedAsset>
export function stageTitleCard(input: {
  projectId: string
  text: string
  scratch: string
  signal: AbortSignal
}): Promise<StagedAsset>
export function removeStaged(assets: readonly StagedAsset[]): Promise<void> // logs, never throws
```

Keys: `media(projectId, "footage-<id>.mp4")` and `media(projectId, "still-<id>.jpg")`, `id = newId()` (it becomes the asset row's id).

- [ ] **Step 1: Write the failing tests**

```ts
// media-args.test.ts
it("cuts, caps the width at 1080p and keeps audio only when there is some", () => {
  expect(
    cutArgs({
      input: "in.mp4",
      startMs: 2_000,
      endMs: 5_500,
      output: "out.mp4",
    })
  ).toEqual([
    "-ss",
    "2.000",
    "-t",
    "3.500",
    "-i",
    "in.mp4",
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    "scale='min(1920,iw)':-2,fps=30,format=yuv420p",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    "out.mp4",
  ])
})
it("wraps a narration line into at most 4 lines with an ellipsis", () => {
  expect(
    wrapCardLines(
      "GTA 6 ends with a twist nobody saw coming, and here is why it matters so much for the series",
      34
    )
  ).toEqual([
    "GTA 6 ends with a twist nobody saw",
    "coming, and here is why it matters",
    "so much for the series",
  ])
  expect(wrapCardLines("word ".repeat(60)).length).toBe(4)
  expect(wrapCardLines("word ".repeat(60)).at(-1)).toMatch(/…$/)
})
it("draws the card in the caption colours on a 1080p frame", () => {
  const args = titleCardArgs({
    textFile: "t.txt",
    font: "f.ttf",
    output: "c.jpg",
  })
  expect(args.join(" ")).toContain("color=c=0x")
  expect(args.join(" ")).toContain(":s=1920x1080")
  expect(args.join(" ")).toContain("drawtext=fontfile=f.ttf:textfile=t.txt")
})
```

```ts
// tests/integration/footage-media.test.ts
it("records the audio of a recording and its absence in a silent file", async () => {
  const withAudio = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 1_000,
    endMs: 4_000,
    origin,
    scratch,
    signal,
  })
  const silent = await stageFootage({
    projectId,
    input: fixtures.noAudio,
    startMs: 0,
    endMs: 2_000,
    origin,
    scratch,
    signal,
  })
  expect(withAudio.audioTracks).toHaveLength(1)
  expect(silent.audioTracks).toEqual([])
  expect(withAudio.durationMs).toBeGreaterThan(2_950)
  expect(withAudio.durationMs).toBeLessThan(3_050)
  expect(withAudio.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/footage-[\w-]+\.mp4$/
  )
  // the render takes the anullsrc path for the silent one
  expect(
    segmentArgs({
      input: "x",
      part,
      source: {
        width: silent.width,
        height: silent.height,
        hasAudio: silent.audioTracks.length > 0,
      },
      frame,
      encoder,
      output: "y",
    }).join(" ")
  ).toContain("anullsrc")
})
it("makes a 1920×1080 title card", async () => {
  const card = await stageTitleCard({
    projectId,
    text: "Scene one",
    scratch,
    signal,
  })
  expect(card).toMatchObject({
    kind: "still",
    mime: "image/jpeg",
    width: 1920,
    height: 1080,
  })
  expect(card.origin).toMatchObject({ tier: 5, licence: "title_card" })
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/media-args.test.ts && pnpm test:integration tests/integration/footage-media.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `titleCardArgs`: `-f lavfi -i color=c=0x<foreground>:s=1920x1080:d=1 -vf drawtext=fontfile=<font>:textfile=<file>:fontcolor=0x<background>:fontsize=72:line_spacing=18:x=(w-text_w)/2:y=(h-text_h)/2 -frames:v 1 -q:v 3 <out>`, colours from `CAPTION_TOKENS.foreground` / `.background` through `oklchToRgb`, font `captionFontPath("nunito-sans")` (use the id `fonts.ts` defines for Nunito Sans). The text goes through a file so no escaping is needed.
- `stillArgs`: `-i <in> -vf scale='min(1920,iw)':-2 -frames:v 1 -q:v 3 <out.jpg>`.
- Each `stage*` runs ffmpeg inside `produceFile`, and inside the same callback `runFfprobe` on the output before it is uploaded; `parseProbe` gives width, height, fps, codec, duration and `audioTracks` (stills: `durationMs: null`, `fps: null`). Bytes from `storage.stat`.
- Doctor: the ffmpeg filter rows gain `drawtext`, `tile` and `untile` as `warn` ("AI video footage needs …").

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/footage scripts tests
git commit -m "feat(footage): stage footage, stills and title cards with their probe"
```

---

### Task 6: Tier 4, Pexels behind a `StockLibrary` port

**Files:**

- Create: `features/footage/sources.ts`, `stock.ts`, `pexels.ts`, `pexels.test.ts`, `fake-stock.ts`, `stock-source.ts`, `stock-source.test.ts`
- Modify: `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `docs/PROGRESS.md` (Blocker B6), `docs/DECISIONS.md`

**Interfaces:**

- Consumes: `Match`, `FOOTAGE` (Task 4), `stageFootage`, `stageStill`, `StagedAsset` (Task 5).
- Produces:

```ts
// sources.ts — every tier implements this; the orchestrator (Task 10) only knows the port
export type MatchInput = {
  project: AiProject
  scenes: readonly Scene[]
  scratch: string
  signal: AbortSignal
  onProgress: (done: number, total: number) => void
}
export type FetchedWindow = { asset: StagedAsset; offsetMs: number } // asset time = source time - offsetMs
export interface FootageSource {
  readonly id: "own" | "youtube" | "stock"
  matches(input: MatchInput): Promise<{ matches: Match[]; skipped: boolean }>
  fetch(input: {
    match: Match
    windows: readonly { startMs: number; endMs: number }[]
    projectId: string
    scratch: string
    signal: AbortSignal
  }): Promise<FetchedWindow[]> // aligned with windows
}

// stock.ts
export type StockVideo = {
  id: string
  pageUrl: string
  durationMs: number
  fileUrl: string
  width: number
  height: number
  author: string
  authorUrl: string
}
export type StockPhoto = {
  id: string
  pageUrl: string
  fileUrl: string
  width: number
  height: number
  author: string
  authorUrl: string
}
export interface StockLibrary {
  readonly id: "pexels" | "fake"
  videos(query: string, signal?: AbortSignal): Promise<StockVideo[]>
  photos(query: string, signal?: AbortSignal): Promise<StockPhoto[]>
  download(fileUrl: string, file: string, signal?: AbortSignal): Promise<void> // refuses past FOOTAGE.stockMaxBytes
}
export function getStockLibrary(): StockLibrary | null // null when STOCK_FOOTAGE=pexels and no key

// stock-source.ts
export function stockSource(library: StockLibrary): FootageSource
```

- Env: `STOCK_FOOTAGE: z.enum(["pexels", "fake"]).default("pexels")`, `PEXELS_API_KEY: z.string().min(1).optional()`. Tests and Playwright set `STOCK_FOOTAGE=fake`; the fake copies `FAKE_DOWNLOAD_FILE`.

- [ ] **Step 1: Write the failing tests**

```ts
// pexels.test.ts (MSW)
it("searches landscape videos and picks the smallest mp4 at least 1280 wide", async () => {
  server.use(
    http.get("https://api.pexels.com/v1/videos/search", ({ request }) => {
      const url = new URL(request.url)
      expect(request.headers.get("authorization")).toBe("key")
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        query: "race car",
        orientation: "landscape",
        size: "medium",
        per_page: "10",
      })
      return HttpResponse.json({ videos: [pexelsVideo] })
    })
  )
  expect(await new PexelsLibrary("key").videos("race car")).toEqual([
    {
      id: "123",
      pageUrl: "https://www.pexels.com/video/123/",
      durationMs: 14_000,
      fileUrl: "https://videos.pexels.com/1280.mp4",
      width: 1280,
      height: 720,
      author: "Ana",
      authorUrl: "https://www.pexels.com/@ana",
    },
  ])
})
it("answers a 429 as EXTERNAL so the run stops searching stock", async () => {})
```

```ts
// stock-source.test.ts (fake library, real ffmpeg skipped by stubbing stageFootage)
it("searches each distinct first term once, within the budget", async () => {
  const library = new FakeStockLibrary(file)
  const videos = vi.spyOn(library, "videos")
  const { matches } = await stockSource(library).matches(
    input([scene("a", ["gta"]), scene("b", ["GTA"]), scene("c", ["heist"])])
  )
  expect(videos.mock.calls.map(([query]) => query)).toEqual(["gta", "heist"])
  expect(matches.filter((m) => m.sceneId === "b").map((m) => m.key)).toEqual(
    matches.filter((m) => m.sceneId === "a").map((m) => m.key)
  )
  expect(matches[0]).toMatchObject({
    tier: 4,
    kind: "footage",
    score: 0.65,
    startMs: 0,
    origin: { licence: "pexels", channel: "Fake author" },
  })
})
it("falls back to photos as still matches when a term has no videos", async () => {})
it("fetches one asset per stock video, shared by every window", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/pexels.test.ts features/footage/stock-source.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `PexelsLibrary` (**verify before the first real run**): `GET https://api.pexels.com/v1/videos/search?query&orientation=landscape&size=medium&per_page=10` and `GET https://api.pexels.com/v1/search?query&orientation=landscape&per_page=10`, header `Authorization: <key>`. Video file: `video_files` with `file_type === "video/mp4"`, the smallest `width ≥ 1280`, else the widest. Photo file: `src.large2x`. Page and author from `url`, `user.name`, `user.url`. Non-2xx → `AppError("EXTERNAL", "Pexels refused the search", { retryable: false })`. Limits are 200 requests an hour and 20,000 a month.
- `stockSource.matches`: per scene, the first search term (lowercased, trimmed); a term with no videos tries the scene's second term once. Distinct terms only, up to `FOOTAGE.stockSearches` requests per run. Each video becomes a `Match` per scene that searched its term (`key`/`sourceKey` `pexels:<id>`, tier 4, `0..durationMs`, score `stockScore`); with no videos, photos become `still` matches (`pexels-photo:<id>`, score `stockScore - 0.05`). Origin: tier 4, licence `pexels`, `sourceUrl` the page, `title: null`, `channel` the author, `channelUrl` the author page, `sourceStartMs: 0`. An `EXTERNAL` from the library stops further searches and keeps what it found.
- `stockSource.fetch`: downloads the file once (≤ `stockDownloads` per run), stages it whole with `stageFootage(0..durationMs)` (photos: `stageStill`), and returns the same asset with `offsetMs: 0` for every window.
- `FakeStockLibrary(file)`: 4 videos `fake-1`…`fake-4` per query, `durationMs: 20_000` (the gameplay fixture's length), author "Fake author"; no videos when the query contains `nostock`, then 2 photos; `download` copies the file (a photo download renders `fakeJpeg`, Task 7).
- Doctor row `stock`: fake → ok; no key → warn "AI video stock footage needs PEXELS_API_KEY"; with a key, one `videos/search?query=nature&per_page=1` and the `X-Ratelimit-Remaining` header in the detail.
- Blocker **B6**: "no Pexels or OpenAI key: `PEXELS_API_KEY` and `OPENAI_API_KEY` are unset, so stock footage and generated stills run on fakes and the adapters are tested against MSW only. `pnpm run doctor` warns until they are set. Verify before the first real run: Pexels' response fields and limits, OpenAI's image model id, sizes and moderation error."
- Add **ADR-0111: Pexels for stock footage and OpenAI Images for stills** (the stills half is filled in by Task 7). Context: the spec leaves both providers to the builder. Decision: tier 4 is Pexels only for now: one key gives videos and photos, its licence allows free use without required attribution (credit the creator and link Pexels when possible, which the origin keeps for step 6's credits), and its limit (200 an hour) fits a run capped at 40 searches. Pixabay waits until Pexels leaves gaps on real runs. Alternatives: Pixabay too (a second key and adapter for the same tier before we know we need it); Storyblocks or Getty (paid per clip). Consequences: two runs in the same hour can hit 80 of the 200 requests; a 429 ends that run's stock searches early.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib scripts tests playwright.config.ts .env.example docs
git commit -m "feat(footage): stock footage from Pexels behind a port"
```

---

### Task 7: Tier 5, generated stills behind an `ImageGenerator` port

**Files:**

- Create: `features/footage/images.ts`, `openai-images.ts`, `openai-images.test.ts`, `fake-images.ts`, `fake-jpeg.ts`, `prompt.ts`, `prompt.test.ts`
- Modify: `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `docs/DECISIONS.md` (ADR-0111)

**Interfaces:**

- Produces:

```ts
export interface ImageGenerator {
  readonly id: "openai" | "fake"
  generate(prompt: string, signal?: AbortSignal): Promise<Buffer> // JPEG bytes
}
export function getImageGenerator(): ImageGenerator | null // null without a key
export function stillPrompt(input: { topic: string; visual: string }): string
export function fakeJpeg(width: number, height: number): Promise<Buffer> // ffmpeg, cached per size
```

- Env: `IMAGE_GENERATOR: z.enum(["openai", "fake"]).default("openai")`, `OPENAI_API_KEY` optional, `OPENAI_IMAGE_MODEL: z.string().min(1).default("gpt-image-2.6-flare")`. Tests and Playwright set `IMAGE_GENERATOR=fake`.

- [ ] **Step 1: Write the failing tests**

```ts
// prompt.test.ts
it("keeps stills generic: no people, characters, logos or text", () => {
  const prompt = stillPrompt({
    topic: "GTA 6",
    visual: "A sunset over a coastal city",
  })
  expect(prompt).toContain("A sunset over a coastal city")
  expect(prompt).toContain(
    "No real people, no recognisable characters, logos, brands or game footage, and no text."
  )
  expect(prompt.length).toBeLessThanOrEqual(1000)
})
```

```ts
// openai-images.test.ts (MSW)
it("asks for one landscape JPEG and decodes it", async () => {
  server.use(
    http.post(
      "https://api.openai.com/v1/images/generations",
      async ({ request }) => {
        expect(request.headers.get("authorization")).toBe("Bearer key")
        expect(await request.json()).toEqual({
          model: "gpt-image-2.6-flare",
          prompt: "p",
          n: 1,
          size: "1536x1024",
          quality: "medium",
          output_format: "jpeg",
        })
        return HttpResponse.json({
          data: [{ b64_json: Buffer.from("jpg").toString("base64") }],
        })
      }
    )
  )
  expect(
    (
      await new OpenAiImages("key", "gpt-image-2.6-flare").generate("p")
    ).toString()
  ).toBe("jpg")
})
it("answers a moderation refusal as VALIDATION", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/prompt.test.ts features/footage/openai-images.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `stillPrompt`: `Editorial illustration for a YouTube video about ${topic}: ${visual}. Generic and illustrative. No real people, no recognisable characters, logos, brands or game footage, and no text.`, truncated to 1000 characters.
- `OpenAiImages` (**verify before the first real run**: the model id, that `1536x1024` and `output_format` are accepted, the moderation error code): `POST https://api.openai.com/v1/images/generations`, bearer key, the body in the test; `data[0].b64_json` decoded. A 400 whose `error.code` is `moderation_blocked` → `AppError("VALIDATION", "The image was refused")`; any other non-2xx → `EXTERNAL`; a missing `b64_json` → `EXTERNAL`.
- `FakeImageGenerator`: `fakeJpeg(1536, 1024)` for any prompt; a prompt containing `fail` throws `EXTERNAL` (lets tests reach title cards).
- Doctor row `stills`: fake → ok; no key → warn "AI video stills need OPENAI_API_KEY"; with a key, `GET https://api.openai.com/v1/models/<model>` must answer 200.
- ADR-0111 gains: tier 5 is OpenAI Images (`gpt-image-2.6-flare` by default, `OPENAI_IMAGE_MODEL`), 1536×1024 at medium quality, at most 40 per video (about US$0.60–2 at the published per-image rates, to measure). Alternatives: Imagen through the Gemini API (a Google Cloud project, which B4's audit is about); Flux on a GPU host (one more vendor and billing). Consequences: the model id and price are from docs; the cap means a long video can end with title cards that the person replaces.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib scripts tests playwright.config.ts .env.example docs
git commit -m "feat(footage): generated stills behind an image generator port"
```

---

### Task 8: Claude vision judges contact sheets

**Files:**

- Create: `features/footage/judge.ts`, `anthropic-judge.ts`, `anthropic-judge.test.ts`, `fake-judge.ts`, `sheets.ts`, `sheets.test.ts`, `budget.ts`, `budget.test.ts`
- Modify: `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `docs/DECISIONS.md`

**Interfaces:**

- Consumes: `createClient`, `requestJson` (`features/highlights/anthropic.ts`; `content` takes image blocks).
- Produces:

```ts
// budget.ts
export type Budget = {
  take(): boolean
  readonly used: number
  readonly left: number
}
export function createBudget(limit: number): Budget

// sheets.ts (pure)
export const SHEET_COLUMNS = 8
export const SHEET_TILE = { width: 160, height: 90 }
export function rangeSheetArgs(input: {
  input: string
  startMs: number
  endMs: number
  frames: number
  output: string
}): { args: string[]; frames: number[] } // frames: source ms of each tile, row-major
export function framesToRange(
  frames: readonly number[],
  first: number,
  last: number
): { startMs: number; endMs: number } | null

// judge.ts
export type ContactSheet = { image: Buffer; frames: number[] }
export type JudgeScene = { sceneId: string; visual: string; narration: string }
export type JudgeMatch = {
  sceneId: string
  startMs: number
  endMs: number
  score: number
}
export interface ShotJudge {
  readonly id: "anthropic" | "fake"
  judge(
    input: {
      title: string
      sheet: ContactSheet
      scenes: readonly JudgeScene[]
    },
    signal?: AbortSignal
  ): Promise<JudgeMatch[]>
}
export function getShotJudge(): ShotJudge | null // null without Claude
```

- `MatchInput` (Task 6) gains `judge: ShotJudge | null` and `vision: Budget`; the stock source ignores both.
- Env: `SHOT_JUDGE: z.enum(["anthropic", "fake"]).default("anthropic")`; tests and Playwright set `fake`.

- [ ] **Step 1: Write the failing tests**

```ts
// sheets.test.ts
it("samples evenly inside the range and tiles 8 across", () => {
  const { args, frames } = rangeSheetArgs({
    input: "in.mp4",
    startMs: 10_000,
    endMs: 22_000,
    frames: 12,
    output: "s.jpg",
  })
  expect(frames).toEqual([
    10_500, 11_500, 12_500, 13_500, 14_500, 15_500, 16_500, 17_500, 18_500,
    19_500, 20_500, 21_500,
  ])
  expect(args.join(" ")).toContain(
    "fps=1,scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=8x2"
  )
})
it("turns frame indices into a source range ending at the next frame", () => {
  expect(framesToRange([0, 1_000, 2_000, 3_000], 1, 2)).toEqual({
    startMs: 1_000,
    endMs: 3_000,
  })
  expect(framesToRange([0, 1_000], 1, 1)).toEqual({
    startMs: 1_000,
    endMs: 2_000,
  })
  expect(framesToRange([0, 1_000], 2, 1)).toBeNull()
})
// budget.test.ts
it("stops at its limit", () => {
  const budget = createBudget(2)
  expect([budget.take(), budget.take(), budget.take()]).toEqual([
    true,
    true,
    false,
  ])
  expect(budget.used).toBe(2)
})
```

```ts
// anthropic-judge.test.ts (MSW against the Messages API, like features/ai's writer tests)
it("sends the sheet as an image and maps frames back to times", async () => {
  // Claude answers { matches: [{ sceneId: "a", firstFrame: 2, lastFrame: 4, score: 0.8 }, { sceneId: "zz", ... }] }
  expect(
    await judge.judge({
      title: "t",
      sheet: { image, frames: [0, 1_000, 2_000, 3_000, 4_000, 5_000] },
      scenes: [scene("a")],
    })
  ).toEqual([{ sceneId: "a", startMs: 2_000, endMs: 5_000, score: 0.8 }])
  expect(sentBody.messages[0].content[0]).toMatchObject({
    type: "image",
    source: { type: "base64", media_type: "image/jpeg" },
  })
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/sheets.test.ts features/footage/budget.test.ts features/footage/anthropic-judge.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `rangeSheetArgs`: `step = (endMs - startMs) / frames`; frame `i` at `startMs + step·(i + 0.5)`, rounded; args `-ss <start> -t <len> -i <in> -vf fps=<1000/step>,scale=…,pad=…,tile=8x<ceil(frames/8)> -frames:v 1 -q:v 4 <out>`.
- `AnthropicShotJudge`: `requestJson` with `effort: "medium"`, `maxTokens: 2_000`, the system prompt below, `content: [image block, text block]`, schema `z.object({ matches: z.array(z.object({ sceneId: z.string(), firstFrame: z.number().int(), lastFrame: z.number().int(), score: z.number().min(0).max(1) })) })`. Unknown scene ids and ranges `framesToRange` refuses are dropped. No usage is recorded.

```
You pick B-roll for a narrated YouTube video. The image is a grid of frames from one
video, numbered from 0, left to right, then top to bottom. For each scene, find the
longest run of consecutive frames that shows what the scene's visual describes, and
score how well it fits from 0 (unrelated) to 1 (exactly that). Skip a scene with no
fitting frames. Never pick frames with burned-in text, a face cam or a watermark over
most of the picture.
```

The text block lists the video title and each scene as `<sceneId>: <visual> — "<narration>"`.

- `FakeShotJudge`: every scene gets `framesToRange(frames, 0, min(5, frames.length - 1))` with score 0.7, unless the title contains `nomatch` (then none).
- Add **ADR-0112: Claude vision judges one contact sheet per candidate, at most 40 calls a video**. Context: footage must match a scene's visual description, and the spec counts storyboard vision inside Go's AI video. Decision: a candidate range or video is shown to Claude as one 8-column sheet of up to 48 frames at 160×90 (≤ 1280×540, roughly 1k image tokens) with every scene that ranked it; one call returns a frame range and a score per scene. A video gets at most 40 calls (`FOOTAGE.visionCalls`), 15 of them for the workspace's own media; candidates past the budget aren't judged and can't be chosen. Calls record no `claude_run`. Alternatives: one call per scene (hundreds of calls for a 15-minute script); text-only matching on titles (picks the wrong seconds). Consequences: about 40 × 3k tokens a video, to measure on the first real run; a 15-minute video judges fewer candidates per scene than a 5-minute one.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib tests playwright.config.ts .env.example docs
git commit -m "feat(footage): judge contact sheets against scenes with Claude vision"
```

---

### Task 9: Tier 1, the workspace's own recordings

**Files:**

- Create: `features/footage/own-media.ts`, `own-media.test.ts`, `features/footage/own-source.ts`
- Test: `features/footage/own-media.test.ts`, `tests/integration/ai-footage.test.ts`

**Interfaces:**

- Consumes: `FootageSource`, `MatchInput` (Task 6), `ShotJudge`, `Budget`, `rangeSheetArgs` (Task 8), `stageFootage` (Task 5), `FOOTAGE` (Task 4).
- Produces:

```ts
// own-media.ts (pure)
export type OwnTranscript = {
  projectId: string
  name: string
  durationMs: number
  segments: readonly Segment[]
}
export type OwnMoment = {
  projectId: string
  startMs: number
  endMs: number
  sceneIds: string[]
  hits: number
}
export function searchTokens(text: string): string[] // lowercase, accents stripped, words of 3+ letters or any digit run
export function findOwnMoments(
  scenes: readonly Scene[],
  sources: readonly OwnTranscript[],
  perScene?: number /* 3 */
): OwnMoment[]
// own-source.ts (server-only)
export function ownMediaSource(db: Db): FootageSource
```

- [ ] **Step 1: Write the failing tests**

```ts
// own-media.test.ts
it("finds a scene's term in a recording's speech, accent and case blind", () => {
  const moments = findOwnMoments(
    [scene("a", ["Grand Theft Auto"]), scene("b", ["missão"])],
    [
      own("p1", [
        seg("so grand theft auto is back", 60_000, 64_000),
        seg("a MISSAO final", 90_000, 93_000),
      ]),
    ]
  )
  expect(moments).toEqual([
    {
      projectId: "p1",
      startMs: 59_000,
      endMs: 65_000,
      sceneIds: ["a"],
      hits: 1,
    },
    {
      projectId: "p1",
      startMs: 88_500,
      endMs: 94_500,
      sceneIds: ["b"],
      hits: 1,
    },
  ])
})
it("merges overlapping moments in one recording and keeps 3 per scene, most hits first", () => {})
it("never makes a moment longer than 20 s or past the recording's ends", () => {})
```

```ts
// tests/integration/ai-footage.test.ts
it("matches the workspace's own recording and copies the chosen seconds", async () => {
  await seedRecording({
    workspaceId,
    file: fixtures.wide,
    words: "the heist starts now",
  })
  const { matches } = await ownMediaSource(db).matches(
    input({
      scenes: [scene("a", ["heist"])],
      judge: new FakeShotJudge(),
      vision: createBudget(15),
    })
  )
  expect(matches[0]).toMatchObject({
    tier: 1,
    kind: "footage",
    sceneId: "a",
    score: 0.7,
    origin: { licence: "own", sourceUrl: null },
  })
})
it("doesn't search other workspaces' recordings or AI projects", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/own-media.test.ts && pnpm test:integration tests/integration/ai-footage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `findOwnMoments`: a scene term matches a segment when all its tokens are in the segment's tokens. A moment is the segment padded so it lasts at least `shotMaxMs` (centred, clamped to the recording), capped at `ownMomentMaxMs`; overlapping moments of one recording merge (scene ids united, hits summed). Per scene keep the 3 with most hits (ties: earlier first).
- `ownMediaSource.matches`: the workspace's `stream` projects in `ready_for_review`, `rendering` or `done` with a transcript and a source asset, newest first, up to `FOOTAGE.ownProjects`. Without a judge it returns no matches. Moments are judged in order of hits while `vision.take()` and fewer than `ownVisionCalls` were used: a sheet over the moment from the project's proxy if there is one, else its source (input path `storage.localCopyCost(bytes) === 0 ? localCopy : readUrl ?? localCopy`, so S3 is read by range), 12 frames. Each `JudgeMatch` becomes a match `own:<projectId>:<startMs>`, `sourceKey` the project id. Origin: tier 1, licence `own`, `title` the project name, the rest null, `sourceStartMs` set at fetch.
- `fetch`: for each window, `stageFootage` from the source asset over `[start - handleMs, end + handleMs]` clamped, `offsetMs` that clamped start.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/footage tests
git commit -m "feat(footage): find shots in the workspace's own recordings"
```

---

### Task 10: The source job

**Files:**

- Create: `features/footage/sourcing.ts`, `features/footage/sourcing.test.ts`
- Replace: `features/pipeline/steps/source.ts` (the stub)
- Modify: `features/pipeline/detail.ts`, `components/ai/ai-progress.tsx`, `components/ai/messages.ts`, `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md` (invariant 10, AI video), `docs/PIPELINE.md` (§18), `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`
- Test: `tests/integration/ai-footage.test.ts`, `features/pipeline/detail.test.ts`

**Interfaces:**

- Consumes: everything above.
- Produces:

```ts
export type SourcingDetail = {
  kind: "source"
  phase: "own" | "youtube" | "stock" | "stills" | "saving"
  done: number
  total: number
}
export type Sourced = {
  assets: StagedAsset[]
  shots: NewShot[]
  byTier: Record<FootageTier | "card", number>
}
export async function sourceFootage(input: {
  project: AiProject
  scenes: readonly Scene[]
  voiceover: AiVoiceover
  sources: readonly FootageSource[] // in tier order
  images: ImageGenerator | null
  judge: ShotJudge | null
  scratch: string
  signal: AbortSignal
  report: (detail: SourcingDetail, progress: number) => void
}): Promise<Sourced>
export async function saveFootage(
  db: Db,
  project: AiProject,
  scriptId: string,
  sourced: Sourced
): Promise<void>
```

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-footage.test.ts — all fakes, real ffmpeg
it("fills every slot from stock, stills and title cards, then holds at composing", async () => {
  await goAndVoice() // fake writer's 5-minute script, fake voice
  await runJobs(db, ["source", "compose"])
  const project = await projectRepository(db).getOrThrow(projectId)
  expect(project).toMatchObject({ status: "failed", failedStep: "composing" })
  const voiced = (await aiRepository(db).voiceoverFor(projectId, scriptId))!
  const shots = await footageRepository(db).shotsFor(projectId, scriptId)
  expect(shots).toHaveLength(shotSlots(voiced.scenes, voiced.durationMs).length)
  const assets = new Map(
    (await assetRepository(db).listForProject(projectId)).map((a) => [a.id, a])
  )
  const tiers = shots.map(
    (shot) => assets.get(shot.chosen.assetId)!.origin!.licence
  )
  expect(tiers).toContain("pexels")
  expect(tiers).toContain("generated")
  for (const shot of shots) {
    const asset = assets.get(shot.chosen.assetId)!
    expect(asset.kind === "footage" || asset.kind === "still").toBe(true)
    expect(shot.chosen.endMs - shot.chosen.startMs).toBe(
      shot.endMs - shot.startMs
    )
    for (const alt of shot.alternatives)
      expect(assets.has(alt.assetId)).toBe(true)
  }
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})

it("ends in title cards when there is no stock and every still fails", async () => {
  useEnv({ STOCK_FOOTAGE: "pexels", PEXELS_API_KEY: undefined })
  await goAndVoice({ topic: "fail" }) // FakeImageGenerator refuses
  await runJobs(db, ["source"])
  const shots = await footageRepository(db).shotsFor(projectId, scriptId)
  const assets = await assetRepository(db).listForProject(projectId)
  expect(
    new Set(
      shots.map(
        (s) => assets.find((a) => a.id === s.chosen.assetId)!.origin!.licence
      )
    )
  ).toEqual(new Set(["title_card"]))
  expect((await projectRepository(db).getOrThrow(projectId)).status).toBe(
    "composing"
  )
})

it("saves nothing and removes its files when cancelled while fetching", async () => {
  await goAndVoice()
  const download = FakeStockLibrary.prototype.download
  vi.spyOn(FakeStockLibrary.prototype, "download").mockImplementationOnce(
    async function (this: FakeStockLibrary, ...args) {
      await cancelProject(db, projectId)
      return download.apply(this, args)
    }
  )
  await runJobs(db, ["source"])
  expect((await projectRepository(db).getOrThrow(projectId)).status).toBe(
    "awaiting_script"
  )
  expect(await footageRepository(db).shotsFor(projectId, scriptId)).toEqual([])
  expect(
    (await assetRepository(db).listForProject(projectId)).map((a) => a.kind)
  ).toEqual(["voiceover"])
  expect(
    (await getStorage().list(`projects/${projectId}/media`)).filter(
      (k) => !k.includes("voiceover")
    )
  ).toEqual([])
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})

it("a sourcing retry replaces the footage and doesn't voice again", async () => {})
it("fails without a retry when the latest script has no narration", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/ai-footage.test.ts && pnpm vitest run features/pipeline/detail.test.ts`
Expected: FAIL. `source` still fails with the stub message.

- [ ] **Step 3: Implement**

- `sourceStep`: `beginStep(db, id, "sourcing")`; `aiProjectOrThrow`; the latest script must be approved ("Press Go on the script first"); `voiceoverFor(id, script.id)` or `AppError("CONFLICT", NARRATION_MISSING_MESSAGE)` (not retryable); sources `[ownMediaSource(db), ...(stock ? [stockSource(stock)] : [])]` (4b adds YouTube between them); `sourceFootage`, `throwIfAborted`, `saveFootage`; log `byTier`, vision calls, stock searches and stills.
- `sourceFootage`:
  1. `slots = shotSlots(voiceover.scenes, voiceover.durationMs)`; only scenes present in the voiceover are sourced. `vision = createBudget(FOOTAGE.visionCalls)`.
  2. Each source's `matches` in order, reporting its phase; an error other than `CANCELLED` is logged and the source contributes nothing.
  3. Up to 3 rounds: `assignShots`; fetch every chosen pick, then alternatives, grouped by match (one `fetch` per match with all its windows); a failed fetch adds the match key to `excluded` and the round repeats for the slots that lost their pick. Alternatives that fail are dropped, not retried.
  4. Slots still empty: one still per scene (shared by its slots, `ShotPick` `0..slotLen`) while `stills` budget lasts, prompted with `stillPrompt({ topic: brief.topic, visual })`, origin tier 5 `generated` with the prompt; a refused or failed still, or no generator, gives a `stageTitleCard(scene.narration)` per scene.
  5. Picks map to asset time: `startMs - offsetMs`. Progress: own 5–30, youtube 30–60, stock 60–80 (fetching included), stills 80–95, saving 95.
  6. On any throw, `removeStaged` everything staged so far, then rethrow.
- `saveFootage`: one transaction creates every staged asset (with `origin`), `replaceShots`, deletes the project's `footage`/`still` assets not used by the new shots (their keys removed after the commit, logging failures), and `completeStep(tx, id, "composing", "compose")`. If the transaction throws, `removeStaged(sourced.assets)` and rethrow, so a cancel that lands first saves nothing.
- Detail schema `{ kind: "source", phase, done, total }`; `AiProgress` shows the running phase:

| Key                                 | en-US                   | pt-BR                         |
| ----------------------------------- | ----------------------- | ----------------------------- |
| `aiVideo.progress.sourcing.own`     | Searching your videos   | Buscando nos seus vídeos      |
| `aiVideo.progress.sourcing.youtube` | Searching YouTube       | Buscando no YouTube           |
| `aiVideo.progress.sourcing.stock`   | Searching stock footage | Buscando em bancos de imagens |
| `aiVideo.progress.sourcing.stills`  | Generating stills       | Gerando imagens               |
| `aiVideo.progress.sourcing.saving`  | Saving the footage      | Salvando as imagens           |
| `aiVideo.progress.count` (exists)   | · 3 of 12               | · 3 de 12                     |

- Remove `SOURCING_STUB_MESSAGE` and its pt-BR.
- Docs: PIPELINE §18 rewritten as the steps above; ARCHITECTURE lists `features/footage` (ports: `FootageSource`, `StockLibrary`, `ImageGenerator`, `ShotJudge`); BUSINESS_LOGIC's AI video section gains the tier walk, limits, alternatives, fallbacks, and that a sourcing retry re-sources without voicing; invariant 10 gains: "AI video footage comes only from tiers with rights (the workspace's own media, Creative Commons BY, official publisher channels, Pexels, generated stills), and every footage asset records its origin. (`features/footage`)". Add **ADR-0110: Footage is sourced per shot slot, tier by tier, and step 4 holds at `composing`** (supersedes ADR-0105's stub). Context: step 4 replaces the sourcing stub; composition is step 5. Decision: slots of at most 6 s cut from the voiceover's scene timeline; each `FootageSource` returns scored matches; `assignShots` takes the first tier above 0.6, under the 6 s and 15% limits; the chosen shot and up to 2 alternatives are fetched, cut with 2 s handles, probed and stamped with an origin; empty slots get a generated still per scene, then a title card. `ai_shots` keeps them on the narration timeline, and the source job moves to `composing`, whose step-4 stub fails at once and refunds, as ADR-0099 and ADR-0105 did. Tier 3's workspace allowlist joins tier 6's settings in step 6; tier 3 uses the checked-in official list only. Alternatives: building clip parts now (step 5 owns the clip, its effects and music); lazy alternatives fetched on swap (a swap would need a job and the browser). Consequences: a sourcing retry re-fetches everything; a 15-minute video can end with title cards when stock and stills run out; step 5 replaces only the compose handler.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck && pnpm check:guidelines`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features components lib docs tests
git commit -m "feat(footage): source every shot of a voiced AI video"
```

---

### Task 11: Footage on the script page, and swap

**Files:**

- Create: `features/footage/service.ts`, `features/footage/actions.ts`, `components/ai/footage-inspector.tsx`, `components/ai/footage-inspector.test.tsx`
- Modify: `features/ai/queries.ts`, `components/ai/voiceover-dock.tsx` (+ test), `components/ai/script-editor.tsx`, `components/ai/messages.ts`, `lib/i18n/errors-pt-br.ts`, `docs/UX_PATTERNS.md`, `docs/BUSINESS_LOGIC.md`
- Test: `tests/integration/ai-footage.test.ts`, `tests/integration/ai-queries.test.ts`, component tests

**Interfaces:**

- Produces:
  - `chooseShot(db: Db, projectId: string, shotId: string, assetId: string): Promise<void>`: under the project's row lock; `!shotsEditable(project)` → `CONFLICT` "Footage can only change once it's found"; unknown shot → `NOT_FOUND` "Shot not found"; `assetId` not among its alternatives → `VALIDATION` "Pick one of this shot's alternatives". The picked alternative becomes `chosen` and the old `chosen` takes its place in `alternatives`.
  - `chooseShotAction(projectId: unknown, shotId: unknown, assetId: unknown)` with `forProject`, revalidating `/ai/<id>/script`.
  - On `AiProjectPage`: `shots: PageShot[] | null` (null unless the voiceover and the shots belong to the latest script) and `shotsEditable: boolean`:

```ts
export type PageShotMedia = {
  assetId: string
  url: string
  kind: "footage" | "still"
  startMs: number
  endMs: number
  origin: FootageOrigin
}
export type PageShot = {
  id: string
  sceneId: string
  slot: number
  startMs: number
  endMs: number
  youtubePending: boolean
  edited: boolean
  chosen: PageShotMedia
  alternatives: PageShotMedia[]
}
```

- `VoiceoverDock` gains `shots?: readonly PageShot[]`; `FootageInspector({ shots, editable, onChoose })` takes the selected scene's shots.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-footage.test.ts
it("swaps a shot for one of its alternatives", async () => {
  await sourcedToComposingFailure()
  const [shot] = await footageRepository(db).shotsFor(projectId, scriptId)
  const alt = shot!.alternatives[0]!
  await chooseShot(db, projectId, shot!.id, alt.assetId)
  const after = await footageRepository(db).getShot(projectId, shot!.id)
  expect(after!.chosen).toEqual(alt)
  expect(after!.alternatives).toContainEqual(shot!.chosen)
  expect(after!.editedAt).not.toBeNull()
  await expect(
    chooseShot(db, projectId, shot!.id, "elsewhere")
  ).rejects.toMatchObject({ message: "Pick one of this shot's alternatives" })
})
it("refuses a swap while footage is being found", async () => {})
it("answers NOT_FOUND for another workspace's shot through the action", async () => {})
```

```tsx
// footage-inspector.test.tsx
it("shows the source, its tier and licence, and swaps on Use this", async () => {
  const onChoose = vi.fn()
  render(<FootageInspector shots={[pexelsShot]} editable onChoose={onChoose} />)
  expect(screen.getByText("Stock")).toBeVisible()
  expect(screen.getByText("Pexels licence: free to use")).toBeVisible()
  expect(screen.getByRole("link", { name: /Fake author/ })).toHaveAttribute(
    "href",
    "https://www.pexels.com/@fake"
  )
  await userEvent.click(screen.getAllByRole("button", { name: "Use this" })[0]!)
  expect(onChoose).toHaveBeenCalledWith(
    pexelsShot.id,
    pexelsShot.alternatives[0]!.assetId
  )
})
it("flags a title card in pink and disables Use this when not editable", () => {})
// voiceover-dock.test.tsx
it("draws a Footage lane with a block per shot that selects its scene", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/ai && pnpm test:integration tests/integration/ai-footage.test.ts tests/integration/ai-queries.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- UI, following the editor and the existing dock: the dock gets a **Footage** lane above Voice (`TimelineTrack` blocks at each shot's narration time, a 16:9 thumbnail per block: `<img>` for stills, a muted `<video preload="metadata">` at `#t=<start>` for footage, mounted in view only as step 1's shot thumbnails are), clicking a block selects its scene. The inspector gains a **Footage** section after Voice for the selected scene: per slot, the thumbnail, the tier as a `StatusPill`, the title linked to `sourceUrl` (external, `rel="noreferrer"`), the channel linked to `channelUrl`, the licence line, then "Alternatives" with each one's thumbnail, pill, title and a ghost "Use this" button (disabled unless `shotsEditable`, with the reason under it). A swap is optimistic and shows a toast on refusal, as the voice picker does. No new `components/ui` part. Test hooks the e2e relies on: the inspector section is a `<section>` labelled by its "Footage" heading (role `region`), each slot's chosen media sits in `data-slot="shot-chosen"`, and each dock block is a button named "Shot {n}".
- Copy (`aiVideo.footage.*`):

| Key                  | en-US                                              | pt-BR                                             | Tone    |
| -------------------- | -------------------------------------------------- | ------------------------------------------------- | ------- |
| `title`              | Footage                                            | Imagens                                           |         |
| `lane`               | Footage                                            | Imagens                                           |         |
| `tier.1`             | Your video                                         | Seu vídeo                                         | mint    |
| `tier.2`             | Creative Commons                                   | Creative Commons                                  | lav     |
| `tier.3`             | Official channel                                   | Canal oficial                                     | sky     |
| `tier.4`             | Stock                                              | Banco de imagens                                  | neutral |
| `tier.5`             | AI still                                           | Imagem gerada por IA                              | amber   |
| `titleCard`          | Title card                                         | Cartela de texto                                  | pink    |
| `licence.own`        | Yours                                              | Seu                                               |         |
| `licence.cc_by`      | CC BY: credited in the description                 | CC BY: crédito na descrição                       |         |
| `licence.official`   | Press-kit use from the publisher's channel         | Uso de divulgação do canal da publisher           |         |
| `licence.pexels`     | Pexels licence: free to use                        | Licença Pexels: uso gratuito                      |         |
| `licence.generated`  | Generated illustration                             | Ilustração gerada                                 |         |
| `licence.title_card` | No footage matched. Replace it before you approve. | Nenhuma imagem combinou. Troque antes de aprovar. |         |
| `alternatives`       | Alternatives                                       | Alternativas                                      |         |
| `use`                | Use this                                           | Usar esta                                         |         |
| `locked`             | Footage can change once it's found.                | As imagens podem mudar depois de encontradas.     |         |
| `shot`               | Shot {n}                                           | Imagem {n}                                        |         |

Errors in pt-BR: "Footage can only change once it's found" → "As imagens só podem mudar depois de encontradas"; "Shot not found" → "Imagem não encontrada"; "Pick one of this shot's alternatives" → "Escolha uma das alternativas desta imagem".

- Docs: UX_PATTERNS' AI video section gains the Footage lane and the inspector's Footage section, as above; BUSINESS_LOGIC gains the swap rule.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm check:guidelines && pnpm lint`
Expected: PASS. Go through the UX patterns checklist for the script page.

- [ ] **Step 5: Commit**

```bash
git add features components lib docs tests
git commit -m "feat(ai): show each scene's footage and swap it on the script page"
```

---

### Task 12: End to end and the 4a phase entry

**Files:**

- Modify: `tests/e2e/ai-video.spec.ts`, `docs/PROGRESS.md`

- [ ] **Step 1: Change the spec's tail after Go**

Rename the test "researches, scripts, voices and sources an AI video". After Go:

```ts
await expect(
  page.locator("main").getByText("Assembling the video failed")
).toBeVisible({ timeout: 120_000 })
await expect(
  page.getByText(/Assembling the video isn't built yet/)
).toBeVisible()
await page.reload()
const footage = page.getByRole("region", { name: "Footage" })
await page
  .getByRole("list", { name: "Scenes" })
  .getByRole("listitem")
  .first()
  .click()
await expect(footage.getByText("Stock").first()).toBeVisible()
await expect(
  footage.getByText("Pexels licence: free to use").first()
).toBeVisible()
const before = await footage
  .locator("[data-slot=shot-chosen] a")
  .first()
  .getAttribute("href")
await footage.getByRole("button", { name: "Use this" }).first().click()
await expect(
  footage.locator("[data-slot=shot-chosen] a").first()
).not.toHaveAttribute("href", before!)
await page.reload()
await expect(
  footage.locator("[data-slot=shot-chosen] a").first()
).not.toHaveAttribute("href", before!)
const dock = page.getByRole("region", { name: "Voiceover" })
await expect(dock.getByRole("button", { name: /^Shot / }).first()).toBeVisible()
await page
  .getByRole("list", { name: "Scenes" })
  .getByRole("listitem")
  .last()
  .click()
await expect(footage.getByText(/AI still|Title card/).first()).toBeVisible()
await expectNoSeriousA11yViolations(page)
```

Keep the voiceover dock checks and the plan page's "1 of 1 left this month". Raise `test.setTimeout` to `240_000`.

- [ ] **Step 2: Run it and check it passes**

Run: `pnpm test:e2e tests/e2e/ai-video.spec.ts`
Expected: PASS.

- [ ] **Step 3: Update `docs/PROGRESS.md`**

- Phase 56: check off "Step 4 replaces the footage stub…", "Cancel after Go should land somewhere resumable…", "Voiceover files under `projects/<id>/` aren't swept…" and "Steps 4 and 5 must match the voiced transcript to `ai_voiceovers.scriptId`…" (step 5 keeps the transcript half: reworded "step 5's captions read the transcript only with `voiceoverFor`").
- Add "Phase 57: AI video footage, part 1 (ADR-0108 to ADR-0112)" with one checked line per task 1–11, and unchecked:
  - "YouTube tiers 2 and 3 (part 2)"
  - "Composition replaces the compose stub (step 5); until then every Go ends failed and refunded at composing"
  - "Swap and trim in the editor's shots lane, and the shot keys (step 5)"
  - "Tier 3's workspace allowlist and its settings (step 6)"
  - "A first real run: Pexels, OpenAI stills, Claude vision cost per video (B6)"
  - "Pixabay as a second stock library if Pexels leaves gaps"
- Under "Not verified": the Pexels and OpenAI adapters, tested against MSW only; whether Claude's frame ranges fit the scenes on real footage.

- [ ] **Step 4: Run the full gate**

Run: `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e docs/PROGRESS.md
git commit -m "test(e2e): AI video from Go to sourced footage and a swap"
```

---

## Part 4b

### Task 13: YouTube footage through the Downloader

**Files:**

- Modify: `features/downloads/downloader.ts`, `yt-dlp.ts`, `yt-dlp-parse.ts`, `relay.ts` (`RelayDownloader`, `FallbackDownloader`, `UnavailableRelay`), `fake.ts`, `index.ts` (`getDownloader` gains `firstPickupMs`)
- Create: `features/downloads/__fixtures__/details-storyboard.json`
- Test: `features/downloads/yt-dlp.test.ts`, `features/downloads/downloads.test.ts`, `tests/integration/relay-download-step.test.ts`

**Interfaces:**

- Produces on `Downloader`:

```ts
export type Storyboard = { width: number; height: number; columns: number; rows: number; sheets: { url: string; durationMs: number }[] }
export type VideoDetails = { videoId: string; title: string; durationMs: number | null; channelId: string | null; channelHandle: string | null; channelTitle: string | null; license: string | null; storyboard: Storyboard | null }
export type SectionFile = { file: string; offsetMs: number } // file time 0 is source time offsetMs
listing(url: string, limit: number, signal?: AbortSignal): Promise<SearchHit[]>
details(videoId: string, signal?: AbortSignal): Promise<VideoDetails>
fetchImage(url: string, signal?: AbortSignal): Promise<Buffer> // ytimg.com only
downloadSection(input: { videoId: string; startMs: number; endMs: number; dir: string; signal?: AbortSignal }): Promise<SectionFile>
```

- `parseDetails(json: string): VideoDetails` in `yt-dlp-parse.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// yt-dlp.test.ts
it("parses a video's licence, channel and its largest storyboard up to 320 wide", () => {
  expect(parseDetails(readFixture("details-storyboard.json"))).toMatchObject({
    license: "Creative Commons Attribution license (reuse allowed)",
    channelHandle: "@RockstarGames",
    storyboard: {
      width: 160,
      height: 90,
      columns: 5,
      rows: 5,
      sheets: expect.arrayContaining([
        {
          url: expect.stringMatching(/^https:\/\/i\.ytimg\.com\//),
          durationMs: 50_000,
        },
      ]),
    },
  })
})
it("downloads only the section, video only, accurate at the cut", async () => {
  // spy on runProcess
  await downloader.downloadSection({
    videoId: "abc",
    startMs: 61_000,
    endMs: 67_500,
    dir,
  })
  expect(args).toEqual(
    expect.arrayContaining([
      "--format",
      "bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]",
      "--download-sections",
      "*61.000-67.500",
      "--force-keyframes-at-cuts",
    ])
  )
})
it("lists a search results URL as hits", async () => {})
```

```ts
// relay-download-step.test.ts (fake extension client)
it("fetches a storyboard sheet through the relay and decodes it", async () => {})
it("downloads a whole video-only file once per job for several sections", async () => {
  const a = await relay.downloadSection({
    videoId: "abc",
    startMs: 0,
    endMs: 5_000,
    dir,
  })
  const b = await relay.downloadSection({
    videoId: "abc",
    startMs: 30_000,
    endMs: 35_000,
    dir,
  })
  expect(a).toEqual({ file: b.file, offsetMs: 0 })
  expect(transferTasks()).toHaveLength(partsOf(fileBytes))
})
it("refuses a video over 300 MB before transferring", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/downloads && pnpm test:integration tests/integration/relay-download-step.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `YtDlpDownloader` (**verify before the first real run**: that yt-dlp lists search-result and channel-search URLs with `--flat-playlist`, the storyboard `sb*` formats' fields, and `license`): `listing` runs `--flat-playlist --dump-single-json --skip-download --playlist-end <limit> <url>` through `parseSearch`; `details` runs `--dump-single-json --skip-download https://www.youtube.com/watch?v=<id>`; storyboards are the formats whose `format_note` is `storyboard`, the widest at most 320 px, each `fragments[]` entry a sheet (`url`, `duration` × 1000); `fetchImage` is a plain `fetch` after `isRelayHost`-style host check for `ytimg.com`; `downloadSection` uses `FOOTAGE_FORMAT = "bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]"`, `--download-sections *<s>-<e> --force-keyframes-at-cuts`, output `section-<id>-<startMs>.%(ext)s`, `offsetMs = startMs`.
- `RelayDownloader`: `listing` and `details` through `throughProxy` like `search`; `fetchImage` is `session.fetch({ method: "GET", url, headers: {}, body: null })`, base64-decoded, refused unless `isRelayHost`. `downloadSection` resolves `FOOTAGE_RELAY_FORMAT = "bv*[height<=720][vcodec^=avc1]/bv*[height<=720]"`, refuses past `FOOTAGE.youtubeMaxBytes`, and transfers it once per job and video into `dir/yt-<id>.<ext>` (a `Map` on the instance), returning `offsetMs: 0`. Extract the open/transfer/read steps `download` uses into a private `transferFormats(session, formats, dir)` both call. `--download-sections` isn't used through the relay, because media travels as transfer tasks, not through the proxy.
- `FallbackDownloader` routes all four through `attempt("https://www.youtube.com/", …)`; `UnavailableRelay` throws `relayUnavailable()` from each.
- `FakeDownloader`: `listing` returns 3 hits `yt-cc-1`…`yt-cc-3` (20 s each) for a URL with `sp=EgIwAQ`, else 2 hits `yt-official-1`, `yt-official-2`; `details` gives the CC licence for `yt-cc-*`, `channelHandle: "@RockstarGames"` for `yt-official-*`, and a storyboard of one 5×5 sheet at `https://i.ytimg.com/sb/fake/0.jpg` covering 20 s; `fetchImage` returns `fakeJpeg(800, 450)`; `downloadSection` copies `FAKE_DOWNLOAD_FILE`, `offsetMs: 0`.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/downloads tests
git commit -m "feat(downloads): list, inspect and cut YouTube footage, relayed on hosted"
```

---

### Task 14: The YouTube pool and storyboard matching

**Files:**

- Create: `features/footage/youtube.ts`, `youtube.test.ts`, `official-channels.ts`, `youtube-source.ts`
- Modify: `features/footage/sheets.ts` (+ test)
- Test: `features/footage/youtube.test.ts`, `features/footage/sheets.test.ts`, `tests/integration/ai-footage.test.ts`

**Interfaces:**

- Consumes: Task 13's `Downloader` methods, `FootageSource`, `ShotJudge`, `Budget`, `stageFootage`.
- Produces:

```ts
// youtube.ts (pure)
export const CC_FILTER = "EgIwAQ%253D%253D"
export function ccSearchUrl(query: string): string // https://www.youtube.com/results?search_query=<q>&sp=EgIwAQ%253D%253D
export function channelSearchUrl(handle: string, query: string): string // https://www.youtube.com/<handle>/search?query=<q>
export function poolQueries(
  scenes: readonly Scene[],
  topic: string,
  max: number
): string[]
export function rankPool(
  scenes: readonly Scene[],
  pool: readonly SearchHit[],
  perScene?: number /* 3 */
): Map<string, string[]> // videoId → sceneIds
export function judgeOrder(
  ranked: ReadonlyMap<string, readonly string[]>
): { videoId: string; sceneIds: string[] }[]
export function isCcLicence(license: string | null): boolean
// official-channels.ts
export type OfficialChannel = { handle: string; name: string; topics: string[] }
export const OFFICIAL_CHANNELS: readonly OfficialChannel[]
export function officialChannelsFor(
  topic: string,
  max?: number /* 3 */
): OfficialChannel[]
// sheets.ts
export function storyboardFrames(
  storyboard: Storyboard,
  max: number
): { sheet: number; index: number; atMs: number }[]
export function storyboardSheetArgs(input: {
  sheets: string[]
  storyboard: Storyboard
  picks: readonly { sheet: number; index: number }[]
  output: string
}): string[]
// youtube-source.ts
export function youtubeSource(
  downloader: Downloader,
  options: { relayed: boolean }
): FootageSource
```

- [ ] **Step 1: Write the failing tests**

```ts
// youtube.test.ts
it("asks the most shared search terms first, after the topic", () => {
  expect(
    poolQueries(
      [
        scene("a", ["heist", "Vice City"]),
        scene("b", ["vice city"]),
        scene("c", ["beach"]),
      ],
      "GTA 6",
      3
    )
  ).toEqual(["GTA 6", "vice city", "heist"])
})
it("ranks pool videos per scene by shared words, and judges the most wanted first", () => {
  const ranked = rankPool(
    [scene("a", ["heist"]), scene("b", ["heist crew"])],
    [
      hit("v1", "The heist crew trailer"),
      hit("v2", "Beach drive"),
      hit("v3", "Heist gameplay"),
    ]
  )
  expect(ranked).toEqual(
    new Map([
      ["v1", ["a", "b"]],
      ["v3", ["a", "b"]],
    ])
  )
  expect(judgeOrder(ranked).map((c) => c.videoId)).toEqual(["v1", "v3"])
})
it("knows a CC BY licence", () => {
  expect(
    isCcLicence("Creative Commons Attribution license (reuse allowed)")
  ).toBe(true)
  expect(isCcLicence(null)).toBe(false)
})
it("matches official channels by topic", () => {
  expect(officialChannelsFor("GTA 6 ending").map((c) => c.handle)).toEqual([
    "@RockstarGames",
  ])
})
// sheets.test.ts
it("samples storyboard frames evenly across the sheets with their times", () => {
  expect(
    storyboardFrames(
      board({ columns: 5, rows: 5, sheets: [50_000, 50_000] }),
      4
    )
  ).toEqual([
    { sheet: 0, index: 6, atMs: 12_000 },
    { sheet: 0, index: 18, atMs: 36_000 },
    { sheet: 1, index: 6, atMs: 62_000 },
    { sheet: 1, index: 18, atMs: 86_000 },
  ])
})
it("untiles the sheets, keeps the picked frames and tiles them 8 across", () => {
  expect(
    storyboardSheetArgs({
      sheets: ["s0.jpg", "s1.jpg"],
      storyboard: board(),
      picks: [
        { sheet: 0, index: 6 },
        { sheet: 1, index: 18 },
      ],
      output: "o.jpg",
    }).join(" ")
  ).toContain("untile=5x5,select='eq(n\\,6)+eq(n\\,43)',scale=160:90,tile=8x1")
})
```

```ts
// tests/integration/ai-footage.test.ts
it("finds Creative Commons and official matches on storyboards and fetches only those seconds", async () => {
  const source = youtubeSource(new FakeDownloader(fixtures.wide), {
    relayed: false,
  })
  const { matches, skipped } = await source.matches(
    input({ scenes, judge: new FakeShotJudge(), vision: createBudget(40) })
  )
  expect(skipped).toBe(false)
  expect(matches.find((m) => m.key === "yt:yt-cc-1")).toMatchObject({
    tier: 2,
    origin: {
      licence: "cc_by",
      sourceUrl: "https://www.youtube.com/watch?v=yt-cc-1",
    },
  })
  expect(matches.find((m) => m.key === "yt:yt-official-1")).toMatchObject({
    tier: 3,
    origin: { licence: "official", channel: "Rockstar Games" },
  })
})
it("drops a CC-filtered hit whose own licence isn't Creative Commons", async () => {})
it("stops judging when the vision budget runs out", async () => {})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/youtube.test.ts features/footage/sheets.test.ts && pnpm test:integration tests/integration/ai-footage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `poolQueries`: the topic, then search terms by how many scenes use them (case-insensitive, ties by first appearance), up to `max`. Tier 2 gets `FOOTAGE.youtubeSearches / 2` CC queries; tier 3 gets the official channels matching the brief's topic (`officialChannelsFor`, up to 3) with the 2 top queries each; the total stays within `youtubeSearches`.
- `storyboardFrames`: with `total` frames across the sheets (`columns × rows` each, a sheet's frames spread evenly over its `durationMs`), pick global index `floor(total / n · (i + 0.5))` for `i < n = min(max, total)`; `atMs` is the sheet's start plus `index × sheetDurationMs / (columns × rows)`. `storyboardSheetArgs` reads the sheets as an image sequence (`-framerate 1 -i`), `untile=<columns>x<rows>`, selects the picked global indices, scales to 160×90 and tiles 8 across.
- `rankPool`: shared `searchTokens` (Task 9) between a hit's title and the scene's terms plus visual; zero shared → not ranked; per scene the best 3. `judgeOrder`: most scenes first, ties by first appearance.
- `OFFICIAL_CHANNELS`, seeded (**handles and topics unverified; check each channel page before the first real run**): `@RockstarGames` (gta, grand theft auto, red dead, rockstar), `@Nintendo` (nintendo, mario, zelda, pokemon, switch), `@PlayStation` (playstation, ps5, god of war, spider-man, the last of us), `@Xbox` (xbox, halo, forza, gears of war), `@Ubisoft` (ubisoft, assassin's creed, far cry), `@EA` (ea sports, fifa, fc 25, battlefield, the sims), `@bethesda` (bethesda, fallout, elder scrolls, doom, starfield), `@CapcomUSA` (capcom, resident evil, street fighter, monster hunter), `@riotgames` (league of legends, valorant, riot), `@FortniteGame` (fortnite), `@Minecraft` (minecraft), `@CallofDuty` (call of duty, warzone). Handles, not channel ids: yt-dlp searches a channel by handle, and the resolved `channelId` goes in the origin. A hit counts as tier 3 only when its details' `channelHandle` matches the configured handle.
- `youtubeSource.matches`: run the pool searches with `listing` (≤ `youtubePerSearch` each), dedupe, drop hits under `youtubeMinVideoMs`, over `youtubeMaxVideoMs`, or without a duration; `rankPool`, then `judgeOrder` while `vision.take()`: `details` (tier 2 needs `isCcLicence`, tier 3 the handle match; otherwise skip without spending), `storyboardFrames(sb, FOOTAGE.sheetFrames)`, `fetchImage` for the sheets that hold the picked frames, `storyboardSheetArgs` into one JPEG, `judge`. Matches `yt:<videoId>`, `sourceKey` the video id. Origin: tier 2 `cc_by` or tier 3 `official`, `sourceUrl` the watch URL, title, `channel` the channel title, `channelUrl` `https://www.youtube.com/<handle or channel/id>`. A relay failure (`RELAY_UNAVAILABLE`) on the first listing returns `{ matches: [], skipped: true }`; later in the run, it stops the tier and returns what it judged with `skipped: true`.
- `youtubeSource.fetch`: at most `youtubeDownloads` videos per run; per window `downloadSection` over the window plus handles, then `stageFootage` over `[start - offsetMs, …]` of that file, `offsetMs` the window's clamped start. A relay failure here throws, so the orchestrator excludes the match and re-assigns.
- Contact sheet input frames' times are the storyboard times, so `framesToRange` gives source ms directly.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/footage tests
git commit -m "feat(footage): match YouTube footage from a pool on its storyboards"
```

---

### Task 15: YouTube in the source job, `youtubePending`, and the 4b phase entry

**Files:**

- Modify: `features/footage/youtube.ts` (`pendingSlots`), `features/footage/sourcing.ts`, `features/pipeline/steps/source.ts`, `components/ai/footage-inspector.tsx` (+ test), `components/ai/messages.ts`, `tests/e2e/ai-video.spec.ts`, `docs/PIPELINE.md`, `docs/BUSINESS_LOGIC.md`, `docs/UX_PATTERNS.md`, `docs/DECISIONS.md`, `docs/PROGRESS.md`
- Test: `features/footage/youtube.test.ts`, `tests/integration/ai-footage.test.ts`, `tests/e2e/ai-video.spec.ts`

**Interfaces:**

- Produces: `pendingSlots(input: { slots: readonly ShotSlot[]; matches: readonly Match[]; final: readonly Assignment[]; matchesByKey: ReadonlyMap<string, Match>; youtubeSkipped: boolean }): Set<string>` (slot keys `<sceneId>:<slot>`): every slot when YouTube was skipped; otherwise a slot whose best eligible match before fetching was tier 2 or 3 and whose final pick isn't.

- [ ] **Step 1: Write the failing tests**

```ts
// youtube.test.ts
it("marks every slot pending when YouTube was skipped", () => {})
it("marks a slot whose YouTube match couldn't be fetched", () => {
  expect(
    pendingSlots({
      slots: [a0, b0],
      matches: [yt("a"), stock("a"), stock("b")],
      final: [
        { ...a0, chosen: stockPick },
        { ...b0, chosen: stockPick },
      ],
      matchesByKey,
      youtubeSkipped: false,
    })
  ).toEqual(new Set(["a:0"]))
})
```

```ts
// tests/integration/ai-footage.test.ts
it("never waits for the browser: skips YouTube and marks the shots pending", async () => {
  const offline = {
    id: "youtube",
    matches: async () => ({ matches: [], skipped: true }),
    fetch: async () => [],
  } satisfies FootageSource
  const started = Date.now()
  const sourced = await sourceFootage({
    ...base,
    sources: [
      ownMediaSource(db),
      offline,
      stockSource(new FakeStockLibrary(file)),
    ],
  })
  expect(Date.now() - started).toBeLessThan(60_000)
  expect(sourced.shots.every((shot) => shot.youtubePending)).toBe(true)
})
it("gives the relay 20 seconds and no more on the hosted app", async () => {
  // getDownloader({ relayUserId, jobId, firstPickupMs: FOOTAGE.relayProbeMs }) with no extension polling
  // → the first listing throws RELAY_UNAVAILABLE within 25 s (fake timers) and the source reports skipped
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/footage/youtube.test.ts && pnpm test:integration tests/integration/ai-footage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `sourceStep`: the sources become `[own, youtubeSource(getDownloader({ relayUserId: project.importedBy, jobId: job.id, logger, firstPickupMs: FOOTAGE.relayProbeMs }), { relayed: relaysYouTube() }), stock]`; relay tasks left by the job are deleted when it ends, as research does.
- `sourceFootage` keeps the pre-fetch assignment and sets `youtubePending` on each `NewShot` from `pendingSlots`.
- Inspector: a shot with `youtubePending` shows a neutral `StatusPill` "Better match on YouTube" with the note under it. Fetching it is step 5's editor action, so there is no button yet.

| Key                           | en-US                                                                  | pt-BR                                                                       |
| ----------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `aiVideo.footage.pending`     | Better match on YouTube                                                | Melhor opção no YouTube                                                     |
| `aiVideo.footage.pendingNote` | YouTube wasn't searched because Nimbus wasn't open with the extension. | O YouTube não foi buscado porque o Nimbus não estava aberto com a extensão. |

- e2e: with the fake downloader YouTube runs locally, so scene 1's chosen shot is now "Creative Commons" with a link to `https://www.youtube.com/watch?v=yt-cc-1`; the swap and the stills checks stay.
- Docs: PIPELINE §18 gains the YouTube phase; BUSINESS_LOGIC the tiers 2–3 rules and `youtubePending`; UX_PATTERNS the pending pill. Add **ADR-0113: YouTube footage comes from one pool per video, judged on storyboards, and never waits for the browser**. Context: tiers 2 and 3 need YouTube search, frames and downloads, which go through the creator's browser on the hosted app (ADR-0096), and the Data API quota can't pay for searches. Decision: up to 12 yt-dlp searches per video (CC-filtered results, and the official channels matching the topic, by handle), candidates ranked per scene on their titles, then judged on storyboard sprites fetched as relay `fetch` tasks (no extension change: `ytimg.com` is already allowed and bodies are base64); direct runs download only the chosen seconds with `--download-sections`, while relayed runs transfer one video-only ≤ 720p file per video (≤ 300 MB, ≤ 15 videos) and cut on the worker, since relayed media travels as transfer tasks; the relay gets 20 s to answer before the tiers are skipped and every shot is marked `youtubePending`. Footage spends no Data API units. "Fetch YouTube matches" is step 5's editor job. Alternatives: `search.list` (100 units a search); waiting for the browser (breaks "Go and walk away"); asking the extension for byte ranges of a section (needs a format-aware extension update and a store review). Consequences: relayed runs move whole videos for a few seconds of footage, so the per-video caps matter; the storyboard format fields, the search URL listing and the official handles are unverified until a real run.
- PROGRESS: "Phase 58: AI video footage, part 2 (ADR-0113)" with one line per task 13–15, and unchecked: "Fetch YouTube matches from the editor (step 5)", "Real storyboards, CC search and section downloads through the relay", "Check the official channel handles". Phase 57's "YouTube tiers 2 and 3 (part 2)" is checked.

- [ ] **Step 4: Run the full gate**

Run: `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add features components tests docs
git commit -m "feat(footage): YouTube tiers in sourcing, without waiting for the browser"
```
