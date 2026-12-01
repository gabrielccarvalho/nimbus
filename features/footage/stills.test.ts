import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { Scene } from "../ai/schema"
import { createBudget } from "./budget"
import { FOOTAGE } from "./config"
import type { PhotoChoice, ShotJudge } from "./judge"
import type { StagedAsset } from "./media"
import { PHOTO_SHEET } from "./sheets"
import type { StillCandidate, StillSource } from "./still-sources"
import { fillStills } from "./stills"

const media = vi.hoisted(() => ({
  kenBurns: vi.fn(),
  sheet: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("./media", () => ({
  stageKenBurns: media.kenBurns,
  photoSheet: media.sheet,
  removeStaged: media.remove,
}))

const scene = (id: string): Scene => ({
  id,
  narration: `narration ${id}`,
  visual: `visual ${id}`,
  searchTerms: [id],
})

const candidate = (
  key: string,
  licence: "pixabay" | "commons" = "pixabay"
): StillCandidate => ({
  key,
  previewUrl: `https://cdn.pixabay.com/${key}_150.jpg`,
  origin: {
    tier: 5,
    licence,
    sourceUrl: `https://pixabay.com/photos/${key}/`,
    title: null,
    channel: "someone",
    channelUrl: null,
    sourceStartMs: null,
    sourceKey: key,
  },
})

function source(
  id: StillSource["id"],
  candidates: (scene: Scene) => Promise<StillCandidate[]> = async (s) => [
    candidate(`${id}-${s.id}-1`, id === "photos" ? "pixabay" : "commons"),
    candidate(`${id}-${s.id}-2`, id === "photos" ? "pixabay" : "commons"),
  ]
): StillSource {
  return {
    id,
    candidates: vi.fn(candidates),
    download: vi.fn(async () => {}),
    downloadPreview: vi.fn(async () => {}),
  }
}

// Picks every listed tile, best first, so a test can see the fallbacks.
function judge(
  choose: (
    scenes: Parameters<ShotJudge["choosePhotos"]>[0]["scenes"]
  ) => Promise<PhotoChoice[]> = async (scenes) =>
    scenes.flatMap((s) =>
      s.tiles.map((tile, n) => ({
        sceneId: s.sceneId,
        tile,
        score: 0.9 - n * 0.1,
      }))
    )
): ShotJudge {
  return {
    id: "fake",
    judge: vi.fn(),
    choosePhotos: vi.fn(({ scenes }) => choose(scenes)),
  }
}

const sceneSlots = (ids: string[], from = 0) =>
  ids.map((id, i) => ({
    scene: scene(id),
    index: from + i,
    slots: [
      { startMs: 10_000, endMs: 14_000 },
      { startMs: 14_000, endMs: 17_500 },
    ],
  }))

function run(overrides: Partial<Parameters<typeof fillStills>[0]> = {}) {
  return fillStills({
    scenes: sceneSlots(["a"]),
    sources: [source("photos")],
    judge: judge(),
    vision: createBudget(FOOTAGE.stillVisionCalls),
    projectId: "p1",
    scratch: os.tmpdir(),
    signal: new AbortController().signal,
    onProgress: vi.fn(),
    ...overrides,
  })
}

const external = () =>
  new AppError("EXTERNAL", "This file couldn't be downloaded")

beforeEach(() => {
  let n = 0
  media.kenBurns.mockReset()
  media.kenBurns.mockImplementation(
    async ({ origin }) =>
      ({ id: `clip-${++n}`, kind: "footage", origin }) as StagedAsset
  )
  media.sheet.mockReset()
  media.sheet.mockResolvedValue(Buffer.from("sheet"))
  media.remove.mockReset()
})

describe("fillStills", () => {
  it("fills a scene from the first source with a good photo", async () => {
    const photos = source("photos")
    const filled = await run({
      scenes: sceneSlots(["a"], 4),
      sources: [photos, source("commons")],
    })
    expect(filled.get("a")!.origin).toMatchObject({
      tier: 5,
      licence: "pixabay",
      sourceUrl: "https://pixabay.com/photos/photos-a-1/",
    })
    const [staged] = media.kenBurns.mock.calls[0]!
    expect(staged).toMatchObject({
      projectId: "p1",
      durationMs: 7_500,
      seed: 4,
    })
    expect(staged.image).toBe(vi.mocked(photos.download).mock.calls[0]![1])
    expect(staged.image).not.toContain("photos-a-1")
  })

  it("falls to the next candidate when one image fails", async () => {
    const photos = source("photos")
    vi.mocked(photos.download).mockRejectedValueOnce(external())
    const filled = await run({ sources: [photos] })
    expect(filled.get("a")!.origin.sourceUrl).toBe(
      "https://pixabay.com/photos/photos-a-2/"
    )
    expect(photos.download).toHaveBeenCalledTimes(2)
  })

  it("drops a candidate when ffmpeg fails on it, not the tier", async () => {
    media.kenBurns.mockRejectedValueOnce(
      new AppError("EXTERNAL", "ffmpeg exited with code 1")
    )
    const filled = await run({ scenes: sceneSlots(["a", "b"]) })
    expect(filled.get("a")!.origin.sourceKey).toBe("photos-a-2")
    expect(filled.get("b")!.origin.sourceKey).toBe("photos-b-1")
  })

  it("stops after three tries a scene and source", async () => {
    const photos = source("photos", async (s) =>
      [1, 2, 3, 4, 5].map((n) => candidate(`${s.id}-${n}`))
    )
    vi.mocked(photos.download).mockRejectedValue(external())
    const commons = source("commons")
    const filled = await run({ sources: [photos, commons] })
    expect(photos.download).toHaveBeenCalledTimes(FOOTAGE.stillTries)
    expect(filled.get("a")!.origin.licence).toBe("commons")
  })

  it("skips the rest of a source after a search failure", async () => {
    const photos = source("photos", async () => {
      throw new AppError("UNAUTHORIZED", "Pixabay refused the server's key")
    })
    const commons = source("commons")
    const filled = await run({
      scenes: sceneSlots(["a", "b"]),
      sources: [photos, commons],
    })
    expect(photos.candidates).toHaveBeenCalledTimes(1)
    expect([...filled.values()].map((asset) => asset.origin.licence)).toEqual([
      "commons",
      "commons",
    ])
  })

  it("judges eight scenes a sheet within the still budget", async () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, i) => `s${i}`)
    const twenty = judge()
    await run({ scenes: sceneSlots(ids(20)), judge: twenty })
    expect(twenty.choosePhotos).toHaveBeenCalledTimes(3)
    expect(
      vi
        .mocked(twenty.choosePhotos)
        .mock.calls.map(([input]) => input.scenes.length)
    ).toEqual([PHOTO_SHEET.scenes, PHOTO_SHEET.scenes, 4])

    const nobody = judge(async () => [])
    const vision = createBudget(FOOTAGE.stillVisionCalls)
    await run({ scenes: sceneSlots(ids(100)), judge: nobody, vision })
    expect(nobody.choosePhotos).toHaveBeenCalledTimes(FOOTAGE.stillVisionCalls)
    expect(vision.used).toBe(FOOTAGE.stillVisionCalls)
  })

  it("lists only tiles holding a photo and skips a sheet with none", async () => {
    const photos = source("photos")
    vi.mocked(photos.downloadPreview).mockRejectedValueOnce(external())
    const chooser = judge()
    await run({ sources: [photos], judge: chooser })
    expect(vi.mocked(chooser.choosePhotos).mock.calls[0]![0].scenes).toEqual([
      {
        sceneId: "a",
        visual: "visual a",
        narration: "narration a",
        tiles: [1],
      },
    ])
    expect(media.sheet.mock.calls[0]![0].tiles).toEqual([
      null,
      expect.any(String),
      null,
      null,
      null,
      null,
    ])

    vi.mocked(photos.downloadPreview).mockRejectedValue(external())
    const unused = judge()
    expect((await run({ sources: [photos], judge: unused })).size).toBe(0)
    expect(unused.choosePhotos).not.toHaveBeenCalled()
  })

  it("keeps only choices that fit well enough, best first", async () => {
    const filled = await run({
      judge: judge(async () => [
        { sceneId: "a", tile: 0, score: 0.5 },
        { sceneId: "a", tile: 1, score: 0.7 },
      ]),
    })
    expect(filled.get("a")!.origin.sourceKey).toBe("photos-a-2")

    const none = await run({
      judge: judge(async () => [{ sceneId: "a", tile: 0, score: 0.59 }]),
    })
    expect(none.size).toBe(0)
  })

  it("moves on when the judge fails", async () => {
    const failing = judge(async () => {
      throw new AppError("EXTERNAL", "Claude didn't answer")
    })
    expect((await run({ judge: failing })).size).toBe(0)
  })

  it("never fills without a judge", async () => {
    const photos = source("photos")
    expect((await run({ sources: [photos], judge: null })).size).toBe(0)
    expect(photos.candidates).not.toHaveBeenCalled()
  })

  it("uses a photo for one scene only", async () => {
    const shared = source("photos", async () => [candidate("same")])
    const filled = await run({
      scenes: sceneSlots(["a", "b"]),
      sources: [shared],
    })
    expect([...filled.keys()]).toEqual(["a"])
    expect(media.kenBurns).toHaveBeenCalledTimes(1)
  })

  it("reports progress per source", async () => {
    const onProgress = vi.fn()
    await run({
      scenes: sceneSlots(["a", "b"]),
      sources: [
        source("photos", async (s) => (s.id === "a" ? [candidate("x")] : [])),
        source("commons"),
      ],
      onProgress,
    })
    expect(onProgress.mock.calls).toEqual([
      ["photos", 0, 2],
      ["photos", 1, 2],
      ["photos", 2, 2],
      ["commons", 0, 1],
      ["commons", 1, 1],
    ])
  })

  it("rethrows a cancel and removes what it staged", async () => {
    const photos = source("photos")
    vi.mocked(photos.download)
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(
        new AppError("CANCELLED", "The download was cancelled")
      )
    await expect(
      run({ scenes: sceneSlots(["a", "b"]), sources: [photos] })
    ).rejects.toMatchObject({ code: "CANCELLED" })
    expect(media.remove).toHaveBeenCalledWith([
      expect.objectContaining({ id: "clip-1" }),
    ])
  })
})

describe("fillStills scratch", () => {
  let scratch: string
  beforeEach(async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "nimbus-stills-"))
  })
  afterEach(() => rm(scratch, { recursive: true, force: true }))

  const writing = (failures: (Error | null)[]) =>
    vi.fn(async (_candidate: StillCandidate, file: string) => {
      await writeFile(file, "image")
      const failure = failures.shift()
      if (failure) throw failure
    })

  it.each([
    ["a preview", "preview"],
    ["the sheet", "sheet"],
    ["a download", "download"],
  ] as const)("leaves nothing behind when %s fails", async (_, failing) => {
    const photos = source("photos")
    photos.downloadPreview = writing(failing === "preview" ? [external()] : [])
    photos.download = writing(failing === "download" ? [external()] : [])
    if (failing === "sheet") media.sheet.mockRejectedValueOnce(external())
    const filled = await run({ sources: [photos], scratch })
    expect(filled.size).toBe(failing === "sheet" ? 0 : 1)
    expect(photos.downloadPreview).toHaveBeenCalled()
    expect(await readdir(scratch)).toEqual([])
  })

  it("leaves nothing behind on a cancel and removes what it staged", async () => {
    const photos = source("photos")
    photos.downloadPreview = writing([])
    photos.download = writing([
      null,
      new AppError("CANCELLED", "The download was cancelled"),
    ])
    media.kenBurns.mockResolvedValueOnce({ id: "clip-a" } as StagedAsset)
    await expect(
      run({ scenes: sceneSlots(["a", "b"]), sources: [photos], scratch })
    ).rejects.toMatchObject({ code: "CANCELLED" })
    expect(media.remove).toHaveBeenCalledWith([{ id: "clip-a" }])
    expect(await readdir(scratch)).toEqual([])
  })
})
