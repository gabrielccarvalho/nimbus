import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { AiProject } from "../ai/service"
import type { Scene } from "../ai/schema"
import { createBudget } from "./budget"
import { FOOTAGE } from "./config"
import { FakeStockLibrary } from "./fake-stock"
import type { StagedAsset } from "./media"
import type { MatchInput } from "./sources"
import type { StockLibrary } from "./stock"
import { stockSource } from "./stock-source"

const staged = vi.hoisted(() => ({ footage: vi.fn(), still: vi.fn() }))
vi.mock("./media", () => ({
  stageFootage: staged.footage,
  stageStill: staged.still,
}))

const signal = new AbortController().signal
const stagedAsset = (id: string, kind: "footage" | "still"): StagedAsset =>
  ({ id, kind }) as StagedAsset

function scene(id: string, searchTerms: string[]): Scene {
  return { id, narration: "n", visual: "v", searchTerms }
}

function input(scenes: Scene[]): MatchInput {
  return {
    project: { id: "p1" } as AiProject,
    scenes,
    scratch: os.tmpdir(),
    signal,
    judge: null,
    vision: createBudget(0),
    onProgress: vi.fn(),
  }
}

let file: string
beforeEach(async () => {
  file = path.join(await mkdtemp(path.join(os.tmpdir(), "stock-")), "v.mp4")
  await writeFile(file, "video")
  staged.footage.mockReset()
  staged.still.mockReset()
  staged.footage.mockImplementation(async () => stagedAsset("a1", "footage"))
  staged.still.mockImplementation(async () => stagedAsset("s1", "still"))
})

describe("stockSource.matches", () => {
  it("searches each distinct first term once, within the budget", async () => {
    const library = new FakeStockLibrary(file)
    const videos = vi.spyOn(library, "videos")
    const { matches } = await stockSource(library).matches(
      input([scene("a", ["gta"]), scene("b", ["GTA "]), scene("c", ["heist"])])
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
      endMs: 20_000,
      sourceKey: "fake:fake-1",
      origin: {
        tier: 4,
        licence: "pixabay",
        channel: "Fake author",
        sourceStartMs: 0,
        title: null,
      },
    })
  })

  it("stops at the search budget", async () => {
    const library = new FakeStockLibrary(file)
    const videos = vi.spyOn(library, "videos")
    const scenes = Array.from({ length: FOOTAGE.stockSearches + 5 }, (_, i) =>
      scene(`s${i}`, [`term ${i}`])
    )
    await stockSource(library).matches(input(scenes))
    expect(videos).toHaveBeenCalledTimes(FOOTAGE.stockSearches)
  })

  it("tries the second term once when the first has no videos", async () => {
    const library = new FakeStockLibrary(file)
    const videos = vi.spyOn(library, "videos")
    const { matches } = await stockSource(library).matches(
      input([scene("a", ["nostock one", "gta", "third"])])
    )
    expect(videos.mock.calls.map(([query]) => query)).toEqual([
      "nostock one",
      "gta",
    ])
    expect(matches[0]?.kind).toBe("footage")
  })

  it("falls back to photos as still matches when a term has no videos", async () => {
    const library = new FakeStockLibrary(file)
    const { matches } = await stockSource(library).matches(
      input([scene("a", ["nostock"])])
    )
    expect(matches).toHaveLength(2)
    expect(matches[0]).toMatchObject({
      tier: 4,
      kind: "still",
      score: 0.6,
      sourceKey: "fake-photo:fake-photo-1",
      origin: { licence: "pixabay" },
    })
  })

  it("stops searching on an EXTERNAL and keeps what it found", async () => {
    const library = new FakeStockLibrary(file)
    const real = library.videos.bind(library)
    const videos = vi
      .spyOn(library, "videos")
      .mockImplementation(async (query) => {
        if (query === "b") throw new AppError("EXTERNAL", "Pexels is busy")
        return real(query)
      })
    const { matches, skipped } = await stockSource(library).matches(
      input([scene("a", ["a"]), scene("b", ["b"]), scene("c", ["c"])])
    )
    expect(videos.mock.calls.map(([query]) => query)).toEqual(["a", "b"])
    expect(new Set(matches.map((m) => m.sceneId))).toEqual(new Set(["a"]))
    expect(skipped).toBe(false)
  })

  it("stops the tier on an UNAUTHORIZED without failing", async () => {
    const library = new FakeStockLibrary(file)
    const videos = vi
      .spyOn(library, "videos")
      .mockRejectedValue(new AppError("UNAUTHORIZED", "Pexels refused the key"))
    const { matches, skipped } = await stockSource(library).matches(
      input([scene("a", ["a"]), scene("b", ["b"])])
    )
    expect(videos).toHaveBeenCalledTimes(1)
    expect(matches).toEqual([])
    expect(skipped).toBe(true)
  })

  it("keys and credits matches by the library", async () => {
    const library: StockLibrary = {
      id: "pixabay",
      licence: "pixabay",
      videos: async () => [
        {
          id: "125",
          pageUrl: "https://pixabay.com/videos/id-125/",
          durationMs: 12_000,
          fileUrl: "https://cdn.pixabay.com/video/125_small.mp4",
          width: 1280,
          height: 720,
          author: "Coverr-Free-Footage",
          authorUrl: "https://pixabay.com/users/Coverr-Free-Footage-1281706/",
        },
      ],
      photos: async () => [],
      download: vi.fn(async () => {}),
    }
    const source = stockSource(library)
    const { matches } = await source.matches(input([scene("a", ["rain"])]))
    expect(matches[0]).toMatchObject({
      key: "pixabay:125",
      sourceKey: "pixabay:125",
      origin: {
        tier: 4,
        licence: "pixabay",
        sourceUrl: "https://pixabay.com/videos/id-125/",
        channel: "Coverr-Free-Footage",
      },
    })
    await source.fetch({
      match: matches[0]!,
      windows: [{ startMs: 0, endMs: 6_000 }],
      projectId: "p1",
      scratch: os.tmpdir(),
      signal,
    })
    expect(staged.footage.mock.calls[0]![0].origin).toMatchObject({
      licence: "pixabay",
    })
  })

  it("rethrows anything but an EXTERNAL or UNAUTHORIZED", async () => {
    const library = new FakeStockLibrary(file)
    vi.spyOn(library, "videos").mockRejectedValue(
      new AppError("CANCELLED", "cancelled")
    )
    await expect(
      stockSource(library).matches(input([scene("a", ["a"])]))
    ).rejects.toMatchObject({ code: "CANCELLED" })
  })
})

describe("stockSource.fetch", () => {
  async function matched(library: FakeStockLibrary, terms = ["gta"]) {
    const source = stockSource(library)
    const { matches } = await source.matches(input([scene("a", terms)]))
    return { source, matches }
  }
  const fetchInput = (
    match: Awaited<ReturnType<typeof matched>>["matches"][number],
    windows: { startMs: number; endMs: number }[]
  ) => ({
    match,
    windows,
    projectId: "p1",
    scratch: os.tmpdir(),
    signal,
  })

  it("fetches one asset per stock video, shared by every window", async () => {
    const library = new FakeStockLibrary(file)
    const download = vi.spyOn(library, "download")
    const { source, matches } = await matched(library)
    const fetched = await source.fetch(
      fetchInput(matches[0]!, [
        { startMs: 0, endMs: 6_000 },
        { startMs: 6_000, endMs: 12_000 },
      ])
    )
    expect(download).toHaveBeenCalledTimes(1)
    expect(staged.footage).toHaveBeenCalledTimes(1)
    expect(staged.footage).toHaveBeenCalledWith(
      expect.objectContaining({ startMs: 0, endMs: 20_000, projectId: "p1" })
    )
    expect(fetched).toHaveLength(2)
    expect(fetched!.map((f) => f.offsetMs)).toEqual([0, 0])
    expect(fetched![0]!.asset).toBe(fetched![1]!.asset)
  })

  it("reuses the asset when another scene asks for the same video", async () => {
    const library = new FakeStockLibrary(file)
    const download = vi.spyOn(library, "download")
    const source = stockSource(library)
    const { matches } = await source.matches(
      input([scene("a", ["gta"]), scene("b", ["gta"])])
    )
    const [first, second] = [
      matches.find((m) => m.sceneId === "a")!,
      matches.find((m) => m.sceneId === "b")!,
    ]
    await source.fetch(fetchInput(first, [{ startMs: 0, endMs: 1_000 }]))
    await source.fetch(fetchInput(second, [{ startMs: 0, endMs: 1_000 }]))
    expect(download).toHaveBeenCalledTimes(1)
  })

  it("stages a photo as a still", async () => {
    const library = new FakeStockLibrary(file)
    const { source, matches } = await matched(library, ["nostock"])
    const [fetched] = (await source.fetch(
      fetchInput(matches[0]!, [{ startMs: 0, endMs: 4_000 }])
    ))!
    expect(staged.still).toHaveBeenCalledTimes(1)
    expect(staged.footage).not.toHaveBeenCalled()
    expect(fetched?.asset.kind).toBe("still")
  })

  it("returns null past the per-run budget, counting only successful downloads", async () => {
    const library = new FakeStockLibrary(file)
    const real = library.videos.bind(library)
    vi.spyOn(library, "videos").mockImplementation(async (query) =>
      (await real(query))
        .slice(0, 2)
        .map((v) => ({ ...v, id: `${query}-${v.id}` }))
    )
    const source = stockSource(library)
    const { matches } = await source.matches(
      input(
        Array.from({ length: FOOTAGE.stockSearches }, (_, i) =>
          scene(`s${i}`, [`t${i}`])
        )
      )
    )
    const windows = [{ startMs: 0, endMs: 1_000 }]
    const outcomes: boolean[] = []
    for (const match of matches) {
      outcomes.push((await source.fetch(fetchInput(match, windows))) !== null)
    }
    expect(outcomes.filter(Boolean)).toHaveLength(FOOTAGE.stockDownloads)
    expect(outcomes.at(-1)).toBe(false)
  })

  it("returns null when the download fails, without spending the budget", async () => {
    const library = new FakeStockLibrary(file)
    const download = vi
      .spyOn(library, "download")
      .mockRejectedValueOnce(
        new AppError("EXTERNAL", "This file couldn't be downloaded")
      )
      .mockRejectedValueOnce(
        new AppError("TOO_LARGE", "This file is too large to use")
      )
    const { source, matches } = await matched(library)
    const windows = [{ startMs: 0, endMs: 1_000 }]
    expect(await source.fetch(fetchInput(matches[0]!, windows))).toBeNull()
    expect(await source.fetch(fetchInput(matches[1]!, windows))).toBeNull()
    expect(staged.footage).not.toHaveBeenCalled()
    expect(await source.fetch(fetchInput(matches[2]!, windows))).not.toBeNull()
    expect(download).toHaveBeenCalledTimes(3)
  })

  it("rethrows a cancelled download", async () => {
    const library = new FakeStockLibrary(file)
    vi.spyOn(library, "download").mockRejectedValue(
      new AppError("CANCELLED", "cancelled")
    )
    const { source, matches } = await matched(library)
    await expect(
      source.fetch(fetchInput(matches[0]!, [{ startMs: 0, endMs: 1_000 }]))
    ).rejects.toMatchObject({ code: "CANCELLED" })
  })

  it("returns null for a match this source never searched", async () => {
    const library = new FakeStockLibrary(file)
    const { matches } = await matched(library)
    const other = stockSource(library)
    expect(
      await other.fetch(fetchInput(matches[0]!, [{ startMs: 0, endMs: 1_000 }]))
    ).toBeNull()
  })
})
