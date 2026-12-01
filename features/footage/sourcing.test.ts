import os from "node:os"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { AiVoiceover } from "../ai/repository"
import type { Scene } from "../ai/schema"
import type { AiProject } from "../ai/service"
import type { ImageGenerator } from "./images"
import type { StagedAsset } from "./media"
import type { Match } from "./plan"
import type { FootageOrigin } from "./schema"
import type { FetchedWindow, FootageSource } from "./sources"
import { sourceFootage, type SourcingDetail } from "./sourcing"

const media = vi.hoisted(() => ({
  still: vi.fn(),
  card: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("./media", () => ({
  stageStill: media.still,
  stageTitleCard: media.card,
  removeStaged: media.remove,
}))

const origin = (tier: Match["tier"]): FootageOrigin => ({
  tier,
  licence: tier === 1 ? "own" : "pexels",
  sourceUrl: null,
  title: null,
  channel: null,
  channelUrl: null,
  sourceStartMs: null,
})

const staged = (id: string, from: FootageOrigin): StagedAsset =>
  ({
    id,
    kind: "footage",
    storageKey: `media/${id}`,
    durationMs: null,
    origin: from,
  }) as StagedAsset

const match = (
  key: string,
  sceneId: string,
  overrides: Partial<Match> = {}
): Match => ({
  key,
  sourceKey: key,
  tier: 1,
  kind: "footage",
  sceneId,
  startMs: 10_000,
  endMs: 60_000,
  score: 0.9,
  origin: origin(overrides.tier ?? 1),
  ...overrides,
})

type Fetch = (
  match: Match,
  windows: readonly { startMs: number; endMs: number }[]
) => Promise<FetchedWindow[] | null>

const cutAt: Fetch = async (match, windows) =>
  windows.map((window) => ({
    asset: staged(`${match.key}@${window.startMs}`, match.origin),
    offsetMs: window.startMs - 1_000,
  }))

function source(
  id: FootageSource["id"],
  found: Match[] | (() => Promise<Match[]>),
  fetch: Fetch = cutAt
): FootageSource {
  return {
    id,
    matches: vi.fn(async ({ onProgress }) => {
      const matches = typeof found === "function" ? await found() : found
      onProgress(1, 1)
      return { matches, skipped: false }
    }),
    fetch: vi.fn(({ match, windows }) => fetch(match, windows)),
  }
}

const scene = (id: string): Scene => ({
  id,
  narration: `narration ${id}`,
  visual: `visual ${id}`,
  searchTerms: ["gta 6"],
})

// s1 gets one 6 s slot, s2 six slots up to 40 s, so one source may fill 6 s.
const voiceover = {
  durationMs: 40_000,
  scenes: [
    { sceneId: "s1", startMs: 0, endMs: 5_800 },
    { sceneId: "s2", startMs: 6_000, endMs: 39_000 },
  ],
} as AiVoiceover

const generator = (
  generate: ImageGenerator["generate"] = async () => Buffer.from("jpg")
): ImageGenerator => ({ id: "fake", generate: vi.fn(generate) })

function run(
  sources: FootageSource[],
  overrides: Partial<Parameters<typeof sourceFootage>[0]> = {}
) {
  return sourceFootage({
    project: { id: "p1", brief: { topic: "GTA 6" } } as AiProject,
    scenes: [scene("s1"), scene("s2")],
    voiceover,
    sources,
    images: generator(),
    judge: null,
    scratch: os.tmpdir(),
    signal: new AbortController().signal,
    report: vi.fn(),
    ...overrides,
  })
}

beforeEach(() => {
  let n = 0
  media.still.mockReset()
  media.still.mockImplementation(async ({ origin }) => ({
    ...staged(`still-${++n}`, origin),
    kind: "still",
  }))
  media.card.mockReset()
  media.card.mockImplementation(async () => ({
    ...staged(`card-${++n}`, { ...origin(5), licence: "title_card" }),
    kind: "still",
  }))
  media.remove.mockReset()
})

describe("sourceFootage", () => {
  it("takes the first tier above the threshold and keeps the next as an alternative", async () => {
    const own = source("own", [match("own:a", "s1")])
    const stock = source("stock", [
      match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([own, stock])
    expect(sourced.shots[0]).toEqual({
      sceneId: "s1",
      slot: 0,
      startMs: 0,
      endMs: 6_000,
      chosen: { assetId: "own:a@10000", startMs: 1_000, endMs: 7_000 },
      alternatives: [{ assetId: "pexels:1@0", startMs: 1_000, endMs: 7_000 }],
      youtubePending: false,
    })
    expect(sourced.byTier).toEqual({ 1: 1, 2: 0, 3: 0, 4: 0, 5: 6, card: 0 })
    expect(sourced.assets.map((asset) => asset.id).sort()).toEqual([
      "own:a@10000",
      "pexels:1@0",
      "still-1",
    ])
  })

  it("fetches each match once with all its windows", async () => {
    const stock = source("stock", [
      match("pexels:1", "s2", { tier: 4, startMs: 0, endMs: 60_000 }),
    ])
    const sourced = await sourceFootage({
      project: { id: "p1", brief: { topic: "GTA 6" } } as AiProject,
      scenes: [scene("s2")],
      voiceover: {
        durationMs: 120_000,
        scenes: [{ sceneId: "s2", startMs: 0, endMs: 12_000 }],
      } as AiVoiceover,
      sources: [stock],
      images: null,
      judge: null,
      scratch: os.tmpdir(),
      signal: new AbortController().signal,
      report: vi.fn(),
    })
    expect(stock.fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(stock.fetch).mock.calls[0]![0].windows).toEqual([
      { startMs: 0, endMs: 6_000 },
      { startMs: 6_000, endMs: 12_000 },
      { startMs: 12_000, endMs: 18_000 },
    ])
    expect(sourced.byTier[4]).toBe(3)
  })

  it("drops a candidate that can't be fetched and takes the next", async () => {
    const own = source("own", [match("own:a", "s1")], async () => null)
    const stock = source("stock", [
      match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([own, stock])
    expect(own.fetch).toHaveBeenCalledTimes(1)
    expect(sourced.shots[0]!.chosen.assetId).toBe("pexels:1@0")
    expect(sourced.shots[0]!.alternatives).toEqual([])
  })

  it("clamps a stock pick to the staged file's length", async () => {
    const stock = source(
      "stock",
      [match("pexels:1", "s1", { tier: 4, startMs: 14_000, endMs: 60_000 })],
      async (match) => [
        {
          asset: { ...staged(match.key, match.origin), durationMs: 19_500 },
          offsetMs: 0,
        },
      ]
    )
    const sourced = await run([stock])
    expect(sourced.shots[0]!.chosen).toEqual({
      assetId: "pexels:1",
      startMs: 13_500,
      endMs: 19_500,
    })
  })

  it("drops a pick whose staged file is empty or too short for its slot", async () => {
    const short = (durationMs: number) =>
      source(
        "stock",
        [match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 })],
        async (match) => [
          {
            asset: { ...staged(match.key, match.origin), durationMs },
            offsetMs: 0,
          },
        ]
      )
    const alone = await run([short(2_000)])
    expect(alone.shots[0]!.chosen.assetId).toBe("still-1")
    expect(alone.assets.map((asset) => asset.id)).not.toContain("pexels:1")

    const own = source("own", [match("own:a", "s1")])
    const behind = await run([own, short(0)])
    expect(behind.shots[0]!.chosen.assetId).toBe("own:a@10000")
    expect(behind.shots[0]!.alternatives).toEqual([])
  })

  it("plans again around a chosen pick whose file is too short", async () => {
    const stock = source(
      "stock",
      [
        match("pixabay:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
        match("pixabay:2", "s1", {
          tier: 4,
          startMs: 0,
          endMs: 20_000,
          score: 0.7,
        }),
      ],
      async (match) => [
        {
          asset: {
            ...staged(match.key, match.origin),
            durationMs: match.key === "pixabay:1" ? 2_000 : 20_000,
          },
          offsetMs: 0,
        },
      ]
    )
    const sourced = await run([stock])
    expect(sourced.shots[0]!.chosen.assetId).toBe("pixabay:2")
    expect(sourced.assets.map((asset) => asset.id)).not.toContain("pixabay:1")
    expect(
      media.remove.mock.calls.flatMap(([assets]) =>
        (assets as StagedAsset[]).map((asset) => asset.id)
      )
    ).toContain("pixabay:1")
  })

  it("drops an alternative that can't be fetched without searching again", async () => {
    const own = source("own", [match("own:a", "s1")])
    const stock = source(
      "stock",
      [match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 })],
      async () => null
    )
    const sourced = await run([own, stock])
    expect(sourced.shots[0]!.chosen.assetId).toBe("own:a@10000")
    expect(sourced.shots[0]!.alternatives).toEqual([])
    expect(stock.matches).toHaveBeenCalledTimes(1)
  })

  it("drops a skipped YouTube search's matches and marks every shot pending", async () => {
    const youtube: FootageSource = {
      ...source("youtube", []),
      matches: vi.fn(async () => ({
        matches: [match("yt:v1", "s1", { tier: 2 })],
        skipped: true,
      })),
    }
    const stock = source("stock", [
      match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([youtube, stock])
    expect(youtube.fetch).not.toHaveBeenCalled()
    expect(sourced.shots[0]!.chosen.assetId).toBe("pexels:1@0")
    expect(sourced.shots.every((shot) => shot.youtubePending)).toBe(true)
  })

  it("marks a shot pending when its YouTube match can't be fetched", async () => {
    const youtube = source(
      "youtube",
      [match("yt:v1", "s1", { tier: 2 })],
      async () => null
    )
    const stock = source("stock", [
      match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([youtube, stock])
    expect(sourced.shots[0]).toMatchObject({
      chosen: { assetId: "pexels:1@0" },
      youtubePending: true,
    })
    expect(sourced.shots.slice(1).some((shot) => shot.youtubePending)).toBe(
      false
    )
  })

  it("gives each empty scene one generated still shared by its slots", async () => {
    const images = generator()
    const sourced = await run([], { images })
    const s2 = sourced.shots.filter((shot) => shot.sceneId === "s2")
    expect(s2).toHaveLength(6)
    for (const shot of s2) {
      expect(shot.chosen).toEqual({
        assetId: s2[0]!.chosen.assetId,
        startMs: 0,
        endMs: shot.endMs - shot.startMs,
      })
    }
    expect(images.generate).toHaveBeenCalledTimes(2)
    expect(vi.mocked(images.generate).mock.calls[1]![0]).toContain("visual s2")
    expect(media.still.mock.calls[0]![0].origin).toMatchObject({
      tier: 5,
      licence: "generated",
    })
    expect(sourced.byTier).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 7, card: 0 })
  })

  it("makes a title card with the narration when a still fails or there's no generator", async () => {
    const refused = await run([], {
      images: generator(async (prompt) => {
        if (prompt.includes("visual s1"))
          throw new AppError("VALIDATION", "The image was refused")
        return Buffer.from("jpg")
      }),
    })
    expect(refused.byTier).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 6, card: 1 })
    expect(media.card).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", text: "narration s1" })
    )

    const none = await run([], { images: null })
    expect(none.byTier.card).toBe(7)
    expect(new Set(none.shots.map((shot) => shot.chosen.assetId)).size).toBe(2)
  })

  it("skips a source that fails and keeps the others", async () => {
    const own = source("own", async () => {
      throw new AppError("EXTERNAL", "down")
    })
    const stock = source("stock", [
      match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([own, stock])
    expect(sourced.shots[0]!.chosen.assetId).toBe("pexels:1@0")
  })

  it("only sources the scenes the voiceover has", async () => {
    const own = source("own", [])
    await run([own], { scenes: [scene("s1"), scene("s2"), scene("s9")] })
    expect(
      vi.mocked(own.matches).mock.calls[0]![0].scenes.map((s) => s.id)
    ).toEqual(["s1", "s2"])
  })

  it("removes everything it staged when it's cancelled", async () => {
    const own = source("own", [match("own:a", "s1")])
    await expect(
      run([own], {
        images: generator(async () => {
          throw new AppError("CANCELLED", "Job was cancelled")
        }),
      })
    ).rejects.toMatchObject({ code: "CANCELLED" })
    expect(media.remove).toHaveBeenCalledWith([
      expect.objectContaining({ id: "own:a@10000" }),
    ])
  })

  it("lets a cancel from a source's search through", async () => {
    const own = source("own", async () => {
      throw new AppError("CANCELLED", "Job was cancelled")
    })
    await expect(run([own])).rejects.toMatchObject({ code: "CANCELLED" })
  })

  it("reports each phase in order with rising progress", async () => {
    const report = vi.fn<(detail: SourcingDetail, progress: number) => void>()
    await run(
      [
        source("own", [match("own:a", "s1")]),
        source("stock", [
          match("pexels:1", "s1", { tier: 4, startMs: 0, endMs: 20_000 }),
        ]),
      ],
      { report }
    )
    const phases = report.mock.calls.map(([detail]) => detail.phase)
    expect([...new Set(phases)]).toEqual(["own", "stock", "stills"])
    const progress = report.mock.calls.map(([, value]) => value)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
    expect(progress[0]).toBe(5)
    expect(progress.at(-1)).toBeLessThanOrEqual(95)
  })
})
