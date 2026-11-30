# Multi-source horizontal clips Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A clip can be a 1920×1080 video joined from up to 300 parts of different media files. It can be edited in the clip editor, previewed in the browser and rendered with ffmpeg. This is the foundation the AI video builds on; there's no AI in this step.

**Architecture:** A clip part gains an optional `assetId`. A clip is _multi-source_ when its parts carry one, and multi-source clips are exactly the `horizontal` ones (a new `clips.format`). The 1080×1920 constants become an `OutputFrame` threaded through layout, effects, captions and preview, with the vertical frame as the default so stream clips don't change.

A horizontal render runs in three stages:

1. Each part is normalised into a segment of the same shape (cover crop, 1920×1080, 30 fps, stereo 48 kHz).
2. The segments are joined with the concat demuxer.
3. The existing clip graph adds effects, captions and audio over that one input.

The browser preview plays parts through two alternating `<video>` elements, so a cut doesn't stall.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript strict, zod, Drizzle and Postgres (PGlite in tests), Vitest, RTL, Playwright and axe, and system ffmpeg.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-video-design.md` (step 1 of "Build order", plus "Data model changes" and "Editor").

## Global Constraints

- Horizontal output is **1920×1080**. Vertical stays **1080×1920**, and every existing golden in `features/render/__golden__/` must stay byte-identical.
- Horizontal parts: at most **300** (`CLIP_MAX_PARTS_HORIZONTAL`). Vertical stays **12** (`CLIP_MAX_PARTS`). `CLIP_PART_MIN_MS` (1000) applies to both.
- Horizontal clip length: from `CLIP_MIN_EDIT_MS` up to **20 minutes** (`CLIP_MAX_EDIT_MS_HORIZONTAL = 20 * 60_000`).
- **Every part of a horizontal clip has an `assetId`, and no part of a vertical clip has one.** Validation enforces this on save.
- A part's `assetId` must be an asset of kind `source` or `footage` in **the same project**. Anything else answers `NOT_FOUND`, the same as a foreign clip id (invariant 7).
- A multi-source clip's timeline starts at **0**: `startMs = 0`, `endMs = sum of part lengths`. The project's transcript words are already on that timeline, so no remapping happens.
- Invariant 9: the preview and the render get each part's crop from the same `coverCrop` / `frameAt` call with the same `OutputFrame`.
- Text a person reads goes in the messages files in **en-US and pt-BR** in the same commit.
- `features/*` never imports from `app/` or `components/`. New DB or filesystem modules start with `import "server-only"`, except worker-only modules.
- A phase is done when `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:e2e` pass.
- One Conventional Commit per task. No AI attribution lines.

## Review Focus

1. **Footage with no audio stream** (the `noAudio` fixture) as one part. The render succeeds, with silence for that part's length. The task 3 integration test covers this.
2. **Parts with different aspect ratios and frame rates** (16:9, 4:3 and 21:9 fixtures). The output is 1920×1080 with no black bars, at 30 fps, and the audio stays in sync to within one frame across the cut. Task 3 tests duration and the A/V stream lengths.
3. **A part's asset deleted, or never in this project,** between save and render. The save answers `NOT_FOUND`. The render fails with `CONFLICT` "A shot in this clip is missing. Remove or replace it, then render again.", which is retryable, the same as a missing music track. Tasks 4 and 3.
4. **Seeking far across many parts** (300 short parts), and playback crossing a cut. The player lands on the right part and media time, and preloads the next part. Task 5.
5. **The same asset used twice,** in overlapping ranges in different parts. That's allowed for multi-source clips: overlap is checked per asset only for vertical clips, which keep the no-replay rule from ADR-0081. Task 1.

---

## File map

| File                                                                                                                                                            | Responsibility                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `features/clips/parts.ts`                                                                                                                                       | `ClipPart`, multi-source rules, timeline maths (modify)                               |
| `features/clips/schema.ts`                                                                                                                                      | `clipFormatSchema`, part schema with `assetId`, the edit payload (modify)             |
| `lib/db/schema.ts` and a new migration                                                                                                                          | `clips.format`, the `ClipPart[]` type on `clips.parts`, asset kind `footage` (modify) |
| `features/projects/schema.ts`                                                                                                                                   | `assetKinds` gains `footage` (modify)                                                 |
| `features/layout/geometry.ts`                                                                                                                                   | `OutputFrame`, `FRAMES`, a frame parameter on `planLayout` (modify)                   |
| `features/effects/frame.ts`                                                                                                                                     | A frame parameter on `frameAt`, `zoomRegion` and `zoomFocusAt` (modify)               |
| `features/captions/ass.ts`, `features/captions/styles.ts`                                                                                                       | Frame-aware PlayRes and baseline (modify)                                             |
| `features/render/segments.ts`                                                                                                                                   | Pure argument builders for the segment pass and the concat list (create)              |
| `features/render/filtergraph.ts`, `features/render/effects-graph.ts`                                                                                            | A frame parameter (modify)                                                            |
| `features/pipeline/steps/render-clip.ts`                                                                                                                        | The horizontal branch: segments → concat → clip graph (modify)                        |
| `features/render/disk.ts`                                                                                                                                       | Pixels from the frame (modify)                                                        |
| `features/clips/service.ts`                                                                                                                                     | Validate multi-source saves (modify)                                                  |
| `features/projects/queries.ts`                                                                                                                                  | `getClipEditor` returns `partSources` (modify)                                        |
| `components/ui/video-player.tsx`                                                                                                                                | `sources` prop: multi-source playback with two elements (modify)                      |
| `components/projects/vertical-preview.tsx`                                                                                                                      | Draws with the active part's dims and the clip's frame (modify; the name stays)       |
| `components/projects/clip-editor.tsx`, `clip-timeline.tsx`, `clip-inspector.tsx`, `clips-grid.tsx`, `clip-export-menu.tsx`, `components/ui/caption-preview.tsx` | 16:9 stage, shots lane, shot inspector, cards, export size (modify)                   |
| `components/projects/messages/*`                                                                                                                                | en-US and pt-BR copy (modify)                                                         |
| `app/(editor)/projects/[id]/clips/[clipId]/page.tsx`                                                                                                            | Passes `partSources` and `format` (modify)                                            |
| `tests/utils/multi-source.ts`                                                                                                                                   | Seeds a project with footage assets and a horizontal clip (create)                    |
| `tests/integration/render-horizontal.test.ts`                                                                                                                   | Real ffmpeg render (create)                                                           |
| `tests/e2e/horizontal.spec.ts`                                                                                                                                  | Open, trim, approve and render a horizontal clip (create)                             |
| `docs/DECISIONS.md`, `docs/BUSINESS_LOGIC.md`, `docs/PIPELINE.md`, `docs/UX_PATTERNS.md`, `docs/PROGRESS.md`                                                    | ADR-0098 and doc updates (modify)                                                     |

---

### Task 1: The multi-source part model

**Files:**

- Modify: `features/clips/parts.ts`, `features/clips/schema.ts`, `features/projects/schema.ts`, `lib/db/schema.ts`
- Create: the migration via `pnpm db:generate`
- Test: `features/clips/parts.test.ts`, `features/clips/schema.test.ts` (create if missing)

**Interfaces:**

- Produces:
  - `type ClipPart = TimeRange & { assetId?: string }`
  - `const CLIP_MAX_PARTS_HORIZONTAL = 300`, `const CLIP_MAX_EDIT_MS_HORIZONTAL = 1_200_000`
  - `isMultiSource(parts: readonly ClipPart[]): boolean` (true when the first part has an `assetId`)
  - `partsRange(parts)`: returns `{ startMs: 0, endMs: duration }` for multi-source parts, and is unchanged otherwise. `partStarts`, `partIndexAt`, `toSourceMs`, `toTimelineMs`, `storedParts`, `trimPart`, `splitPartAt` and `remapItems` all accept `ClipPart` and keep `assetId` on every part they return.
  - `partSourceAt(parts, ms): { index: number; assetId?: string; mediaMs: number }`
  - `partsProblem(parts, limits: { format: ClipFormat; durationOf: (assetId: string | undefined) => number | undefined }): string | null`
  - `clipFormatSchema = z.enum(["vertical", "horizontal"])`, `type ClipFormat`
  - `clipPartSchema = timeRangeSchema.extend({ assetId: z.string().min(1).optional() })`
  - `clipPartsSchema` becomes `.max(CLIP_MAX_PARTS_HORIZONTAL)`. The per-format limit lives in `partsProblem`.
  - DB: `clips.format text not null default 'vertical'`, `clips.parts` typed `ClipPart[] | null`, `AssetKind` gains `"footage"`.

- [ ] **Step 1: Write the failing tests** in `features/clips/parts.test.ts`

```ts
const shots: ClipPart[] = [
  { assetId: "a", startMs: 5_000, endMs: 8_000 },
  { assetId: "b", startMs: 0, endMs: 4_000 },
  { assetId: "a", startMs: 6_000, endMs: 9_000 },
]
const durations: Record<string, number> = { a: 10_000, b: 4_000 }
const horizontal = {
  format: "horizontal" as const,
  durationOf: (id?: string) => (id ? durations[id] : undefined),
}

it("starts a multi-source timeline at zero", () => {
  expect(partsRange(shots)).toEqual({ startMs: 0, endMs: 10_000 })
  expect(partStarts(shots)).toEqual([0, 3_000, 7_000])
})
it("maps timeline time to the part's own file", () => {
  expect(partSourceAt(shots, 3_500)).toEqual({
    index: 1,
    assetId: "b",
    mediaMs: 500,
  })
  expect(partSourceAt(shots, 9_999)).toEqual({
    index: 2,
    assetId: "a",
    mediaMs: 8_999,
  })
})
it("allows the same file twice in a horizontal clip", () => {
  expect(partsProblem(shots, horizontal)).toBeNull()
})
it("rejects a part past its own file's end", () => {
  expect(
    partsProblem([{ assetId: "b", startMs: 0, endMs: 4_500 }], horizontal)
  ).toBe("Each shot must stay inside its file")
})
it("rejects mixing parts with and without a file", () => {
  expect(
    partsProblem([shots[0]!, { startMs: 0, endMs: 2_000 }], horizontal)
  ).toBe("Every shot of this clip needs its file")
  expect(
    partsProblem([shots[0]!], { format: "vertical", durationOf: () => 10_000 })
  ).toBe("This clip can only use the recording")
})
it("caps horizontal clips at 300 parts and vertical at 12", () => {
  const many = Array.from({ length: 301 }, (_, i) => ({
    assetId: "a",
    startMs: 0,
    endMs: 1_000 + i,
  }))
  expect(partsProblem(many, horizontal)).toBe(
    "A clip can have at most 300 parts"
  )
})
it("keeps assetId through trim, split and storage", () => {
  expect(trimPart(shots, 1, 0, -1_000)[1]).toEqual({
    assetId: "b",
    startMs: 0,
    endMs: 3_000,
  })
  expect(
    splitPartAt(shots, 1_000)
      ?.slice(0, 2)
      .map((p) => p.assetId)
  ).toEqual(["a", "a"])
  expect(storedParts([shots[0]!])).toEqual({
    startMs: 0,
    endMs: 3_000,
    parts: [shots[0]],
  })
})
```

Every existing test in `parts.test.ts` must still pass unchanged. That's the proof that vertical clips behave as before.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm vitest run features/clips/parts.test.ts`
Expected: FAIL. `partSourceAt` is not exported, and `partsProblem` has the old signature.

- [ ] **Step 3: Implement the interfaces above in `features/clips/parts.ts` and `features/clips/schema.ts`**

- `storedParts` keeps `parts` for a single multi-source part, because the `assetId` must be stored. It returns `parts: null` only when that part has no `assetId`.
- `trimPart` bounds a multi-source part by its own file (`durationOf(assetId)`) and doesn't look at other parts. Change the signature to take `durationMs` for the part's file. The callers pass it.
- `partsOverlap` runs only for vertical clips.
- Update `partsProblem`'s callers (`features/clips/service.ts:177` and `features/pipeline/steps/select.ts` via `mergeParts`) to pass `{ format: "vertical", durationOf: () => durationMs }`. `mergeParts` only merges neighbours that share the same `assetId`.
- Copy, exactly: "Each shot must stay inside its file", "Every shot of this clip needs its file", "This clip can only use the recording", and "A clip can have at most ${max} parts".

- [ ] **Step 4: Add the column and the asset kind, then generate the migration**

`lib/db/schema.ts`: `format: text("format").$type<ClipFormat>().notNull().default("vertical")` on `clips`, and `parts: jsonb("parts").$type<ClipPart[] | null>()`. Add `"footage"` to `assetKinds` in `features/projects/schema.ts`.
Run: `pnpm db:generate`
Expected: a new `lib/db/migrations/0031_*.sql` with `ALTER TABLE "clips" ADD COLUMN "format" text DEFAULT 'vertical' NOT NULL`.

- [ ] **Step 5: Run the tests and check they pass**

Run: `pnpm vitest run features/clips && pnpm typecheck`
Expected: PASS, with no type errors.

- [ ] **Step 6: Commit**

```bash
git add features/clips features/projects/schema.ts lib/db
git commit -m "feat(clips): parts can come from any file in the project"
```

---

### Task 2: The output frame is a parameter

**Files:**

- Modify: `features/layout/geometry.ts`, `features/effects/frame.ts`, `features/captions/ass.ts`, `features/captions/styles.ts`, `features/render/filtergraph.ts`, `features/render/effects-graph.ts`, `features/render/disk.ts`, `components/ui/caption-preview.tsx`, `components/projects/clip-effects.tsx`, `components/projects/vertical-preview.tsx`
- Test: `features/layout/layout.test.ts`, `features/effects/effects.test.ts`, `features/render/render.test.ts`

**Interfaces:**

- Produces:
  - `type OutputFrame = { width: number; height: number }`
  - `const FRAMES: Record<ClipFormat, OutputFrame> = { vertical: { width: 1080, height: 1920 }, horizontal: { width: 1920, height: 1080 } }`
  - `OUTPUT_WIDTH` and `OUTPUT_HEIGHT` stay exported as `FRAMES.vertical`'s values. Existing importers keep working.
  - `planLayout(layout, width, height, frame = FRAMES.vertical)`
  - `frameAt(layout, source, events, tMs, frame = FRAMES.vertical)`, plus the same trailing `frame` on `zoomRegion`, `zoomFocusAt` and `baseRegions`
  - `verticalGraph({ …, frame? })`, `effectsGraph({ …, frame? })`, `effectCommands({ …, frame? })`
  - `buildAss({ …, width, height })` already exists. Callers pass the frame.
  - `captionBaseline(style, layout, frame = FRAMES.vertical)`
  - `estimateRenderBytes(durationMs, frame = FRAMES.vertical)`
  - `CaptionPreview` and `VerticalPreviewCanvas` take an optional `frame` prop

- [ ] **Step 1: Write the failing tests**

```ts
// features/layout/layout.test.ts
it("covers a 4:3 source to a horizontal frame", () => {
  const plan = planLayout(FILL_LAYOUT, 1440, 1080, FRAMES.horizontal)
  expect(plan).toMatchObject({
    mode: "no-cam-fill",
    crop: { x: 0, y: 135, w: 1440, h: 810 },
  })
})
// features/effects/effects.test.ts
it("zooms inside the horizontal frame", () => {
  const frame = frameAt(
    FILL_LAYOUT,
    { width: 1920, height: 1080 },
    [zoom(0, 1_000, 2)],
    500,
    FRAMES.horizontal
  )
  expect(frame.regions[0]!.dest).toEqual({ x: 0, y: 0, w: 1920, h: 1080 })
  expect(frame.regions[0]!.crop.w).toBeCloseTo(960)
})
// features/render/render.test.ts
it("scales a fill clip to the horizontal frame", () => {
  expect(
    verticalGraph({
      plan: planLayout(FILL_LAYOUT, 1920, 1080, FRAMES.horizontal),
      startMs: 0,
      endMs: 1_000,
      fps: 30,
      frame: FRAMES.horizontal,
    })
  ).toContain("scale=1920:1080")
})
```

Use the zoom helper already in `effects.test.ts`. If it has a different name, use that one.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm vitest run features/layout features/effects features/render/render.test.ts`
Expected: FAIL on the new tests. The goldens still pass.

- [ ] **Step 3: Thread `frame` through every place in the grep below, defaulting to `FRAMES.vertical`**

`grep -rnE 'OUTPUT_WIDTH|OUTPUT_HEIGHT|PlayRes|\b1080\b|\b1920\b' features components | grep -v test`
Leave `features/downloads/yt-dlp.ts` and `features/pipeline/steps/render-edit.ts` alone. Their numbers are source heights, not the clip frame. `FRAMES` lives in `features/layout/geometry.ts` and imports `ClipFormat` as a type only.

- [ ] **Step 4: Run the tests and check they pass, with the goldens unchanged**

Run: `pnpm vitest run features components/ui && git status --short features/render/__golden__`
Expected: PASS, and no golden file is modified.

- [ ] **Step 5: Commit**

```bash
git add features components
git commit -m "refactor(render): the output frame is a parameter"
```

---

### Task 3: Render a horizontal clip from its parts

**Files:**

- Create: `features/render/segments.ts`, `tests/integration/render-horizontal.test.ts`, `tests/utils/multi-source.ts`
- Modify: `features/pipeline/steps/render-clip.ts`, `docs/PIPELINE.md`
- Test: `features/render/render.test.ts` (golden `features/render/__golden__/segment.txt`), `tests/integration/render-horizontal.test.ts`

**Interfaces:**

- Consumes: `ClipPart`, `isMultiSource` (task 1), `FRAMES` and `planLayout(…, frame)` (task 2), `coverCrop` and `toPixels` from `features/layout/geometry.ts`
- Produces:
  - `SEGMENT_FPS = 30`
  - `segmentArgs({ input, part, source: { width, height, hasAudio }, frame, encoder, output }): string[]`. It's one ffmpeg run per part. It seeks with `-ss`, uses `-t` set to the part length, and applies `crop` from `coverCrop(full, frame.width / frame.height)`, then `scale`, `fps=30`, `setsar=1` and `format=yuv420p`. Audio is `aformat=…48000:stereo`, plus `apad,atrim=end=<len>` so audio and video lengths match. With no audio stream, it adds `-f lavfi -i anullsrc=r=48000:cl=stereo` and trims that to the length. The encoder is the chosen one at `crf=18`, with AAC at 192k.
  - `concatList(files: readonly string[]): string` builds the concat demuxer file (`file '<escaped>'` lines).
  - `seedHorizontalClip(db, opts?: { parts?: ClipPart[] }): Promise<{ projectId: string; clipId: string; assetIds: string[] }>` in `tests/utils/multi-source.ts`. It stores the `wide`, `standard` and `noAudio` fixtures as `footage` assets with probed dims and duration, then inserts one `horizontal`, `approved` clip with a part from each.

- [ ] **Step 1: Write the failing tests**

```ts
// features/render/render.test.ts
it("normalises a 4:3 part to a 1080p segment", async () => {
  const args = segmentArgs({
    input: "/in.mp4",
    part: { assetId: "a", startMs: 2_000, endMs: 5_000 },
    source: { width: 1440, height: 1080, hasAudio: true },
    frame: FRAMES.horizontal,
    encoder: "libx264",
    output: "/seg-0.mp4",
  })
  await expectGolden("segment.txt", args.join(" "))
  expect(args).toEqual(expect.arrayContaining(["-ss", "2.000", "-t", "3.000"]))
})
it("adds silence for a part without audio", () => {
  const args = segmentArgs({
    /* same as above */ source: { width: 1920, height: 1080, hasAudio: false },
  } as never)
  expect(args.join(" ")).toContain("anullsrc=r=48000:cl=stereo")
})
```

```ts
// tests/integration/render-horizontal.test.ts (real ffmpeg; it skips with the existing ffmpeg-missing guard)
it("renders parts of three files into one 1920x1080 video", async () => {
  const { clipId } = await seedHorizontalClip(db)
  await runJobs(db, ["render_clip"])
  const probe = await probeRender(db, clipId) // the existing helper used by render.test.ts integration
  expect(probe).toMatchObject({ width: 1920, height: 1080, fps: 30 })
  expect(probe.durationMs).toBeCloseTo(sumOfParts, -2)
  expect(Math.abs(probe.videoMs - probe.audioMs)).toBeLessThan(34)
})
it("fails with CONFLICT when a part's file is gone", async () => {
  const { clipId, assetIds } = await seedHorizontalClip(db)
  await assetRepository(db).remove(assetIds[1]!)
  await runJobs(db, ["render_clip"])
  expect((await clipRepository(db).get(clipId))?.error).toBe(
    "A shot in this clip is missing. Remove or replace it, then render again."
  )
})
```

If `probeRender` doesn't exist under that name, use the probe helper `tests/integration/render.test.ts` already uses.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm vitest run features/render/render.test.ts && pnpm test:integration tests/integration/render-horizontal.test.ts`
Expected: FAIL, because `segmentArgs` is not defined.

- [ ] **Step 3: Implement `features/render/segments.ts` and the horizontal branch in `render-clip.ts`**

The branch starts at `if (isMultiSource(parts))`, after the libass check:

1. Load every part's asset with `assetRepository(db).get(id)`. A missing asset, or one from another project, throws `AppError("CONFLICT", "A shot in this clip is missing. Remove or replace it, then render again.")`.
2. `assertDiskSpace` gets `estimateRenderBytes(durationMs, FRAMES.horizontal) * 2` plus the local copy cost of the distinct assets.
3. `localCopy` each distinct asset once, then run `segmentArgs` per part through `ProcessRunner`. Report progress at 2–60% across the segments, then 60–98% for the final pass.
4. Write `concatList` and build the final graph with `layout: FILL_LAYOUT`, `source: FRAMES.horizontal`, `frame: FRAMES.horizontal` and `parts: undefined`. The project words go in as they are, through `wordsInRange(words, 0, durationMs)` and with no `timelineItems` remap. `renderArgs` gets the concat input via `-f concat -safe 0 -i list.txt`: add `inputFormat?: string` to `renderArgs`, which emits `-f <fmt> -safe 0` before the first `-i`.
5. Delete the segment files when the job settles, whether it succeeded or failed.

Add a "Horizontal clips" subsection to the render section of `docs/PIPELINE.md` with the two commands.

- [ ] **Step 4: Run the tests and check they pass**

Run: `pnpm test:unit features/render && pnpm test:integration tests/integration/render-horizontal.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add features/render features/pipeline tests docs/PIPELINE.md
git commit -m "feat(render): render horizontal clips joined from many files"
```

---

### Task 4: Save and load horizontal clips

**Files:**

- Modify: `features/clips/service.ts`, `features/projects/queries.ts`, `features/clips/actions.ts` (only if the payload type changes), `app/(editor)/projects/[id]/clips/[clipId]/page.tsx`
- Test: `tests/integration/clips-horizontal.test.ts` (create)

**Interfaces:**

- Consumes: `partsProblem(parts, { format, durationOf })`, `CLIP_MAX_EDIT_MS_HORIZONTAL` (task 1), `seedHorizontalClip` (task 3)
- Produces:
  - `getClipEditor(...)` also returns `format: ClipFormat` and `partSources: Array<{ assetId: string; url: string; width: number; height: number; durationMs: number; name: string }>`. That covers every `source` and `footage` asset of the project, with `url` from `mediaUrl` (the proxy when one exists) and `name` from the asset's stored file name.
  - The page no longer calls `notFound()` for a horizontal clip that has no `proxy` or `source`.

- [ ] **Step 1: Write the failing tests**

```ts
it("saves a trimmed shot and keeps its file", async () => {
  const { projectId, clipId, assetIds } = await seedHorizontalClip(db)
  const clip = await clipRepository(db).getOrThrow(clipId)
  const parts = clip.parts!.map((p, i) =>
    i === 0 ? { ...p, endMs: p.endMs - 500 } : p
  )
  await updateClip(db, projectId, clipId, editFrom(clip, { parts }))
  const saved = await clipRepository(db).getOrThrow(clipId)
  expect(saved.parts![0]).toMatchObject({ assetId: assetIds[0] })
  expect(saved.startMs).toBe(0)
})
it("answers NOT_FOUND for a file from another project", async () => {
  const other = await seedHorizontalClip(db)
  const { projectId, clipId } = await seedHorizontalClip(db)
  const clip = await clipRepository(db).getOrThrow(clipId)
  await expect(
    updateClip(
      db,
      projectId,
      clipId,
      editFrom(clip, {
        parts: [{ assetId: other.assetIds[0]!, startMs: 0, endMs: 2_000 }],
      })
    )
  ).rejects.toMatchObject({ code: "NOT_FOUND" })
})
it("lets a horizontal clip run past the vertical length limit", async () => {
  /* 4 min of parts saves */
})
```

`editFrom` is a local helper that builds a `ClipEdit` from a stored clip. Copy it from the existing clip service tests if there's one there.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm test:integration tests/integration/clips-horizontal.test.ts`
Expected: FAIL. `updateClip` validates against the `source` duration and rejects.

- [ ] **Step 3: Implement it in `updateClip` and `getClipEditor`**

- **`updateClip`:** for `clip.format === "horizontal"`, load the project's assets once, map `assetId` to its duration, and throw `NOT_FOUND` "Shot file not found" for an id not in that map. Then call `partsProblem` with `format: "horizontal"`, apply `CLIP_MAX_EDIT_MS_HORIZONTAL`, and skip `autoEffectsFor`. Auto effects for AI videos arrive in step 5, so stored effects are just normalised.
- **`getClipEditor`:** skip `sourceLoudness` for horizontal clips and return `loudness: null`.

- [ ] **Step 4: Run the tests and check they pass**

Run: `pnpm test:integration tests/integration/clips-horizontal.test.ts && pnpm test:integration`
Expected: PASS, including the existing clip tests.

- [ ] **Step 5: Commit**

```bash
git add features app tests
git commit -m "feat(clips): save and load horizontal clips"
```

---

### Task 5: The player plays parts from many files

**Files:**

- Modify: `components/ui/video-player.tsx`, `components/projects/vertical-preview.tsx`
- Test: `components/ui/video-player.test.tsx`

**Interfaces:**

- Consumes: `partSourceAt`, `partStarts`, `partsRange` (task 1), `frameAt(…, frame)` (task 2)
- Produces:
  - `VideoPlayerProvider` takes `sources?: Record<string, string>`, mapping `assetId` to a URL. When the parts are multi-source, the provider renders through **two** video elements (`videoRefs: [a, b]`) and exposes `activeVideo(): HTMLVideoElement | null` and `activePart(): number` on the context. `videoRef` stays and points at the active element, so current consumers keep working.
  - Behaviour:
    - The active element plays part `i`. The idle one has part `i + 1`'s URL loaded and is seeked to its start.
    - At `PART_END_LEAD_MS` before the end of part `i`, the elements swap roles and the new idle one preloads `i + 2`.
    - `seek(ms)` uses `partSourceAt`. When that lands on another file, it loads it in the active element and seeks there, then preloads the next part.
    - Muting applies to both elements.
    - `durationMs` is `partsRange(parts).endMs`.
  - `VideoPlayerVideo` renders both elements when multi-source, with the idle one hidden (`hidden`, so it isn't in the accessibility tree).
  - `VerticalPreviewCanvas` takes `frame?: OutputFrame` and draws `activeVideo()` using that part's `videoWidth` and `videoHeight` in `frameAt`.

- [ ] **Step 1: Write the failing tests** with the fake media element setup the file already uses

```ts
it("maps a seek to the right file and time", () => {
  renderPlayer({ parts: shots, sources: { a: "/a.mp4", b: "/b.mp4" } })
  act(() => player.seek(3_500))
  expect(activeVideo().src).toMatch(/\/b\.mp4$/)
  expect(activeVideo().currentTime).toBeCloseTo(0.5)
})
it("preloads the next part in the idle element", () => {
  renderPlayer({ parts: shots, sources })
  expect(idleVideo().src).toMatch(/\/b\.mp4$/)
  expect(idleVideo().currentTime).toBe(0)
})
it("swaps elements at a cut while playing", () => {
  /* advance the active element past part 0's end minus the lead; expect the active src to be b and currentMs 3_000 */
})
it("reports the timeline length as the sum of the parts", () => {
  expect(player.durationMs).toBe(10_000)
})
it("seeks across 300 parts without walking them", () => {
  /* 300 parts of 1 s; seek(250_500) → part 250, mediaMs 500 */
})
```

`shots` is the same fixture as in task 1.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm vitest run components/ui/video-player.test.tsx`
Expected: FAIL. `sources` is ignored, and only one element exists.

- [ ] **Step 3: Implement it in `video-player.tsx` and `vertical-preview.tsx`**

Single-source behaviour, and every existing test, stays unchanged. The two-element path runs only when `isMultiSource(parts)`.

- [ ] **Step 4: Run the tests and check they pass**

Run: `pnpm vitest run components`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components
git commit -m "feat(player): play clip parts from many files"
```

---

### Task 6: The editor for a horizontal clip

**Files:**

- Modify: `components/projects/clip-editor.tsx`, `clip-timeline.tsx`, `clip-inspector.tsx`, `clips-grid.tsx`, `clip-export-menu.tsx`, `use-clip-edit.ts`, `components/ui/caption-preview.tsx`, `components/projects/messages/editor*.ts` (en-US and pt-BR), the shortcuts dialog's list, `app/(editor)/projects/[id]/clips/[clipId]/page.tsx`, `docs/UX_PATTERNS.md`
- Test: `components/projects/clip-editor.test.tsx`, `components/projects/clip-timeline.test.tsx`

**Interfaces:**

- Consumes: `getClipEditor`'s `format` and `partSources` (task 4), `VideoPlayerProvider`'s `sources` (task 5), `FRAMES` (task 2), `trimPart` with a per-file duration (task 1)
- Produces: `ClipEditor` props gain `format: ClipFormat` and `partSources`. `sourceDurationMs`, `sourceWidth` and `sourceHeight` become optional, and only vertical clips use them.

Behaviour for `format === "horizontal"`:

- **Stage:** 16:9 (`aspect-video`), with the 340 px inspector and the dock unchanged.
- **Header:** uses `t.header.shots(count, duration)`: en-US "{n} shots · {duration}", pt-BR "{n} cenas · {duration}".
- **Dock:** the parts lane is labelled **Shots** (pt-BR **Cenas**). Each part shows a thumbnail of its file at the part's start (a `<video preload="metadata">` frame, or the poster if the asset has one) and its file name. Trim handles are bounded by that file's duration. Split stays. "Add part" is hidden, because adding a shot arrives in step 4 with swapping. Delete stays, and the last shot can't be deleted.
- **Inspector:** a **Shot** section for the selected part shows the file name, "In {mm:ss.s} · Out {mm:ss.s}" within the file, and the duration.
- **Hidden controls:** the layout controls (webcam modes, gameplay box) and the "focus" effect are hidden. Neither applies to a fill frame.
- **Keys:** `{` and `}` go to the previous and next shot, each printed on its control as a `Kbd` and listed in the shortcuts dialog. `[` and `]` stay sibling clips.
- **Clips grid:** cards for horizontal clips are 16:9. The export menu shows `1920×1080`.

- [ ] **Step 1: Write the failing tests**

```tsx
it("shows a 16:9 stage and a Shots lane for a horizontal clip", () => {
  renderEditor({ format: "horizontal", clip: horizontalClip, partSources })
  expect(screen.getByTestId("clip-stage")).toHaveClass("aspect-video")
  expect(screen.getByRole("group", { name: "Shots" })).toBeInTheDocument()
  expect(
    screen.queryByRole("button", { name: /add part/i })
  ).not.toBeInTheDocument()
})
it("moves to the next shot with }", () => {
  renderEditor({ format: "horizontal", clip: horizontalClip, partSources })
  fireEvent.keyDown(document.body, { key: "}" })
  expect(screen.getByRole("region", { name: "Shot" })).toHaveTextContent(
    "gameplay-4x3.mp4"
  )
})
it("stops a trim at the end of the shot's file", () => {
  /* drag the end handle of part 1 past b's duration; the saved part's endMs equals 4_000 */
})
```

Use whatever test id or role the stage already has. If it has none, add `data-testid="clip-stage"`.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm vitest run components/projects/clip-editor.test.tsx components/projects/clip-timeline.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the editor changes and add the copy in en-US and pt-BR**

Update `docs/UX_PATTERNS.md`: horizontal clips use a 16:9 stage, the dock's first lane is Shots, and the `{` / `}` keys.

- [ ] **Step 4: Run the tests and the gates, and check they pass**

Run: `pnpm vitest run components && pnpm check:guidelines && pnpm lint && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components app docs/UX_PATTERNS.md
git commit -m "feat(editor): edit horizontal clips shot by shot"
```

---

### Task 7: End to end, ADR and docs

**Files:**

- Create: `tests/e2e/horizontal.spec.ts`
- Modify: `tests/e2e/global-setup.ts` or `reset-db.ts` (seed through `seedHorizontalClip` the way the other e2e seeds work), `docs/DECISIONS.md`, `docs/BUSINESS_LOGIC.md`, `docs/PROGRESS.md`

**Interfaces:**

- Consumes: everything above

- [ ] **Step 1: Write the e2e test**

```ts
test("trim, approve and render a horizontal clip", async ({ page }) => {
  const { projectId, clipId } = await seedHorizontal()
  await page.goto(`/projects/${projectId}/clips/${clipId}`)
  await expect(
    page.getByRole("group", { name: "Shots" }).getByRole("button")
  ).toHaveCount(3)
  await page.keyboard.press("}")
  await expect(page.getByRole("region", { name: "Shot" })).toContainText(
    "gameplay-4x3.mp4"
  )
  await page.keyboard.press("a")
  await page.getByRole("button", { name: "Render" }).click()
  await expect(page.locator("main").getByTestId("clip-status")).toHaveText(
    "Rendered",
    { timeout: 120_000 }
  )
  await expectNoAxeViolations(page)
})
```

Use the button names the golden path already uses for Approve and Render.

- [ ] **Step 2: Run it and check it passes**

Run: `pnpm test:e2e tests/e2e/horizontal.spec.ts`
Expected: PASS.

- [ ] **Step 3: Write ADR-0098 and update the docs**

- **ADR-0098, "Horizontal clips are joined from many files":**
  - Context: the AI video spec.
  - Decision: a part's `assetId`, `clips.format`, horizontal ⇔ multi-source, a timeline starting at 0, transcript words already in clip time, per-format limits, and the segment → concat → clip graph render.
  - Alternatives: one ffmpeg input per part, as in ADR-0081 (300 inputs in one process); a pre-assembled source file; a separate composition entity.
  - Consequences: a part can repeat a file; there's no webcam layout or focus effect for horizontal clips; renders take longer, one pass per part.
- **`docs/BUSINESS_LOGIC.md`:** the Clip entity row gains `format` and the part shape, and the Asset kinds gain `footage`.
- **`docs/PROGRESS.md`:** a new phase "Phase 54: Horizontal clips from many files (ADR-0098)" with these seven tasks checked off.

- [ ] **Step 4: Run the full gate and check it passes**

Run: `pnpm check:guidelines && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e docs
git commit -m "docs: horizontal clips joined from many files"
```
