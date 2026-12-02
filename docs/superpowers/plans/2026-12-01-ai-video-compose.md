# AI video: composition to draft Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the compose stub so a sourced AI video becomes one horizontal 1920×1080 draft clip (shots as multi-source parts, the voiceover as its audio, narration-beat zooms, ducked workspace music, captions from the narration) that opens in the clip editor for review, where shots can be swapped, trimmed, searched again or fetched from YouTube and one scene's narration can be re-voiced; plus the CJK font fix for captions and cards.

**Architecture:** A pure `fitTimeline` turns `ai_shots` into clip parts that exactly cover the narration (gaps and short picks filled by rule); `compose` stages each card or title card as a held mp4, builds the clip (effects from `planEffects` on narration beats, music via `planAudio`, workspace caption style) and moves `composing → ready_for_review` through `assertTransition`. The voiceover is never stored on the clip: editor and render resolve it through `narrationFor` (`voiceoverFor` + the transcript), and `planAudio` adds it as a fixed 0 dB track so preview and render mix it the same way. Editor jobs (`refind_footage`, `revoice`) run in the worker while the project stays `ready_for_review`; while one runs, clip saves and renders are refused, and the editor reloads when it ends.

**Tech Stack:** Next.js 16 App Router (read `node_modules/next/dist/docs/` before touching routes), React 19, TypeScript strict, zod, Drizzle + Postgres (PGlite in tests), system ffmpeg/ffprobe with libass, Vitest/RTL/MSW, Playwright + axe.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` (Composition, Editor, Invariants touched, Build order step 5). Also closes these `docs/PROGRESS.md` items: Phase 56 "Re-voicing one scene (and its 50% cap)…", "Step 5's captions read the transcript only with `voiceoverFor`", "`characters` counts UTF-16 units…"; Phase 57 "Composition replaces the compose stub", "Swap and trim in the editor's shots lane, and the shot keys", "The first moments before scene 1 have no shot", "ja/ko/zh captions and title cards need a CJK font"; Phase 58 "Fetch YouTube matches from the editor"; Phase 59 "Card fonts for ja/ko/zh", "Fit plain title card text by the font's advance widths".

## Decisions this plan makes (my calls, not the spec's)

Each one is recorded in an ADR by the task that builds it. "If wrong" is the cost of reversing it.

1. **Gap fill (ADR-0119).** Shot targets run from 0 to the narration's end (scene 1's lead-in goes to the first shot); a target under `CLIP_PART_MIN_MS` (1000) merges into the previous one. A pick shorter than its target extends within its own file (end first, then start); what is still missing is carried to the next shot, then back-filled into earlier shots from the end; if every file is used up, the last shot's window repeats. Cuts may land up to the carried amount after a scene boundary: footage is b-roll, not lip-sync. A final repeat under 1 s is 1 s long, so a clip can run up to 999 ms past the narration. If wrong: a rule change inside one pure function.
2. **Cards and title cards become held mp4s at compose (ADR-0119).** Every `still` (JPEG) a shot references is staged once as a 1920×1080 30 fps still-frame mp4 of kind `footage` with the same origin, as long as its longest pick plus 2 s handles on each side; shots point at the mp4 and the JPEG is deleted. The player and the render then only ever see video parts, and invariant 9 needs no image part kind. If wrong: an image part kind in the player and `segmentArgs`.
3. **The voiceover is not stored on the clip (ADR-0119).** `narrationFor(db, projectId)` is the only way to the voice file and the caption words (approved latest script → `voiceoverFor` → transcript). `planAudio` adds it as a 0 dB, unducked, unfaded track; no voice volume control in v1. If wrong: add `audioMix.voiceDb` later without a migration.
4. **Music (ADR-0119).** The workspace's most recently created `ready` track of at least 30 s, repeated back to back from `inMs` 0 up to the 8 music clips `audioMixSchema` allows, at −20 dB, 1 s fade in on the first copy and 3 s fade out on the last, ducked under speech by `planAudio`. No ready track: no music. If wrong: the person picks another track in the music lane.
5. **Effects (ADR-0119).** Zoom beats at a scene's first word, at least 15 s apart, plus every scene with on-screen text (still subject to `PLANNER.minGapMs`), only over parts whose file is tier 1–4 footage (never Ken Burns photos, which already move, nor cards, whose text a zoom would crop), at scale 1.15, at most 60 events. If wrong: tune `COMPOSE`.
6. **Captions (ADR-0119).** The workspace's caption style (`getAppSettings(...).captionStyle`) with `position: "bottom"`, written into the clip's `captionOverrides.style`: a "middle" caption covers 16:9 footage. If wrong: the person changes it in the Captions tab.
7. **Footage edits in the editor (ADR-0121).** A swap is a local, undoable edit of the part (same timeline length, window from the alternative's start); the server marks the shot edited and moves the old pick into its alternatives on save. The 15% share is checked on save only for sources the save adds (swaps), never for trims. "Search again" replaces a shot's alternatives with up to 3 fresh picks and never changes the chosen one. "Fetch YouTube matches" swaps in a tier 2–3 pick only for a `youtubePending` shot the person hasn't edited ("better" = a lower tier at ≥ `FOOTAGE.matchThreshold`; picks carry no score to compare). Each search or fetch counts one of the project's 30 at enqueue, under the row lock, and isn't given back on failure. If wrong: per-request accounting.
8. **One editor job at a time (ADR-0121).** While a `refind_footage` or `revoice` job is queued or running, clip saves and renders are refused, and neither job starts while a clip renders; the editor goes read-only and reloads when the job ends. If wrong: lost edits in either direction, which is why it's refused rather than merged.
9. **Re-voice (ADR-0122).** It edits the approved script's scene narration in place (no new version, so the charge, the shots and `voiceoverFor` keep pointing at the same script), splices the new scene into the decoded voiceover PCM, shifts later words, scenes, shot spans and timeline items by the length difference and refits the parts. `characters` counts **code points** (`[...text].length`), not UTF-16 units; the cap is `Math.floor(0.5 × voiceover.characters)` over the sum of re-voiced narrations, counted at enqueue and kept on failure. If wrong: the cap feels stingy after a failed job; nothing is billed either way.
10. **AI review statuses (ADR-0118).** `ready_for_review`, `rendering` and `done` join the `ai` kind; `composing → ready_for_review`; a cancelled render goes back to `ready_for_review` for both kinds; an AI video doesn't re-run or go back to the angles from them. `/ai/{id}` opens the draft in the clip editor; the editor's back goes to `/ai/{id}/script`.
11. **CJK fonts are fetched, not committed (ADR-0120).** Noto Sans JP/KR/SC Bold (OFL 1.1) come from a pinned release through `pnpm fonts:cjk` with SHA-256 checks, like Pricedown is installed locally; the worker image runs it. A ja/ko/zh caption or card without its font fails with `DEPENDENCY_MISSING` instead of drawing tofu. Russian stays out of designed cards. If wrong (licence or size): swap the source in one script.

## Unverified external facts (check before relying on them)

- Noto Sans CJK: the licence is OFL 1.1, and the region subset OTFs `SubsetOTF/{JP,KR,SC}/NotoSans{JP,KR,SC}-Bold.otf` in the `notofonts/noto-cjk` release `Sans2.004` exist at those paths, are about 4–6 MB each, and cover Joyo/JIS kanji, all 11,172 Hangul syllables and GB 2312 respectively. Record the real URLs, sizes and SHA-256 in Task 6 Step 3 before writing the pins.
- libass matches the OTF (CFF) files from `fontsdir` by the family name the plan uses (`Noto Sans JP Bold` vs `Noto Sans JP` + bold); check with `fc-scan --format "%{family}|%{style}\n"` and adjust `fontFamily`.
- Every ideograph, kana and Hangul glyph in these fonts advances exactly 1 em (Task 7's width model assumes it).
- Decoding the voiceover `.m4a` (AAC, `+faststart`) back to s16le gives the encoded duration with encoder priming trimmed, within one 30 fps frame; Task 10's splice relies on it and its integration test checks it.
- ElevenLabs counts characters in code points; this only affects how fair the re-voice cap feels.
- `-loop 1 -framerate 30 -t S` on a JPEG gives an mp4 of exactly S seconds (Task 5's integration test checks it).
- Inherited, still unverified: storyboards, CC search and `--download-sections` through the relay (Fetch YouTube matches uses the same path).

## Global Constraints

- Output 1920×1080, 30 fps segments (`SEGMENT_FPS`), parts per AI clip ≤ `CLIP_MAX_PARTS_HORIZONTAL` (300), each part ≥ `CLIP_PART_MIN_MS` (1000), clip length ≤ `CLIP_MAX_EDIT_MS_HORIZONTAL` (1 200 000).
- New config, verbatim, in `features/ai/compose-config.ts`: `COMPOSE = { stillHandleMs: 2_000, zoomScale: 1.15, beatGapMs: 15_000, maxEffects: 60, musicDb: -20, musicFadeInMs: 1_000, musicFadeOutMs: 3_000, musicMinTrackMs: 30_000, revoiceShare: 0.5 } as const`; in `features/footage/config.ts`: `searchesPerVideo: 30`.
- Invariant 1: compose creates the clip as `candidate`; nothing renders without Approve. Any job that changes a `rendered` clip sets it back to `approved`.
- Invariant 4: every status change goes through `assertTransition` (`projectRepository.transition`).
- Invariant 6: every new action goes through `forProject`; a foreign shot or scene id answers `NOT_FOUND`.
- Invariant 9: preview and render use the same `planAudio`, `fitTimeline`, `swapPart`, `buildAss` and font resolution.
- The transcript of an AI project is read only through `narrationFor` (never `transcriptRepository.get` directly) in compose, `getClipEditor`, `render-clip` and the jobs.
- Long work only in the worker (`pnpm check:guidelines`); `features/*` never imports `app/` or `components/`; DB, filesystem and secrets modules start with `import "server-only"`; pure functions stay free of it and are unit tested.
- Every string a person reads in en-US and pt-BR in the same commit; every new `AppError` message gets its pt-BR in `lib/i18n/errors-pt-br.ts`.
- AI video charges, the Go cap and refunds stay as they are: `composing` stays in `AI_DRAFT_STEPS`, so a compose final failure refunds; `ready_for_review` onwards never refunds.
- A task is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck` and `pnpm test` pass, plus `pnpm test:e2e` for Tasks 8–11. One Conventional Commit per task, no AI attribution lines.

## Review Focus

1. **Narration that the footage doesn't fill** — a pick clamped to a 3.2 s stock file in a 6 s slot, the last shot short, a 400 ms final scene, every file shorter than its slot. The clip's parts still cover the whole narration, each ≥ 1 s and inside its file, and the voice is never cut. Task 3 (`fitTimeline` cases).
2. **A save racing a job** — the editor autosaves while "Fetch YouTube matches" or a re-voice rewrites the clip, or Approve → Render is pressed mid-job. The save or render is refused with "Wait for the footage or narration update to finish", the editor reloads after the job, and nothing is lost silently. Tasks 9 and 10 (service tests and the editor's lock test).
3. **A re-voice that shortens a scene below its shot's 1 s minimum, or lengthens it past every file**, on a rendered clip. Parts refit, later captions, music and effects move by the difference, the clip goes back to `approved`, and the spliced voiceover's length equals the new scene timeline within one frame. Task 10.
4. **A Japanese video on a server without `pnpm fonts:cjk`.** Compose still finishes; the render fails fast with the `DEPENDENCY_MISSING` font message, and the doctor warns; nothing burns tofu. Task 6.
5. **A swap to an alternative whose file is shorter than the shot, or from a source already at 15%.** The part refits through `fitTimeline`, and a save that brings a source over its share is refused with the existing message while a trim of an existing part is never refused. Task 8.

---

## File map

| File                                                                                                                                                                                                                                                                                            | Responsibility                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `features/pipeline/state-machine.ts` (+ test), `features/ai/schema.ts`, `app/(app)/ai/[id]/page.tsx`, `components/ai/research-view.tsx`, `features/ai/queries.ts`                                                                                                                               | AI review statuses, `aiPageFor` "draft", landing in the editor (modify)       |
| `features/music/envelope.ts` (+ test), `features/render/filtergraph.ts` (+ test), `features/pipeline/steps/render-clip.ts`, `components/projects/music-preview.tsx`, `components/projects/clip-editor.tsx`                                                                                      | The voiceover as a planned audio track (modify)                               |
| `features/ai/narration.ts`                                                                                                                                                                                                                                                                      | `narrationFor` (create)                                                       |
| `features/footage/timeline.ts` (+ test), `features/clips/parts.ts`, `features/clips/schema.ts`                                                                                                                                                                                                  | `shotTargets`, `fitTimeline`, `swapPart`; `shotId` on parts (create, modify)  |
| `features/effects/narration.ts` (+ test), `features/effects/planner.ts`, `features/music/narration.ts` (+ test), `features/ai/compose-config.ts`                                                                                                                                                | Narration beats, effects and music plans (create, modify)                     |
| `features/footage/media-args.ts`, `features/footage/media.ts`, `features/footage/repository.ts`, `features/ai/compose.ts`, `features/pipeline/steps/compose.ts`, `features/music/repository.ts`                                                                                                 | Held stills, `composeDraft`, the step (create, modify)                        |
| `scripts/fonts-cjk.ts`, `package.json`, `.gitignore`, `Dockerfile.worker`, `assets/fonts/licenses/OFL-NotoSansCJK.txt`, `features/captions/styles.ts`, `features/captions/ass.ts`, `features/render/fonts.ts`, `app/api/fonts/[font]/route.ts`, `app/globals.css`, `scripts/doctor.ts`          | CJK fonts for captions (create, modify)                                       |
| `scripts/card-glyphs.ts`, `features/footage/card-glyphs.ts`, `features/footage/cards.ts`, `features/footage/media-args.ts`, `features/footage/media.ts`, `features/footage/sourcing.ts`                                                                                                         | Cards and title cards in ja/ko/zh, title cards fit by advance widths (modify) |
| `features/projects/queries.ts`, `features/clips/service.ts`, `features/footage/service.ts`, `components/projects/clip-editor.tsx`, `clip-inspector.tsx`, `clip-timeline.tsx`, `clip-shortcuts.ts`, `components/ai/footage-inspector.tsx`, messages                                              | Editor for AI clips: shots, alternatives, swap key, voice lane (modify)       |
| `features/jobs/schema.ts`, `features/pipeline/handlers.ts`, `features/pipeline/state-machine.ts`, `features/footage/sourcing.ts`, `features/footage/refind.ts`, `features/footage/actions.ts`, `features/pipeline/steps/refind.ts`, `features/ai/draft-lock.ts`, `lib/db/schema.ts` + migration | Search again and Fetch YouTube matches (create, modify)                       |
| `features/voice/timeline.ts`, `features/ai/voiceover.ts`, `features/ai/revoice.ts` (+ test), `features/ai/revoice-service.ts`, `features/pipeline/steps/revoice.ts`, `features/ai/actions.ts`, `lib/db/schema.ts` + migration                                                                   | Re-voicing one scene (create, modify)                                         |
| `tests/integration/ai-compose.test.ts`, `ai-refind.test.ts`, `ai-revoice.test.ts`, `render-horizontal.test.ts`, `tests/e2e/ai-video.spec.ts`                                                                                                                                                    | Integration and e2e (create, modify)                                          |
| `docs/DECISIONS.md` (ADR-0118–0122), `BUSINESS_LOGIC.md`, `PIPELINE.md` (§19, new §20–21), `UX_PATTERNS.md`, `ARCHITECTURE.md`, `PROGRESS.md`, `DEPLOY.md`                                                                                                                                      | Docs (modify)                                                                 |

---

### Task 1: An AI video reaches review

**Files:**

- Modify: `features/pipeline/state-machine.ts`, `features/pipeline/state-machine.test.ts`, `features/ai/schema.ts`, `features/ai/queries.ts`, `app/(app)/ai/[id]/page.tsx`, `components/ai/research-view.tsx`, `components/ai/messages.ts`, `docs/BUSINESS_LOGIC.md` (state diagram and rules), `docs/DECISIONS.md`

**Interfaces:**

- Produces:
  - `forward.composing = ["awaiting_script", "ready_for_review"]`; `KIND_STATUSES.ai` gains `"ready_for_review"`, `"rendering"`, `"done"`. `RERUN.ai` and `backToAnglesAllowed` unchanged.
  - `cancelTarget(kind, "rendering", …)` returns `"ready_for_review"` for both kinds.
  - `aiPageFor(status, failedStep): "research" | "script" | "draft"` — `"draft"` for `ready_for_review`, `rendering`, `done`.
  - `AI_PIPELINE_STEPS` gains `{ id: "draft", label: "Review the draft", statuses: ["ready_for_review", "rendering", "done"] }` after `compose`.
  - `getAiProject` returns `draftClipId: string | null` (the project's horizontal clip).
  - `/ai/{id}`: `"draft"` with a `draftClipId` → `redirect(/projects/{id}/clips/{draftClipId})`; without one → `/ai/{id}/script`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/pipeline/state-machine.test.ts
it("lets an AI video go from composing to review, render and done", () => {
  expect(canTransition("composing", "ready_for_review", "ai")).toBe(true)
  expect(canTransition("ready_for_review", "rendering", "ai")).toBe(true)
  expect(canTransition("rendering", "done", "ai")).toBe(true)
  expect(canTransition("done", "rendering", "ai")).toBe(true)
  expect(canTransition("ready_for_review", "researching", "ai")).toBe(false)
  expect(canTransition("ready_for_review", "awaiting_angle", "ai")).toBe(false)
  expect(canTransition("composing", "cancelled", "ai")).toBe(false)
})
it("returns an AI video's cancelled render to review", () => {
  expect(cancelTarget("ai", "rendering", { hasAngles: true })).toBe(
    "ready_for_review"
  )
})
it("sends a composed AI video to its draft", () => {
  expect(aiPageFor("ready_for_review", null)).toBe("draft")
  expect(aiPageFor("done", null)).toBe("draft")
  expect(aiPageFor("failed", "composing")).toBe("script")
})
```

Update the existing every-pair table test for the `ai` kind instead of adding a second table.

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/pipeline/state-machine.test.ts features/ai`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement the transitions, `aiPageFor`, `draftClipId`, the redirect and the research page lock** (`locked = aiPageFor(...) !== "research"`). Add the step label in `components/ai/messages.ts` (en-US "Review the draft", pt-BR "Revisar o rascunho"). Update the AI state diagram in `BUSINESS_LOGIC.md` (`composing --> ready_for_review`, `ready_for_review --> rendering: Approve + Render`, `rendering --> done`, `rendering --> ready_for_review: cancel`, `done --> rendering`, `done --> ready_for_review`) and the rules list. Add **ADR-0118: An AI video's review is the clip editor**: context (step 5 lands a draft; the editor is the reference page), decision (the three statuses join the `ai` kind; no re-run, back-to-angles or refund from them; `/ai/{id}` opens the draft; the editor's back goes to the script), alternatives (a separate AI review page: two editors), consequences (the stream render flow serves AI videos unchanged).
- [ ] **Step 4: Run the tests** — same command, then `pnpm test:unit`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(ai): let a composed AI video wait for review in the clip editor"`

---

### Task 2: The narration is the clip's audio

**Files:**

- Create: `features/ai/narration.ts`
- Modify: `features/music/envelope.ts` (+ `envelope.test.ts`), `features/render/filtergraph.ts` (+ its test), `features/pipeline/steps/render-clip.ts`, `features/projects/queries.ts` (`getClipEditor`), `components/projects/clip-editor.tsx`, `components/projects/music-preview.tsx` (only if its types need it), `tests/integration/render-horizontal.test.ts`, `tests/utils/multi-source.ts`

**Interfaces:**

- Produces:
  - `narrationFor(db: Db, projectId: string): Promise<{ scriptId: string; voiceover: AiVoiceover; asset: Asset; words: Word[] } | null>` in `features/ai/narration.ts` (`server-only`): the latest script must be approved, `voiceoverFor(projectId, script.id)` must exist and its asset must be in the project; `words` are `speakerTranscriptWords(transcript)`. Otherwise `null`.
  - `VOICE_TRACK_ID = "voiceover"` and `planAudio(mix, tracks, clipDurationMs, words, voice?: { durationMs: number } | null): AudioPlan | null`. `AudioPlan` gains `voice: MusicPlan | null`. With a voice and no mix the plan is `{ sourceDb: 0, music: [], voice }`. The voice plan: `{ trackId: VOICE_TRACK_ID, startMs: 0, inMs: 0, musicDb: 0, lengthMs: Math.min(voice.durationMs, clipDurationMs), fadeInMs: 0, fadeOutMs: 0, duck: [] }`.
  - `audioGraph` mixes `audio.voice` as the input after the music inputs (`joined?.inputs ?? 1) + music.length`), through `musicBranch`. `render-clip` appends the voiceover's local copy to `renderArgs`' `music` list last, with `seekMs: 0`.
  - `getClipEditor` for an `ai` project: `words` from `narrationFor`, plus `narration: { url: string; durationMs: number } | null`. The editor passes `{ durationMs }` to `planAudio` and adds `{ key: VOICE_TRACK_ID, src: narration.url, plan: audio.voice }` to `MusicPreview`'s `voices`.
  - `render-clip` for an `ai` project: words and voice from `narrationFor`; `null` → `AppError("CONFLICT", NARRATION_MISSING_MESSAGE)`.

- [ ] **Step 1: Write the failing tests**

```ts
// features/music/envelope.test.ts
it("adds the narration as a full-volume track that isn't ducked", () => {
  const plan = planAudio(null, new Map(), 60_000, words, { durationMs: 61_000 })
  expect(plan).toEqual({
    sourceDb: 0,
    music: [],
    voice: { trackId: "voiceover", startMs: 0, inMs: 0, musicDb: 0, lengthMs: 60_000, fadeInMs: 0, fadeOutMs: 0, duck: [] },
  })
})
it("still ducks the music under the narration's words", …) // mix with one music clip + voice: music[0].duck non-empty, voice.duck []
```

```ts
// features/render/filtergraph test
it("mixes the narration after the music inputs", () => {
  const graph = audioGraph({
    from: "0",
    to: "60",
    audio: { sourceDb: null, music: [musicPlan], voice: voicePlan },
  })
  expect(graph).toContain("[1:a]atrim") // music
  expect(graph).toContain("[2:a]atrim") // voice
  expect(graph).toContain("amix=inputs=3")
  expect(graph).toContain("volume=0") // muted source
})
```

```ts
// tests/integration/render-horizontal.test.ts (real ffmpeg)
it("renders an AI clip with its narration as the only voice", …)
// seed an ai project with a 3-part horizontal clip, sourceMuted, a voiceover asset (fixture tone .m4a) through ai_voiceovers for the approved script;
// render; ffprobe: one audio stream, duration within 1 frame of the clip; `volumedetect` mean_volume > -40 dB.
it("refuses to render an AI clip whose script has no narration", …) // CONFLICT NARRATION_MISSING_MESSAGE
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/music features/render && pnpm test:integration -- render-horizontal`. Expected: FAIL.
- [ ] **Step 3: Implement `narrationFor`, the voice plan, the graph input, the render and editor wiring.** Stream clips must produce byte-identical goldens in `features/render/__golden__/`.
- [ ] **Step 4: Run the tests** — same commands plus `pnpm vitest run features/render/render.test.ts`. Expected: PASS, goldens unchanged.
- [ ] **Step 5: Commit** — `git commit -m "feat(render): mix an AI video's narration through the shared audio plan"`

---

### Task 3: Shots fit the narration's timeline

**Files:**

- Create: `features/footage/timeline.ts`, `features/footage/timeline.test.ts`
- Modify: `features/clips/parts.ts` (+ `parts.test.ts`), `features/clips/schema.ts` (+ `schema.test.ts`)

**Interfaces:**

- Produces:
  - `ClipPart` gains `shotId?: string`; `clipPartSchema` gains `shotId: z.string().min(1).max(64).optional()`. `mergeParts` merges two neighbours only when `assetId` **and** `shotId` are equal. `splitPartAt` keeps `shotId` on both halves (it spreads the part already).
  - `type ShotTarget = { shotId: string; pick: ShotPick; targetMs: number }`.
  - `shotTargets(shots: readonly { id: string; startMs: number; endMs: number; chosen: ShotPick }[], totalMs: number): ShotTarget[]` — sorted by `startMs`; boundaries are 0, each later shot's `startMs`, then `totalMs`; a target under `CLIP_PART_MIN_MS` merges into the previous one (the first into the next).
  - `fitTimeline(targets: readonly ShotTarget[], durationOf: (assetId: string) => number): ClipPart[]` — every part carries its `shotId`; the sum of lengths is the sum of `targetMs`, or up to 999 ms more when the last repeat is padded to 1 s.
  - `swapPart(parts: readonly ClipPart[], index: number, pick: ShotPick, durationOf: (assetId: string) => number): ClipPart[]` — the part at `index` takes `pick.assetId` and a window from `pick.startMs` of the same length; refits through `fitTimeline` when the file is too short.

The algorithm, since the signature doesn't fix it:

```
forward:  carry = 0
          for each target: want = targetMs + carry
                           window from pick.startMs, length want; past the file's end → end at the end, start moves back (≥ 0)
                           carry = want − window length
backward: if carry > 0, from the last part to the first: extend end, then start, within its file, by min(carry, room)
repeat:   if carry > 0, append the last target's window again (same shotId), cut to carry, as many times as needed;
          a final repeat under CLIP_PART_MIN_MS is CLIP_PART_MIN_MS long
```

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/timeline.test.ts
const files = { a: 10_000, b: 10_000, short: 3_000, two: 2_000 } as Record<string, number>
const fit = (targets: ShotTarget[]) => fitTimeline(targets, (id) => files[id]!)
const t = (shotId: string, assetId: string, startMs: number, endMs: number, targetMs: number): ShotTarget =>
  ({ shotId, pick: { assetId, startMs, endMs }, targetMs })

it("extends a short pick within its file, end first", () => {
  expect(fit([t("s1", "a", 0, 4_000, 6_000)])).toEqual([{ shotId: "s1", assetId: "a", startMs: 0, endMs: 6_000 }])
  expect(fit([t("s1", "b", 8_000, 10_000, 4_000)])).toEqual([{ shotId: "s1", assetId: "b", startMs: 6_000, endMs: 10_000 }])
})
it("carries what a file can't give to the next shot", () => {
  expect(fit([t("s1", "short", 0, 3_000, 5_000), t("s2", "a", 0, 5_000, 5_000)])).toEqual([
    { shotId: "s1", assetId: "short", startMs: 0, endMs: 3_000 },
    { shotId: "s2", assetId: "a", startMs: 0, endMs: 7_000 },
  ])
})
it("back-fills a short last shot into the ones before it", () => {
  expect(fit([t("s1", "a", 0, 5_000, 5_000), t("s2", "two", 0, 2_000, 5_000)])).toEqual([
    { shotId: "s1", assetId: "a", startMs: 0, endMs: 8_000 },
    { shotId: "s2", assetId: "two", startMs: 0, endMs: 2_000 },
  ])
})
it("repeats the last shot when every file is used up", () => {
  expect(fit([t("s1", "two", 0, 2_000, 5_000)]).map((p) => [p.startMs, p.endMs])).toEqual([[0, 2_000], [0, 2_000], [0, 1_000]])
  expect(fit([t("s1", "two", 0, 2_000, 2_500)]).map((p) => [p.startMs, p.endMs])).toEqual([[0, 2_000], [0, 1_000]])
})
it("starts at 0 and ends at the narration's end, merging sub-second shots", () => {
  const shots = [
    { id: "s1", startMs: 400, endMs: 6_000, chosen: { assetId: "a", startMs: 0, endMs: 5_600 } },
    { id: "s2", startMs: 6_000, endMs: 6_500, chosen: { assetId: "b", startMs: 0, endMs: 500 } },
    { id: "s3", startMs: 6_500, endMs: 12_000, chosen: { assetId: "b", startMs: 0, endMs: 5_500 } },
  ]
  expect(shotTargets(shots, 12_500).map((x) => [x.shotId, x.targetMs])).toEqual([["s1", 6_500], ["s3", 6_000]])
})
it("keeps every part at least 1 s long and inside its file", …) // property over 200 seeded random target lists
it("swaps a part for an alternative and keeps its length", () => {
  const parts = [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 4_000 }]
  expect(swapPart(parts, 0, { assetId: "b", startMs: 9_000, endMs: 10_000 }, (id) => files[id]!))
    .toEqual([{ shotId: "s1", assetId: "b", startMs: 6_000, endMs: 10_000 }])
})
```

```ts
// features/clips/parts.test.ts
it("doesn't merge two contiguous parts of one file that belong to different shots", …)
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/timeline.test.ts features/clips`. Expected: FAIL.
- [ ] **Step 3: Implement `shotTargets`, `fitTimeline`, `swapPart`, the `shotId` field and the `mergeParts` rule.** Pure module, no `server-only`.
- [ ] **Step 4: Run the tests** — same command, then `pnpm test:unit`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(footage): fit shots to the narration's timeline"`

---

### Task 4: Narration beats and music plans

**Files:**

- Create: `features/ai/compose-config.ts`, `features/effects/narration.ts`, `features/effects/narration.test.ts`, `features/music/narration.ts`, `features/music/narration.test.ts`
- Modify: `features/effects/planner.ts` (+ `effects.test.ts`)

**Interfaces:**

- Consumes: `ClipPart` with `shotId` (Task 3).
- Produces:
  - `COMPOSE` (values in Global Constraints).
  - `PlanInput` gains `zoomScale?: number` (default 1.4, today's value); `zoomAround` uses it.
  - `narrationBeats(input: { scenes: readonly VoicedScene[]; onScreen: ReadonlySet<string>; words: readonly Word[]; parts: readonly ClipPart[]; still: (assetId: string) => boolean }): Beat[]` — anchor = the first word starting inside the scene, else the scene's start; kept when the part under the anchor isn't `still` and either the scene is in `onScreen` or the anchor is ≥ `COMPOSE.beatGapMs` after the last kept beat that wasn't an on-screen one (on-screen beats don't restart the 15 s spacing); `kind: "weird"`, no `x`/`y`.
  - `narrationEffects(beats: readonly Beat[], durationMs: number): ClipEffects` — `planEffects({ startMs: 0, endMs: durationMs, hasWebcam: false, signals: NO_SIGNALS, beats, zoomScale: COMPOSE.zoomScale })`, first `COMPOSE.maxEffects` events, `edited: false`. Move `NO_SIGNALS` from `effects/service.ts` into `planner.ts` and export it.
  - `narrationMusic(track: { id: string; durationMs: number } | null, durationMs: number): AudioMix` — `{ sourceDb: 0, sourceMuted: true, duck: true, music }`; `music` is back-to-back copies of the track (`startMs = k × track.durationMs`, `inMs: 0`, `lane: 0`, `db: COMPOSE.musicDb`), the first with `fadeInMs: COMPOSE.musicFadeInMs`, the last (cut at `durationMs`, or the 8th) with `fadeOutMs: COMPOSE.musicFadeOutMs`, the others 0, at most 8; `[]` without a track or for a track under `COMPOSE.musicMinTrackMs`.
  - `still(assetId)` for compose is true when the asset's origin tier is 5.

- [ ] **Step 1: Write the failing tests**

```ts
// features/effects/narration.test.ts
it("puts a zoom at a scene's first word at most every 15 s", () => {
  // scenes start at 0, 4 000, 9 000, 16 000, 31 000; first words at +200 ms; all parts footage
  expect(narrationBeats(input).map((b) => b.ms)).toEqual([200, 16_200, 31_200])
})
it("adds scenes with on-screen text between them, 3 s apart", …) // onScreen {"s2"} → [200, 4_200, 16_200, 31_200]
it("never zooms on a photo or a card", …) // part under 16 200 is tier 5 → beat dropped
it("plans 1.15 zooms and at most 60 events", () => {
  const effects = narrationEffects(beatsEvery(5_000, 400), 2_000_000)
  expect(effects.events.length).toBeLessThanOrEqual(60)
  expect(effects.events.every((e) => e.kind === "zoom" && e.scale === 1.15)).toBe(true)
})
```

```ts
// features/music/narration.test.ts
it("loops the track under the whole video with fades at the ends", () => {
  expect(narrationMusic({ id: "t", durationMs: 120_000 }, 300_000).music).toEqual([
    { trackId: "t", startMs: 0, endMs: 120_000, inMs: 0, db: -20, fadeInMs: 1_000, fadeOutMs: 0, lane: 0 },
    { trackId: "t", startMs: 120_000, endMs: 240_000, inMs: 0, db: -20, fadeInMs: 0, fadeOutMs: 0, lane: 0 },
    { trackId: "t", startMs: 240_000, endMs: 300_000, inMs: 0, db: -20, fadeInMs: 0, fadeOutMs: 3_000, lane: 0 },
  ])
})
it("plays no music without a track or with one under 30 s", …)
it("stops at 8 copies", …) // 30 s track, 600 s video → 8 clips, last ends at 240 000
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/effects features/music`. Expected: FAIL.
- [ ] **Step 3: Implement the config, `zoomScale`, `narrationBeats`, `narrationEffects`, `narrationMusic`.** Stream effects stay identical (`effects.test.ts` unchanged apart from the new option).
- [ ] **Step 4: Run the tests** — same command. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(ai): plan zooms on narration beats and music under the narration"`

---

### Task 5: Compose the draft

**Files:**

- Create: `features/ai/compose.ts`, `tests/integration/ai-compose.test.ts`
- Modify: `features/pipeline/steps/compose.ts`, `features/footage/media-args.ts` (+ `media-args.test.ts`), `features/footage/media.ts`, `features/footage/repository.ts`, `features/music/repository.ts`, `features/clips/repository.ts` (if no delete-for-project exists), `features/pipeline/handlers.ts` (progress detail), `features/pipeline/detail.ts`, `components/ai/ai-progress.tsx`, `components/ai/messages.ts`, `lib/i18n/errors-pt-br.ts`, `tests/integration/ai-footage.test.ts` (the stub expectations), `docs/PIPELINE.md` (§19), `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`

**Interfaces:**

- Consumes: `narrationFor` (Task 2), `shotTargets`/`fitTimeline` (Task 3), `narrationBeats`/`narrationEffects`/`narrationMusic`/`COMPOSE` (Task 4), the transitions (Task 1).
- Produces:
  - `heldStillArgs({ input, durationMs, output }): string[]` in `media-args.ts`: `-loop 1 -framerate 30 -t <s> -i <input>`, `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,format=yuv420p`, `-r 30`, libx264 `-tune stillimage`, no audio, `+faststart`.
  - `stageHeldStill({ projectId, image, durationMs, origin, scratch, signal }): Promise<StagedAsset>` in `media.ts`: kind `footage`, `video/mp4`, the still's origin unchanged.
  - `footageRepository.remapPicks(projectId: string, scriptId: string, map: ReadonlyMap<string, { assetId: string; shiftMs: number }>)`: rewrites `chosen` and `alternatives` picks of those assets (`startMs`/`endMs` + `shiftMs`).
  - `musicRepository(db).latestReady(workspaceId: string, minDurationMs: number): Promise<MusicTrack | undefined>`.
  - `composeDraft(db, { jobId, project, scratch, signal, report }): Promise<{ clipId: string; parts: number; held: number; music: boolean }>` in `features/ai/compose.ts` (`server-only`).
  - Progress detail `{ kind: "compose", phase: "stills" | "assembling", done, total }`; en-US "Preparing cards · 2 of 5", "Assembling the video"; pt-BR "Preparando cartões · 2 de 5", "Montando o vídeo".

`composeDraft`, in order:

1. `narrationFor` or `AppError("CONFLICT", NARRATION_MISSING_MESSAGE, { retryable: false })`; `shotsFor(project.id, scriptId)` non-empty or `AppError("CONFLICT", "No footage was found for this script. Go again from the script.", { retryable: false })`.
2. Each `still` asset any shot references → `stageHeldStill` with `durationMs = longest pick end + 2 × COMPOSE.stillHandleMs`; its picks shift by `COMPOSE.stillHandleMs`.
3. `parts = fitTimeline(shotTargets(shots after the remap, voiceover.durationMs), durationOf)`.
4. `effects = narrationEffects(narrationBeats({ … still: tier 5 }), length)`; `audioMix = narrationMusic(latestReady(workspace, COMPOSE.musicMinTrackMs), length)`; `captionOverrides = { pages: [], added: [], lanes: [], style: { presetId, overrides: { ...workspaceStyle.overrides, position: "bottom" } } }`.
5. One transaction: `lockRunning(jobId)` or `CANCELLED`; create the held assets; `remapPicks`; delete the JPEG assets no shot uses any more; delete the project's existing clips (a retried compose); create the clip `{ format: "horizontal", ...storedParts(parts), title: project.name.slice(0, 100), hook: "", status: "candidate", layout: FILL_LAYOUT, effects, audioMix, captionOverrides }`; `transition(project.id, "ready_for_review")`. On throw, remove the staged files. After the commit, remove the deleted JPEGs' files, logging a failure.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/media-args.test.ts
it("holds a still as a 1080p 30 fps video", () => {
  const args = heldStillArgs({
    input: "/s/card.jpg",
    durationMs: 9_000,
    output: "/s/out.mp4",
  })
  expect(args.slice(0, 7)).toEqual([
    "-loop",
    "1",
    "-framerate",
    "30",
    "-t",
    "9.000",
    "-i",
  ])
  expect(args.join(" ")).toContain("crop=1920:1080")
})
```

```ts
// tests/integration/ai-compose.test.ts (PGlite, real ffmpeg, fixture footage and a fixture card JPEG)
it("composes a sourced AI video into a draft that waits for review", async () => {
  // seed: approved script of 3 scenes, voiceover 14 300 ms, shots: footage, a 3 s stock file in a 6 s slot, a title card
  await composeStep(jobContext(job))
  const project = await projects.get(id)
  expect(project.status).toBe("ready_for_review")
  const [clip] = await clips.listForProject(id)
  expect(clip).toMatchObject({ format: "horizontal", status: "candidate", startMs: 0 })
  expect(partsDuration(clip.parts!)).toBeGreaterThanOrEqual(14_300)
  expect(partsDuration(clip.parts!)).toBeLessThan(15_300)
  expect(clip.parts!.every((p) => p.shotId && p.endMs - p.startMs >= 1_000)).toBe(true)
  expect(clip.audioMix).toMatchObject({ sourceMuted: true, duck: true })
  expect(clip.captionOverrides!.style!.overrides.position).toBe("bottom")
  // the title card is now a footage mp4 with its origin; the JPEG asset is gone
})
it("adds the workspace's newest ready music track", …)
it("leaves nothing behind when the job was cancelled before saving", …) // status stays awaiting_script, no clip, no held asset, no file
it("replaces the clip on a retried compose", …)
it("gives the AI video back when composing fails for good", …) // onJobFinalFailure on a compose job with no shots → refunded, failed at composing
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage/media-args.test.ts && pnpm test:integration -- ai-compose`. Expected: FAIL (stub throws).
- [ ] **Step 3: Implement the held stills, `remapPicks`, `latestReady`, `composeDraft` and the step**; remove `COMPOSING_STUB_MESSAGE` and its pt-BR line; update `ai-footage.test.ts` and any test that expected the stub. Rewrite PIPELINE §19 ("compose (`composing → ready_for_review`, AI videos)") with steps 1–5 above and the progress detail. Update BUSINESS_LOGIC "AI video" (composing no longer a stub; shots change in the editor from now). Add **ADR-0119: A draft is fitted shots, held cards, the narration and planned music and zooms** with decisions 1–6 of this plan, alternatives (an image part kind; storing the voice on the clip; no music by default) and consequences (a clip can run up to 999 ms past the narration; cards cost one ffmpeg pass each at compose).
- [ ] **Step 4: Run the tests** — same commands, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(ai): compose sourced footage into a draft clip"`

---

### Task 6: CJK fonts for captions

**Files:**

- Create: `scripts/fonts-cjk.ts`, `assets/fonts/licenses/OFL-NotoSansCJK.txt`
- Modify: `package.json` (`"fonts:cjk": "tsx scripts/fonts-cjk.ts"`), `.gitignore`, `Dockerfile.worker` (run `pnpm fonts:cjk` after `COPY . .`), `features/captions/styles.ts` (+ `captions.test.ts`), `features/captions/ass.ts`, `features/render/fonts.ts`, `app/api/fonts/[font]/route.ts`, `app/globals.css`, `components/ui/caption-preview.tsx`, `features/pipeline/steps/render-clip.ts`, `scripts/doctor.ts`, `lib/i18n/errors-pt-br.ts`, `docs/DEPLOY.md`, `docs/PIPELINE.md` (Captions), `docs/PROGRESS.md` (Blocker), `docs/DECISIONS.md`, README's "Caption fonts"

**Interfaces:**

- Produces:
  - `SCRIPT_FONTS: Record<"ja" | "ko" | "zh", { slug: "noto-jp" | "noto-kr" | "noto-sc"; fontFamily: string; cssFontFamily: string; file: string; url: string; sha256: string; bytes: number }>` in `features/captions/styles.ts` (`fontFamily` e.g. `"Noto Sans JP Bold"`, confirmed with `fc-scan`).
  - `scriptFontFor(language: string | null | undefined): (typeof SCRIPT_FONTS)[keyof typeof SCRIPT_FONTS] | null` — keyed on the 2-letter prefix.
  - `captionFace(style: CaptionStyle, language?: string | null): { fontFamily: string; cssFontFamily: string; file: string }` — the script font for ja/ko/zh, else `CAPTION_FONTS[style.font]`. `buildAss` takes `language?` and writes `captionFace(...).fontFamily` as the style's `Fontname`; `cssCaptionStyle(style, language?)` uses `cssFontFamily`.
  - `scriptFontPath(language): string | null` and `scriptFontInstalled(language): boolean` in `features/render/fonts.ts`.
  - `/api/fonts/[font]` also serves the three slugs (`font/otf`); `globals.css` gets three `@font-face` rules.
  - `render-clip`: captions or overlays on in a ja/ko/zh project (AI: `brief.language`; stream: the transcript's language) without the font → `AppError("DEPENDENCY_MISSING", "This video needs the Japanese, Korean or Chinese caption font. Run pnpm fonts:cjk on the server.")`.
  - Doctor row `"CJK fonts"`: ok "3 installed" or warn "missing NotoSansJP-Bold.otf … (run pnpm fonts:cjk)".
  - `pnpm fonts:cjk`: downloads each `SCRIPT_FONTS` file to `assets/fonts/` over https, checks `bytes` and `sha256`, skips a file already matching, exits non-zero on a mismatch and removes the partial file.

- [ ] **Step 1: Write the failing tests**

```ts
// features/captions/captions.test.ts
it("writes Japanese captions in the Japanese font, whatever the style's font", () => {
  const ass = buildAss({ lanes, style: resolveCaptionStyle({ presetId: "punch", overrides: {} }), overlays: [], ...FRAMES.horizontal, language: "ja" })
  expect(ass).toMatch(/^Style: Default,Noto Sans JP Bold,/m)
})
it("keeps the style's font for Latin languages", …) // "pt" → Oxanium ExtraBold
it("uses the same face in the preview", () => {
  expect(cssCaptionStyle(style, "ko").fontFamily).toBe(SCRIPT_FONTS.ko.cssFontFamily)
})
```

```ts
// scripts/fonts-cjk.test.ts (MSW + tmp dir)
it("refuses a file whose checksum doesn't match and removes it", …)
it("skips a file that is already installed", …)
```

```ts
// tests/integration/render-horizontal.test.ts
it("refuses Japanese captions without the Japanese font", …) // SCRIPT font path pointed at a missing file → DEPENDENCY_MISSING
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/captions scripts/fonts-cjk.test.ts`. Expected: FAIL.
- [ ] **Step 3: Fetch the real files once by hand, verify the licence text, sizes, family names (`fc-scan`) and coverage (`fc-query --format "%{charset}"` on a sample of 50 common kanji, hanzi and Hangul), then write the pins.** Record what was checked and the date in ADR-0120. If a file is over 10 MB or the licence isn't OFL 1.1, stop and pick another source before coding on.
- [ ] **Step 4: Implement the script, `SCRIPT_FONTS`, `captionFace`, the ASS and CSS wiring, the route, the render check and the doctor row.** Add **ADR-0120: ja, ko and zh use Noto Sans CJK, fetched and pinned** (context: Oxanium and Nunito are Latin; decision 11 of this plan; alternatives: committing ~15 MB of fonts; relying on libass's fontconfig fallback, which depends on the host; consequences: deploys run `pnpm fonts:cjk`; the preview downloads the font once per language). Add a Blocker line only if the doctor can't find the fonts locally after the script runs.
- [ ] **Step 5: Run the tests** — same command, `pnpm test:integration -- render-horizontal`, `pnpm run doctor`. Expected: PASS; doctor shows "CJK fonts ok".
- [ ] **Step 6: Commit** — `git commit -m "feat(captions): burn ja, ko and zh captions in Noto Sans CJK"`

---

### Task 7: Cards and title cards in every brief language, fitted by width

**Files:**

- Modify: `scripts/card-glyphs.ts` (+ `card-glyphs.test.ts`), `features/footage/card-glyphs.ts` (regenerated), `features/footage/cards.ts` (+ `cards.test.ts`), `features/footage/media-args.ts` (+ `media-args.test.ts`), `features/footage/media.ts`, `features/footage/sourcing.ts` (+ `sourcing.test.ts`), `features/footage/anthropic-cards.ts` (only if the prompt names the language), `docs/PIPELINE.md` (§18 step 4), `docs/DECISIONS.md` (amend ADR-0117 by a line in ADR-0120)

**Interfaces:**

- Consumes: `SCRIPT_FONTS`, `scriptFontPath` (Task 6).
- Produces:
  - `type CardFontSet = "latin" | "ja" | "ko" | "zh"`; `cardFontSet(language: string): CardFontSet`.
  - `CARD_LANGUAGES` gains `"ja"`, `"ko"`, `"zh"`.
  - `card-glyphs.ts` (generated): `CARD_FONT_METRICS: Record<CardFontSet, { ranges: readonly (readonly [number, number])[]; advances: Record<"display" | "body", readonly number[]>; wide: number }>` — `advances` index code points below U+2E80 in `ranges`; `wide` is the advance (in em) used for every code point ≥ U+2E80 in `ranges`. `pnpm cards:glyphs` reads the Latin fonts and, when present, the CJK files; the test fails when the generated file is out of step with installed fonts and skips the CJK sets when their files are missing.
  - `cardTextWidth(font: "display" | "body", text: string, set: CardFontSet = "latin")`, `cardTexts(layout, set = "latin")`, `cardFontsRender(layout, set = "latin")`.
  - `fitTitleCard(text: string, set: CardFontSet): { lines: string[]; size: number }` replaces `wrapCardLines`: wraps by `cardTextWidth("body", …)` into a 1760 px box at most 4 lines, shrinking in the same `CARD_SHRINK` steps, with "…" only at 60%; a word with no spaces (CJK) breaks between code points. `titleCardArgs` takes the size.
  - `stageCard` and `stageTitleCard` take `language` and draw with the script font for both display and body in ja/ko/zh.
  - A ja/ko/zh brief on a worker without its script font: no card is designed and title cards are drawn with Nunito (still flagged pink for review), with one "CJK font missing, cards fall back" warning a run; sourcing never fails for it. The render's check (Task 6) still refuses captions.

- [ ] **Step 1: Write the failing tests**

```ts
// features/footage/media-args.test.ts
it("fits long all-caps narration by width instead of columns", () => {
  const fitted = fitTitleCard("WWWWWWWWWW ".repeat(12).trim(), "latin")
  expect(
    fitted.lines.every(
      (line) => cardTextWidth("body", line) * fitted.size <= 1760
    )
  ).toBe(true)
})
it("breaks Japanese narration between characters", () => {
  expect(
    fitTitleCard("東京ゲームショウで新作が発表されました".repeat(3), "ja").lines
      .length
  ).toBeGreaterThan(1)
})
```

```ts
// features/footage/cards.test.ts
it("accepts a Japanese card the Japanese font draws", …) // cardFontsRender(layout with 発売日, "ja") true; with "latin" false
// features/footage/sourcing.test.ts
it("sends a Japanese brief to the card designer", …) // fake designer called; card staged with language "ja"
it("falls back to Latin title cards when the Japanese font is missing", …) // scriptFontPath missing → designer not called, title cards staged, run succeeds
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/footage scripts/card-glyphs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the metrics generation, the font sets, `fitTitleCard` and the language plumbing; regenerate with `pnpm fonts:cjk && pnpm cards:glyphs`.** Update PIPELINE §18 step 4 (cards for every brief language but ru; title cards fitted by width).
- [ ] **Step 4: Run the tests** — same command, then `pnpm test:integration -- footage-media`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(footage): design ja, ko and zh cards and fit title cards by width"`

---

### Task 8: Edit an AI draft's shots in the clip editor

**Files:**

- Modify: `features/projects/queries.ts` (`getClipEditor`), `features/ai/queries.ts` (extract `pageShots(db, projectId, scriptId)` from `getAiProject`), `features/clips/service.ts` (+ `tests/integration/clips-horizontal.test.ts`), `features/footage/service.ts`, `features/footage/repository.ts`, `components/projects/clip-editor.tsx` (+ test), `clip-inspector.tsx`, `clip-timeline.tsx` (+ test), `clip-shortcuts.ts`, `components/ai/footage-inspector.tsx` (export the pick view), `components/projects/messages/editor.ts`, `app/(editor)/projects/[id]/clips/[clipId]/page.tsx`, `docs/UX_PATTERNS.md`, `docs/BUSINESS_LOGIC.md`

**Interfaces:**

- Consumes: `swapPart`, `shotId` (Task 3); `narrationFor` (Task 2).
- Produces:
  - `getClipEditor(...).ai: { shots: PageShot[]; scenes: { id: string; narration: string; startMs: number; endMs: number }[]; searchesLeft: number; revoice: { usedCharacters: number; capCharacters: number }; job: { type: "refind_footage" | "revoice"; progress: number } | null } | null` — `null` for stream projects. Tasks 9 and 10 fill `searchesLeft`, `revoice` and `job`; this task returns `FOOTAGE.searchesPerVideo`, `{ 0, 0 }` and `null`.
  - `syncShotEdits(tx: Db, projectId: string, before: readonly ClipPart[], after: readonly ClipPart[]): Promise<void>` in `features/footage/service.ts`: for each `shotId` whose part `assetId` changed, the new pick becomes `chosen`, the old `chosen` joins `alternatives` (deduplicated by `assetId`, at most `FOOTAGE.alternatives + 1`), `editedAt = now()`; a changed range alone sets `editedAt` only.
  - `newSourceShareProblem(before, after, sourceOf: (assetId: string) => string | null, totalMs: number): string | null` (pure, in `features/footage/plan.ts`): checks `sourceShareMs` only for sources present in `after` and absent from `before`; message `At most 15% of the video can come from one source`.
  - `updateClip` for a project of kind `ai`: `newSourceShareProblem` → `VALIDATION`; `syncShotEdits` in the same transaction as the clip update.
  - Editor (format horizontal and `ai` present): the selected part's Shot section shows the shot's chosen pick with tier `StatusPill`, source and licence links (the footage inspector's pick view), a neutral "Better match on YouTube" pill when `youtubePending`, then "Alternatives", each with "Use this" (a local edit through `swapPart`, undoable). `W` uses the next alternative of the selected shot (cycling), printed as a `Kbd` on the first alternative's "Use this" and listed in the shortcuts dialog as "Swap shot". `{`/`}` stay. A Voice lane above Music shows one block per scene at its narration time ("Scene n"), clicking seeks and selects the scene. The header context line is "AI video · {topic}"; back goes to `/ai/{id}/script`.
  - Copy: en-US "Better match on YouTube", "Alternatives", "Use this", "Swap shot", "Voice", "Scene {n}"; pt-BR "Melhor opção no YouTube", "Alternativas", "Usar esta", "Trocar cena", "Voz", "Cena {n}".

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/clips-horizontal.test.ts
it("marks a swapped shot edited and keeps its old pick as an alternative", …)
it("refuses a swap that brings a source over 15% of the video", …) // VALIDATION, clip unchanged
it("never refuses a trim of a part already in the clip", …) // existing source at 16% after composing; trim +500 ms saves
it("answers NOT_FOUND for a part pointing at another project's footage", …)
```

```tsx
// components/projects/clip-editor.test.tsx
it("swaps the selected shot to its next alternative with W", async () => {
  renderEditor(aiDraft)
  await user.click(screen.getByRole("button", { name: /Shot 2 of 3/ }))
  await user.keyboard("w")
  expect(lastSavedParts()[1]).toMatchObject({ shotId: "s2", assetId: "alt-1" })
})
it("lists W in the shortcuts for AI drafts only", () => {
  expect(editorShortcuts("en-US", "horizontal", { ai: true }).map((s) => s.keys.join(""))).toContain("W")
  expect(editorShortcuts("en-US", "horizontal", { ai: false }).map((s) => s.keys.join(""))).not.toContain("W")
})
it("shows the shot's source, licence and the YouTube pill", …)
it("shows the scenes on a Voice lane and seeks to one on click", …)
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run components/projects && pnpm test:integration -- clips-horizontal`. Expected: FAIL.
- [ ] **Step 3: Implement the query, the service rules and the editor.** `editorShortcuts(locale, format, { ai })`. Update UX_PATTERNS ("Preview" and "AI video": the editor for an AI draft, the Voice lane, the pill, Alternatives, `W`) and BUSINESS_LOGIC (swaps in the editor; the share rule on save). Run the UX patterns checklist.
- [ ] **Step 4: Run the tests and the gates** — same commands, `pnpm check:guidelines && pnpm lint && pnpm typecheck`, `pnpm test:e2e -- horizontal`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(editor): swap and trim an AI draft's shots"`

---

### Task 9: Search again and Fetch YouTube matches

**Files:**

- Create: `features/ai/draft-lock.ts`, `features/footage/refind.ts`, `features/pipeline/steps/refind.ts`, `tests/integration/ai-refind.test.ts`
- Modify: `features/jobs/schema.ts`, `features/pipeline/handlers.ts`, `features/pipeline/state-machine.ts` (`statusForJob`), `features/pipeline/detail.ts`, `features/footage/sourcing.ts` (+ test), `features/footage/config.ts`, `features/footage/actions.ts`, `features/clips/service.ts`, `features/render/service.ts`, `features/projects/queries.ts`, `lib/db/schema.ts` + `pnpm db:generate`, `components/projects/clip-inspector.tsx`, `components/projects/clip-editor.tsx` (+ test), messages, `lib/i18n/errors-pt-br.ts`, `docs/PIPELINE.md` (new §20), `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`

**Interfaces:**

- Consumes: `swapPart` (Task 3), `syncShotEdits` and the editor's `ai.job` (Task 8).
- Produces:
  - `projects.ai_searches integer not null default 0`; `FOOTAGE.searchesPerVideo = 30`.
  - Job `refind_footage`, payload `z.discriminatedUnion("mode", [z.object({ mode: z.literal("youtube") }), z.object({ mode: z.literal("search"), shotId: z.string().min(1) })])`; in `SINGLE_ATTEMPT_JOB_TYPES`; stall 15 min; `statusForJob` null.
  - `DRAFT_EDIT_JOB_TYPES = ["refind_footage", "revoice"] as const` and `assertDraftIdle(db: Db, projectId: string): Promise<void>` in `features/ai/draft-lock.ts` (`server-only`): `countActive(projectId, [...])` > 0 → `AppError("CONFLICT", "Wait for the footage or narration update to finish")`. Called by `updateClip` (ai projects) and `startClipRenders`.
  - `requestRefind(db, projectId, request: { mode: "youtube" } | { mode: "search"; shotId: string }): Promise<void>` in `features/footage/refind.ts`, under the project's row lock: status `ready_for_review` or `done` ("Footage can change while the draft waits for review"); no active `refind_footage`, `revoice` or `render_clip` ("Wait for the footage or narration update to finish", "Wait for the render to finish"); `ai_searches < 30` ("You've searched 30 times for this video."); youtube mode needs a pending shot with `editedAt` null ("No shot is waiting for YouTube footage"); search mode needs the shot in this project (`NOT_FOUND` "Shot not found"); `ai_searches + 1`; enqueue.
  - Actions `fetchYouTubeMatchesAction(projectId)`, `searchShotAgainAction(projectId, shotId)` through `forProject`.
  - `sourceFootage` input gains `scope?: { sceneIds: ReadonlySet<string>; exclude: ReadonlySet<string> }` (scenes outside are not sourced; match `sourceKey`s in `exclude` are dropped before assignment). Its `shots` map back to `ai_shots` rows by `(sceneId, slot)`, which `shotSlots` gives the same as at sourcing because the voiceover's scene timeline is the same (a re-voice keeps slot counts only when the scene's span stays within the same number of 6 s slots; a slot with no row is ignored).
  - `refindStep`: youtube mode → sources `[youtubeSource(getDownloader({ relayUserId: project.importedBy, jobId, logger, firstPickupMs: FOOTAGE.relayProbeMs }), { relayed: relaysYouTube() })]`, no stills, no cards, scope = scenes of pending unedited shots. Skipped → detail `{ kind: "refind", outcome: "no_browser" }`, nothing saved. Otherwise, one transaction (`lockRunning`): new assets; for each pending unedited shot whose new chosen pick is tier 2 or 3, the shot's `chosen` becomes it (old one into alternatives) and the clip's parts with that `shotId` are replaced by `swapPart` on the first and the rest removed and refitted; every attempted shot `youtubePending = false`; a `rendered` clip goes back to `approved`. Search mode → every source, stills `[photos, commons]`, no cards, scope = the shot's scene, `exclude` = the source keys of its current picks; the slot's new chosen pick plus alternatives (up to 3) replace the shot's `alternatives`; the clip doesn't change. Unused staged files removed as in sourcing.
  - Editor: "Fetch YouTube matches" (secondary, in the inspector's Shot section when any shot is pending) and "Search again" per shot with "{n} searches left"; while `ai.job` is set the editor is read-only with a lav "Updating footage · 40%" pill next to the title and reloads (`router.refresh()`) when the job leaves the snapshot. `no_browser` → toast "Open Nimbus in a browser with the Nimbus extension, then fetch again." Copy in en-US and pt-BR.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/integration/ai-refind.test.ts (fakes for downloader, judge, stock)
it("swaps a pending shot for a YouTube match and leaves edited shots alone", …)
it("finishes without changes when the browser isn't there", …) // fake relay never picks up → outcome no_browser, shots still pending, ai_searches 1
it("replaces a shot's alternatives with up to 3 fresh picks", …) // chosen unchanged, none of the old source keys
it("refuses a 31st search", …) // CONFLICT, nothing enqueued
it("refuses two searches at once", …) // second request while the first is queued → CONFLICT
it("refuses a clip save and a render while a search runs", …) // updateClip and startClipRenders → CONFLICT "Wait for the footage or narration update to finish"
it("answers NOT_FOUND for another project's shot", …)
```

```tsx
// components/projects/clip-editor.test.tsx
it("locks the editor while footage is updating and reloads when it ends", …)
```

- [ ] **Step 2: Run them to see them fail** — `pnpm test:integration -- ai-refind && pnpm vitest run components/projects features/footage`. Expected: FAIL.
- [ ] **Step 3: Implement the column, job, lock, service, scope, step and UI.** PIPELINE gains "## 20. refind_footage (AI drafts)"; BUSINESS_LOGIC gains the caps and the lock. Add **ADR-0121: The draft's footage changes in the editor, one job at a time** with decisions 7 and 8 of this plan.
- [ ] **Step 4: Run the tests** — same commands, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(ai): search a shot again and fetch YouTube matches from the editor"`

---

### Task 10: Re-voice one scene

**Files:**

- Create: `features/ai/revoice.ts`, `features/ai/revoice.test.ts`, `features/ai/revoice-service.ts`, `features/pipeline/steps/revoice.ts`, `tests/integration/ai-revoice.test.ts`
- Modify: `features/voice/timeline.ts` (+ test), `features/ai/voiceover.ts`, `features/ai/repository.ts`, `features/ai/actions.ts`, `features/jobs/schema.ts`, `features/pipeline/handlers.ts`, `features/pipeline/detail.ts`, `features/footage/repository.ts`, `features/projects/queries.ts`, `lib/db/schema.ts` + `pnpm db:generate`, `components/projects/clip-inspector.tsx`, `components/projects/clip-timeline.tsx`, `components/projects/clip-editor.tsx` (+ test), messages, `lib/i18n/errors-pt-br.ts`, `docs/PIPELINE.md` (new §21), `docs/BUSINESS_LOGIC.md`, `docs/DECISIONS.md`

**Interfaces:**

- Consumes: `fitTimeline` (Task 3), `assertDraftIdle` and the editor lock (Task 9), the Voice lane (Task 8), `narrationFor` (Task 2).
- Produces:
  - `narrationCharacters(text: string): number` = `[...text].length` in `features/voice/timeline.ts`; `voiceScript` counts with it.
  - `ai_voiceovers.revoiced_characters integer not null default 0`; `saveVoiceover` resets it to 0 when the script changes and keeps it otherwise.
  - Job `revoice`, payload `{ sceneId: z.string().min(1).max(64), narration: sceneSchema.shape.narration.min(1) }`; stall 5 min; `statusForJob` null; default attempts.
  - `requestRevoice(db, projectId, sceneId, narration): Promise<void>` in `revoice-service.ts`, under the row lock: status `ready_for_review` or `done`; `assertDraftIdle` and no active `render_clip`; the scene must be in the approved script (`NOT_FOUND` "Scene not found") and the narration must differ ("Change the narration before re-voicing"); `revoiced + narrationCharacters(narration) ≤ Math.floor(COMPOSE.revoiceShare × voiceover.characters)` else `AppError("CONFLICT", \`Re-voicing is capped at half the script: ${left} characters left.\`)`; add to `revoiced_characters`; enqueue. Action `revoiceSceneAction(projectId, sceneId, narration)`through`forProject`.
  - Pure, in `features/ai/revoice.ts`:
    - `spliceTimeline(input: { scenes: readonly VoicedScene[]; words: readonly Word[]; sceneId: string; sceneMs: number; sceneWords: readonly Word[] }): { scenes: VoicedScene[]; words: Word[]; atMs: number; deltaMs: number; durationMs: number }` — `atMs` is the old scene end; later scenes and words shift by `deltaMs`; the scene's words are `sceneWords` placed at its start.
    - `shiftClipEdit(edit: ClipEdit, atMs: number, deltaMs: number, durationOf: (assetId: string) => number): ClipEdit` — parts: the part spanning `atMs` (or ending at it) gets `deltaMs` more target length, later parts keep theirs, then `fitTimeline`; caption `added` and lane captions, `textOverlays`, effect events and music clips starting at or after `atMs` shift by `deltaMs`, ones spanning it stretch their end; `captionOverrides.pages` becomes `[]`; everything clipped to the new length with the existing `captionsInClip`, `overlaysInClip`, `musicInClip`, `normalizeEffects`.
    - `pcmBytesAt(ms: number): number` (even byte offset at 24 kHz mono s16le), the inverse of `pcmMs`.
  - `revoiceStep`: synthesise the scene (previous and next narration as context, the brief's voice); decode the current voiceover to s16le 24 kHz mono in scratch; splice the bytes at the scene's offsets; encode as in `storeNarration`; words from the new alignment (`usableAlignment` or `evenAlignment`, `wordsFromAlignment`); one transaction (`lockRunning`): the script's scene narration updated in place, a new `voiceover` asset, `saveVoiceover` with the new scenes and duration (`characters` unchanged), the transcript, later `ai_shots` spans shifted by `deltaMs`, the clip through `shiftClipEdit` (`rendered` → `approved`), the old voiceover asset deleted; after the commit its file is removed.
  - Editor: selecting a scene on the Voice lane shows a "Narration" section in the inspector: a textarea with the scene's narration, "Re-voice" (disabled when unchanged, empty or over the cap, with the reason under it), and "{left} of {cap} characters left to re-voice" in mono; the editor locks as in Task 9 while it runs. en-US "Narration", "Re-voice", "Re-voicing · 60%"; pt-BR "Narração", "Regravar voz", "Regravando voz · 60%".

- [ ] **Step 1: Write the failing tests**

```ts
// features/voice/timeline.test.ts
it("counts characters as code points", () => {
  expect(narrationCharacters("𠮷野家")).toBe(3)
  expect(narrationCharacters("café")).toBe(4)
})
```

```ts
// features/ai/revoice.test.ts
it("shifts later scenes and words by the new scene's difference", () => {
  const out = spliceTimeline({ scenes: [s("a", 0, 4_000), s("b", 4_300, 9_000), s("c", 9_300, 12_000)], words, sceneId: "b", sceneMs: 6_000, sceneWords })
  expect(out).toMatchObject({ atMs: 9_000, deltaMs: 1_300, durationMs: 13_300 })
  expect(out.scenes[2]).toEqual({ sceneId: "c", startMs: 10_600, endMs: 13_300 })
})
it("refits parts when a scene gets shorter than its shot's minimum", …) // part spanning atMs was 1 400 ms, deltaMs -900 → merged, every part ≥ 1 000, total = old − 900
it("moves captions, text, effects and music after the scene and resets page edits", …)
```

```ts
// tests/integration/ai-revoice.test.ts (fake synth, real ffmpeg)
it("re-voices one scene and keeps the rest of the narration", …) // new voiceover duration = spliced timeline within 1 frame; scene 1's words unchanged; scene 3's shifted
it("sends a rendered draft back to approved", …)
it("refuses a re-voice over half the script's characters", …) // CONFLICT with the left count; revoiced_characters unchanged
it("refuses a re-voice while a render runs and a render while it runs", …)
```

- [ ] **Step 2: Run them to see them fail** — `pnpm vitest run features/voice features/ai/revoice.test.ts && pnpm test:integration -- ai-revoice`. Expected: FAIL.
- [ ] **Step 3: Implement the count, the column, the pure splice and shift, the service, the step and the editor section.** PIPELINE gains "## 21. revoice (AI drafts)"; BUSINESS_LOGIC records the cap in code points and the in-place script edit. Add **ADR-0122: Re-voicing edits one scene of the approved script in place** with decision 9 of this plan, alternatives (a new script version, which would move the charge, shots and voiceover pointers; re-voicing everything) and consequences (the narration before a re-voice isn't kept; a failed re-voice keeps its characters counted).
- [ ] **Step 4: Run the tests** — same commands, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(ai): re-voice one scene of a draft from the editor"`

---

### Task 11: End to end and the docs

**Files:**

- Modify: `tests/e2e/ai-video.spec.ts`, `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `docs/UX_PATTERNS.md` (the script page's swap note), `docs/superpowers/specs/2026-11-30-ai-video-design.md` (status of step 5 only)

**Interfaces:**

- Consumes: everything above, with `VOICE_SYNTH=fake`, the footage fakes and the fake card designer already in `playwright.config.ts`.

- [ ] **Step 1: Rewrite the end of the AI video e2e** so it runs from the brief to an approvable draft: after Go, expect the URL `/projects/{id}/clips/{clipId}` within 120 s; the Shots lane has as many blocks as the voiced shots after merging; the Voice lane shows "Scene 1"; a caption is visible on the stage; select Shot 1, check its source link and tier pill, press `W` and wait for "Saved"; reload and check the swap stuck; select Scene 2 on the Voice lane, edit its narration, press "Re-voice", wait for the lock to clear and check the Voice lane's Scene 3 moved; press `A` and expect "Approved"; `expectNoSeriousA11yViolations` on the editor. Move the script page's "Use this" assertions to a failed-at-composing fixture only if they still have a unit test gap; otherwise delete them.
- [ ] **Step 2: Run it** — `pnpm test:e2e -- ai-video`. Expected: PASS.
- [ ] **Step 3: Update PROGRESS**: a new "Phase 60: AI video composition (ADR-0118 to ADR-0122)" with one checked line per task; check off the items listed under **Spec** at the top of this plan; add follow-ups found while building; add "Not verified" lines for every item in this plan's "Unverified external facts" that is still unchecked. ARCHITECTURE: `features/ai/compose.ts`, `narration.ts`, `revoice*.ts`, `features/footage/timeline.ts`, `refind.ts` and the two new job types.
- [ ] **Step 4: Run every gate** — `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "test(ai): run an AI video from the brief to an approvable draft"`
