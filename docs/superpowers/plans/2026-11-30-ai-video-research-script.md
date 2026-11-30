# AI video: research and script Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person opens "AI video" in the sidebar, enters a topic, an optional angle, a length and a language, and Nimbus researches YouTube outliers, proposes 3 angles, writes a script to the length target from the picked angle, lets the person edit it scene by scene, and on Go counts one AI video and hands off to voicing (built in step 3).

**Architecture:** An AI video is a project with `kind = "ai"` and a `brief`. Its statuses (`researching → awaiting_angle → scripting → awaiting_script → voicing`) live in the same state machine, which now takes the project's kind for re-runs and cancels. Research and scripting are worker jobs (`research`, `write_script`) behind two ports with fakes: YouTube search through yt-dlp (`Downloader.search`, relayed on hosted instances) and Claude (`AiWriter`). The YouTube Data API is only used for `videos.list`, `channels.list` and `playlistItems.list`. Outlier scoring, the scene model and the length estimate are pure. Pages live under `/ai`; `/projects/[id]` redirects AI projects there.

**Tech Stack:** Next.js 16 App Router (Server Actions, `redirect`, `revalidatePath`), React 19, TypeScript strict, zod, Drizzle and Postgres (PGlite in tests), `@anthropic-ai/sdk` with `betaZodOutputFormat`, yt-dlp, Vitest, RTL, MSW, Playwright and axe.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` (step 2 of "Build order", plus "Metering", "Research", "Script", "Data model changes"). Also closes the three "Before step 2" items of Phase 54 in `docs/PROGRESS.md`.

## Global Constraints

- New project statuses: `researching`, `awaiting_angle`, `scripting`, `awaiting_script`, `voicing`. Running ones (`researching`, `scripting`, `voicing`) get retry and cancel like existing steps; `awaiting_*` are waiting states. Every change goes through `assertTransition`.
- Length targets: **5, 10 or 15 minutes**. Speech rate about **150 words a minute**, adjusted per language (`SPEECH_RATES`, task 6). Scenes are about **3–8 s** of narration. At most **300** scenes (`CLIP_MAX_PARTS_HORIZONTAL`).
- Research searches go through **yt-dlp `ytsearch`**, never `search.list`. The Data API is used only for `videos.list`, `channels.list` and `playlistItems.list` (1 unit each), booked against `YOUTUBE_DAILY_QUOTA` with the existing `spendQuota`.
- Outlier score = a video's views divided by its channel's median recent-upload views, both age-corrected. Pure and unit tested.
- Metering, verbatim from the spec: `PLANS[*].aiVideos` is Free 1, Creator 4, Studio 15, Admin unlimited, counted per calendar month (UTC). The first research run counts one `claudeRuns`; up to **2** re-runs per project are free, after that each re-run counts again. Go counts one AI video, which covers every later model call (writing the script counts nothing). A run that fails before the draft gives the AI video back; a cancel after Go doesn't. Free is capped at **5-minute** videos.
- Every read and write is scoped to the viewer's workspace through the project (`assertProjectAccess`, `forProject`); a foreign id, or a stream project's id on an AI action, answers `NOT_FOUND`.
- Text a person reads ships in **en-US and pt-BR** in the same commit. Every new `AppError` message gets its pt-BR in `lib/i18n/errors-pt-br.ts` (or a pattern in `lib/i18n/errors.ts` when it carries a value); `lib/i18n/errors.test.ts` enforces it. Prompts to Claude stay English.
- `features/*` never imports from `app/` or `components/`. DB modules start with `import "server-only"`. Long work runs in the worker; actions only validate, write and enqueue.
- Every new page follows `docs/UX_PATTERNS.md` and ends with its checklist: one white `variant="primary"` per view, keys printed as `Kbd` and listed with `useSetPageShortcuts`.
- A phase is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:e2e` pass. One Conventional Commit per task. No AI attribution lines.

## Review Focus

1. **A topic with no usable long-form videos** (all Shorts, all younger than a day, or every channel with fewer than 3 recent uploads). Research fails with "YouTube has no long videos on this topic yet. Try a broader topic." instead of showing an empty angle page; with fewer than 3 videos above the outlier threshold, the best-scoring long videos fill the list, flagged `outlier: false`. Tasks 5 and 10.
2. **Go on the last day of a month, failure on the first day of the next.** The refund deletes the original charge event, so neither month is off by one. Task 8.
3. **Go pressed twice** (double click, two tabs). The second call answers `INVALID_TRANSITION` and only one `ai_video` event exists: the charge, the script stamp and the transition run in one transaction behind the project row lock. Task 11.
4. **Claude cites video ids that weren't found, or returns fewer than 3 angles.** Unknown ids are dropped, an angle left with no evidence is dropped, and zero angles fails with "Claude's angles didn't cite the videos found". Task 10.
5. **An autosave arriving after Go** (a second tab, a slow request). `saveScript` only writes in `awaiting_script` and answers "This script was sent to voicing and can't change now", so the approved version stays what was charged for. Task 11.

---

## File map

| File                                                                                                                                   | Responsibility                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `features/pipeline/steps/select.ts`, `features/insights/service.ts`, `components/projects/clips-review.tsx`, `lib/db/schema.ts`        | Horizontal clips out of recording-only consumers (modify)                             |
| `components/projects/clip-timeline.tsx`, `components/projects/shot-thumbs.ts`, `components/projects/clips-grid.tsx`                    | Shot thumbnails only in view; first-shot card (modify, create)                        |
| `features/projects/schema.ts`, `features/pipeline/state-machine.ts`, `features/projects/repository.ts`, `features/projects/service.ts` | Kind, brief, AI statuses, per-kind re-run and cancel (modify)                         |
| `features/ai/schema.ts`                                                                                                                | Brief, angle, outlier, scene schemas; `aiPageFor` (create)                            |
| `features/accounts/schema.ts`, `limits.ts`, `usage.ts`, `repository.ts`; `features/ai/metering.ts`                                     | `aiVideos`, `aiVideoMaxMinutes`, `ai_video` usage, charge and refund (modify, create) |
| `features/downloads/*`                                                                                                                 | `search` and `captions` on every downloader, parsers, fake hits (modify)              |
| `features/publishing/youtube.ts`, `youtube-http.ts`, `youtube-fake.ts`                                                                 | `publicVideos`, `channelsById` (modify)                                               |
| `features/ai/outliers.ts`                                                                                                              | Pure outlier scoring (create)                                                         |
| `features/ai/script.ts`                                                                                                                | Pure scene edits, speech rates, length estimate, `scriptProblem` (create)             |
| `features/ai/writer.ts`, `anthropic.ts`, `fake-writer.ts`, `prompt.ts`                                                                 | The `AiWriter` port, its Claude adapter, its fake, the prompts (create)               |
| `features/ai/repository.ts`, `lib/db/schema.ts`                                                                                        | `ai_research`, `ai_scripts` (create, modify)                                          |
| `features/ai/research.ts`, `features/pipeline/steps/research.ts`                                                                       | The research job (create)                                                             |
| `features/ai/service.ts`, `actions.ts`, `queries.ts`; `features/pipeline/steps/write-script.ts`, `voice.ts`                            | Create, re-run, pick angle, save, Go; the script job; the voicing stub (create)       |
| `features/pipeline/handlers.ts`, `features/jobs/schema.ts`                                                                             | New job types, handlers, stall timeouts, refund on final failure (modify)             |
| `components/app-shell/app-sidebar.tsx`, `components/app-shell/messages.ts`                                                             | "AI video" entry (modify)                                                             |
| `components/ai/*`                                                                                                                      | Messages, create form, header, progress, research view, script editor (create)        |
| `components/projects/status-badge.tsx`, `components/projects/messages/overview.ts`                                                     | Labels and tones for the new statuses (modify)                                        |
| `app/(app)/ai/new/page.tsx`, `app/(app)/ai/[id]/{page,research/page,script/page,error,loading,not-found}.tsx`                          | Routes (create)                                                                       |
| `app/(app)/projects/[id]/layout.tsx`                                                                                                   | Redirect AI projects to `/ai/[id]` (modify)                                           |
| `app/(app)/settings/workspace/plan/page.tsx`, `components/settings/messages.ts`                                                        | "N of M AI videos left this month" (modify)                                           |
| `scripts/doctor.ts`, `lib/env.ts`, `.env.example`, `playwright.config.ts`                                                              | `AI_WRITER`, doctor check (modify)                                                    |
| `tests/integration/ai-research.test.ts`, `ai-script.test.ts`, `ai-metering.test.ts`; `tests/e2e/ai-video.spec.ts`                      | Integration and e2e (create)                                                          |
| `docs/DECISIONS.md`, `BUSINESS_LOGIC.md`, `PIPELINE.md`, `UX_PATTERNS.md`, `COMPONENTS.md`, `ARCHITECTURE.md`, `PROGRESS.md`           | ADR-0099 to ADR-0102 and doc updates (modify)                                         |

---

### Task 1: Horizontal clips leave the recording-only consumers alone

**Files:**

- Modify: `features/pipeline/steps/select.ts:40`, `features/insights/service.ts:113`, `components/projects/clips-review.tsx` (`ClipsTimeline`), `lib/db/schema.ts:440`
- Test: `tests/integration/select-step.test.ts`, `tests/integration/insights-actions.test.ts`, `components/projects/clips-review.test.tsx` (create if missing)

**Interfaces:**

- Consumes: `ClipPart`, `seedHorizontalClip(db, opts?)` from `tests/utils/multi-source.ts`
- Produces: `publications.clipParts` typed `ClipPart[] | null` (type only, no migration).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/select-step.test.ts
it("doesn't exclude recording ranges for a horizontal clip's shots", async () => {
  const { projectId } = await uploadedWithHorizontalClip(db) // a stream project plus one horizontal clip whose parts sit at 0–8 s of footage files
  await enqueueFindMore(db, projectId)
  await runJobs(db, ["select"])
  const clips = await clipRepository(db).listForProject(projectId)
  expect(clips.some((c) => c.format === "vertical" && c.startMs < 8_000)).toBe(
    true
  )
})
// tests/integration/insights-actions.test.ts
it("leaves publications of horizontal clips out of the Shorts analysis", async () => {
  /* one published vertical clip and one published horizontal clip; the analysis input lists only the vertical one */
})
```

```tsx
// components/projects/clips-review.test.tsx
it("draws only vertical clips on the recording timeline", () => {
  render(<ClipsReview {...props} clips={[vertical, horizontal]} />)
  expect(
    within(screen.getByRole("group", { name: review["en-US"].list.timeline }))
      .getAllByTitle(/./)
      .map((el) => el.title)
  ).toEqual([vertical.title])
})
```

If the timeline's role isn't `group`, use the one it has. Build `uploadedWithHorizontalClip` from `uploadFixture` plus `seedHorizontalClip`'s insert.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/projects/clips-review.test.tsx && pnpm test:integration tests/integration/select-step.test.ts tests/integration/insights-actions.test.ts`
Expected: FAIL. The shots' ranges are excluded and drawn, and the horizontal publication is analysed.

- [ ] **Step 3: Implement**

- `select.ts`: `existing.filter((clip) => clip.format === "vertical").flatMap(clipParts)`.
- `insights/service.ts`: drop eligible rows whose `clip?.format === "horizontal"` before the map. Insights are about Shorts; a horizontal clip is a long video.
- `clips-review.tsx`: `ClipsTimeline` maps only `clip.format === "vertical"`.
- `lib/db/schema.ts`: `clipParts: jsonb("clip_parts").$type<ClipPart[] | null>()`.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features components lib/db/schema.ts tests
git commit -m "fix(clips): keep horizontal clips out of recording-only views"
```

---

### Task 2: Shot thumbnails only in view, and a first-shot card

**Files:**

- Create: `components/projects/shot-thumbs.ts`
- Modify: `components/projects/clip-timeline.tsx` (the Shots lane `<video>` around line 2112), `components/projects/clips-grid.tsx`, `features/projects/queries.ts` (`getProjectClips`), `app/(app)/projects/[id]/clips/page.tsx`
- Test: `components/projects/shot-thumbs.test.ts`, `components/projects/clips-grid.test.tsx`

**Interfaces:**

- Produces:
  - `MAX_SHOT_THUMBS = 40`
  - `visibleShots(starts: readonly number[], lengths: readonly number[], view: { startMs: number; endMs: number }, max = MAX_SHOT_THUMBS): Set<number>`: indexes of parts overlapping the view, nearest the view's centre first, at most `max`.
  - `getProjectClips` returns `shotSources: Record<string, string>` (asset id to `mediaUrl`, proxy when present) for `source` and `footage` assets. `ClipsGrid` takes `shotSources`.

- [ ] **Step 1: Write the failing tests**

```ts
// components/projects/shot-thumbs.test.ts
const starts = Array.from({ length: 300 }, (_, i) => i * 1_000)
const lengths = starts.map(() => 1_000)
it("keeps only parts inside the view", () => {
  expect([
    ...visibleShots(starts, lengths, { startMs: 10_500, endMs: 13_000 }),
  ]).toEqual(expect.arrayContaining([10, 11, 12]))
  expect(
    visibleShots(starts, lengths, { startMs: 10_500, endMs: 13_000 }).size
  ).toBe(3)
})
it("caps the mounted thumbnails", () => {
  expect(
    visibleShots(starts, lengths, { startMs: 0, endMs: 300_000 }).size
  ).toBe(40)
})
```

```tsx
// components/projects/clips-grid.test.tsx
it("shows the first shot's frame on an unrendered horizontal clip", () => {
  render(
    <ClipsGrid
      {...props}
      clips={[horizontalCandidate]}
      shotSources={{ a: "/api/media/a.mp4" }}
    />
  )
  expect(document.querySelector("video")?.getAttribute("src")).toBe(
    "/api/media/a.mp4#t=5.0"
  )
})
```

`horizontalCandidate.parts[0]` is `{ assetId: "a", startMs: 5_000, endMs: 8_000 }`.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/projects/shot-thumbs.test.ts components/projects/clips-grid.test.tsx`
Expected: FAIL. The module doesn't exist and the card's `src` is undefined.

- [ ] **Step 3: Implement**

- The Shots lane converts the timeline's `view` (`{ start, size }`, fractions of `axisMs`) to `{ startMs, endMs }` in clip time and mounts the `<video>` only for indexes in `visibleShots`. The label stays on every block.
- The grid card's `src` for a horizontal clip without a render is `${shotSources[parts[0].assetId]}#t=${(parts[0].startMs / 1000).toFixed(1)}`, and stays undefined when the asset is missing.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run components/projects`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components features/projects/queries.ts app
git commit -m "perf(editor): mount shot thumbnails only in view and show the first shot on cards"
```

---

### Task 3: The AI project kind and its statuses

**Files:**

- Create: `features/ai/schema.ts`, `features/ai/schema.test.ts`
- Modify: `features/projects/schema.ts`, `features/pipeline/state-machine.ts`, `features/pipeline/state-machine.test.ts`, `features/projects/repository.ts` (`create`, `transition`), `features/projects/service.ts` (`cancelProject`), `features/jobs/schema.ts`, `features/pipeline/handlers.ts` (`jobStallTimeoutMs`), `lib/db/schema.ts`, `components/projects/status-badge.tsx`, `components/projects/messages/overview.ts`, `components/settings/languages.ts`, `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`
- Create: the migration via `pnpm db:generate`

**Interfaces:**

- Produces:
  - `projectStatuses` gains `"researching" | "awaiting_angle" | "scripting" | "awaiting_script" | "voicing"`; `RUNNING_STATUSES` gains `researching`, `scripting`, `voicing`.
  - `projectKinds = ["stream", "ai"] as const`, `projectKindSchema`, `type ProjectKind`; `LANGUAGE_CODES = ["en", "pt", "es", "fr", "de", "it", "ja", "ko", "zh", "ru"] as const` in `features/projects/schema.ts`. `components/settings/languages.ts` imports it in place of its local `CODES`.
  - In `features/ai/schema.ts`: `AI_LENGTHS = [5, 10, 15] as const`; `aiBriefSchema = z.object({ topic: z.string().trim().min(2).max(120), angle: z.string().trim().max(200).optional() /* "" becomes undefined */, lengthMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]), language: z.enum(LANGUAGE_CODES) })`, `type AiBrief`; `aiPageFor(status: ProjectStatus, failedStep: ProjectStatus | null): "research" | "script"`.
  - State machine (signatures change; `kind` is required):
    - `allowedTransitions(from, kind: ProjectKind)`, `canTransition(from, to, kind)`, `assertTransition(from, to, kind)`.
    - `forward` adds `researching: ["awaiting_angle"]`, `awaiting_angle: ["scripting", "researching"]`, `scripting: ["awaiting_script", "awaiting_angle"]`, `awaiting_script: ["voicing", "awaiting_angle"]`, `voicing: []`.
    - Re-runs per kind: `RERUN: Record<ProjectKind, { from: readonly ProjectStatus[]; to: readonly ProjectStatus[] }>` = `stream: { from: RERUN_FROM, to: ["transcribing", "selecting"] }`, `ai: { from: ["failed", "cancelled"], to: ["researching"] }`.
    - `cancelTarget(kind: ProjectKind, status: RunningStatus, opts: { hasAngles: boolean }): ProjectStatus`: stream `rendering → ready_for_review`, else `cancelled`; ai `researching → awaiting_angle` when `hasAngles`, else `cancelled`; `scripting → awaiting_angle`; `voicing → cancelled`.
    - `AI_PIPELINE_STEPS: readonly PipelineStep[]` with ids `research` (researching), `angle` (awaiting_angle), `script` (scripting), `review` (awaiting_script), `voice` (voicing); `stepStates(status, failedStep, steps = PIPELINE_STEPS)`.
  - `jobTypes` gains `research`, `write_script`, `voice`, each with payload `z.object({})`. `statusForJob`: `research → researching`, `write_script → scripting`, `voice → voicing`; `jobForStatus` the reverse. Stall timeouts: `research` 15 min, `write_script` 10 min, `voice` 5 min.
  - DB: `projects.kind text not null default 'stream'` (`$type<ProjectKind>()`), `projects.brief jsonb` (`$type<AiBrief | null>()`).
  - `projectRepository.create({ …, kind?: ProjectKind, brief?: AiBrief })` sets status `researching` when `kind === "ai"`. `transition` calls `assertTransition(current.status, to, current.kind)`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/state-machine.test.ts: `legal` becomes per kind; the "rejects all other transitions" case runs for each kind
const aiLegal: Array<[ProjectStatus, ProjectStatus]> = [
  ["researching", "awaiting_angle"],
  ["awaiting_angle", "scripting"],
  ["awaiting_angle", "researching"],
  ["scripting", "awaiting_script"],
  ["scripting", "awaiting_angle"],
  ["awaiting_script", "voicing"],
  ["awaiting_script", "awaiting_angle"],
  ["failed", "researching"],
  ["cancelled", "researching"],
  // plus every running status → failed and → cancelled, and the stream forward graph
]
it("never re-runs an AI project into the stream steps", () => {
  expect(canTransition("failed", "transcribing", "ai")).toBe(false)
  expect(canTransition("failed", "researching", "stream")).toBe(false)
})
it("cancels an AI step back to the angles when there are some", () => {
  expect(cancelTarget("ai", "researching", { hasAngles: true })).toBe(
    "awaiting_angle"
  )
  expect(cancelTarget("ai", "researching", { hasAngles: false })).toBe(
    "cancelled"
  )
  expect(cancelTarget("ai", "scripting", { hasAngles: true })).toBe(
    "awaiting_angle"
  )
  expect(cancelTarget("stream", "rendering", { hasAngles: false })).toBe(
    "ready_for_review"
  )
})
it("maps every AI running status to its job", () => {
  expect(jobTypeForStep("researching")).toBe("research")
  expect(statusForJobType("write_script")).toBe("scripting")
})
// features/ai/schema.test.ts
it("opens the page a status belongs to", () => {
  expect(aiPageFor("awaiting_angle", null)).toBe("research")
  expect(aiPageFor("scripting", null)).toBe("script")
  expect(aiPageFor("failed", "researching")).toBe("research")
  expect(aiPageFor("failed", "voicing")).toBe("script")
})
it("drops an empty angle and rejects a 20-minute length", () => {
  expect(
    aiBriefSchema.parse({
      topic: "GTA 6",
      angle: " ",
      lengthMinutes: 10,
      language: "pt",
    }).angle
  ).toBeUndefined()
  expect(
    aiBriefSchema.safeParse({
      topic: "GTA 6",
      lengthMinutes: 20,
      language: "en",
    }).success
  ).toBe(false)
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/pipeline/state-machine.test.ts features/ai/schema.test.ts`
Expected: FAIL. The statuses and `cancelTarget` don't exist.

- [ ] **Step 3: Implement the interfaces above, then generate the migration**

- `cancelProject` transitions to `cancelTarget(project.kind, project.status, { hasAngles })`. `hasAngles` is `false` in this task, and task 8 reads it from the research row.
- `PROJECT_TONES`: `researching`, `scripting`, `voicing` lav; `awaiting_angle`, `awaiting_script` amber. `projectSignal` returns `needsYou: true` with the amber tone for both `awaiting_*` statuses, with `detail` `t.pickAnAngleDetail` / `t.reviewScriptDetail`.
- Copy in `overview.ts` (`status.project`, then `stepFailed`, then the two details):
  - en-US: "Researching", "Pick an angle", "Writing the script", "Review the script", "Voicing"; "Research failed", "Failed", "Writing the script failed", "Failed", "Voicing failed"; "3 angles ready", "Edit it, then Go".
  - pt-BR: "Pesquisando", "Escolha um ângulo", "Escrevendo o roteiro", "Revise o roteiro", "Narrando"; "Falha na pesquisa", "Falhou", "Falha ao escrever o roteiro", "Falhou", "Falha na narração"; "3 ângulos prontos", "Edite e gere o vídeo".
  - The `AI_PIPELINE_STEPS` labels map by id in `components/ai/messages.ts` (task 12).
- Run `pnpm db:generate`. Expected: `lib/db/migrations/0032_*.sql` adding `kind` with `DEFAULT 'stream' NOT NULL` and `brief`.

- [ ] **Step 4: Write ADR-0099 and update `docs/BUSINESS_LOGIC.md`**

- **ADR-0099, "AI videos are projects of kind `ai`":**
  - Context: the spec's step 2.
  - Decision: `projects.kind` and `projects.brief`; five new statuses in the one state machine; re-runs and cancel targets per kind (an AI project re-runs only into `researching`, cancelling research or scripting returns to the angles when there are some); pages under `/ai`, with `/projects/[id]` redirecting there; the creator goes in `projects.imported_by`, so research relays through their browser (ADR-0097).
  - Go before voicing exists: Go charges the AI video, moves to `voicing` and enqueues `voice`, whose step-2 handler fails at once with "Voicing isn't built yet. Your script is saved and this AI video wasn't counted." That exercises the real refund path, and step 3 only replaces the handler. Rejected: holding in `voicing` with no job (charges for nothing, and a running status with no job looks stuck), and a separate "locked" status (one more state to migrate away from).
  - Consequences: step 2 must not ship to the hosted instance on its own, because every Go fails until step 3; `imported_by` now also means "the creator of an AI video"; a project cancelled after Go can only research again until step 3 decides how to resume voicing.
- **BUSINESS_LOGIC.md:** the state diagram gains the AI branch, the Project row gains `kind` and `brief`, and "Running" states list the three new ones.

- [ ] **Step 5: Run the tests and check they pass**

Run: `pnpm vitest run features components/projects && pnpm typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add features components lib/db docs/BUSINESS_LOGIC.md docs/DECISIONS.md
git commit -m "feat(projects): AI video projects and their statuses"
```

---

### Task 4: AI video metering

**Files:**

- Create: `features/ai/metering.ts`, `tests/integration/ai-metering.test.ts`
- Modify: `features/accounts/schema.ts`, `features/accounts/limits.ts`, `features/accounts/limits.test.ts`, `features/accounts/usage.ts`, `features/accounts/repository.ts`, `app/(app)/settings/workspace/plan/page.tsx`, `components/settings/messages.ts`, `lib/i18n/errors.ts`, `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`

**Interfaces:**

- Produces:
  - `Plan` gains `aiVideos: number | null` and `aiVideoMaxMinutes: number | null`: Free `1` / `5`, Creator `4` / `null`, Studio `15` / `null`, Admin `null` / `null`.
  - `usageKinds` gains `"ai_video"`. `accountRepository.recordUsage(...)` returns `Promise<string>` (the event id); `deleteUsage(id: string): Promise<void>`; `usageTotals` returns `aiVideos` too.
  - `recordUsage(db, project, kind, amount)` in `usage.ts` returns `Promise<string | undefined>`.
  - `aiVideosError(plan: Pick<Plan, "aiVideos">, used: number): AppError | null` and `assertAiLength(plan: Pick<Plan, "aiVideoMaxMinutes">, minutes: number): void` in `limits.ts`.
  - `FREE_RESEARCH_RERUNS = 2` and `researchBilled(runsBefore: number): boolean` in `features/ai/metering.ts`: true for the first run and for every run after the free re-runs.
  - In `features/ai/metering.ts` (server-only): `aiVideosLeft(db, workspaceId, now?): Promise<number | null>` and `assertAiVideoAllowance(db, workspaceId)`. The charge and the refund need the script table and land in task 8.
  - `usageSummary` returns `aiVideos: number` (used this month).

- [ ] **Step 1: Write the failing tests**

```ts
// features/accounts/limits.test.ts
it("refuses an AI video past the plan", () => {
  expect(aiVideosError({ aiVideos: 4 }, 3)).toBeNull()
  expect(aiVideosError({ aiVideos: 4 }, 4)?.message).toBe(
    "You've used your plan's 4 AI videos for this month"
  )
  expect(aiVideosError({ aiVideos: null }, 99)).toBeNull()
})
it("caps Free at 5-minute videos", () => {
  expect(() => assertAiLength({ aiVideoMaxMinutes: 5 }, 10)).toThrow(
    "Your plan's AI videos are up to 5 minutes"
  )
  expect(() => assertAiLength({ aiVideoMaxMinutes: null }, 15)).not.toThrow()
})
// features/ai/metering.test.ts
it("bills the first research run and every run after two free re-runs", () => {
  expect([0, 1, 2, 3, 4].map(researchBilled)).toEqual([
    true,
    false,
    false,
    true,
    true,
  ])
})
```

```ts
// tests/integration/ai-metering.test.ts
it("refuses the second AI video on Free", async () => {
  await recordUsage(db, { id: null, workspaceId }, "ai_video", 1)
  await expect(assertAiVideoAllowance(db, workspaceId)).rejects.toThrow(
    "You've used your plan's 1 AI videos for this month"
  )
  expect(await aiVideosLeft(db, workspaceId)).toBe(0)
})
it("never limits Admin", async () => {
  /* an admin workspace with 30 ai_video events → aiVideosLeft is null and the assert passes */
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/accounts features/ai/metering.test.ts && pnpm test:integration tests/integration/ai-metering.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the interfaces above and the plan tile**

- Plan page: a tile after "Publishes today", built like it: label `t.aiVideos`, value `t.aiVideosLeft(left, limit)` or `t.noLimit`.
  - en-US: "AI videos", and "{left} of {limit} left this month".
  - pt-BR: "Vídeos com IA", and "{left} de {limit} restantes neste mês".
- `summary` copy in both locales also names AI videos: en-US "A render, upload, Claude pick or AI video that would go past a limit is refused until then.", pt-BR the same meaning in the existing sentence's style.
- Error patterns in `lib/i18n/errors.ts` for the two messages with numbers: pt-BR "Você já usou os {n} vídeos com IA do seu plano neste mês" and "Os vídeos com IA do seu plano têm até {n} minutos".

- [ ] **Step 4: Write ADR-0101 and update `docs/BUSINESS_LOGIC.md`**

- **ADR-0101, "AI videos are metered per month, and a failed run is given back":** the plan fields and values, the `ai_video` usage event, a refund that deletes the charging event (so a refund in the next month doesn't push that month negative), the research billing rule, writing the script counting nothing because the AI video covers it (capped by task 11's 5 script writes per video), a create-time allowance check that charges nothing, and the Free 5-minute cap.
- **BUSINESS_LOGIC.md › Accounts, workspaces and plans:** AI videos in the plan list and the usage rules.

- [ ] **Step 5: Run the tests and check they pass**

Run: same as step 2.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add features app components lib tests docs
git commit -m "feat(accounts): meter AI videos per plan"
```

---

### Task 5: YouTube search through yt-dlp, and the stats calls

**Files:**

- Modify: `features/downloads/downloader.ts`, `yt-dlp.ts`, `yt-dlp-parse.ts`, `relay.ts` (`RelayDownloader`, `FallbackDownloader`, `UnavailableRelay`), `fake.ts`, `features/publishing/youtube.ts`, `youtube-http.ts`, `youtube-fake.ts`, `features/projects/repository.ts`, `features/projects/queries.ts` (`hasDownloadingYouTubeImport`)
- Create: `features/downloads/fake-search.ts`, `features/downloads/__fixtures__/ytsearch.json`
- Test: `features/downloads/yt-dlp.test.ts`, `tests/integration/relay-download.test.ts`, `tests/integration/publishing-channel.test.ts` (MSW)

**Interfaces:**

- Produces:
  - `type SearchHit = { videoId: string; title: string; channelId: string; channelTitle: string; durationMs: number | null; views: number | null }`
  - `Downloader` gains `search(query: string, limit: number, signal?: AbortSignal, onWaiting?: (waiting: boolean) => void): Promise<SearchHit[]>` and `captions(videoId: string, language: string, dir: string, signal?: AbortSignal): Promise<string | null>` (the caption file's text, or null when the video has none).
  - `parseSearch(stdout: string): SearchHit[]` and `vttText(vtt: string, maxMs = 90_000): string` in `yt-dlp-parse.ts`.
  - `type PublicVideo = { videoId: string; channelId: string; channelTitle: string; title: string; description: string; publishedAt: Date; durationMs: number | null; views: number }`, `type PublicChannel = { channelId: string; title: string; subscribers: number | null; uploadsPlaylistId: string | null }`.
  - `YouTubeClient` gains `publicVideos(token, ids: string[]): Promise<PublicVideo[]>` (`videos.list`, `part=snippet,statistics,contentDetails`, at most 50 ids) and `channelsById(token, ids: string[]): Promise<PublicChannel[]>` (`channels.list`, `part=snippet,statistics,contentDetails`, at most 50).
  - `FAKE_SEARCH_HITS` (12 hits over channels `UC-fake-a` to `UC-fake-d`) in `fake-search.ts`; `YouTubeFake` answers `publicVideos`, `channelsById` and `playlistPage("UU-fake-*")` for those ids, with one clear outlier per channel, one 90-second Short and uploads 30–45 days old.
  - `projectRepository.researchingFor(userId): Promise<boolean>`; `hasDownloadingYouTubeImport()` is also true while the viewer has an AI project in `researching`, so the extension polls.

- [ ] **Step 1: Check the real output, then write the failing tests**

Run once by hand: `yt-dlp --flat-playlist --dump-single-json --skip-download "ytsearch5:gta 6 ending explained" > features/downloads/__fixtures__/ytsearch.json`, and trim descriptions. If `--no-playlist` (in `baseArgs`) stops the search from listing entries, drop it for `search` only.

```ts
// features/downloads/yt-dlp.test.ts
it("parses a ytsearch result", () => {
  const hits = parseSearch(readFixture("ytsearch.json"))
  expect(hits).toHaveLength(5)
  expect(hits[0]).toMatchObject({
    videoId: expect.stringMatching(/^[\w-]{11}$/),
    channelId: expect.stringMatching(/^UC/),
  })
})
it("skips entries without a channel id", () => {
  expect(
    parseSearch(JSON.stringify({ entries: [{ id: "x", title: "t" }] }))
  ).toEqual([])
})
it("keeps the first 90 s of captions once, without rolling repeats", () => {
  const vtt = `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nhello there\n\n00:00:02.000 --> 00:00:04.000\nhello there\ngeneral\n\n00:01:40.000 --> 00:01:42.000\nlate line`
  expect(vttText(vtt)).toBe("hello there general")
})
it("runs a search with the requested count", async () => {
  /* the existing fake runProcess captures args; expect them to include "ytsearch25:GTA 6" and "--flat-playlist" */
})
```

```ts
// tests/integration/relay-download.test.ts
it("relays a search through the importer's browser", async () => {
  /* the same fake extension client the info() test uses; RelayDownloader.search("GTA 6", 5) resolves with the fixture's hits */
})
// tests/integration/publishing-channel.test.ts
it("reads public video and channel stats", async () => {
  /* MSW answers /youtube/v3/videos and /youtube/v3/channels; expect views as numbers, publishedAt as Date, uploadsPlaylistId */
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/downloads && pnpm test:integration tests/integration/relay-download.test.ts tests/integration/publishing-channel.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `YtDlpDownloader.search` runs these args with the info timeout:

  ```ts
  ;[
    "--flat-playlist",
    "--dump-single-json",
    "--skip-download",
    `ytsearch${limit}:${query}`,
  ]
  ```

- `YtDlpDownloader.captions` runs these, then reads the first `.vtt` in `dir`, or returns null:

  ```ts
  ;[
    "--skip-download",
    "--write-subs",
    "--write-auto-subs",
    "--sub-langs",
    `${language}.*,${language}`,
    "--sub-format",
    "vtt",
    "--paths",
    dir,
    "--output",
    "captions.%(ext)s",
    `https://www.youtube.com/watch?v=${videoId}`,
  ]
  ```

- `RelayDownloader` runs both through `throughProxy` with a session, like `info()`. `FallbackDownloader` sends both through `attempt("https://www.youtube.com/", …)`, so the mode rules apply. `UnavailableRelay` throws `relayUnavailable()`. `FakeDownloader.search` returns `FAKE_SEARCH_HITS` with each title prefixed by the query, and `captions` returns `"Fake opening for ${videoId}"`.
- `vttText` drops cue timing lines and tags, keeps cues starting before `maxMs`, and drops a line equal to the previous one.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features tests
git commit -m "feat(downloads): search YouTube with yt-dlp and read public stats"
```

---

### Task 6: Outlier scoring

**Files:**

- Create: `features/ai/outliers.ts`, `features/ai/outliers.test.ts`
- Modify: `features/ai/schema.ts`

**Interfaces:**

- Consumes: `PublicVideo` (task 5)
- Produces:
  - `outlierSchema` / `type Outlier = { videoId: string; title: string; description: string /* ≤ 500 chars */; channelId: string; channelTitle: string; views: number; publishedAt: string /* ISO */; durationMs: number; channelMedian: number; score: number; outlier: boolean; opening: string | null }` in `features/ai/schema.ts`.
  - `OUTLIER = { minAgeDays: 1, maxAgeDays: 730, matureDays: 30, minMaturity: 0.2, minLongFormMs: 180_000, minChannelUploads: 3, recentUploads: 15, threshold: 2, keep: 10 }`
  - `maturity(ageDays: number): number` = `clamp(Math.log1p(ageDays) / Math.log1p(OUTLIER.matureDays), OUTLIER.minMaturity, 1)`
  - `channelMedian(uploads: readonly Pick<PublicVideo, "views" | "publishedAt">[], now: Date): number | null`: the median of `views / maturity(age)` over the most recent `recentUploads` uploads at least `minAgeDays` old; null with fewer than `minChannelUploads`.
  - `scoreOutliers(videos: readonly PublicVideo[], medians: ReadonlyMap<string, number | null>, now: Date): Outlier[]`: keeps long-form (`durationMs > minLongFormMs`) videos aged `minAgeDays` to `maxAgeDays` whose channel has a median, scores `(views / maturity(age)) / median`, sorts by score then views, and returns the top `keep` with `outlier = score >= threshold` and `opening: null`.

- [ ] **Step 1: Write the failing tests**

```ts
const now = new Date("2026-11-30T00:00:00Z")
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000)
const uploads = Array.from({ length: 15 }, (_, i) => ({
  views: 10_000,
  publishedAt: daysAgo(30 + i),
}))
const video = (over: Partial<PublicVideo>): PublicVideo => ({
  videoId: "v",
  channelId: "A",
  channelTitle: "A",
  title: "t",
  description: "",
  publishedAt: daysAgo(60),
  durationMs: 600_000,
  views: 50_000,
  ...over,
})

it("medians a channel's recent uploads, age-corrected", () => {
  expect(channelMedian(uploads, now)).toBe(10_000)
  expect(channelMedian(uploads.slice(0, 2), now)).toBeNull()
})
it("scores views over the channel's median", () => {
  const [top] = scoreOutliers([video({})], new Map([["A", 10_000]]), now)
  expect(top).toMatchObject({ score: 5, outlier: true })
})
it("lifts a 3-day-old video by its age", () => {
  const [young] = scoreOutliers(
    [video({ publishedAt: daysAgo(3), views: 5_000 })],
    new Map([["A", 10_000]]),
    now
  )
  expect(young!.score).toBeCloseTo(1.24, 2)
  expect(young!.outlier).toBe(false)
})
it("leaves out Shorts, day-old videos and channels without a median", () => {
  expect(
    scoreOutliers(
      [
        video({ durationMs: 90_000 }),
        video({ publishedAt: daysAgo(0.5) }),
        video({ channelId: "B" }),
      ],
      new Map([
        ["A", 10_000],
        ["B", null],
      ]),
      now
    )
  ).toEqual([])
})
it("keeps the 10 best", () => {
  /* 14 videos with views 20_000…150_000 on channel A → 10 results, the first with views 150_000 */
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/ai/outliers.test.ts`
Expected: FAIL, because the module doesn't exist.

- [ ] **Step 3: Implement the interfaces above**

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run features/ai`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/ai
git commit -m "feat(ai): score YouTube outliers against their channel"
```

---

### Task 7: The scene model and the length estimate

**Files:**

- Create: `features/ai/script.ts`, `features/ai/script.test.ts`
- Modify: `features/ai/schema.ts`

**Interfaces:**

- Produces:
  - `AI_MAX_SCENES = CLIP_MAX_PARTS_HORIZONTAL` (300), `AI_MAX_SEARCH_TERMS = 5`.
  - `sceneSchema = z.object({ id: z.string().min(1).max(64), narration: z.string().trim().max(600), visual: z.string().trim().min(1).max(300), searchTerms: z.array(z.string().trim().min(1).max(60)).min(1).max(5), onScreenText: z.string().trim().max(80).optional() })`, `scenesSchema = z.array(sceneSchema).min(1).max(AI_MAX_SCENES)`, `type Scene`.
  - `angleSchema = z.object({ title: z.string().min(1).max(100), hook: z.string().min(1).max(200), structure: z.array(z.string().min(1).max(160)).min(3).max(8), why: z.string().min(1).max(300), evidence: z.array(z.string()).min(1).max(5) })`, `type Angle`.
  - `SPEECH_RATES: Record<(typeof LANGUAGE_CODES)[number], { unit: "word" | "char"; perMinute: number }>` = en word 150, pt word 140, es word 155, fr word 145, de word 125, it word 145, ru word 120, ko word 115, ja char 350, zh char 260. These are starting values, tuned once voicing measures real narration.
  - `speechUnits(text: string, language): number` (whitespace words, or non-space characters for `char` languages); `narrationMs(text, language): number`; `scriptMs(scenes, language): number`; `targetUnits(lengthMinutes, language): { unit; count }`.
  - `lengthVerdict(estimateMs: number, targetMs: number): "on_target" | "over" | "under"` with a ±10% band.
  - Edits, each returning a new array and never fewer than one scene:
    - `splitScene(scenes, index, at: number, makeId = () => crypto.randomUUID())`: splits the narration at character `at`, both halves trimmed; it's a no-op when either half is empty. Both halves keep `visual` and `searchTerms`; only the first keeps `onScreenText`.
    - `mergeScenes(scenes, index)`: merges with the next one. Narration and visual are joined with a space, search terms are de-duplicated and capped at 5, and `onScreenText` is the first one's or else the second's.
    - `moveScene(scenes, from, to)` and `removeScene(scenes, index)`.
  - `scriptProblem(scenes, language, limits: { maxMinutes: number }): string | null`: "Every scene needs narration", or `The script runs about ${m} min. Keep it between 1 and ${max} minutes.`, where `m` and `max` are `Number(x.toFixed(1))` (so 22 prints "22" and 6.67 prints "6.7").

- [ ] **Step 1: Write the failing tests**

```ts
const s = (narration: string, extra: Partial<Scene> = {}): Scene => ({
  id: narration,
  narration,
  visual: "v",
  searchTerms: ["a"],
  ...extra,
})

it("estimates English at 150 words a minute", () => {
  expect(narrationMs(Array(150).fill("word").join(" "), "en")).toBe(60_000)
})
it("counts characters for Japanese", () => {
  expect(narrationMs("あ".repeat(350), "ja")).toBe(60_000)
})
it("calls ±10% on target", () => {
  expect(lengthVerdict(545_000, 600_000)).toBe("on_target")
  expect(lengthVerdict(670_000, 600_000)).toBe("over")
})
it("splits at the caret and keeps the visual on both halves", () => {
  const next = splitScene([s("one two three four")], 0, 8, () => "new")
  expect(next.map((x) => x.narration)).toEqual(["one two", "three four"])
  expect(next[1]).toMatchObject({ id: "new", visual: "v" })
})
it("doesn't split at an edge", () => {
  expect(splitScene([s("one two")], 0, 0)).toHaveLength(1)
})
it("merges with the next scene", () => {
  const merged = mergeScenes(
    [
      s("a", { searchTerms: ["x", "y"] }),
      s("b", { searchTerms: ["y", "z"], onScreenText: "T" }),
    ],
    0
  )
  expect(merged).toEqual([
    expect.objectContaining({
      narration: "a b",
      searchTerms: ["x", "y", "z"],
      onScreenText: "T",
    }),
  ])
})
it("keeps the last scene", () => {
  expect(removeScene([s("a")], 0)).toHaveLength(1)
})
it("names an empty narration and an over-long script", () => {
  expect(scriptProblem([s(" ")], "en", { maxMinutes: 20 })).toBe(
    "Every scene needs narration"
  )
  expect(
    scriptProblem([s(Array(3_300).fill("w").join(" "))], "en", {
      maxMinutes: 20,
    })
  ).toBe("The script runs about 22 min. Keep it between 1 and 20 minutes.")
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/ai/script.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the interfaces above**

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run features/ai`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/ai
git commit -m "feat(ai): scenes, their edits and a length estimate per language"
```

---

### Task 8: Research and script tables

**Files:**

- Create: `features/ai/repository.ts`, the migration via `pnpm db:generate`
- Modify: `lib/db/schema.ts`, `features/projects/service.ts` (`cancelProject`'s `hasAngles`), `features/ai/metering.ts`
- Test: `tests/integration/repositories.test.ts`, `tests/integration/ai-metering.test.ts`

**Interfaces:**

- Consumes: `Outlier`, `Angle`, `Scene` (tasks 6 and 7); `assertAiVideoAllowance`, `recordUsage`, `accountRepository.deleteUsage` (task 4)
- Produces:
  - `type AiResearch = typeof aiResearch.$inferSelect`, `type AiScript = typeof aiScripts.$inferSelect`.
  - `chargeAiVideo(tx: Db, project: Project, scriptId: string): Promise<void>` in `features/ai/metering.ts`: checks the allowance, records one `ai_video`, and stamps the script through `approve(scriptId, eventId)`.
  - `refundAiVideo(db: Db, projectId: string): Promise<void>`: deletes the `chargedScript`'s usage event and calls `clearCharge`. Idempotent.
  - `ai_research`: `id`, `project_id` (unique, FK `projects` on delete cascade), `queries jsonb string[]`, `outliers jsonb Outlier[]`, `angles jsonb Angle[]`, `chosen_angle integer null`, `runs integer not null default 0`, timestamps.
  - `ai_scripts`: `id`, `project_id` (FK cascade), `version integer not null`, `angle_index integer not null`, `origin text not null` (`"claude" | "edit"`), `scenes jsonb Scene[] not null`, `approved_at timestamptz null`, `usage_event_id text null`, timestamps; unique `(project_id, version)`.
  - `aiRepository(db)`:
    - `getResearch(projectId): Promise<AiResearch | undefined>`
    - `saveResearch(projectId, { queries, outliers, angles }): Promise<AiResearch>` upserts, increments `runs` and clears `chosenAngle`.
    - `chooseAngle(projectId, index: number): Promise<void>`
    - `latestScript(projectId): Promise<AiScript | undefined>`
    - `addScript(projectId, { angleIndex, origin: "claude", scenes }): Promise<AiScript>`, with version = max + 1.
    - `saveEdit(projectId, scenes): Promise<AiScript>`: updates the latest version when it's an unapproved `edit`, otherwise inserts a new `edit` version with the latest's `angleIndex`.
    - `countScripts(projectId, origin: "claude"): Promise<number>`
    - `approve(scriptId, usageEventId: string): Promise<void>` sets `approvedAt = now()`.
    - `chargedScript(projectId): Promise<AiScript | undefined>` returns the latest approved one with a `usageEventId`.
    - `clearCharge(scriptId): Promise<void>`

- [ ] **Step 1: Write the failing tests**

```ts
it("versions scripts: Claude's stay, edits collapse into one version", async () => {
  const projectId = await aiProject(db) // local helper: projectRepository.create({ kind: "ai", brief, ... })
  const repo = aiRepository(db)
  await repo.addScript(projectId, {
    angleIndex: 1,
    origin: "claude",
    scenes: [scene("a")],
  })
  await repo.saveEdit(projectId, [scene("a edited")])
  await repo.saveEdit(projectId, [scene("a edited twice")])
  const latest = await repo.latestScript(projectId)
  expect(latest).toMatchObject({ version: 2, origin: "edit", angleIndex: 1 })
  expect(latest!.scenes[0]!.narration).toBe("a edited twice")
})
it("counts research runs and resets the chosen angle", async () => {
  /* saveResearch twice with a chooseAngle between; runs is 2 and chosenAngle is null */
})
it("removes research and scripts with the project", async () => {
  /* projectRepository.delete → getResearch and latestScript are undefined */
})
```

```ts
// tests/integration/ai-metering.test.ts
it("gives a failed run's AI video back in the month it was charged", async () => {
  const { project, scriptId, workspaceId } = await seedAwaitingScript(db) // local helper: AI project in awaiting_script with one script
  vi.setSystemTime(new Date("2026-11-30T23:59:00Z"))
  await withTransaction(db, (tx) => chargeAiVideo(tx, project, scriptId))
  vi.setSystemTime(new Date("2026-12-01T00:01:00Z"))
  await refundAiVideo(db, project.id)
  await refundAiVideo(db, project.id)
  const totals = (from: string, to: string) =>
    accountRepository(db).usageTotals(workspaceId, new Date(from), new Date(to))
  expect((await totals("2026-11-01", "2026-12-01")).aiVideos).toBe(0)
  expect((await totals("2026-12-01", "2027-01-01")).aiVideos).toBe(0)
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/repositories.test.ts tests/integration/ai-metering.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the tables and the repository, then generate the migration**

Run: `pnpm db:generate`
Expected: `lib/db/migrations/0033_*.sql` creating both tables. `cancelProject` now sets `hasAngles` from `(await aiRepository(tx).getResearch(id))?.angles.length > 0` for AI projects.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm test:integration tests/integration/repositories.test.ts tests/integration/ai-metering.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib/db tests
git commit -m "feat(ai): store research and versioned scripts"
```

---

### Task 9: The AiWriter port, its Claude adapter and its fake

**Files:**

- Create: `features/ai/writer.ts`, `features/ai/anthropic.ts`, `features/ai/fake-writer.ts`, `features/ai/prompt.ts`, `features/ai/prompt.test.ts`, `tests/integration/ai-writer.test.ts`
- Modify: `lib/env.ts`, `.env.example`, `playwright.config.ts`, `scripts/doctor.ts`

**Interfaces:**

- Consumes: `AiBrief`, `Outlier`, `Angle`, `Scene`, `targetUnits`, `narrationMs` (tasks 3, 6, 7); `requestJson` and `createClient` from `features/highlights/anthropic.ts`; `languageName` from `features/highlights/prompt.ts`
- Produces:
  - `interface AiWriter { readonly id: "anthropic" | "fake"; queries(brief: AiBrief, signal?: AbortSignal): Promise<string[]>; angles(input: { brief: AiBrief; outliers: Outlier[] }, signal?: AbortSignal): Promise<Angle[]>; script(input: { brief: AiBrief; angle: Angle; outliers: Outlier[]; hint?: string }, signal?: AbortSignal): Promise<Omit<Scene, "id">[]> }`
  - `getAiWriter(): AiWriter`: `FakeWriter` when `AI_WRITER=fake`. Otherwise it's `AnthropicWriter`, and with no `ANTHROPIC_API_KEY` it throws `AppError("DEPENDENCY_MISSING", CLAUDE_KEY_MISSING_MESSAGE)`.
  - `aiWriterAvailable(): boolean` in `features/ai/writer.ts`.
  - Env `AI_WRITER: z.enum(["anthropic", "fake"]).default("anthropic")`; `.env.example` documents it; `playwright.config.ts` sets `AI_WRITER: "fake"`.
  - Prompts in `prompt.ts`: `QUERIES_SYSTEM_PROMPT`, `ANGLES_SYSTEM_PROMPT`, `SCRIPT_SYSTEM_PROMPT`; `buildAnglesPrompt({ brief, outliers }): string`, `buildScriptPrompt({ brief, angle, outliers, hint }): string`.
  - Response schemas: queries `z.object({ queries: z.array(z.string().min(2).max(100)).min(2).max(3) })`, angles `z.object({ angles: z.array(angleSchema).length(3) })`, script `z.object({ scenes: z.array(sceneSchema.omit({ id: true })).min(1).max(300) })`.
  - `FakeWriter`:
    - queries are "{topic} explained" and "{topic} theory";
    - angles are three built from the first outliers, each citing one outlier id;
    - the script has `targetUnits(...).count / 12` scenes, each with 12 English words of narration ("Scene n narration …"), the visual "Gameplay of {topic}" and the search terms `[topic]`.

What each prompt must carry:

- **Queries:** the topic, the user's angle when present and the language. It asks for 2–3 YouTube search phrases a viewer would type, in that language.
- **Angles:** the brief, then each outlier as `videoId · title · channel · views · ×score (outlier or not) · age in days · length`, with the first 500 characters of its description and its `opening` when present. It asks for exactly 3 angles for a long video, each with a working title (under 70 characters), the hook for the first 30 seconds, the structure that worked as 3–8 beats, why it works for this audience, and the `videoId`s it draws on (only ids from the list). The angles should be distinct from each other, and the user's angle goes first when the data supports it.
- **Script:** the brief, the angle and the evidence outliers. It targets `targetUnits(...)` words or characters in total, scenes of 3–8 seconds of narration, and each scene with `narration`, `visual` (what is on screen, with no real people and no game characters described as real people), 1–5 `searchTerms` and an optional `onScreenText` under 80 characters. The retention rules are ADR-0080's restated for a long video: the title's promise is kept in the first 30 seconds; open on the payoff or on a question whose answer is withheld; no dull stretch; the strongest wording that is still true; no sponsor reads, sign-offs or "like and subscribe"; and re-engage at about 3 and 6 minutes with a new question or escalation (the minute marks ADR-0080 left out for Shorts). It is written in the brief's language, and an optional `hint` is appended.
- `AnthropicWriter.script` checks the estimate: when `lengthVerdict` isn't `on_target` by more than 25%, it calls once more with `hint` = "That script runs about X min; the target is Y min. Rewrite it to the target length." and keeps the second answer.

- [ ] **Step 1: Write the failing tests**

```ts
// features/ai/prompt.test.ts
it("lists each outlier with its id, ratio and opening", () => {
  const prompt = buildAnglesPrompt({ brief, outliers: [outlier] })
  expect(prompt).toContain("abc123DEF45")
  expect(prompt).toContain("×5.0")
  expect(prompt).toContain("Fake opening")
})
it("targets the brief's length in its language's unit", () => {
  expect(
    buildScriptPrompt({
      brief: { ...brief, lengthMinutes: 10 },
      angle,
      outliers: [],
    })
  ).toContain("about 1500 words")
  expect(
    buildScriptPrompt({
      brief: { ...brief, language: "ja" },
      angle,
      outliers: [],
    })
  ).toContain("characters")
})
it("asks for re-engagement at 3 and 6 minutes", () => {
  expect(SCRIPT_SYSTEM_PROMPT).toMatch(/3 and 6 minutes/)
})
```

```ts
// tests/integration/ai-writer.test.ts (MSW on ANTHROPIC_BASE_URL, like anthropic-selector.test.ts)
it("asks once more when the script misses the length by more than 25%", async () => {
  /* first reply: 2 scenes; second reply: enough scenes for 10 min; expect 2 requests and the second script returned */
})
it("throws EXTERNAL after two unparseable angle replies", async () => {
  /* expect rejects { code: "EXTERNAL", message: "Claude returned invalid angle JSON twice" } */
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/ai/prompt.test.ts && pnpm test:integration tests/integration/ai-writer.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the port, adapter, fake, env and doctor check**

- `AnthropicWriter(client = createClient(), model = getEnv().ANTHROPIC_MODEL)` calls `requestJson` with `effort: "medium"` for queries and `"high"` for angles and the script, `subject` `"query"`, `"angle"`, `"script"`.
- Doctor: an `"ai video"` check that's ok when `AI_WRITER=fake` or `ANTHROPIC_API_KEY` is set and `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, and warns otherwise with "AI video research needs ANTHROPIC_API_KEY and a Google OAuth client (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET)".
- If `pnpm run doctor` warns locally, add **B5** under "Blockers" in `docs/PROGRESS.md` with that sentence, and keep going against the fakes.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm run doctor`
Expected: PASS; the doctor prints the `ai video` line.

- [ ] **Step 5: Commit**

```bash
git add features lib/env.ts .env.example playwright.config.ts scripts tests docs/PROGRESS.md
git commit -m "feat(ai): Claude writes search queries, angles and scripts behind a port"
```

---

### Task 10: Create an AI video and run research

**Files:**

- Create: `features/ai/service.ts`, `features/ai/actions.ts`, `features/ai/research.ts`, `features/pipeline/steps/research.ts`, `tests/integration/ai-research.test.ts`
- Modify: `features/pipeline/handlers.ts`, `features/pipeline/detail.ts`, `features/projects/service.ts` (`retryProject`), `docs/PIPELINE.md`, `docs/BUSINESS_LOGIC.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `lib/i18n/errors-pt-br.ts`

**Interfaces:**

- Consumes: `aiBriefSchema`, `assertTransition(…, kind)` (task 3); `assertAiLength`, `assertAiVideoAllowance`, `researchBilled`, `recordUsage` (task 4); `Downloader.search`, `captions`, `YouTubeClient.publicVideos`, `channelsById`, `playlistPage` (task 5); `channelMedian`, `scoreOutliers`, `OUTLIER` (task 6); `aiRepository` (task 8); `getAiWriter`, `aiWriterAvailable` (task 9); `withGoogleToken`, `publishingRepository.getChannel`, `spendQuota`, `LIST_UNITS`
- Produces:
  - `createAiProject(db, input: unknown, ctx: { workspaceId: string; userId: string }): Promise<{ projectId: string }>`
  - `researchAgain(db, projectId): Promise<void>` from `awaiting_angle`, `failed` or `cancelled`. It calls `assertClaudeRun` only when `researchBilled(runs)`.
  - `type AiProject = Project & { kind: "ai"; brief: AiBrief }` and `aiProjectOrThrow(db, projectId): Promise<AiProject>`: `NOT_FOUND` "AI video not found" for any other kind.
  - `type ResearchDetail = Extract<StepDetail, { kind: "research" }>`
  - Actions: `createAiProjectAction(input: unknown)` returns `{ projectId }` and revalidates `/`. `researchAgainAction(projectId: unknown)` runs through `forProject` and revalidates `/ai/${id}`.
  - `runResearch(ctx: { db: Db; project: AiProject; downloader: Downloader; youtube: YouTubeClient; writer: AiWriter; scratch: string; signal: AbortSignal; report: (detail: ResearchDetail, progress: number) => void }): Promise<{ queries: string[]; outliers: Outlier[]; angles: Angle[] }>`
  - `researchStep: JobHandler`, registered as `research`.
  - `stepDetailSchema` gains `{ kind: "research", phase: z.enum(["searching", "stats", "captions", "angles"]), done: z.number(), total: z.number() }`.
  - `RESEARCH = { perQuery: 25, maxQueries: 5, maxVideos: 150, maxChannels: 15, captionsFor: 5 }`

`createAiProject`, in order:

1. Parse the brief.
2. Refuse with `UNAUTHORIZED` "Connect a YouTube channel in Settings › Connected channels to research a topic" when the workspace has no channel.
3. Refuse with `DEPENDENCY_MISSING` `CLAUDE_KEY_MISSING_MESSAGE` when `!aiWriterAvailable()`.
4. `assertAiLength`, `assertAiVideoAllowance` (nothing charged), `assertClaudeRun`.
5. Create the project with `kind: "ai"`, the brief, the name `(brief.angle ?? brief.topic).slice(0, 120)`, settings from `projectSettingsFromApp()` and `importedBy: userId`, and enqueue `research`, all in one transaction.

`runResearch`, in order:

1. Queries are `[topic, angle?, ...await writer.queries(brief)]`, case-insensitively de-duplicated and capped at `maxQueries`.
2. Run each search through the downloader. Progress runs 5–35%.
3. Unique ids, capped at `maxVideos`, go to `publicVideos` in batches of 50. Each call first books `LIST_UNITS` with `spendQuota({ kind: "list" })` and, when that's refused, throws `CONFLICT` "Today's YouTube quota is used up. Research again after the reset."
4. Take the `maxChannels` channels with the most hits. `channelsById` gives their uploads playlists, `playlistPage(uploads, null)` gives their recent ids, and `publicVideos` gives those ids' stats, all booked the same way. Progress runs 35–60%.
5. `scoreOutliers`. When it returns nothing, throw `VALIDATION` "YouTube has no long videos on this topic yet. Try a broader topic."
6. `captions` for the first `captionsFor` outliers in the brief's language (a failure is a null `opening`, logged at warn), cut by `vttText`. Progress runs 60–75%.
7. `writer.angles`. Drop evidence ids that aren't among the outliers, and drop an angle with none left. When no angle is left, throw `EXTERNAL` "Claude's angles didn't cite the videos found". Progress runs 75–95%.

`researchStep`, in order:

1. `beginStep(db, job.projectId, "researching")`.
2. Build the downloader with `getDownloader({ relayUserId: project.importedBy, jobId: job.id, logger })` and call `runResearch`.
3. Read `runs` before saving, then `saveResearch`.
4. Record one `claude_run` when `researchBilled(runsBefore)`.
5. `completeStep(db, id, "awaiting_angle")`.

`retryProject` already enqueues `jobTypeForStep(target)`, so a failed research re-runs the job with no new code. It counts as a re-run only once it saves.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-research.test.ts; createTestEnv({ DOWNLOADER: "fake", YOUTUBE_CLIENT: "fake", AI_WRITER: "fake" }), a workspace with a channel (copy the seed from tests/integration/publishing-channel.test.ts)
it("researches a topic into three angles citing outliers", async () => {
  const { projectId } = await createAiProject(db, brief, ctx)
  await runJobs(db, ["research"])
  const project = await projectRepository(db).getOrThrow(projectId)
  const research = await aiRepository(db).getResearch(projectId)
  expect(project.status).toBe("awaiting_angle")
  expect(research!.angles).toHaveLength(3)
  expect(research!.outliers[0]!.opening).toMatch(/^Fake opening/)
  const ids = new Set(research!.outliers.map((o) => o.videoId))
  expect(
    research!.angles.every((a) => a.evidence.every((id) => ids.has(id)))
  ).toBe(true)
  expect(await claudeRunsThisMonth(db, ctx.workspaceId)).toBe(1)
})
it("bills the first run, not the next two, then the fourth", async () => {
  /* research, then researchAgain + runJobs three times; claude runs 1, 1, 1, 2 */
})
it("asks for a channel before researching", async () => {
  /* no youtube_channels row → rejects { code: "UNAUTHORIZED", message: "Connect a YouTube channel in Settings › Connected channels to research a topic" } */
})
it("refuses a 10-minute video on Free", async () => {
  /* lengthMinutes 10 on a free workspace → rejects "Your plan's AI videos are up to 5 minutes" */
})
it("fails with a clear message when there are no long videos", async () => {
  /* the YouTube fake configured to return only Shorts for this topic → project failed, failedStep researching, error "YouTube has no long videos on this topic yet. Try a broader topic." */
})
it("drops angles whose evidence wasn't found", async () => {
  /* a writer stub returning one angle citing "nope" and two valid → research saves 2 angles */
})
it("answers NOT_FOUND for another workspace's project", async () => {
  /* researchAgainAction with a foreign id under testViewer → { ok: false, error: { code: "NOT_FOUND" } } */
})
it("returns to the angles when research again is cancelled", async () => {
  /* after a first research, researchAgain then cancelProject → status awaiting_angle */
})
```

Give `YouTubeFake` a "Shorts only" switch keyed by a query containing `shorts-only`, so the test uses topic `"shorts-only topic"`.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/ai-research.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the interfaces above**

Add each new error message's pt-BR:

- "AI video not found": "Vídeo com IA não encontrado"
- "Connect a YouTube channel …": "Conecte um canal do YouTube em Configurações › Canais conectados para pesquisar um tema"
- "Today's YouTube quota …": "A cota do YouTube de hoje acabou. Pesquise de novo depois que ela renovar."
- "YouTube has no long videos …": "O YouTube ainda não tem vídeos longos sobre esse tema. Tente um tema mais amplo."
- "Claude's angles didn't cite …": "Os ângulos do Claude não citaram os vídeos encontrados"

- [ ] **Step 4: Write ADR-0100 and the docs**

- **ADR-0100, "Research ranks YouTube outliers found with yt-dlp":**
  - Decision: queries (topic, angle and 2–3 from Claude), `ytsearch25` through the relay on hosted instances, stats only through `videos.list`, `channels.list` and `playlistItems.list` booked against the shared quota (about 20 units a run), and the outlier formula with its constants. Opening captions of the top 5 come from yt-dlp subtitles. One `ai_research` row per project, replaced on each run.
  - Alternatives: `search.list` (100 units a search caps the app at a handful of videos a day); subscriber-based ratios (a channel's views don't track its subscribers).
  - Consequences: research on the hosted app needs the creator's browser open with the extension, like an import; the constants are guesses until real runs tune them; whether `ytsearch` and subtitles work through the relay is unverified.
- **PIPELINE.md:** a "15. research (`researching → awaiting_angle`, AI videos)" section with the steps above.
- **BUSINESS_LOGIC.md:** a new "AI video" section with the brief, the research rules and the billing rule.
- **ARCHITECTURE.md:** the adapter list gains `AiWriter` and `Downloader.search`, and the request/worker table gains research.

- [ ] **Step 5: Run them and check they pass**

Run: `pnpm test:integration tests/integration/ai-research.test.ts && pnpm vitest run lib/i18n`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add features lib tests docs
git commit -m "feat(ai): create an AI video and research outlier angles"
```

---

### Task 11: Pick an angle, write the script, save edits, Go

**Files:**

- Create: `features/pipeline/steps/write-script.ts`, `features/pipeline/steps/voice.ts`, `tests/integration/ai-script.test.ts`
- Modify: `features/ai/service.ts`, `features/ai/actions.ts`, `features/pipeline/handlers.ts` (`onJobFinalFailure`), `features/projects/service.ts` (`retryProject`), `docs/PIPELINE.md`, `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`, `lib/i18n/errors-pt-br.ts`, `lib/i18n/errors.ts`

**Interfaces:**

- Consumes: everything above; `chargeAiVideo`, `refundAiVideo` (task 8); `scriptProblem`, `scenesSchema`, `lengthVerdict` (task 7)
- Produces:
  - `SCRIPT_WRITES_PER_VIDEO = 5`
  - `chooseAngle(db, projectId, index: number)` from `awaiting_angle`. The index has to be inside `research.angles`, otherwise `VALIDATION` "Pick an angle first". Past `SCRIPT_WRITES_PER_VIDEO` Claude scripts it throws `CONFLICT` "You've written 5 scripts for this video. Edit this one or start a new video." Otherwise it calls `aiRepository.chooseAngle`, transitions to `scripting` and enqueues `write_script`.
  - `backToAngles(db, projectId)`: `awaiting_script → awaiting_angle`.
  - `saveScript(db, projectId, scenes: unknown): Promise<{ version: number; savedAt: string }>`. It only writes in `awaiting_script`, otherwise `CONFLICT` "This script was sent to voicing and can't change now". It parses with `scenesSchema` and then calls `saveEdit`.
  - `startAiVideo(db, projectId): Promise<void>`. In one transaction that locks the project row (`select … for update`): `assertTransition(status, "voicing", "ai")`, then `scriptProblem(latest.scenes, brief.language, { maxMinutes: Math.min(20, plan.aiVideoMaxMinutes ? plan.aiVideoMaxMinutes * 1.1 : 20) })` throwing `VALIDATION` with its message, then `chargeAiVideo(tx, project, latest.id)`, transition to `voicing`, and enqueue `voice`.
  - Actions, each through `forProject` with `aiProjectOrThrow`: `chooseAngleAction(projectId, index)`, `backToAnglesAction(projectId)`, `saveScriptAction(projectId, scenes)` (revalidates nothing; the editor keeps its state), and `startAiVideoAction(projectId)` (revalidates `/ai/${id}`).
  - `writeScriptStep`: `beginStep("scripting")`, then `writer.script({ brief, angle: research.angles[chosenAngle], outliers: evidence })`, then each scene gets a `crypto.randomUUID()` id, then `addScript(origin "claude")`, then `completeStep("awaiting_script")`.
  - `voiceStep` (the step-2 stub): it throws `AppError("DEPENDENCY_MISSING", "Voicing isn't built yet. Your script is saved and this AI video wasn't counted.")`.
  - `AI_DRAFT_JOB_TYPES: ReadonlySet<JobType> = new Set(["voice"])` in `features/pipeline/handlers.ts`. `onJobFinalFailure` calls `refundAiVideo(db, job.projectId)` for these before `markFailed`.
  - `retryProject`: when `target === "voicing"`, it calls `chargeAiVideo(tx, project, (await aiRepository(tx).latestScript(id))!.id)` before enqueueing.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-script.test.ts; the same env as ai-research.test.ts, with research already run
it("writes a script from the picked angle", async () => {
  await chooseAngle(db, projectId, 1)
  await runJobs(db, ["write_script"])
  const script = await aiRepository(db).latestScript(projectId)
  expect(script).toMatchObject({ origin: "claude", angleIndex: 1, version: 1 })
  expect(lengthVerdict(scriptMs(script!.scenes, "en"), 5 * 60_000)).toBe(
    "on_target"
  )
})
it("charges one AI video on Go and enqueues voicing", async () => {
  await startAiVideo(db, projectId)
  expect((await projectRepository(db).getOrThrow(projectId)).status).toBe(
    "voicing"
  )
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  await expect(startAiVideo(db, projectId)).rejects.toMatchObject({
    code: "INVALID_TRANSITION",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})
it("gives the AI video back when voicing fails, and charges again on retry", async () => {
  await startAiVideo(db, projectId)
  await runJobs(db, ["voice"])
  const failed = await projectRepository(db).getOrThrow(projectId)
  expect(failed).toMatchObject({ status: "failed", failedStep: "voicing" })
  expect(failed.error).toBe(
    "Voicing isn't built yet. Your script is saved and this AI video wasn't counted."
  )
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  await retryProject(db, projectId)
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})
it("keeps the approved script after Go", async () => {
  await startAiVideo(db, projectId)
  await expect(saveScript(db, projectId, scenes)).rejects.toThrow(
    "This script was sent to voicing and can't change now"
  )
})
it("refuses a script past Free's 5-minute cap", async () => {
  /* saveScript with 1_000 words of narration → startAiVideo rejects "The script runs about 6.7 min. Keep it between 1 and 5.5 minutes." */
})
it("stops after five scripts for one video", async () => {
  /* chooseAngle + write_script + backToAngles five times; the sixth chooseAngle rejects "You've written 5 scripts for this video. Edit this one or start a new video." */
})
it("cancelling the script returns to the angles", async () => {
  /* chooseAngle then cancelProject → awaiting_angle */
})
```

`aiVideosThisMonth` reads `usageTotals(...).aiVideos` for the current month.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/ai-script.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the interfaces above**

pt-BR for the new errors:

- "Pick an angle first": "Escolha um ângulo primeiro"
- "This script was sent to voicing …": "Este roteiro foi para a narração e não pode mais mudar"
- "Every scene needs narration": "Toda cena precisa de narração"
- "Voicing isn't built yet …": "A narração ainda não está pronta. Seu roteiro está salvo e este vídeo com IA não foi contado."
- With values, as patterns in `lib/i18n/errors.ts`: "Você escreveu {n} roteiros para este vídeo. Edite este ou comece um vídeo novo." and "O roteiro tem cerca de {m} min. Deixe entre 1 e {max} minutos."

- [ ] **Step 4: Write ADR-0102 and the docs**

- **ADR-0102, "Scripts are versioned scenes with a per-language length estimate":**
  - Decision: the scene shape; Claude versions kept and each burst of edits collapsing into one `edit` version; the speech rates with characters for ja and zh; one length retry at more than ±25%; at most 5 Claude scripts per video, free because Go's AI video covers them; Go's checks (narration in every scene, 1–20 min, plan cap × 1.1).
  - Alternatives: free-text scripts (nothing to voice or source scene by scene); billing every script (the spec says the AI video covers the script).
  - Consequences: the rates are estimates until voicing measures real audio; a sixth script needs a new video.
- **PIPELINE.md:** "16. write_script (`scripting → awaiting_script`)" and "17. voice (`voicing`, step 3; fails with a refund in step 2)".
- **BUSINESS_LOGIC.md › AI video:** the script rules, Go and the refund.

- [ ] **Step 5: Run them and check they pass**

Run: `pnpm test:integration tests/integration/ai-script.test.ts tests/integration/ai-research.test.ts && pnpm vitest run lib/i18n`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add features lib tests docs
git commit -m "feat(ai): write, edit and approve the script, and count the AI video on Go"
```

---

### Task 12: The sidebar entry and the create page

**Files:**

- Create: `components/ai/messages.ts`, `components/ai/new-ai-video.tsx`, `components/ai/new-ai-video.test.tsx`, `features/ai/queries.ts`, `app/(app)/ai/new/page.tsx`
- Modify: `components/app-shell/app-sidebar.tsx`, `components/app-shell/messages.ts`, `components/app-shell/app-shell.test.tsx`, `docs/UX_PATTERNS.md`, `docs/COMPONENTS.md`

**Interfaces:**

- Consumes: `createAiProjectAction` (task 10); `aiVideosLeft` (task 4); `getAppSettings`; `LANGUAGE_CODES`, `languageOptions`
- Produces:
  - `getNewAiVideoPage(): Promise<{ workspaceName: string; defaults: { language: string }; hasChannel: boolean; writerAvailable: boolean; plan: { aiVideos: number | null; left: number | null; maxMinutes: number | null } }>` in `features/ai/queries.ts`. The default language is the workspace's `language` setting unless it's `"auto"`, in which case it's the interface locale's (`en-US → "en"`, `pt-BR → "pt"`).
  - `NewAiVideo` (client), with props equal to that return value.
  - `NavItem.href` gains `"/ai/new"`; the item uses `SparkleIcon`, label `t.aiVideo` and is `active` when `pathname.startsWith("/ai")`. It sits between Projects and Analytics.
  - `components/ai/messages.ts` exports `aiVideo = defineMessages({...})` holding every string of tasks 12–14.

Page layout, per UX_PATTERNS:

- **Header:** context line is the workspace name and the title (`h1`) is "New AI video" / "Novo vídeo com IA". There's no back button. The primary is "Research" / "Pesquisar" with `Kbd` `⌘↵`, disabled while pending or when `!hasChannel || !writerAvailable || left === 0`.
- **Stage:** a form with these fields:
  - "Topic" / "Tema", placeholder "GTA 6".
  - "Angle (optional)" / "Ângulo (opcional)", placeholder "Explaining the ending of GTA 6" / "Explicando o final de GTA 6".
  - "Length" / "Duração" as a `Segmented` of "5 min", "10 min" and "15 min". Options over `maxMinutes` are disabled, with the note "Free videos are up to 5 minutes." / "Vídeos no plano Grátis têm até 5 minutos."
  - "Script language" / "Idioma do roteiro" as a `Select` of `languageOptions(locale)` without "auto".
- **Inspector:** "What happens next" / "O que acontece depois", with "Research looks at what's working on YouTube for this topic and suggests 3 angles. It uses one Claude pick; the first 2 re-runs are free." / "A pesquisa analisa o que está funcionando no YouTube sobre o tema e sugere 3 ângulos. Usa uma escolha do Claude; as 2 primeiras repetições são grátis." Its footer is `aiVideosLeft(left, limit)` ("2 of 4 AI videos left this month" / "2 de 4 vídeos com IA restantes neste mês"), or "No limit on AI videos" / "Sem limite de vídeos com IA".
- **Blocked states**, each an `Alert` in the stage above the form:
  - No channel: "Research reads YouTube with your channel's access. Connect one in Settings › Connected channels." / "A pesquisa lê o YouTube com o acesso do seu canal. Conecte um em Configurações › Canais conectados.", with a link to `/settings/channels`.
  - No Claude: `CLAUDE_KEY_MISSING_MESSAGE`'s translation.
  - None left: "You've used this month's AI videos. They come back on {date}." / "Você usou os vídeos com IA deste mês. Eles voltam em {date}."
- **Submit:** on success, `router.push` to `/ai/{projectId}/research`; on error the message goes under the form in pink.

- [ ] **Step 1: Write the failing tests**

```tsx
// components/app-shell/app-shell.test.tsx, with the file's existing sidebar render helper
it("links AI video in the sidebar", () => {
  renderSidebar({ pathname: "/ai/new" })
  expect(screen.getByRole("link", { name: "AI video" })).toHaveAttribute(
    "aria-current",
    "page"
  )
})
// components/ai/new-ai-video.test.tsx
it("sends the brief and opens the research", async () => {
  createAiProjectAction.mockResolvedValue({
    ok: true,
    value: { projectId: "p1" },
  })
  render(<NewAiVideo {...ready} />)
  await user.type(screen.getByLabelText("Topic"), "GTA 6")
  await user.click(screen.getByRole("radio", { name: "10 min" }))
  await user.click(screen.getByRole("button", { name: /Research/ }))
  expect(createAiProjectAction).toHaveBeenCalledWith({
    topic: "GTA 6",
    angle: "",
    lengthMinutes: 10,
    language: "en",
  })
  expect(push).toHaveBeenCalledWith("/ai/p1/research")
})
it("caps Free at 5 minutes", () => {
  render(
    <NewAiVideo {...ready} plan={{ aiVideos: 1, left: 1, maxMinutes: 5 }} />
  )
  expect(screen.getByRole("radio", { name: "10 min" })).toBeDisabled()
})
it("asks for a channel first", () => {
  render(<NewAiVideo {...ready} hasChannel={false} />)
  expect(screen.getByRole("button", { name: /Research/ })).toBeDisabled()
  expect(
    screen.getByRole("link", { name: /Connected channels/ })
  ).toHaveAttribute("href", "/settings/channels")
})
```

Use the `Segmented` item role the component already exposes; if it's `button` with `aria-pressed`, assert that instead.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/app-shell components/ai`
Expected: FAIL.

- [ ] **Step 3: Implement the page, the sidebar entry and the copy**

Sidebar copy: en-US "AI video", pt-BR "Vídeo com IA". Register the page's shortcuts (`⌘↵` Research). Add `UX_PATTERNS.md` › "AI video" with the create page frame and run its checklist. Add `NewAiVideo` to `COMPONENTS.md`.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run components && pnpm check:guidelines`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components features/ai/queries.ts app docs
git commit -m "feat(ai): AI video in the sidebar and the brief form"
```

---

### Task 13: The research page

**Files:**

- Create: `components/ai/ai-project-header.tsx`, `components/ai/ai-progress.tsx`, `components/ai/research-view.tsx`, `components/ai/research-view.test.tsx`, `app/(app)/ai/[id]/page.tsx`, `app/(app)/ai/[id]/research/page.tsx`, `app/(app)/ai/[id]/error.tsx`, `app/(app)/ai/[id]/loading.tsx`, `app/(app)/ai/[id]/not-found.tsx`
- Modify: `features/ai/queries.ts`, `app/(app)/projects/[id]/layout.tsx`, `components/ai/messages.ts`, `docs/UX_PATTERNS.md`, `docs/COMPONENTS.md`

**Interfaces:**

- Consumes: `researchAgainAction`, `chooseAngleAction`, `retryProjectAction`, `cancelProjectAction`, `aiPageFor`, `AI_PIPELINE_STEPS`, `stepStates`, `useProjectEvents`, `DeleteProjectDialog`, `PageHeader` parts
- Produces:
  - `getAiProject(id): Promise<{ project: AiProject; research: AiResearch | null; script: AiScript | null; snapshot: ProjectSnapshot; aiVideosLeft: number | null; freeRerunsLeft: number } | undefined>`, where `freeRerunsLeft = Math.max(0, 1 + FREE_RESEARCH_RERUNS - research.runs)`. It's undefined for a foreign id or a stream project.
  - `/ai/[id]` redirects (`replace`) to `/ai/${id}/${aiPageFor(status, failedStep)}`. `/projects/[id]`'s layout redirects AI projects to `/ai/${id}`.
  - `AiProjectHeader({ project, tab: "research" | "script", hasScript, state?: React.ReactNode, actions: React.ReactNode, primary: React.ReactNode })`. It renders back to `/`, a context line "AI video · {topic} · {n} min", the title `h1`, a `StatusPill` from `projectSignal`, a `Segmented` of "Research" | "Script" ("Pesquisa" | "Roteiro") where Script is disabled without a script, a divider, the actions, a delete ghost icon button with `DeleteProjectDialog`, and then the primary.
  - `AiProgress({ snapshot, steps = AI_PIPELINE_STEPS })` shows step rows with the running one's phase text from its `research` detail ("Searching YouTube · 2 of 4" / "Buscando no YouTube · 2 de 4", "Reading stats" / "Lendo estatísticas", "Reading openings" / "Lendo aberturas", "Asking Claude for angles" / "Pedindo ângulos ao Claude"), and "Cancel" / "Cancelar". In `failed` it shows the error in pink and "Retry" / "Tentar de novo".
  - `ResearchView({ data })` (client) uses `useProjectEvents(snapshot)`.

Page layout:

- **Header:** the secondary action is "Research again" / "Pesquisar de novo", enabled in `awaiting_angle`, `failed` and `cancelled`. The primary is "Write the script" / "Escrever o roteiro" with `Kbd` `⌘↵`, enabled in `awaiting_angle` with an angle selected.
- **Stage:**
  - In `researching`: `AiProgress`.
  - Otherwise: three angle cards as a radio group labelled "Angles" / "Ângulos". Each card shows a mono label "Angle 1" / "Ângulo 1" and its `Kbd` (`1`, `2`, `3`), the title and the hook. A selected card has the 2 px foreground ring. In `scripting` and later, the chosen angle carries a mint `StatusPill` "Chosen" / "Escolhido" and the group is read-only.
  - Below the cards, an "Outliers" / "Vídeos fora da curva" table with the columns "Video" (a link to `https://www.youtube.com/watch?v=…` with `rel="noreferrer"`), "Channel", "Views", "× channel" and "Age". Numbers are mono. Rows with `outlier: false` show "Below the outlier mark" / "Abaixo da marca" in the × cell's title.
- **Inspector:** the selected angle under a mono label "Selected · Angle 2", with sections "Hook" / "Gancho", "Structure that worked" / "Estrutura que funcionou" (an ordered list), "Why it works" / "Por que funciona", and "Evidence" / "Evidências" (titles of the cited outliers). The footer reads `freeRerunsLeft > 0 ? "{n} free re-runs left" : "Research again uses one Claude pick"` (pt-BR "{n} repetições grátis restantes" / "Pesquisar de novo usa uma escolha do Claude").
- **Keys:** `1`, `2` and `3` select an angle, and `⌘↵` writes the script. Both are listed with `useSetPageShortcuts`.
- "Write the script" calls `chooseAngleAction(id, selected)` and then `router.push` to `/ai/{id}/script`.

- [ ] **Step 1: Write the failing tests**

```tsx
it("picks an angle with 2 and writes the script", async () => {
  render(<ResearchView data={awaitingAngle} />)
  await user.keyboard("2")
  expect(screen.getByRole("radio", { name: /Angle 2/ })).toBeChecked()
  expect(screen.getByRole("region", { name: /Selected/ })).toHaveTextContent(
    awaitingAngle.research.angles[1]!.hook
  )
  await user.click(screen.getByRole("button", { name: /Write the script/ }))
  expect(chooseAngleAction).toHaveBeenCalledWith("p1", 1)
})
it("shows progress while researching", () => {
  render(<ResearchView data={researching} />)
  expect(screen.getByText("Searching YouTube · 2 of 4")).toBeInTheDocument()
  expect(
    screen.getByRole("button", { name: /Write the script/ })
  ).toBeDisabled()
})
it("offers retry after a failed research", () => {
  /* failed with failedStep researching → the error text and a Retry button calling retryProjectAction */
})
it("links each outlier to YouTube", () => {
  /* the first row's link href is https://www.youtube.com/watch?v=<id> */
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/ai/research-view.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the routes, the query, the components and the copy**

`not-found.tsx` reads "This AI video doesn't exist or isn't in this workspace." / "Este vídeo com IA não existe ou não é deste espaço de trabalho." `loading.tsx` is a skeleton of the header, three cards and the inspector. `error.tsx` follows `app/(app)/projects/[id]/error.tsx`. Extend `docs/UX_PATTERNS.md` › "AI video" with the research page and run its checklist.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run components && pnpm check:guidelines && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components features/ai/queries.ts app docs
git commit -m "feat(ai): research page with outliers and angles"
```

---

### Task 14: The script page

**Files:**

- Create: `components/ai/script-editor.tsx`, `components/ai/use-script-edit.ts`, `components/ai/script-editor.test.tsx`, `components/ai/use-script-edit.test.tsx`, `app/(app)/ai/[id]/script/page.tsx`
- Modify: `components/ai/messages.ts`, `docs/UX_PATTERNS.md`, `docs/COMPONENTS.md`

**Interfaces:**

- Consumes: `saveScriptAction`, `startAiVideoAction`, `backToAnglesAction`, `retryProjectAction`, `cancelProjectAction` (task 11); `splitScene`, `mergeScenes`, `moveScene`, `removeScene`, `narrationMs`, `scriptMs`, `lengthVerdict`, `scriptProblem` (task 7); `AiProjectHeader`, `AiProgress` (task 13)
- Produces:
  - `useScriptEdit({ projectId, initial: Scene[], language, editable: boolean }): { scenes; selected: number; select(i); update(i, patch: Partial<Omit<Scene, "id">>); split(i, at); merge(i); move(i, to); remove(i); undo(); redo(); saveState: "saved" | "saving" | "unsaved" | { error: string } }`. It autosaves 800 ms after the last change through `saveScriptAction` and keeps at most 50 undo steps.
  - `ScriptEditor({ data })` (client).

Page layout:

- **Header:** the state slot shows the save state ("Saving…" / "Salvando…", "Saved" / "Salvo", or the error in pink). The secondary is "Change angle" / "Trocar ângulo" (ghost), enabled in `awaiting_script`. The primary is "Go" / "Gerar vídeo" with `Kbd` `⌘↵`, enabled in `awaiting_script` when `scriptProblem` is null and the save state is `saved`.
- **Stage:**
  - In `scripting`: `AiProgress`.
  - Otherwise, an ordered list labelled "Scenes" / "Cenas". Each scene is a row with a mono "Scene 3" / "Cena 3" and its estimate ("0:06" mono), a `Textarea` "Narration" / "Narração", an `Input` "Visual", an `Input` "Search terms" / "Termos de busca" (comma-separated, at most 5), and an `Input` "On-screen text (optional)" / "Texto na tela (opcional)". Rows aren't cards inside cards; they're separated by hairlines.
  - In `voicing`, `failed` and `cancelled`, the fields are read-only. `failed` shows `AiProgress`'s error and Retry above the list.
- **Inspector:**
  - Under "Length" / "Duração": "{estimate} of {target}" / "{estimate} de {target}" in mono, plus a verdict `StatusPill`: "On target" / "Na meta" (mint), "{d} over" / "{d} acima" (amber), "{d} under" / "{d} abaixo" (amber).
  - "{n} scenes" / "{n} cenas".
  - Under "Selected · Scene 3" / "Selecionada · Cena 3", the buttons "Split at the cursor" / "Dividir no cursor" (`⌥S`), "Merge with next" / "Juntar com a próxima" (`⌥M`), "Move up" / "Subir" (`⌥↑`), "Move down" / "Descer" (`⌥↓`) and "Delete scene" / "Excluir cena" (`⌥⌫`), each with its `Kbd`.
  - Footer: "Go uses one of your {left} AI videos left this month. Voice, footage and the edit then run on their own." / "Gerar vídeo usa um dos seus {left} vídeos com IA restantes neste mês. Narração, imagens e edição rodam sozinhas depois." When `scriptProblem` isn't null, its message replaces the footer in pink.
- **Keys:** they work inside the fields, matched on `event.code` with `altKey` (the Option key on macOS types other characters), plus `⌘Z` / `⇧⌘Z` and `⌘↵`. All are listed with `useSetPageShortcuts`.
- **Go** calls `startAiVideoAction(id)` and then `router.refresh()`.

- [ ] **Step 1: Write the failing tests**

```tsx
// components/ai/use-script-edit.test.tsx
it("autosaves edits and undoes them", async () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useScriptEdit(args))
  act(() => result.current.update(0, { narration: "new line" }))
  expect(result.current.saveState).toBe("unsaved")
  await act(() => vi.advanceTimersByTimeAsync(800))
  expect(saveScriptAction).toHaveBeenCalledWith("p1", [
    expect.objectContaining({ narration: "new line" }),
  ])
  act(() => result.current.undo())
  expect(result.current.scenes[0]!.narration).toBe(args.initial[0]!.narration)
})
// components/ai/script-editor.test.tsx
it("splits a scene at the cursor with ⌥S", async () => {
  render(<ScriptEditor data={awaitingScript} />)
  const field = screen.getAllByLabelText("Narration")[0]!
  await user.click(field)
  field.setSelectionRange(8, 8)
  await user.keyboard("{Alt>}s{/Alt}")
  expect(screen.getAllByLabelText("Narration")).toHaveLength(
    awaitingScript.script.scenes.length + 1
  )
})
it("shows the length against the target", () => {
  render(<ScriptEditor data={awaitingScript} />)
  expect(screen.getByRole("region", { name: "Length" })).toHaveTextContent(
    "5:00 of 5:00"
  )
  expect(screen.getByText("On target")).toBeInTheDocument()
})
it("blocks Go while a scene has no narration", async () => {
  /* clear scene 1's narration → Go disabled and "Every scene needs narration" in the footer */
})
it("locks the fields after Go", () => {
  /* data in voicing → the narration fields are read-only and Go is disabled */
})
```

`awaitingScript` holds 25 scenes of 30 English words each (750 words → 5:00).

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/ai`
Expected: FAIL.

- [ ] **Step 3: Implement the hook, the editor, the route and the copy**

Extend `docs/UX_PATTERNS.md` › "AI video" with the script page: scenes in the stage, length in the inspector, and no dock until voicing gives the scenes real times. Then run its checklist. Add `ScriptEditor` and `useScriptEdit` to `COMPONENTS.md`.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run components && pnpm check:guidelines && pnpm lint && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components app docs
git commit -m "feat(ai): script page with scene edits, a live length and Go"
```

---

### Task 15: End to end and the phase entry

**Files:**

- Create: `tests/e2e/ai-video.spec.ts`
- Modify: `docs/PROGRESS.md`

**Interfaces:**

- Consumes: everything above; `seedYouTubeChannel`, `removeYouTubeChannel` from `tests/e2e/utils/youtube.ts`; `expectNoSeriousA11yViolations`

- [ ] **Step 1: Write the e2e test**

```ts
test.beforeAll(seedYouTubeChannel)
test.afterAll(removeYouTubeChannel)

test("researches, scripts and sends an AI video to voicing", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto("/")
  await page.getByRole("link", { name: "AI video" }).click()
  await expect(page).toHaveURL("/ai/new")
  await expectNoSeriousA11yViolations(page)
  await page.getByLabel("Topic").fill("GTA 6")
  await page.getByRole("button", { name: /Research/ }).click()

  await expect(page).toHaveURL(/\/ai\/[\w-]+\/research$/)
  await expect(page.getByRole("radio", { name: /Angle/ })).toHaveCount(3, {
    timeout: 30_000,
  })
  await page.keyboard.press("2")
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /Write the script/ }).click()

  await expect(page).toHaveURL(/\/script$/)
  const first = page.getByLabel("Narration").first()
  await expect(first).toBeVisible({ timeout: 30_000 })
  await first.fill(
    "GTA 6 ends with a twist nobody saw coming, and here is why."
  )
  await expect(page.getByText("Saved")).toBeVisible()
  await expectNoSeriousA11yViolations(page)
  await page.getByRole("button", { name: /^Go/ }).click()

  await expect(page.locator("main").getByText("Voicing failed")).toBeVisible({
    timeout: 30_000,
  })
  await page.goto("/settings/workspace/plan")
  await expect(page.getByText("1 of 1 left this month")).toBeVisible()
})
```

The e2e workspace is on Free, so the brief keeps the 5-minute default, and after the refund the plan page shows the AI video back.

- [ ] **Step 2: Run it and check it passes**

Run: `pnpm test:e2e tests/e2e/ai-video.spec.ts`
Expected: PASS.

- [ ] **Step 3: Update `docs/PROGRESS.md`**

- Check off Phase 54's three "Before step 2" items.
- Add "Phase 55: AI video research and script (ADR-0099 to ADR-0102)" with one checked line per task of this plan, plus one unchecked line: "Step 3 replaces the voicing stub; until then Go fails and refunds, so don't deploy this phase to the hosted app alone".
- Under "Not verified", add: `ytsearch` and subtitles through the extension relay; the outlier constants and the speech rates on real runs; whether Claude's angles and scripts are good, which was only tested against parsing and the fake.

- [ ] **Step 4: Run the full gate and check it passes**

Run: `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e docs/PROGRESS.md
git commit -m "test(e2e): AI video from the sidebar to Go"
```
