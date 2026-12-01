import { describe, expect, it } from "vitest"

import { FOOTAGE } from "./config"
import {
  assignShots,
  clampPick,
  newSourceShareProblem,
  shotSlots,
  type Match,
  type ShotSlot,
} from "./plan"

function slot(
  sceneId: string,
  startMs: number,
  endMs: number,
  n = 0
): ShotSlot {
  return { sceneId, slot: n, startMs, endMs }
}

function m(overrides: Partial<Match> & { key?: string } = {}): Match {
  const key = overrides.key ?? "m"
  return {
    key,
    sourceKey: key,
    tier: 1,
    sceneId: "a",
    startMs: 0,
    endMs: 60_000,
    score: 0.9,
    origin: {
      tier: 1,
      licence: "own",
      sourceUrl: null,
      title: null,
      channel: null,
      channelUrl: null,
      sourceStartMs: null,
    },
    ...overrides,
  }
}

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

  it("keeps a short scene as one slot and exactly 6 s as one slot", () => {
    expect(shotSlots([{ sceneId: "a", startMs: 0, endMs: 800 }], 800)).toEqual([
      { sceneId: "a", slot: 0, startMs: 0, endMs: 800 },
    ])
    expect(
      shotSlots([{ sceneId: "a", startMs: 0, endMs: 6_000 }], 6_000)
    ).toEqual([{ sceneId: "a", slot: 0, startMs: 0, endMs: 6_000 }])
  })

  it("splits 6.001 s in two", () => {
    expect(
      shotSlots([{ sceneId: "a", startMs: 0, endMs: 6_001 }], 6_001)
    ).toEqual([
      { sceneId: "a", slot: 0, startMs: 0, endMs: 3_000 },
      { sceneId: "a", slot: 1, startMs: 3_000, endMs: 6_001 },
    ])
  })

  it("gives zero-length scenes no slot", () => {
    expect(
      shotSlots(
        [
          { sceneId: "a", startMs: 0, endMs: 0 },
          { sceneId: "b", startMs: 0, endMs: 5_000 },
        ],
        5_000
      ).map((s) => s.sceneId)
    ).toEqual(["b"])
    expect(shotSlots([], 1_000)).toEqual([])
  })

  it("tiles every scene exactly with integer slots of at most 6 s", () => {
    for (const span of [1, 5_999, 6_000, 6_001, 12_000, 12_001, 600_007]) {
      const slots = shotSlots(
        [
          { sceneId: "a", startMs: 100, endMs: 100 + span },
          { sceneId: "b", startMs: 100 + span + 7, endMs: 100 + span + 9 },
        ],
        100 + span + 9
      )
      const a = slots.filter((s) => s.sceneId === "a")
      expect(a[0]!.startMs).toBe(100)
      expect(a.at(-1)!.endMs).toBe(100 + span + 7)
      a.forEach((s, i) => {
        expect(Number.isInteger(s.startMs) && Number.isInteger(s.endMs)).toBe(
          true
        )
        expect(s.slot).toBe(i)
        expect(s.endMs - s.startMs).toBeGreaterThan(0)
        expect(s.endMs - s.startMs).toBeLessThanOrEqual(FOOTAGE.shotMaxMs)
        if (i > 0) expect(s.startMs).toBe(a[i - 1]!.endMs)
      })
      expect(a.reduce((t, s) => t + s.endMs - s.startMs, 0)).toBe(span + 7)
    }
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
    expect(shot!.alternatives).toEqual([])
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
    expect(used).toHaveLength(3)
    expect(used.map((s) => s.chosen!.startMs)).toEqual([0, 5_000, 10_000])
  })

  it("gives a scene's slots consecutive windows of one match", () => {
    const shots = assignShots({
      slots: [slot("a", 0, 4_000, 0), slot("a", 4_000, 8_000, 1)],
      matches: [m({ key: "v", startMs: 1_000, endMs: 20_000 })],
      totalMs: 100_000,
    })
    expect(shots.map((s) => s.chosen)).toEqual([
      { matchKey: "v", startMs: 1_000, endMs: 5_000 },
      { matchKey: "v", startMs: 5_000, endMs: 9_000 },
    ])
  })

  it("skips used ranges that sit inside the match", () => {
    const shots = assignShots({
      slots: [slot("a", 0, 4_000), slot("b", 4_000, 8_000)],
      matches: [
        m({ key: "x", sourceKey: "v", startMs: 0, endMs: 10_000 }),
        m({
          key: "y",
          sourceKey: "v",
          sceneId: "b",
          startMs: 2_000,
          endMs: 10_000,
        }),
      ],
      totalMs: 100_000,
    })
    expect(shots[1]!.chosen).toEqual({
      matchKey: "y",
      startMs: 4_000,
      endMs: 8_000,
    })
  })

  it("offers at most 2 alternatives, from other sources, best first", () => {
    const [shot] = assignShots({
      slots: [slot("a", 0, 5_000)],
      matches: [
        m({ key: "c", score: 0.9 }),
        m({ key: "c2", sourceKey: "c", score: 0.85 }),
        m({ key: "d", score: 0.8 }),
        m({ key: "e", score: 0.7 }),
        m({ key: "f", score: 0.65 }),
      ],
      totalMs: 60_000,
    })
    expect(shot!.chosen!.matchKey).toBe("c")
    expect(shot!.alternatives.map((p) => p.matchKey)).toEqual(["d", "e"])
  })

  it("does not let alternatives reserve seconds", () => {
    const shots = assignShots({
      slots: [slot("a", 0, 5_000), slot("b", 5_000, 10_000)],
      matches: [
        m({ key: "c" }),
        m({ key: "d", score: 0.8 }),
        m({ key: "d2", sourceKey: "d", sceneId: "b", score: 0.8 }),
      ],
      totalMs: 1_000_000,
    })
    expect(shots[1]!.chosen!.matchKey).toBe("d2")
    expect(shots[1]!.chosen!.startMs).toBe(0)
  })

  it("skips excluded match keys", () => {
    const [shot] = assignShots({
      slots: [slot("a", 0, 5_000)],
      matches: [m({ key: "bad", score: 0.99 }), m({ key: "ok", score: 0.7 })],
      totalMs: 60_000,
      excluded: new Set(["bad"]),
    })
    expect(shot!.chosen!.matchKey).toBe("ok")
    expect(shot!.alternatives).toEqual([])
  })

  it("breaks ties by key, so the same input picks the same shots", () => {
    const input = {
      slots: [slot("a", 0, 5_000)],
      totalMs: 60_000,
    }
    const forward = assignShots({
      ...input,
      matches: [m({ key: "b" }), m({ key: "a" })],
    })
    const backward = assignShots({
      ...input,
      matches: [m({ key: "a" }), m({ key: "b" })],
    })
    expect(forward).toEqual(backward)
    expect(forward[0]!.chosen!.matchKey).toBe("a")
  })
})

describe("clampPick", () => {
  it("clamps a pick that runs past the probed file", () => {
    expect(
      clampPick({ assetId: "a", startMs: 14_000, endMs: 20_000 }, 19_500)
    ).toEqual({ assetId: "a", startMs: 13_500, endMs: 19_500 })
    expect(
      clampPick({ assetId: "a", startMs: 0, endMs: 6_000 }, 4_000)
    ).toEqual({
      assetId: "a",
      startMs: 0,
      endMs: 4_000,
    })
    expect(clampPick({ assetId: "a", startMs: 0, endMs: 6_000 }, null)).toEqual(
      {
        assetId: "a",
        startMs: 0,
        endMs: 6_000,
      }
    )
    expect(
      clampPick({ assetId: "a", startMs: 1_000, endMs: 7_000 }, 7_000)
    ).toEqual({ assetId: "a", startMs: 1_000, endMs: 7_000 })
  })

  it("drops a pick when the probed file is empty or under half the pick", () => {
    const pick = { assetId: "a", startMs: 0, endMs: 6_000 }
    expect(clampPick(pick, 0)).toBeNull()
    expect(clampPick(pick, -1)).toBeNull()
    expect(clampPick(pick, 2_999)).toBeNull()
    expect(clampPick(pick, 3_000)).toEqual({ ...pick, endMs: 3_000 })
  })
})

describe("newSourceShareProblem", () => {
  const sources: Record<string, string | null> = {
    a: "yt:a",
    a2: "yt:a",
    b: "yt:b",
    c: "yt:c",
    still: null,
  }
  const sourceOf = (assetId: string) => sources[assetId] ?? null
  const part = (shotId: string, assetId: string, ms: number) => ({
    assetId,
    shotId,
    startMs: 0,
    endMs: ms,
  })
  const before = [part("s1", "a", 16_000), part("s2", "b", 84_000)]

  it("refuses a source a swap adds over its share", () => {
    expect(
      newSourceShareProblem(
        before,
        [
          part("s1", "a", 16_000),
          part("s2", "b", 68_000),
          part("s3", "c", 16_000),
        ],
        sourceOf,
        100_000
      )
    ).toBe("At most 15% of the video can come from one source")
  })

  it("counts every part of a swapped-in source", () => {
    const after = [
      part("s1", "a", 16_000),
      part("s2", "c", 10_000),
      part("s3", "b", 64_000),
      part("s4", "c", 10_000),
    ]
    expect(newSourceShareProblem(before, after, sourceOf, 100_000)).toMatch(
      /15%/
    )
  })

  it("refuses a swap into a source already over its share", () => {
    expect(
      newSourceShareProblem(
        before,
        [
          part("s1", "a", 16_000),
          part("s2", "a2", 4_000),
          part("s2", "b", 80_000),
        ],
        sourceOf,
        100_000
      )
    ).toMatch(/15%/)
  })

  it("refuses a swap that pushes a source in the clip over its share", () => {
    expect(
      newSourceShareProblem(
        [part("s1", "a", 10_000), part("s2", "b", 90_000)],
        [
          part("s1", "a", 10_000),
          part("s2", "a2", 10_000),
          part("s3", "b", 80_000),
        ],
        sourceOf,
        100_000
      )
    ).toMatch(/15%/)
  })

  it("never refuses a trim of a part already in the clip", () => {
    expect(
      newSourceShareProblem(
        before,
        [part("s1", "a", 16_500), part("s2", "b", 83_500)],
        sourceOf,
        100_000
      )
    ).toBeNull()
  })

  it("allows a swapped-in source within its share and ignores stills", () => {
    expect(
      newSourceShareProblem(
        before,
        [
          part("s1", "a", 16_000),
          part("s2", "c", 15_000),
          part("s3", "still", 69_000),
        ],
        sourceOf,
        100_000
      )
    ).toBeNull()
  })
})
