# AI video: voice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After Go, Nimbus voices the approved script scene by scene with an ElevenLabs stock voice picked on the script page, stores one narration file with word timings as the project's transcript and a per-scene timeline, lets the person hear it on the script page, and moves the project on to `sourcing`, where a stub holds it until step 4.

**Architecture:** A `VoiceSynth` port (`features/voice/`) with an ElevenLabs adapter and a fake returns raw 24 kHz PCM plus per-character alignment for one scene. The real `voice` job (`features/ai/voiceover.ts`, `features/pipeline/steps/voice.ts`) synthesises scenes 3 at a time, joins them with a 300 ms pause, encodes one `.m4a` `voiceover` asset with ffmpeg, turns the alignment into transcript words (`features/voice/timeline.ts`, pure), saves the scene timeline in `ai_voiceovers`, and moves `voicing → sourcing`. `sourcing` gets a `source` job whose step-3 handler fails at once and gives the AI video back, as ADR-0099 did for voicing. Two job-system gaps found in step 2 are closed on the way: an exhausted job recovered from a dead worker now goes through `onFinalFailure`, and a retry of a charged step re-checks Go's rules.

**Tech Stack:** Next.js 16 App Router (Server Actions), React 19, TypeScript strict, zod, Drizzle and Postgres (PGlite in tests), `fetch` against the ElevenLabs REST API (no SDK), system ffmpeg, Vitest, RTL, MSW, Playwright and axe.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` (step 3 of "Build order", plus "Decisions made with the user › Voice / Metering", "The flow", "Voice", "Data model changes"). Also closes Phase 55's "Step 3" items in `docs/PROGRESS.md`.

## Global Constraints

- Provider: ElevenLabs on the server's key (`ELEVENLABS_API_KEY`). Stock voices only; cloning is step 6. `ELEVENLABS_API_KEY` is **not set** on the dev machine: build against the adapter and the fake, add a `pnpm run doctor` check and a Blocker (B5) in `docs/PROGRESS.md`.
- ElevenLabs request (from the official API reference, re-check before the first real run): `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps?output_format=pcm_24000`, header `xi-api-key`, JSON body `{ text, model_id, previous_text, next_text }`; response `{ audio_base64, alignment, normalized_alignment }`, each alignment `{ characters[], character_start_times_seconds[], character_end_times_seconds[] }`. `language_code` is not supported by `eleven_multilingual_v2`, so it isn't sent. **Verify against the docs:** that `pcm_24000` is signed 16-bit little-endian mono, and the 401 body for an exhausted quota (`detail.status === "quota_exceeded"`).
- ElevenLabs' Default voices expire on **31 December 2026**; the curated list uses their **Infinity** replacements (ids below). **Verify with `GET /v1/voices/{id}` on the server's key** (the doctor check does this) before the first real run.
- Voice comes before footage; footage (step 4) is cut to the narration's scene timeline.
- Each scene is synthesised on its own (so step 5 can re-voice one), with the neighbouring scenes' narration as `previous_text` / `next_text`, and the scenes are joined with **300 ms** of silence (`SCENE_PAUSE_MS`).
- The transcript comes from ElevenLabs' character alignment of the original text, not from re-transcribing the audio. Captions, ducking and the caption editor read the project's `transcripts` row unchanged.
- Metering, verbatim from the spec: "Go counts one AI video, and that covers every model call after it: the script, storyboard vision, voice and image generation." "A run that fails before the draft gives the AI video back. A cancel after Go doesn't." Voice adds no usage event and no `PLANS` field. The re-voice cap (50% of the script's characters) is enforced in step 5; this step records the characters voiced so it can be.
- Every project status change goes through `assertTransition`. Every read and write is scoped through the project (`assertProjectAccess`, `forProject`); a foreign id answers `NOT_FOUND`.
- Text a person reads ships in **en-US and pt-BR** in the same commit. Every new `AppError` message gets its pt-BR in `lib/i18n/errors-pt-br.ts`, or a pattern in `lib/i18n/errors.ts` when it carries a value; `lib/i18n/errors.test.ts` enforces it.
- `features/*` never imports from `app/` or `components/`. Modules touching the DB, the filesystem or secrets start with `import "server-only"`. Long work runs in the worker; actions validate, write and enqueue.
- Pages follow `docs/UX_PATTERNS.md` and end with its checklist. One white `variant="primary"` per view.
- A phase is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:e2e` pass. One Conventional Commit per task. No AI attribution lines.

## Review Focus

1. **ElevenLabs returns no alignment, or a broken one** (null, arrays of different lengths, times past the audio's end, a non-finite number). The scene's words are spread evenly over its audio instead; no word is NaN, negative, or ends past its scene. Task 4.
2. **A cancel lands while the last scene is being voiced.** The move to `sourcing` fails, so no asset, voiceover row or transcript is saved, the uploaded `.m4a` is removed, and the AI video stays charged (a cancel after Go doesn't refund). Task 7.
3. **A second narration for the same project** (back to the angles from a failed sourcing, a new script, Go again). Exactly one `voiceover` asset and one `ai_voiceovers` row remain, pointing at the new script, and the old file is gone from storage. Task 7.
4. **A stock voice ElevenLabs no longer serves** (the Default voices expire on 31 December 2026, an Infinity id may change). The 404 fails voicing with "This voice isn't available anymore. Pick another one and retry.", refunds, and the person can pick another voice on the failed project and retry. Tasks 5 and 6.
5. **The old narration under a new script.** After going back to the angles and writing a new script, the script page shows no voiceover dock until the new script is voiced: the dock appears only when `ai_voiceovers.script_id` is the latest script's id. Task 8.

---

## File map

| File                                                                                                                               | Responsibility                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `features/projects/schema.ts`, `features/pipeline/state-machine.ts`, `features/jobs/schema.ts`                                     | `sourcing` status, `source` job (modify)                                                        |
| `features/pipeline/steps/source.ts`, `features/pipeline/handlers.ts`, `features/ai/schema.ts`                                      | The footage stub, `AI_DRAFT_STEPS`, refunds, stall timeouts, `aiPageFor` (create, modify)       |
| `components/projects/status-badge.tsx`, `components/projects/messages/overview.ts`, `components/ai/messages.ts`, `ai-progress.tsx` | Labels, tones, the "Find footage" step, voicing progress (modify)                               |
| `features/jobs/queue.ts`, `features/jobs/worker-loop.ts`, `features/projects/repository.ts`                                        | Recovered exhausted jobs reach `onFinalFailure`; `markFailed` only from the job's step (modify) |
| `features/ai/service.ts`, `features/projects/service.ts`                                                                           | `assertGoes`, `chargeRetry`, `setVoice` (modify)                                                |
| `features/voice/voices.ts`, `features/voice/timeline.ts`                                                                           | Stock voices; pure alignment, PCM and scene layout (create)                                     |
| `features/voice/synth.ts`, `elevenlabs.ts`, `fake.ts`                                                                              | The `VoiceSynth` port, its adapter and fake (create)                                            |
| `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`                               | `VOICE_SYNTH`, `ELEVENLABS_*`, the doctor check (modify)                                        |
| `lib/db/schema.ts`, `lib/db/migrations/0034_*.sql`, `features/ai/repository.ts`, `lib/storage/index.ts`                            | `ai_voiceovers`, `voiceover` assets, the `.m4a` key (modify, generate)                          |
| `features/ai/voiceover.ts`, `features/pipeline/steps/voice.ts`, `features/pipeline/detail.ts`                                      | The voice job (create, modify)                                                                  |
| `features/ai/actions.ts`, `features/ai/queries.ts`                                                                                 | `setVoiceAction`; `voiceAvailable`, `voiceover` on the page data (modify)                       |
| `components/ai/voice-picker.tsx`, `components/ai/voiceover-dock.tsx`, `components/ai/script-editor.tsx`                            | Voice choice in the inspector, the voiceover dock (create, modify)                              |
| `tests/integration/ai-voice.test.ts`, `ai-script.test.ts`, `job-queue.test.ts`; `tests/e2e/ai-video.spec.ts`                       | Integration and e2e (create, modify)                                                            |
| `docs/DECISIONS.md`, `BUSINESS_LOGIC.md`, `PIPELINE.md`, `ARCHITECTURE.md`, `UX_PATTERNS.md`, `PROGRESS.md`                        | ADR-0104 to ADR-0106 and doc updates (modify)                                                   |

---

### Task 1: `sourcing` and the footage stub

**Files:**

- Create: `features/pipeline/steps/source.ts`
- Modify: `features/projects/schema.ts` (`projectStatuses`), `features/jobs/schema.ts` (`jobTypes`, `jobPayloadSchemas`), `features/pipeline/state-machine.ts`, `features/pipeline/handlers.ts`, `features/ai/schema.ts`, `features/ai/service.ts` (`lockedScriptMessage`), `components/projects/status-badge.tsx`, `components/projects/messages/overview.ts`, `components/ai/messages.ts`, `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md`, `docs/PIPELINE.md`, `docs/DECISIONS.md`
- Test: `features/pipeline/state-machine.test.ts`, `features/ai/schema.test.ts`, `tests/integration/ai-script.test.ts`

**Interfaces:**

- Produces:
  - Project status `"sourcing"` (running, AI only); job type `"source"` (payload `z.object({})`).
  - `AI_DRAFT_STEPS = ["voicing", "sourcing"] as const satisfies readonly ProjectStatus[]` in `features/ai/schema.ts`: the running steps after Go, whose failure refunds and whose retry charges again.
  - `AI_DRAFT_JOB_TYPES` in `handlers.ts` becomes `new Set(AI_DRAFT_STEPS.map((step) => jobTypeForStep(step)!))`.
  - `AI_PIPELINE_STEPS` gains `{ id: "footage", label: "Find footage", statuses: ["sourcing"] }` after `voice`.
  - `SOURCING_STUB_MESSAGE = "Finding footage isn't built yet. Your voiceover is saved and this AI video wasn't counted."` exported from `steps/source.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/state-machine.test.ts
// aiForward gains ["voicing", "sourcing"]; the "walks the AI steps" ids end with "voice", "footage".
it("maps sourcing to the source job", () => {
  expect(jobTypeForStep("sourcing")).toBe("source")
  expect(statusForJobType("source")).toBe("sourcing")
  expect(cancelTarget("ai", "sourcing", { hasAngles: true })).toBe("cancelled")
})
// features/ai/schema.test.ts, in "opens the page a status belongs to"
expect(aiPageFor("sourcing", null)).toBe("script")
expect(aiPageFor("failed", "sourcing")).toBe("script")
```

```ts
// tests/integration/ai-script.test.ts
it("fails sourcing at once and gives the AI video back", async () => {
  const written = await writeScript()
  const { version } = written
  await startAiVideo(db, projectId, version)
  await db.delete(jobs).where(eq(jobs.projectId, projectId))
  await projectRepository(db).transition(projectId, "sourcing")
  await jobQueue(db).enqueue({ type: "source", projectId })
  await runJobs(db, ["source"])
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "failed",
    failedStep: "sourcing",
    error:
      "Finding footage isn't built yet. Your voiceover is saved and this AI video wasn't counted.",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  await expect(
    saveScript(db, projectId, written.scenes, version)
  ).rejects.toMatchObject({
    message: "This script was voiced and can't change now",
  })
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/pipeline/state-machine.test.ts features/ai/schema.test.ts && pnpm test:integration tests/integration/ai-script.test.ts`
Expected: FAIL. `sourcing` and `source` don't exist.

- [ ] **Step 3: Implement**

- State machine: `sourcing` in `RUNNING_STATUSES` and `KIND_STATUSES.ai`; `forward.voicing = ["sourcing"]`, `forward.sourcing = []`; both job maps. `cancelTarget` already sends anything else to `cancelled`.
- `steps/source.ts`: `beginStep(db, job.projectId, "sourcing")`, then throw `new AppError("DEPENDENCY_MISSING", SOURCING_STUB_MESSAGE)` (non-retryable by code).
- `handlers.ts`: register `source: sourceStep`; `jobStallTimeoutMs` gives `source` 5 minutes.
- `aiPageFor`: `SCRIPT_STATUSES` gains `sourcing`.
- `lockedScriptMessage`: `sourcing` as status or failed step answers "This script was voiced and can't change now".
- Copy:

| Key                                                 | en-US                  | pt-BR                                                                                                  |
| --------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `overview.status.project.sourcing`                  | Finding footage        | Buscando imagens                                                                                       |
| `overview.status.stepFailed.sourcing`               | Finding footage failed | Falha ao buscar imagens                                                                                |
| `aiVideo.progress.steps.footage`                    | Find footage           | Buscar imagens                                                                                         |
| error `SOURCING_STUB_MESSAGE`                       | (above)                | A busca de imagens ainda não está pronta. Sua narração está salva e este vídeo com IA não foi contado. |
| error "This script was voiced and can't change now" |                        | Este roteiro já foi narrado e não pode mudar agora                                                     |

- `PROJECT_TONES.sourcing = "lav"`.
- Docs: the AI state diagram in `BUSINESS_LOGIC.md` gains `voicing --> sourcing`, `sourcing --> failed`, `sourcing --> cancelled`; add `PIPELINE.md` "## 18. source (`sourcing`, AI videos)" describing the stub. Add **ADR-0105: Step 3 holds an AI video at `sourcing` with a stub that gives it back**. Context: voicing now succeeds, footage is step 4, and a run must neither hang in a running status with no job nor keep an AI video charged for a draft that can't be made. Decision: as ADR-0099 did for voicing, `voice` moves to `sourcing` and enqueues `source`, whose step-3 handler fails at once with `SOURCING_STUB_MESSAGE`; `AI_DRAFT_STEPS` (`voicing`, `sourcing`) lists the steps whose final failure refunds and whose retry charges again (task 3); the voiceover stays playable on the failed project. Alternatives: holding in `sourcing` with no job (a charged video that looks stuck); ending at a new `voiced` waiting state (a status to migrate away from in step 4). Consequences: every Go in a step-3-only deploy ends failed and refunded, so step 3 must not ship to the hosted app before step 4; step 4 only replaces the handler.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features components lib docs tests
git commit -m "feat(ai): hold a voiced AI video at sourcing until footage exists"
```

---

### Task 2: A job whose worker died on its last attempt fails like any other

**Files:**

- Modify: `features/jobs/queue.ts` (`recoverExpired`), `features/jobs/worker-loop.ts` (`recover`, returned object), `features/projects/repository.ts` (`markFailed`), `features/pipeline/handlers.ts` (`onJobFinalFailure`), `docs/PIPELINE.md` ("Cancellation and timeouts"), `docs/DECISIONS.md`
- Test: `tests/integration/job-queue.test.ts`, `tests/integration/relay-download-step.test.ts`, `tests/integration/relay-repository.test.ts`, `tests/integration/ai-script.test.ts`

**Interfaces:**

- Produces:
  - `recoverExpired(): Promise<{ requeued: number; failed: Job[] }>`: `failed` are the exhausted rows as updated (`status: "failed"`).
  - The worker's returned object gains `recover(): Promise<number>` (requeued + failed). The loop's own recovery calls it. For each failed job it calls `options.onFinalFailure?.(job, new AppError("TIMEOUT", "Worker stopped while running this job"))`, logging and swallowing a throw per job.
  - `markFailed(id, message, step?: RunningStatus): Promise<Project | undefined>`: with `step`, only a project still in that status is failed.
  - `onJobFinalFailure` passes `statusForJobType(job.type) ?? undefined` as `step`.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/job-queue.test.ts — "recovers expired leases on startup" now expects
expect(await queue.recoverExpired()).toMatchObject({
  requeued: 1,
  failed: [expect.objectContaining({ id: exhausted.id, status: "failed" })],
})

it("hands a job whose worker died on its last attempt to onFinalFailure", async () => {
  const queue = jobQueue(env.db)
  const job = await queue.enqueue({
    type: "probe",
    projectId: (await project()).id,
    maxAttempts: 1,
  })
  await queue.lease({ owner: "crashed", leaseMs: 1 })
  await env.db.execute(
    sql`update jobs set leased_until = now() - interval '1 hour'`
  )
  const onFinalFailure = vi.fn()
  expect(await worker({}, { onFinalFailure }).recover()).toBe(1)
  expect(onFinalFailure).toHaveBeenCalledWith(
    expect.objectContaining({ id: job.id, status: "failed" }),
    expect.objectContaining({
      code: "TIMEOUT",
      message: "Worker stopped while running this job",
    })
  )
})
```

```ts
// tests/integration/ai-script.test.ts
it("gives the AI video back when the voicing worker died on its last attempt", async () => {
  const { version } = await writeScript()
  await startAiVideo(db, projectId, version)
  await db
    .update(jobs)
    .set({
      status: "running",
      attempts: 3,
      leasedUntil: new Date(Date.now() - 60_000),
    })
    .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
  await testWorker(db).recover()
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "failed",
    failedStep: "voicing",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})

it("doesn't fail a project that moved past the job's step", async () => {
  const { version } = await writeScript()
  await startAiVideo(db, projectId, version)
  const [voice] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
  await projectRepository(db).transition(projectId, "sourcing")
  await onJobFinalFailure(db, voice!, new AppError("EXTERNAL", "boom"))
  expect(await status()).toBe("sourcing")
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})
```

`testWorker` is exported from `tests/utils/pipeline.ts`. The two relay tests change `.toBe(1)` to `.toMatchObject({ requeued: 1 })` (or `failed` with one job, whichever their setup produces).

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/job-queue.test.ts tests/integration/ai-script.test.ts`
Expected: FAIL. `recoverExpired` returns a number, the worker has no `recover`, and `markFailed` fails a `sourcing` project.

- [ ] **Step 3: Implement**

`recoverExpired` keeps its two guarded updates and the relay cleanup; the exhausted update adds `.returning()` of the full row. `lib/i18n/errors.test.ts`'s scan entry for `async recoverExpired` keeps matching, since the message is unchanged.

ADR-0106: **A job whose worker died on its last attempt fails through `onFinalFailure`**. Context: `recoverExpired` marked such jobs failed in the queue only, so the project stayed in its running status forever and an AI video after Go was never given back. Decision: the recovery returns the exhausted jobs and the worker calls `onFinalFailure` for each with `TIMEOUT` "Worker stopped while running this job"; `markFailed` takes the job's step and fails only a project still in it, so a late failure of an earlier step can't fail or refund a project that moved on. Alternatives: refunding inside `recoverExpired` (the queue would learn about billing); leaving it to a sweep (a person waits for it). Consequences: a recording whose worker died on the last attempt now shows as failed with Retry instead of hanging.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm test:integration tests/integration/job-queue.test.ts tests/integration/ai-script.test.ts tests/integration/relay-download-step.test.ts tests/integration/relay-repository.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features tests docs
git commit -m "fix(jobs): fail a job whose worker died on its last attempt through onFinalFailure"
```

---

### Task 3: A retry of a charged step checks Go's rules again

**Files:**

- Modify: `features/ai/service.ts`, `features/projects/service.ts` (`retryProject`), `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md` ("AI video"), `docs/PIPELINE.md` (§17, §18)
- Test: `tests/integration/ai-script.test.ts`

**Interfaces:**

- Consumes: `AI_DRAFT_STEPS` (task 1).
- Produces (in `features/ai/service.ts`):
  - `assertGoes(tx: Db, project: Project, brief: AiBrief, scenes: Scene[]): Promise<void>`: the plan's length cap (`scriptProblem` with `goMaxMinutes(plan.aiVideoMaxMinutes)`), throwing `VALIDATION` with the problem. `startAiVideo` uses it in place of its inline check. Task 6 adds the voice check to it.
  - `chargeRetry(tx: Db, project: Project): Promise<void>`: the latest script must be approved ("Press Go on the script first", `VALIDATION`), then `assertGoes`, then `chargeAiVideo`.
  - `retryProject` calls `chargeRetry` when `AI_DRAFT_STEPS.includes(target)`, in place of its `voicing`-only block.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-script.test.ts
it("re-checks the plan's cap when voicing is retried", async () => {
  await db
    .update(workspaces)
    .set({ plan: "creator" })
    .where(eq(workspaces.id, workspaceId))
  const written = await writeScript()
  const { version } = await saveScript(
    db,
    projectId,
    scenesOf(Array.from({ length: 10 }, () => words(100))),
    written.version
  )
  await startAiVideo(db, projectId, version)
  await runJobs(db, ["voice"])
  await db
    .update(workspaces)
    .set({ plan: "free" })
    .where(eq(workspaces.id, workspaceId))
  await expect(retryProject(db, projectId)).rejects.toMatchObject({
    code: "VALIDATION",
    message:
      "The script runs about 6.7 min. Keep it between 1 and 5.5 minutes.",
  })
  expect(await status()).toBe("failed")
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})

it("charges again when sourcing is retried", async () => {
  // reach failed/sourcing as in task 1's test
  await retryProject(db, projectId)
  expect(await status()).toBe("sourcing")
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})
```

While the voicing stub still fails, `runJobs(db, ["voice"])` reaches `failed`; task 7 swaps that line for a synth spy that throws (see task 7).

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/ai-script.test.ts`
Expected: FAIL. The retry charges past the cap, and a sourcing retry charges nothing.

- [ ] **Step 3: Implement** as in Interfaces. Both checks run inside the retry's transaction, so a refusal rolls back `resumeFailed`. "Press Go on the script first" is "Aperte Gerar vídeo no roteiro primeiro" in `lib/i18n/errors-pt-br.ts`.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features tests docs
git commit -m "fix(ai): check the plan's cap again when a charged step is retried"
```

---

### Task 4: Stock voices and the narration timeline

**Files:**

- Create: `features/voice/voices.ts`, `features/voice/timeline.ts`
- Test: `features/voice/voices.test.ts`, `features/voice/timeline.test.ts`

**Interfaces:**

- Produces, `features/voice/voices.ts` (pure, client-safe):
  - `VOICE_KEYS = ["darian", "sawyer", "eldrin", "elara", "alicia", "elowen"] as const`, `voiceKeySchema = z.enum(VOICE_KEYS)`, `type VoiceKey`.
  - `STOCK_VOICES: Record<VoiceKey, { name: string; elevenLabsId: string; languages: readonly Language[] }>` with `Language = (typeof LANGUAGE_CODES)[number]`:

| Key      | `name` | `elevenLabsId`         | Replaces (Default) |
| -------- | ------ | ---------------------- | ------------------ |
| `darian` | Darian | `gOupLcAkjEnguROwi4oS` | Roger              |
| `sawyer` | Sawyer | `8dEUmyPMdDdK91vboYih` | Brian              |
| `eldrin` | Eldrin | `6WwXjDDEMyNmFG95zycZ` | George             |
| `elara`  | Elara  | `WQP7cQUF5aAS6Axh5yaa` | Laura              |
| `alicia` | Alicia | `BFd5oBc2DDna33pSi4Gf` | Alice              |
| `elowen` | Elowen | `dvbL7qkNGZY1IqPGZAjM` | River              |

    Every voice lists all of `LANGUAGE_CODES`: `eleven_multilingual_v2` speaks all ten. The per-language list exists so native voices can be added per language once they're verified.

- `voicesFor(language: Language): VoiceKey[]` (in `VOICE_KEYS` order), `defaultVoice(language: Language): VoiceKey` (the first of `voicesFor`).

- Produces, `features/voice/timeline.ts` (pure):
  - `VOICE_SAMPLE_RATE = 24_000`, `SCENE_PAUSE_MS = 300`.
  - `type CharAlignment = { characters: string[]; startsMs: number[]; endsMs: number[] }`.
  - `pcmMs(bytes: number, sampleRate = VOICE_SAMPLE_RATE): number`: 16-bit mono, `Math.round((bytes / 2 / sampleRate) * 1000)`.
  - `silence(ms: number, sampleRate = VOICE_SAMPLE_RATE): Buffer`: zeroed, 2 bytes a sample.
  - `evenAlignment(text: string, durationMs: number): CharAlignment`: each character an equal slice of `durationMs`.
  - `usableAlignment(alignment: CharAlignment | null, durationMs: number): CharAlignment | null`: null unless the three arrays have the same non-zero length, every time is finite, starts are non-decreasing and every end is ≥ its start and ≤ `durationMs + 50`.
  - `wordsFromAlignment(alignment: CharAlignment, offsetMs: number, durationMs: number): Word[]`: characters grouped into words on whitespace; a word starts at its first character's start and ends at its last character's end, both clamped to `[0, durationMs]` and then shifted by `offsetMs`; `confidence: 1`.
  - `layoutScenes(durationsMs: readonly number[], pauseMs = SCENE_PAUSE_MS): Array<{ startMs: number; endMs: number }>`: back to back with `pauseMs` between, none before the first or after the last.

- [ ] **Step 1: Write the failing tests**

```ts
// features/voice/timeline.test.ts
const hello: CharAlignment = {
  characters: [..."Hi there"],
  startsMs: [0, 50, 100, 150, 200, 250, 300, 350],
  endsMs: [50, 100, 150, 200, 250, 300, 350, 400],
}
it("groups characters into words and shifts them", () => {
  expect(wordsFromAlignment(hello, 1_000, 400)).toEqual([
    { text: "Hi", startMs: 1_000, endMs: 1_100, confidence: 1 },
    { text: "there", startMs: 1_150, endMs: 1_400, confidence: 1 },
  ])
})
it("refuses an alignment it can't trust", () => {
  expect(usableAlignment(null, 400)).toBeNull()
  expect(
    usableAlignment({ ...hello, endsMs: hello.endsMs.slice(1) }, 400)
  ).toBeNull()
  expect(
    usableAlignment(
      { ...hello, endsMs: [...hello.endsMs.slice(0, 7), 900] },
      400
    )
  ).toBeNull()
  expect(
    usableAlignment(
      { ...hello, startsMs: [NaN, ...hello.startsMs.slice(1)] },
      400
    )
  ).toBeNull()
  expect(usableAlignment(hello, 400)).toBe(hello)
})
it("spreads words evenly when there is no alignment", () => {
  const words = wordsFromAlignment(evenAlignment("one two", 700), 0, 700)
  expect(words.map((w) => w.text)).toEqual(["one", "two"])
  expect(words.at(-1)!.endMs).toBe(700)
})
it("lays scenes out with a pause between them", () => {
  expect(layoutScenes([1_000, 2_000, 500])).toEqual([
    { startMs: 0, endMs: 1_000 },
    { startMs: 1_300, endMs: 3_300 },
    { startMs: 3_600, endMs: 4_100 },
  ])
})
it("measures and makes 24 kHz PCM", () => {
  expect(pcmMs(48_000)).toBe(1_000)
  expect(silence(300).length).toBe(14_400)
})
```

```ts
// features/voice/voices.test.ts
it("defaults every language to a voice it lists", () => {
  for (const language of LANGUAGE_CODES) {
    expect(voicesFor(language)).toContain(defaultVoice(language))
  }
  expect(defaultVoice("pt")).toBe("darian")
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/voice`
Expected: FAIL. The modules don't exist.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run features/voice`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/voice
git commit -m "feat(voice): stock voices and the narration timeline"
```

---

### Task 5: The `VoiceSynth` port, its ElevenLabs adapter and its fake

**Files:**

- Create: `features/voice/synth.ts`, `features/voice/elevenlabs.ts`, `features/voice/fake.ts`
- Modify: `lib/env.ts`, `.env.example`, `playwright.config.ts`, `tests/utils/test-env.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `docs/ARCHITECTURE.md` (ports), `docs/PROGRESS.md` (Blockers)
- Test: `features/voice/elevenlabs.test.ts`, `features/voice/fake.test.ts`

**Interfaces:**

- Consumes: `CharAlignment`, `VOICE_SAMPLE_RATE`, `evenAlignment` (task 4); `narrationMs` from `features/ai/script.ts`.
- Produces, `features/voice/synth.ts` (`server-only`):

```ts
export type VoiceRequest = {
  text: string
  voiceId: string // ElevenLabs id
  language: Language
  previousText?: string
  nextText?: string
  signal?: AbortSignal
}
export type VoiceClip = { pcm: Buffer; alignment: CharAlignment | null } // pcm: s16le mono at VOICE_SAMPLE_RATE
export interface VoiceSynth {
  readonly id: "elevenlabs" | "fake"
  synthesize(request: VoiceRequest): Promise<VoiceClip>
}
export const VOICE_MISSING_MESSAGE =
  "Voicing isn't available on this server yet"
export function voiceSynthAvailable(): boolean // VOICE_SYNTH=fake, or ELEVENLABS_API_KEY set
export function getVoiceSynth(): VoiceSynth // DEPENDENCY_MISSING VOICE_MISSING_MESSAGE otherwise
```

- Env: `VOICE_SYNTH: z.enum(["elevenlabs", "fake"]).default("elevenlabs")`, `ELEVENLABS_API_KEY: z.string().min(1).optional()`, `ELEVENLABS_MODEL: z.string().min(1).default("eleven_multilingual_v2")`. `.env.example` documents all three like `AI_WRITER`; `playwright.config.ts` and `createTestEnv` set `VOICE_SYNTH: "fake"`, and Playwright `ELEVENLABS_API_KEY: ""`.
- `ElevenLabsSynth(apiKey: string, model: string, url = ELEVENLABS_URL)`, `ELEVENLABS_URL = "https://api.elevenlabs.io"`: one request as in Global Constraints. `pcm` is `Buffer.from(audio_base64, "base64")`; the alignment is `alignment ?? normalized_alignment` converted from seconds to rounded ms, or null.
- Errors (each with `details: { status, synth: "elevenlabs" }`):

| Condition                                     | Code, retryable                | Message                                                                                        | pt-BR                                                                                                     |
| --------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `fetch` throws after `signal` aborted         | `CANCELLED`                    | Voicing was cancelled                                                                          | A narração foi cancelada                                                                                  |
| `fetch` throws, 429, 5xx                      | `EXTERNAL`, retried            | ElevenLabs didn't answer. Retry in a few minutes.                                              | O ElevenLabs não respondeu. Tente de novo em alguns minutos.                                              |
| 401 with `detail.status === "quota_exceeded"` | `EXTERNAL`, `retryable: false` | Nimbus is out of voice credits for now. Your script is saved and this AI video wasn't counted. | O Nimbus está sem créditos de voz no momento. Seu roteiro está salvo e este vídeo com IA não foi contado. |
| other 401, 403                                | `UNAUTHORIZED`                 | ElevenLabs refused the server's key. Your script is saved and this AI video wasn't counted.    | O ElevenLabs recusou a chave do servidor. Seu roteiro está salvo e este vídeo com IA não foi contado.     |
| 404                                           | `DEPENDENCY_MISSING`           | This voice isn't available anymore. Pick another one and retry.                                | Esta voz não está mais disponível. Escolha outra e tente de novo.                                         |
| other 4xx                                     | `VALIDATION`                   | ElevenLabs couldn't voice this text                                                            | O ElevenLabs não conseguiu narrar este texto                                                              |
| `VOICE_MISSING_MESSAGE`                       | `DEPENDENCY_MISSING`           | Voicing isn't available on this server yet                                                     | A narração ainda não está disponível neste servidor                                                       |

- `FakeVoiceSynth`: duration `max(500, narrationMs(text, language))`; `pcm` a 220 Hz sine at 5% of full scale for that long (deterministic, audible in e2e); `alignment` `evenAlignment(text, duration)`.
- Doctor: a `voice` row. `ok` with `synth fake` or `key configured, model …, 6 voices found`; when the key is set it calls `GET {ELEVENLABS_URL}/v1/voices/{id}` for each stock voice and `warn`s naming the missing ones; `warn` "AI video voicing needs ELEVENLABS_API_KEY" without a key.
- `ARCHITECTURE.md`: the `VoiceSynth` interface next to `AiWriter`.
- `PROGRESS.md` Blockers: "B5, no ElevenLabs key: `ELEVENLABS_API_KEY` is unset, so voicing runs on the fake (`VOICE_SYNTH=fake`) and the adapter is tested against MSW only. `pnpm run doctor` warns until it is set."

- [ ] **Step 1: Write the failing tests**

```ts
// features/voice/elevenlabs.test.ts (MSW via tests/utils/msw.ts)
const url = `${ELEVENLABS_URL}/v1/text-to-speech/voice-1/with-timestamps`
it("sends one scene with its neighbours and reads the PCM and alignment", async () => {
  let seen:
    { query: string | null; key: string | null; body: unknown } | undefined
  server.use(
    http.post(url, async ({ request }) => {
      seen = {
        query: new URL(request.url).searchParams.get("output_format"),
        key: request.headers.get("xi-api-key"),
        body: await request.json(),
      }
      return HttpResponse.json({
        audio_base64: Buffer.alloc(4_800).toString("base64"),
        alignment: {
          characters: ["H", "i"],
          character_start_times_seconds: [0, 0.05],
          character_end_times_seconds: [0.05, 0.1],
        },
      })
    })
  )
  const clip = await new ElevenLabsSynth(
    "key",
    "eleven_multilingual_v2"
  ).synthesize({
    text: "Hi",
    voiceId: "voice-1",
    language: "en",
    previousText: "Before.",
    nextText: "After.",
  })
  expect(seen).toEqual({
    query: "pcm_24000",
    key: "key",
    body: {
      text: "Hi",
      model_id: "eleven_multilingual_v2",
      previous_text: "Before.",
      next_text: "After.",
    },
  })
  expect(clip.pcm.length).toBe(4_800)
  expect(clip.alignment).toEqual({
    characters: ["H", "i"],
    startsMs: [0, 50],
    endsMs: [50, 100],
  })
})
it.each([
  [429, {}, "EXTERNAL", true],
  [401, { detail: { status: "quota_exceeded" } }, "EXTERNAL", false],
  [401, { detail: { status: "invalid_api_key" } }, "UNAUTHORIZED", false],
  [404, {}, "DEPENDENCY_MISSING", false],
  [422, { detail: [] }, "VALIDATION", false],
])("maps %i to %s", async (status, body, code, retryable) => {
  server.use(http.post(url, () => HttpResponse.json(body, { status })))
  const error = await synth()
    .synthesize(request)
    .catch((e: unknown) => e)
  expect(error).toMatchObject({ code })
  expect(isRetryable(error as AppError)).toBe(retryable)
})
```

```ts
// features/voice/fake.test.ts
it("makes audio as long as the estimate, with even timings", async () => {
  const clip = await new FakeVoiceSynth().synthesize({
    text: words(15),
    voiceId: "x",
    language: "en",
  })
  expect(pcmMs(clip.pcm.length)).toBe(6_000)
  expect(clip.alignment?.endsMs.at(-1)).toBe(6_000)
})
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run features/voice`
Expected: FAIL. The modules don't exist.

- [ ] **Step 3: Implement** as in Interfaces. Copy the error-mapping shape of `features/transcription/groq.ts` (`failure(response)`).

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm vitest run features/voice lib/i18n && pnpm typecheck && pnpm run doctor`
Expected: PASS; doctor shows the `voice` warning.

- [ ] **Step 5: Commit**

```bash
git add features/voice lib .env.example playwright.config.ts tests/utils scripts docs
git commit -m "feat(voice): ElevenLabs text to speech behind a port, with a fake"
```

---

### Task 6: The voice on the brief, and Go needs voicing

**Files:**

- Modify: `features/ai/schema.ts` (`aiBriefSchema`), `features/projects/repository.ts`, `features/ai/service.ts`, `features/ai/actions.ts`, `lib/i18n/errors-pt-br.ts`, `docs/BUSINESS_LOGIC.md` ("AI video")
- Test: `tests/integration/ai-script.test.ts`, `features/ai/schema.test.ts`

**Interfaces:**

- Consumes: `voiceKeySchema`, `VoiceKey` (task 4); `voiceSynthAvailable`, `VOICE_MISSING_MESSAGE` (task 5); `assertGoes` (task 3).
- Produces:
  - `aiBriefSchema` gains `voice: voiceKeySchema.optional()`. A brief without one uses `defaultVoice(brief.language)`. `briefVoice(brief: AiBrief): VoiceKey` in `features/ai/schema.ts`.
  - `projectRepository.updateBrief(id: string, brief: AiBrief): Promise<void>`.
  - `setVoice(db: Db, projectId: string, voice: unknown): Promise<void>`: under the project's row lock; `VALIDATION` "Pick one of the listed voices" for a key outside `voicesFor(brief.language)`; allowed only in `awaiting_script`, or `failed` with `failedStep === "voicing"`, otherwise `CONFLICT` "The voice can only change before Go or after voicing fails".
  - `setVoiceAction(projectId: unknown, voice: unknown)` through `forProject`, revalidating `/ai/${id}`.
  - `assertGoes` first throws `DEPENDENCY_MISSING` `VOICE_MISSING_MESSAGE` when `!voiceSynthAvailable()`, so Go and a retry refuse before charging.

| en-US                                                      | pt-BR                                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Pick one of the listed voices                              | Escolha uma das vozes da lista                                                |
| The voice can only change before Go or after voicing fails | A voz só pode mudar antes de gerar o vídeo ou depois de uma falha na narração |

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-script.test.ts
it("saves the voice before Go and refuses one off the list", async () => {
  await writeScript()
  await setVoice(db, projectId, "elara")
  expect((await projectRepository(db).getOrThrow(projectId)).brief?.voice).toBe(
    "elara"
  )
  await expect(setVoice(db, projectId, "rachel")).rejects.toMatchObject({
    code: "VALIDATION",
    message: "Pick one of the listed voices",
  })
})
it("keeps the voice after Go, and lets it change after voicing fails", async () => {
  const { version } = await writeScript()
  await startAiVideo(db, projectId, version)
  await expect(setVoice(db, projectId, "elara")).rejects.toMatchObject({
    code: "CONFLICT",
    message: "The voice can only change before Go or after voicing fails",
  })
  await runJobs(db, ["voice"]) // the step-2 stub still fails here
  await setVoice(db, projectId, "elara")
})
it("refuses Go without voicing on the server, and charges nothing", async () => {
  process.env.VOICE_SYNTH = "elevenlabs"
  delete process.env.ELEVENLABS_API_KEY
  resetEnvCache()
  const { version } = await writeScript()
  await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
    code: "DEPENDENCY_MISSING",
    message: "Voicing isn't available on this server yet",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})
it("answers NOT_FOUND when another workspace sets the voice", async () => {
  /* as "answers NOT_FOUND for another workspace's project", through setVoiceAction */
})
```

Task 7 replaces the `runJobs(db, ["voice"])` above with the throwing synth spy.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm test:integration tests/integration/ai-script.test.ts`
Expected: FAIL. `setVoice` doesn't exist and Go charges without a synth.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm vitest run lib/i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib tests docs
git commit -m "feat(ai): pick the narration voice before Go"
```

---

### Task 7: The voice job

**Files:**

- Create: `features/ai/voiceover.ts`, `tests/integration/ai-voice.test.ts`
- Modify: `lib/db/schema.ts`, `lib/db/migrations/` (generated), `features/projects/schema.ts` (`assetKinds`), `lib/storage/index.ts`, `features/ai/repository.ts`, `features/ai/schema.ts`, `features/pipeline/detail.ts`, `features/pipeline/steps/voice.ts`, `components/ai/ai-progress.tsx`, `components/ai/messages.ts`, `lib/i18n/errors.ts`, `lib/i18n/errors-pt-br.ts`, `tests/integration/ai-script.test.ts`, `components/ai/script-editor.test.tsx`, `docs/PIPELINE.md` (§17), `docs/BUSINESS_LOGIC.md`, `docs/ARCHITECTURE.md` (persistence), `docs/DECISIONS.md`
- Test: `tests/integration/ai-voice.test.ts`, `lib/storage/index.test.ts`

**Interfaces:**

- Consumes: tasks 1–6.
- Produces:
  - `ai_voiceovers`: `id` text pk; `project_id` unique, cascade; `script_id` references `ai_scripts.id`, cascade; `asset_id` references `assets.id`, cascade; `voice` text (`VoiceKey`); `duration_ms` int; `characters` int; `scenes` jsonb `VoicedScene[]`; timestamps. `pnpm db:generate` writes the migration.
  - `voicedSceneSchema = z.object({ sceneId: z.string(), startMs: z.number().int(), endMs: z.number().int() })`, `type VoicedScene`, in `features/ai/schema.ts`.
  - Asset kind `"voiceover"` (mime `audio/mp4`, `durationMs`). `storageKeys.voiceover(projectId: string, stamp: number) = \`projects/${projectId}/voiceover-${stamp}.m4a\``; `SERVABLE_KEY`accepts`m4a`.
  - `type AiVoiceover = typeof aiVoiceovers.$inferSelect`; `aiRepository.getVoiceover(projectId): Promise<AiVoiceover | undefined>`; `aiRepository.saveVoiceover(input: Omit<typeof aiVoiceovers.$inferInsert, "id">): Promise<{ previousAssetId: string | null }>` (upsert on `project_id`).
  - Step detail `{ kind: "voice", done: number, total: number }`, `type VoiceDetail`; `AiProgress` shows `t.voicing(done, total)` on the current Voice step.
  - `features/ai/voiceover.ts` (`server-only`):
    - `VOICE_CONCURRENCY = 3`
    - `voiceScript(input: { scenes: Scene[]; language: Language; voiceId: string; synth: VoiceSynth; pcmFile: string; signal: AbortSignal; onScene: (done: number, total: number) => void }): Promise<{ durationMs: number; words: Word[]; scenes: VoicedScene[]; characters: number }>`
    - `storeNarration(db: Db, input: { project: AiProject; scriptId: string; voice: VoiceKey; pcmFile: string; scratch: string; signal: AbortSignal; narration: Awaited<ReturnType<typeof voiceScript>> }): Promise<void>`

`voiceScript`: synthesise scenes with at most `VOICE_CONCURRENCY` requests in flight, each with the previous and next scene's narration; a `VALIDATION` from the synth becomes `VALIDATION` `ElevenLabs couldn't voice scene ${n}` (1-based, `cause` kept); every other error passes through. Write the clips to `pcmFile` in scene order with `silence(SCENE_PAUSE_MS)` between them, so memory holds at most the in-flight clips plus the ones waiting for an earlier scene. Each scene's length is `pcmMs(clip.pcm.length)`, its words `wordsFromAlignment(usableAlignment(clip.alignment, ms) ?? evenAlignment(narration, ms), start, ms)`, its range from `layoutScenes`. `characters` sums the narrations' lengths.

`storeNarration`: `produceFile(scratch, key, …)` with `runFfmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", pcmFile, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", file], { signal, expectedDurationMs })`, then one transaction: create the asset, `saveVoiceover`, delete the previous asset row, `transcriptRepository(tx).save(project.id, { language: brief.language, languageSource: "setting", words, segments: buildSegments(words), partial: null })`, and `completeStep(tx, project.id, "sourcing", "source")`. If the transaction throws, remove the new key and rethrow. After it commits, remove the previous asset's file, logging a failure instead of throwing.

`voiceStep`: `beginStep(…, "voicing")`; the latest script must have `approvedAt` ("Press Go on the script first"); `getVoiceSynth()`; `voiceId` is `STOCK_VOICES[briefVoice(brief)].elevenLabsId`; `voiceScript` into `path.join(scratch, "narration.pcm")` with `reportProgress(5 + 85 * done / total)` and `reportDetail({ kind: "voice", done, total })`; `throwIfAborted`; `storeNarration`; log scenes, characters and duration. Stall timeout stays 5 minutes: progress comes after every scene.

ADR-0104: **Narration is voiced per scene by ElevenLabs, and its word timings come from the voice's alignment**. Context: step 3 voices the approved script; footage, captions and the re-voice of one scene (step 5) all need real times. Decision: a `VoiceSynth` port with an ElevenLabs adapter (`eleven_multilingual_v2`, `with-timestamps`, `pcm_24000`, the server's key) and a fake; six curated Infinity stock voices, keyed by our own names so an id can change in config, picked per project on the script page and stored on the brief; each scene is a request of its own with its neighbours as context, 3 at a time, joined with 300 ms pauses into one AAC `.m4a` `voiceover` asset; the character alignment of the original text becomes the project's transcript (spread evenly when it's missing or broken), and `ai_voiceovers` keeps the scene timeline, the voice and the characters voiced; Go is refused when the server can't voice. Alternatives: the voice as a workspace setting, as the spec words it (the person should hear the choice next to the script it voices; step 6's Settings › Voice can add a workspace default that seeds new briefs); transcribing the generated audio with the workspace's Groq key (the workspace may have no key, and the words would drift from the script's spelling); one request for the whole script (no per-scene re-voice, and over ElevenLabs' per-request limit for 15 minutes); hard-coded Default voices (they expire on 31 December 2026). Consequences: a retry voices every scene again, so a failure late in a long script pays ElevenLabs twice; the voice ids and the PCM format are unverified until a real key runs (B5); voice previews before Go are left for step 6.

| Copy key / error                        | en-US                               | pt-BR                                        |
| --------------------------------------- | ----------------------------------- | -------------------------------------------- |
| `aiVideo.progress.voicing(done, total)` | Voicing scene {done} of {total}     | Narrando a cena {done} de {total}            |
| error pattern                           | ElevenLabs couldn't voice scene {n} | O ElevenLabs não conseguiu narrar a cena {n} |

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-voice.test.ts — setup as ai-script.test.ts, plus VOICE_SYNTH: "fake"
async function go(narrations = Array.from({ length: 12 }, () => words(15))) {
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  const latest = (await aiRepository(db).latestScript(projectId))!
  const { version } = await saveScript(
    db,
    projectId,
    scenesOf(narrations),
    latest.version
  )
  await startAiVideo(db, projectId, version)
}

it("voices every scene into one narration with word timings", async () => {
  await go()
  await runJobs(db, ["voice"])
  expect(await status()).toBe("sourcing")
  const voiceover = (await aiRepository(db).getVoiceover(projectId))!
  expect(voiceover).toMatchObject({
    voice: "darian",
    durationMs: 75_300,
    characters: 12 * 74,
  })
  expect(voiceover.scenes[1]).toEqual({
    sceneId: "s1",
    startMs: 6_300,
    endMs: 12_300,
  })
  const [asset] = await assetsOfKind(db, projectId, "voiceover")
  expect(asset).toMatchObject({
    mime: "audio/mp4",
    durationMs: 75_300,
    id: voiceover.assetId,
  })
  expect(await getStorage().stat(asset!.storageKey)).not.toBeNull()
  const transcript = (await transcriptRepository(db).get(projectId))!
  expect(transcript.words).toHaveLength(180)
  expect(transcript.words[15]!.startMs).toBe(6_300)
  expect(transcript.language).toBe("en")
})

it("asks for the brief's voice with each scene's neighbours", async () => {
  const synthesize = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  await setVoice(db, projectId, "elara")
  /* save three narrations "A one.", "B two.", "C three." padded to a minute, Go, run voice */
  expect(synthesize).toHaveBeenCalledWith(
    expect.objectContaining({
      voiceId: STOCK_VOICES.elara.elevenLabsId,
      previousText: expect.stringMatching(/^A one/),
      nextText: expect.stringMatching(/^C three/),
    })
  )
})

it("moves on to the footage stub, which gives the AI video back and keeps the narration", async () => {
  await go()
  await runJobs(db, ["voice", "source"])
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "failed",
    failedStep: "sourcing",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  expect(await aiRepository(db).getVoiceover(projectId)).toBeDefined()
})

it("names the scene ElevenLabs couldn't voice, and gives the AI video back", async () => {
  vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
    async (request) => {
      if (request.text.startsWith("C"))
        throw new AppError("VALIDATION", "ElevenLabs couldn't voice this text")
      return { pcm: silence(1_000), alignment: null }
    }
  )
  /* Go with narrations starting "A", "B", "C" ... */
  await runJobs(db, ["voice"])
  expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
    status: "failed",
    failedStep: "voicing",
    error: "ElevenLabs couldn't voice scene 3",
  })
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
})

it("saves nothing when a cancel lands as voicing ends", async () => {
  const real = FakeVoiceSynth.prototype.synthesize
  vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
    async function (this: FakeVoiceSynth, request) {
      if (request.nextText === undefined) await cancelProject(db, projectId)
      return real.call(this, request)
    }
  )
  await go()
  await runJobs(db, ["voice"])
  expect(await status()).toBe("cancelled")
  expect(await aiRepository(db).getVoiceover(projectId)).toBeUndefined()
  expect(await assetsOfKind(db, projectId, "voiceover")).toEqual([])
  expect(await transcriptRepository(db).get(projectId)).toBeUndefined()
  expect(
    (await getStorage().list(`projects/${projectId}/`)).filter((k) =>
      k.endsWith(".m4a")
    )
  ).toEqual([])
  expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
})

it("replaces the narration when a new script is voiced", async () => {
  await go()
  await runJobs(db, ["voice", "source"])
  const first = (await aiRepository(db).getVoiceover(projectId))!
  const firstKey = (await assetRepository(db).get(first.assetId))!.storageKey
  await backToAngles(db, projectId)
  await go()
  await runJobs(db, ["voice"])
  const second = (await aiRepository(db).getVoiceover(projectId))!
  expect(second.scriptId).toBe(
    (await aiRepository(db).latestScript(projectId))!.id
  )
  expect(await assetsOfKind(db, projectId, "voiceover")).toHaveLength(1)
  expect(await getStorage().stat(firstKey)).toBeNull()
})
```

`assetsOfKind` is a local helper over `assets`. `words(15)` is 74 characters. In `ai-script.test.ts`, every test that reached a failed voicing through the step-2 stub (`runJobs(db, ["voice"])` expecting `failed`, in tasks 2, 3 and 6 and Phase 55's refund test) now first does `vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockRejectedValue(new AppError("EXTERNAL", "ElevenLabs didn't answer. Retry in a few minutes.", { retryable: false }))` and expects that message. `script-editor.test.tsx` swaps the stub message for `SOURCING_STUB_MESSAGE` with `failedStep: "sourcing"`. `lib/storage/index.test.ts` accepts `projects/p1/voiceover-1.m4a`.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm db:generate && pnpm test:integration tests/integration/ai-voice.test.ts`
Expected: FAIL. The voice step is still the stub.

- [ ] **Step 3: Implement** as in Interfaces, and delete the step-2 stub's message from `errors-pt-br.ts` and `PIPELINE.md`.

- [ ] **Step 4: Run them and check they pass**

Run: `pnpm test:integration tests/integration/ai-voice.test.ts tests/integration/ai-script.test.ts && pnpm vitest run lib components/ai && pnpm check:guidelines`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features lib components tests docs
git commit -m "feat(ai): voice the approved script into a narration with word timings"
```

---

### Task 8: Pick the voice and hear the narration on the script page

**Files:**

- Create: `components/ai/voice-picker.tsx`, `components/ai/voiceover-dock.tsx`
- Modify: `features/ai/queries.ts`, `components/ai/script-editor.tsx`, `components/ai/messages.ts`, `docs/UX_PATTERNS.md` ("AI video", "Keyboard")
- Test: `components/ai/voice-picker.test.tsx`, `components/ai/voiceover-dock.test.tsx`, `components/ai/script-editor.test.tsx`, `tests/integration/ai-queries.test.ts`

**Interfaces:**

- Consumes: `setVoiceAction` (task 6), `getVoiceover` (task 7), `STOCK_VOICES`, `voicesFor`, `briefVoice`.
- Produces:
  - `getAiProject` adds `voiceAvailable: boolean` and `voiceover: { url: string; durationMs: number; voice: VoiceKey; scenes: VoicedScene[] } | null`, non-null only when `ai_voiceovers.script_id` is the latest script's id (`url` is `mediaUrl` of the asset's key).
  - `VoicePicker({ projectId, language, value, disabled }: { projectId: string; language: Language; value: VoiceKey; disabled: boolean })`: a `Select` (label "Narration voice") of `voicesFor(language)`, each item "{name} · {description}". It updates optimistically, calls `setVoiceAction`, and on refusal reverts and toasts the error.
  - `VoiceoverDock({ src, durationMs, scenes, selected, onSelect }: { src: string; durationMs: number; scenes: VoicedScene[]; selected: number; onSelect: (index: number) => void })`: a hidden `<audio>`, a play/pause `Button` with `Kbd` "Space" (`aria-keyshortcuts="Space"`), "0:12 / 1:15" in mono, and a `Timeline` with a "Voice" `TimelineTrack` whose blocks (`variant="muted"`, `resizable={false}`) are the scenes labelled by number, the amber playhead, and a "Scenes" legend. Clicking a block seeks to it and selects it. While playing, entering another scene calls `onSelect`. A `selected` change while paused seeks to that scene's start. `Space` toggles playback when the target isn't editable (`isEditableTarget`).
- Script editor:
  - The inspector's first section is "Voice": the picker, enabled only in `awaiting_script` or `failed` with failed step `voicing`, and under it "Used for every scene. Change it before Go."
  - `canGo` also needs `data.voiceAvailable`. Without it, an `Alert` above the scenes says "Voicing isn't available on this server yet, so Go is off. Your script is saved."
  - With `data.voiceover`, the page gets the dock below the stage and inspector. Selecting a row and the dock share the editor's `selected`. `useSetPageShortcuts` adds `{ keys: ["Space"], label: t.playPause }`.

| Key                               | en-US                                                                                                                                    | pt-BR                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `script.voice`                    | Voice                                                                                                                                    | Voz                                                                                                                                                       |
| `script.voiceLabel`               | Narration voice                                                                                                                          | Voz da narração                                                                                                                                           |
| `script.voiceHint`                | Used for every scene. Change it before Go.                                                                                               | Usada em todas as cenas. Troque antes de gerar o vídeo.                                                                                                   |
| `script.voiceMissing`             | Voicing isn't available on this server yet, so Go is off. Your script is saved.                                                          | A narração ainda não está disponível neste servidor, então Gerar vídeo está desligado. Seu roteiro está salvo.                                            |
| `script.voices.darian` … `elowen` | Warm storyteller · Deep late-night storyteller · Crisp British baritone · Crisp narrator · Polished news anchor · Upbeat modern narrator | Narrador caloroso · Narrador grave de fim de noite · Barítono britânico nítido · Narradora nítida · Âncora de jornal polida · Narradora animada e moderna |
| `dock.label` / `dock.legend`      | Voice / Scenes                                                                                                                           | Voz / Cenas                                                                                                                                               |
| `dock.region`                     | Voiceover                                                                                                                                | Narração                                                                                                                                                  |
| `dock.play` / `dock.pause`        | Play / Pause                                                                                                                             | Reproduzir / Pausar                                                                                                                                       |
| `script.playPause`                | Play or pause the voiceover                                                                                                              | Reproduzir ou pausar a narração                                                                                                                           |

- `UX_PATTERNS.md` "AI video": replace "There is no dock until voicing gives the scenes real times; the estimates are speech-rate guesses." with the Voice section of the inspector and the voiceover dock as above (scene blocks from the real narration, the playhead, selection shared with the rows, `Space`), and add "the dock shows only the narration of the script on screen".

- [ ] **Step 1: Write the failing tests**

```tsx
// components/ai/voiceover-dock.test.tsx
const scenes = [
  { sceneId: "a", startMs: 0, endMs: 6_000 },
  { sceneId: "b", startMs: 6_300, endMs: 12_300 },
]
it("seeks to a scene's start when it's selected", async () => {
  const onSelect = vi.fn()
  render(
    <VoiceoverDock
      src="/v.m4a"
      durationMs={12_300}
      scenes={scenes}
      selected={0}
      onSelect={onSelect}
    />
  )
  await userEvent.click(screen.getByRole("button", { name: /Scene 2/ }))
  expect(document.querySelector("audio")!.currentTime).toBe(6.3)
  expect(onSelect).toHaveBeenCalledWith(1)
})
it("selects the scene the playhead enters", () => {
  const onSelect = vi.fn()
  render(
    <VoiceoverDock
      src="/v.m4a"
      durationMs={12_300}
      scenes={scenes}
      selected={0}
      onSelect={onSelect}
    />
  )
  const audio = document.querySelector("audio")!
  audio.currentTime = 7
  fireEvent.timeUpdate(audio)
  expect(onSelect).toHaveBeenCalledWith(1)
})
it("plays and pauses with Space outside fields", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  render(<VoiceoverDock {...props} />)
  await userEvent.keyboard(" ")
  expect(play).toHaveBeenCalled()
})
```

```tsx
// components/ai/voice-picker.test.tsx
it("reverts and says why when the voice can't change", async () => {
  vi.mocked(setVoiceAction).mockResolvedValue({
    ok: false,
    error: {
      code: "CONFLICT",
      message: "The voice can only change before Go or after voicing fails",
    },
  })
  render(
    <VoicePicker projectId="p" language="en" value="darian" disabled={false} />
  )
  /* open the select, pick Elara */
  expect(toast.error).toHaveBeenCalledWith(
    "The voice can only change before Go or after voicing fails"
  )
  expect(
    screen.getByRole("combobox", { name: "Narration voice" })
  ).toHaveTextContent("Darian")
})
// components/ai/script-editor.test.tsx
it("turns Go off and says why when the server can't voice", () => {
  /* voiceAvailable: false → Alert text, Go disabled */
})
it("shows the voiceover dock only for the script on screen", () => {
  /* voiceover set → region "Voiceover" present; null → absent */
})
// tests/integration/ai-queries.test.ts
it("leaves out a narration of an older script", async () => {
  /* voice, back to the angles, new script → getAiProject(id).voiceover is null */
})
```

The existing `script-editor.test.tsx` page fixture gains `voiceAvailable: true, voiceover: null`.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run components/ai && pnpm test:integration tests/integration/ai-queries.test.ts`
Expected: FAIL. The components and fields don't exist.

- [ ] **Step 3: Implement** as in Interfaces. Build the dock from `Timeline`, `TimelinePlayhead`, `TimelineTrack` and `TimelineBlock` the way the clip editor's dock does; no new `components/ui` part.

- [ ] **Step 4: Run them and check they pass**

Run: same as step 2, then `pnpm check:guidelines && pnpm lint`
Expected: PASS. Go through the UX patterns checklist for the script page.

- [ ] **Step 5: Commit**

```bash
git add features components tests docs
git commit -m "feat(ai): pick the voice and hear the narration on the script page"
```

---

### Task 9: End to end and the phase entry

**Files:**

- Modify: `tests/e2e/ai-video.spec.ts`, `docs/PROGRESS.md`
- Test: `tests/e2e/ai-video.spec.ts`

- [ ] **Step 1: Change the spec's tail after Go**

```ts
await page.getByRole("button", { name: /^Go/ }).click()

await expect(
  page.locator("main").getByText("Finding footage failed")
).toBeVisible({
  timeout: 60_000,
})
await expect(page.getByText(/Finding footage isn't built yet/)).toBeVisible()
const dock = page.getByRole("region", { name: "Voiceover" })
await expect(dock).toBeVisible()
const src = await dock.locator("audio").getAttribute("src")
const media = await page.request.get(src!)
expect(media.ok()).toBe(true)
expect(media.headers()["content-type"]).toBe("audio/mp4")
await dock.getByRole("button", { name: "Play" }).click()
await expect(dock.getByRole("button", { name: "Pause" })).toBeVisible()
await expect(dock.getByText(/^0:0[1-9]/)).toBeVisible({ timeout: 10_000 })
await expectNoSeriousA11yViolations(page)
await page.reload()
await expect(page.getByLabel("Narration").first()).toHaveValue(EDIT)
await page.goto("/settings/workspace/plan")
await expect(page.getByText("1 of 1 left this month")).toBeVisible()
```

Rename the test "researches, scripts and voices an AI video" and raise `test.setTimeout` to `180_000` (the fake writes a 5-minute script, so voicing encodes about 5 minutes of audio). Before Go, check the inspector's voice picker shows "Darian".

- [ ] **Step 2: Run it and check it passes**

Run: `pnpm test:e2e tests/e2e/ai-video.spec.ts`
Expected: PASS.

- [ ] **Step 3: Update `docs/PROGRESS.md`**

- Phase 55: check off "Step 3 replaces the voicing stub…" (reworded "voicing is real since Phase 56"), and both "Step 3:" items.
- Add "Phase 56: AI video voice (ADR-0104 to ADR-0106)" with one checked line per task, and unchecked lines:
  - "Step 4 replaces the footage stub; until then every Go ends failed and refunded at sourcing, so don't deploy this phase to the hosted app alone"
  - "Re-voicing one scene (and its 50% cap) lands with the editor's voice lane in step 5"
  - "Voice previews before Go, and native voices per language once verified"
  - "A first real ElevenLabs run: the Infinity voice ids, `pcm_24000`, the quota error body, the cost per video (B5)"
- Under "Not verified": the ElevenLabs adapter, tested against MSW only; how the Infinity voices sound in Portuguese and the other non-English languages.

- [ ] **Step 4: Run the full gate and check it passes**

Run: `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e docs/PROGRESS.md
git commit -m "test(e2e): AI video from Go to a playable narration"
```
