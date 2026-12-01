import os from "node:os"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { AiVoiceover } from "../ai/repository"
import type { Scene } from "../ai/schema"
import type { AiProject } from "../ai/service"
import type { CardDesigner } from "./card-designer"
import type { CardLayout } from "./cards"
import type { StagedAsset } from "./media"
import type { Match } from "./plan"
import type { ShotJudge } from "./judge"
import type { FootageOrigin } from "./schema"
import type { FetchedWindow, FootageSource } from "./sources"
import { sourceFootage, type SourcingDetail } from "./sourcing"
import type { StillSource } from "./still-sources"

const media = vi.hoisted(() => ({
  kenBurns: vi.fn(),
  sheet: vi.fn(),
  card: vi.fn(),
  designed: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("./media", () => ({
  stageKenBurns: media.kenBurns,
  photoSheet: media.sheet,
  stageTitleCard: media.card,
  stageCard: media.designed,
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

function photos(
  candidates: StillSource["candidates"] = async (scene) => [
    {
      key: `pixabay-photo:${scene.id}`,
      previewUrl: `https://cdn.pixabay.com/${scene.id}_150.jpg`,
      origin: { ...origin(5), licence: "pixabay" },
    },
  ]
): StillSource {
  return {
    id: "photos",
    candidates: vi.fn(candidates),
    download: vi.fn(async () => {}),
    downloadPreview: vi.fn(async () => {}),
  }
}

const judge = {
  id: "fake",
  judge: async () => [],
  choosePhotos: async ({ scenes }) =>
    scenes.map((scene) => ({
      sceneId: scene.sceneId,
      tile: scene.tiles[0]!,
      score: 0.8,
    })),
} satisfies ShotJudge

function run(
  sources: FootageSource[],
  overrides: Partial<Parameters<typeof sourceFootage>[0]> = {}
) {
  return sourceFootage({
    project: {
      id: "p1",
      brief: { topic: "GTA 6", language: "en" },
    } as AiProject,
    scenes: [scene("s1"), scene("s2")],
    voiceover,
    sources,
    stills: [photos()],
    judge: null,
    cards: null,
    scratch: os.tmpdir(),
    signal: new AbortController().signal,
    report: vi.fn(),
    ...overrides,
  })
}

beforeEach(() => {
  let n = 0
  media.kenBurns.mockReset()
  media.kenBurns.mockImplementation(async ({ origin }) =>
    staged(`photo-${++n}`, origin)
  )
  media.sheet.mockReset()
  media.sheet.mockResolvedValue(Buffer.from("sheet"))
  media.card.mockReset()
  media.card.mockImplementation(async () => ({
    ...staged(`card-${++n}`, { ...origin(5), licence: "title_card" }),
    kind: "still",
  }))
  media.designed.mockReset()
  media.designed.mockImplementation(async ({ layout }) => ({
    ...staged(`designed-${++n}`, {
      ...origin(5),
      licence: "designed_card",
      card: layout,
    }),
    kind: "still",
  }))
  media.remove.mockReset()
})

const fact: CardLayout = { kind: "number", value: "42", label: "fans" }

function designer(
  design: CardDesigner["design"] = async ({ scenes }) =>
    new Map(scenes.map((scene) => [scene.sceneId, fact]))
): CardDesigner {
  return { id: "fake", design: vi.fn(design) }
}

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
    expect(sourced.byTier).toEqual({
      1: 1,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
      card: 0,
      titleCard: 6,
    })
    expect(sourced.assets.map((asset) => asset.id).sort()).toEqual([
      "card-1",
      "own:a@10000",
      "pexels:1@0",
    ])
  })

  it("fetches each match once with all its windows", async () => {
    const stock = source("stock", [
      match("pexels:1", "s2", { tier: 4, startMs: 0, endMs: 60_000 }),
    ])
    const sourced = await sourceFootage({
      project: { id: "p1", brief: { topic: "GTA 6" } } as AiProject,
      cards: null,
      scenes: [scene("s2")],
      voiceover: {
        durationMs: 120_000,
        scenes: [{ sceneId: "s2", startMs: 0, endMs: 12_000 }],
      } as AiVoiceover,
      sources: [stock],
      stills: [],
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
    expect(alone.shots[0]!.chosen.assetId).toBe("card-1")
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

  it("lays a two-slot scene's picks along its Ken Burns clip", async () => {
    const sourced = await sourceFootage({
      project: { id: "p1", brief: { topic: "GTA 6" } } as AiProject,
      cards: null,
      scenes: [scene("s1")],
      voiceover: {
        durationMs: 18_000,
        scenes: [{ sceneId: "s1", startMs: 10_000, endMs: 17_500 }],
      } as AiVoiceover,
      sources: [],
      stills: [photos()],
      judge,
      scratch: os.tmpdir(),
      signal: new AbortController().signal,
      report: vi.fn(),
    })
    expect(sourced.shots.map((s) => [s.startMs, s.endMs])).toEqual([
      [10_000, 14_000],
      [14_000, 18_000],
    ])
    expect(
      sourced.shots.map((s) => [s.chosen.startMs, s.chosen.endMs])
    ).toEqual([
      [0, 4_000],
      [4_000, 8_000],
    ])
    expect(new Set(sourced.shots.map((s) => s.chosen.assetId))).toEqual(
      new Set(["photo-1"])
    )
    expect(media.kenBurns).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: 8_000 })
    )
    expect(sourced.byTier).toMatchObject({ 5: 2, titleCard: 0 })
    expect(sourced.stillVisionCalls).toBe(1)
    expect(sourced.visionCalls).toBe(0)
  })

  it("clamps a scene's picks to its Ken Burns clip", async () => {
    media.kenBurns.mockImplementationOnce(async ({ origin }) => ({
      ...staged("photo-short", origin),
      durationMs: 5_990,
    }))
    const sourced = await run([], { scenes: [scene("s1")], judge })
    expect(sourced.shots[0]!.chosen).toEqual({
      assetId: "photo-short",
      startMs: 0,
      endMs: 5_990,
    })
  })

  it("gives a title card instead of a clip too short for the scene", async () => {
    media.kenBurns.mockImplementationOnce(async ({ origin }) => ({
      ...staged("photo-cut", origin),
      durationMs: 1_000,
    }))
    const sourced = await run([], { scenes: [scene("s1")], judge })
    expect(sourced.shots[0]!.chosen).toEqual({
      assetId: "card-1",
      startMs: 0,
      endMs: 6_000,
    })
    expect(sourced.assets.map((asset) => asset.id)).not.toContain("photo-cut")
    expect(
      media.remove.mock.calls.flatMap(([assets]) =>
        (assets as StagedAsset[]).map((asset) => asset.id)
      )
    ).toContain("photo-cut")
  })

  it("gives a title card when no still source fills the scene", async () => {
    const empty = await run([], {
      judge,
      stills: [
        photos(async (s) =>
          s.id === "s1"
            ? []
            : [
                {
                  key: "pixabay-photo:2",
                  previewUrl: "https://cdn.pixabay.com/2_150.jpg",
                  origin: { ...origin(5), licence: "pixabay" },
                },
              ]
        ),
      ],
    })
    expect(empty.byTier).toMatchObject({ 5: 6, titleCard: 1 })
    expect(media.card).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        text: "narration s1",
        language: "en",
      })
    )

    const none = await run([], { stills: [], judge })
    expect(none.byTier.titleCard).toBe(7)
    expect(new Set(none.shots.map((shot) => shot.chosen.assetId)).size).toBe(2)
  })

  it("designs a card for a scene no image fits, and falls to a title card when the designer fails", async () => {
    const cards = designer()
    const sourced = await run([], { stills: [], cards })
    expect(cards.design).toHaveBeenCalledTimes(1)
    expect(vi.mocked(cards.design).mock.calls[0]![0]).toEqual({
      topic: "GTA 6",
      language: "en",
      scenes: [
        {
          sceneId: "s1",
          narration: "narration s1",
          visual: "visual s1",
          onScreenText: null,
        },
        {
          sceneId: "s2",
          narration: "narration s2",
          visual: "visual s2",
          onScreenText: null,
        },
      ],
    })
    expect(media.designed).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", layout: fact, language: "en" })
    )
    expect(sourced.byTier).toMatchObject({ card: 7, titleCard: 0 })
    expect(sourced.assets[0]!.origin).toMatchObject({
      licence: "designed_card",
      card: fact,
    })
    expect(media.card).not.toHaveBeenCalled()

    const failing = await run([], {
      stills: [],
      cards: designer(async () => {
        throw new AppError(
          "EXTERNAL",
          "Claude returned invalid card JSON twice"
        )
      }),
    })
    expect(failing.byTier).toMatchObject({ card: 0, titleCard: 7 })
  })

  it("gives a title card for a scene left out, one that can't render, one in a script the card fonts lack and one too wide at any size", async () => {
    media.designed.mockRejectedValueOnce(
      new AppError("EXTERNAL", "ffmpeg exited with code 1")
    )
    const cards = designer(
      async () =>
        new Map<string, CardLayout>([
          ["s1", fact],
          ["s2", { kind: "quote", text: "ゲーム", source: null }],
          ["s3", { kind: "number", value: "‰".repeat(10), label: "per mille" }],
        ])
    )
    const sourced = await run([], { stills: [], cards })
    expect(sourced.byTier).toMatchObject({ card: 0, titleCard: 7 })
    expect(media.designed).toHaveBeenCalledTimes(1)

    const partial = await run([], {
      stills: [],
      cards: designer(async () => new Map([["s2", fact]])),
    })
    expect(partial.byTier).toMatchObject({ card: 6, titleCard: 1 })
  })

  it("doesn't ask for cards in a language the card fonts can't write", async () => {
    const cards = designer()
    const sourced = await run([], {
      stills: [],
      cards,
      project: {
        id: "p1",
        brief: { topic: "GTA 6", language: "ru" },
      } as AiProject,
    })
    expect(cards.design).not.toHaveBeenCalled()
    expect(sourced.byTier.titleCard).toBe(7)
  })

  const japanese = {
    id: "p1",
    brief: { topic: "GTA 6", language: "ja" },
  } as AiProject
  const release: CardLayout = {
    kind: "number",
    value: "2026年",
    label: "発売日",
  }

  it("sends a Japanese brief to the card designer", async () => {
    const cards = designer(
      async ({ scenes }) =>
        new Map(scenes.map((scene) => [scene.sceneId, release]))
    )
    const sourced = await run([], { stills: [], cards, project: japanese })
    expect(vi.mocked(cards.design).mock.calls[0]![0].language).toBe("ja")
    expect(media.designed).toHaveBeenCalledWith(
      expect.objectContaining({ layout: release, language: "ja" })
    )
    expect(sourced.byTier).toMatchObject({ card: 7, titleCard: 0 })
  })

  it("designs at most 40 cards, 20 scenes a call", async () => {
    const many = Array.from({ length: 45 }, (_, i) => scene(`m${i}`))
    const cards = designer()
    const sourced = await run([], {
      stills: [],
      cards,
      scenes: many,
      voiceover: {
        durationMs: 45_000,
        scenes: many.map((s, i) => ({
          sceneId: s.id,
          startMs: i * 1_000,
          endMs: i * 1_000 + 900,
        })),
      } as AiVoiceover,
    })
    expect(
      vi.mocked(cards.design).mock.calls.map(([input]) => input.scenes.length)
    ).toEqual([20, 20])
    expect(sourced.byTier).toMatchObject({ card: 40, titleCard: 5 })
  })

  it("lets a cancel from the designer through", async () => {
    await expect(
      run([], {
        stills: [],
        cards: designer(async () => {
          throw new AppError("CANCELLED", "Card design was cancelled")
        }),
      })
    ).rejects.toMatchObject({ code: "CANCELLED" })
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

  it("sources only the scenes in scope and drops the excluded sources", async () => {
    const stock = source("stock", [
      match("pexels:1", "s2", { tier: 4, startMs: 0, endMs: 20_000 }),
      match("pexels:2", "s2", { tier: 4, startMs: 0, endMs: 20_000 }),
    ])
    const sourced = await run([stock], {
      scope: { sceneIds: new Set(["s2"]), exclude: new Set(["pexels:1"]) },
    })
    expect(
      vi.mocked(stock.matches).mock.calls[0]![0].scenes.map((s) => s.id)
    ).toEqual(["s2"])
    expect(sourced.shots).toHaveLength(1)
    expect(sourced.shots[0]).toMatchObject({
      sceneId: "s2",
      slot: 0,
      chosen: { assetId: "pexels:2@0" },
    })
    expect(
      sourced.shots.every((shot) =>
        [shot.chosen, ...shot.alternatives].every(
          (pick) => !pick.assetId.startsWith("pexels:1")
        )
      )
    ).toBe(true)
  })

  it("leaves a scoped slot it can't fill out instead of carding it", async () => {
    const sourced = await run([source("stock", [])], {
      stills: [],
      cards: designer(),
      scope: { sceneIds: new Set(["s1"]), exclude: new Set() },
    })
    expect(sourced.shots).toEqual([])
    expect(media.card).not.toHaveBeenCalled()
    expect(media.designed).not.toHaveBeenCalled()
  })

  it("says when YouTube was skipped", async () => {
    const youtube: FootageSource = {
      ...source("youtube", []),
      matches: vi.fn(async () => ({ matches: [], skipped: true })),
    }
    expect((await run([youtube])).youtubeSkipped).toBe(true)
    expect((await run([source("youtube", [])])).youtubeSkipped).toBe(false)
  })

  it("removes everything it staged when it's cancelled", async () => {
    const own = source("own", [match("own:a", "s1")])
    await expect(
      run([own], {
        judge,
        stills: [
          photos(async () => {
            throw new AppError("CANCELLED", "Job was cancelled")
          }),
        ],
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
      { report, judge }
    )
    expect(media.kenBurns).toHaveBeenCalledWith(
      expect.objectContaining({ seed: 1 })
    )
    const phases = report.mock.calls.map(([detail]) => detail.phase)
    expect([...new Set(phases)]).toEqual(["own", "stock", "photos"])
    const progress = report.mock.calls.map(([, value]) => value)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
    expect(progress[0]).toBe(5)
    expect(progress.at(-1)).toBeLessThanOrEqual(95)

    const cards = vi.fn<(detail: SourcingDetail, progress: number) => void>()
    await run([], { report: cards })
    expect(cards.mock.calls).toEqual([
      [{ kind: "source", phase: "cards", done: 0, total: 2 }, 92],
      [{ kind: "source", phase: "cards", done: 1, total: 2 }, 93.5],
      [{ kind: "source", phase: "cards", done: 2, total: 2 }, 95],
    ])
  })
})
