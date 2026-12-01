import { describe, expect, it } from "vitest"

import { CLIP_PART_MIN_MS, partsDuration } from "../clips/parts"
import {
  fitTimeline,
  remapPick,
  shotTargets,
  swapPart,
  swapShot,
  type ShotTarget,
} from "./timeline"

const files = {
  a: 10_000,
  b: 10_000,
  short: 3_000,
  two: 2_000,
  tiny: 800,
  empty: 0,
} as Record<string, number>
const durationOf = (id: string) => files[id]!
const fit = (targets: ShotTarget[], maxParts?: number) =>
  fitTimeline(targets, durationOf, maxParts)
const t = (
  shotId: string,
  assetId: string,
  startMs: number,
  endMs: number,
  targetMs: number
): ShotTarget => ({ shotId, pick: { assetId, startMs, endMs }, targetMs })

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296
  }
}

describe("fitTimeline", () => {
  it("has nothing to fit without shots", () => {
    expect(fit([])).toEqual([])
  })

  it("cuts a long pick to its shot's length", () => {
    expect(fit([t("s1", "a", 1_000, 9_000, 3_000)])).toEqual([
      { shotId: "s1", assetId: "a", startMs: 1_000, endMs: 4_000 },
    ])
  })

  it("extends a short pick within its file, end first", () => {
    expect(fit([t("s1", "a", 0, 4_000, 6_000)])).toEqual([
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 6_000 },
    ])
    expect(fit([t("s1", "b", 8_000, 10_000, 4_000)])).toEqual([
      { shotId: "s1", assetId: "b", startMs: 6_000, endMs: 10_000 },
    ])
  })

  it("carries what a file can't give to the next shot", () => {
    expect(
      fit([t("s1", "short", 0, 3_000, 5_000), t("s2", "a", 0, 5_000, 5_000)])
    ).toEqual([
      { shotId: "s1", assetId: "short", startMs: 0, endMs: 3_000 },
      { shotId: "s2", assetId: "a", startMs: 0, endMs: 7_000 },
    ])
  })

  it("back-fills a short last shot into the ones before it", () => {
    expect(
      fit([t("s1", "a", 0, 5_000, 5_000), t("s2", "two", 0, 2_000, 5_000)])
    ).toEqual([
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 8_000 },
      { shotId: "s2", assetId: "two", startMs: 0, endMs: 2_000 },
    ])
  })

  it("back-fills from a file's start once its end is used up", () => {
    expect(
      fit([t("s1", "a", 4_000, 10_000, 6_000), t("s2", "two", 0, 2_000, 4_000)])
    ).toEqual([
      { shotId: "s1", assetId: "a", startMs: 2_000, endMs: 10_000 },
      { shotId: "s2", assetId: "two", startMs: 0, endMs: 2_000 },
    ])
  })

  it("repeats a file when every file is used up", () => {
    expect(
      fit([t("s1", "two", 0, 2_000, 5_000)])?.map((p) => [p.startMs, p.endMs])
    ).toEqual([
      [0, 2_000],
      [0, 2_000],
      [0, 1_000],
    ])
    expect(
      fit([t("s1", "two", 0, 2_000, 2_500)])?.map((p) => [p.startMs, p.endMs])
    ).toEqual([
      [0, 2_000],
      [0, 1_000],
    ])
  })

  it("keeps the repeated file's shot on its repeat", () => {
    expect(
      fit([
        t("s1", "a", 0, 4_000, 4_000),
        t("s2", "two", 0, 2_000, 9_000),
      ])?.map((p) => p.shotId)
    ).toEqual(["s1", "s2", "s1"])
  })

  it("carries a sub-second file's whole shot to the next one", () => {
    expect(
      fit([
        t("s1", "a", 0, 4_000, 3_000),
        t("s2", "tiny", 0, 800, 2_000),
        t("s3", "b", 0, 3_000, 3_000),
      ])
    ).toEqual([
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 3_000 },
      { shotId: "s3", assetId: "b", startMs: 0, endMs: 5_000 },
    ])
  })

  it("back-fills a sub-second last file into the shots before it", () => {
    expect(
      fit([t("s1", "a", 0, 3_000, 3_000), t("s2", "tiny", 0, 800, 2_000)])
    ).toEqual([{ shotId: "s1", assetId: "a", startMs: 0, endMs: 5_000 }])
  })

  it("covers the narration when the last file is empty", () => {
    expect(
      fit([t("s1", "two", 0, 2_000, 2_000), t("s2", "empty", 0, 0, 3_000)])
    ).toEqual([
      { shotId: "s1", assetId: "two", startMs: 0, endMs: 2_000 },
      { shotId: "s1", assetId: "two", startMs: 0, endMs: 2_000 },
      { shotId: "s1", assetId: "two", startMs: 0, endMs: 1_000 },
    ])
  })

  it("repeats the longest file", () => {
    expect(
      fit([t("s1", "a", 0, 10_000, 10_000), t("s2", "two", 0, 2_000, 15_000)])
    ).toEqual([
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 10_000 },
      { shotId: "s2", assetId: "two", startMs: 0, endMs: 2_000 },
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 10_000 },
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 3_000 },
    ])
  })

  it("can't fit without a file of at least 1 s", () => {
    expect(fit([t("s1", "tiny", 0, 800, 2_000)])).toBeNull()
    expect(
      fit([t("s1", "empty", 0, 0, 2_000), t("s2", "tiny", 0, 800, 2_000)])
    ).toBeNull()
  })

  it("can't fit in more parts than a clip may have", () => {
    expect(fit([t("s1", "two", 0, 2_000, 5_000)], 2)).toBeNull()
    expect(fit([t("s1", "two", 0, 2_000, 5_000)], 3)).toHaveLength(3)
    expect(
      fit(
        Array.from({ length: 301 }, (_, i) => t(`s${i}`, "a", 0, 1_000, 1_000))
      )
    ).toBeNull()
  })

  it("keeps every part at least 1 s long and inside its file", () => {
    const next = random(42)
    const assets = Object.keys(files)
    for (let run = 0; run < 200; run++) {
      const targets = Array.from(
        { length: 1 + Math.floor(next() * 12) },
        (_, i) => {
          const assetId = assets[Math.floor(next() * assets.length)]!
          const startMs = Math.floor(next() * files[assetId]!)
          const endMs = Math.min(
            files[assetId]!,
            startMs + 1 + Math.floor(next() * 8_000)
          )
          const targetMs = CLIP_PART_MIN_MS + Math.floor(next() * 12_000)
          return t(`s${i}`, assetId, startMs, endMs, targetMs)
        }
      )
      const parts = fit(targets)
      const usable = targets.some(
        (x) => files[x.pick.assetId]! >= CLIP_PART_MIN_MS
      )
      expect(parts === null).toBe(!usable)
      if (!parts) continue
      const totalMs = targets.reduce((sum, x) => sum + x.targetMs, 0)
      const order = targets.map((x) => x.shotId)
      const firsts = [...new Set(parts.map((p) => order.indexOf(p.shotId!)))]

      expect(partsDuration(parts)).toBeGreaterThanOrEqual(totalMs)
      expect(partsDuration(parts)).toBeLessThanOrEqual(totalMs + 999)
      expect(firsts).toEqual([...firsts].sort((x, y) => x - y))
      for (const part of parts) {
        expect(part.endMs - part.startMs).toBeGreaterThanOrEqual(
          CLIP_PART_MIN_MS
        )
        expect(part.startMs).toBeGreaterThanOrEqual(0)
        expect(part.endMs).toBeLessThanOrEqual(files[part.assetId!]!)
      }
    }
  })
})

describe("shotTargets", () => {
  const shot = (id: string, startMs: number, endMs: number, assetId = "a") => ({
    id,
    startMs,
    endMs,
    chosen: { assetId, startMs: 0, endMs: endMs - startMs },
  })

  it("has no targets without shots", () => {
    expect(shotTargets([], 5_000)).toEqual([])
  })

  it("starts at 0 and ends at the narration's end, merging sub-second shots", () => {
    const shots = [
      {
        id: "s1",
        startMs: 400,
        endMs: 6_000,
        chosen: { assetId: "a", startMs: 0, endMs: 5_600 },
      },
      {
        id: "s2",
        startMs: 6_000,
        endMs: 6_500,
        chosen: { assetId: "b", startMs: 0, endMs: 500 },
      },
      {
        id: "s3",
        startMs: 6_500,
        endMs: 12_000,
        chosen: { assetId: "b", startMs: 0, endMs: 5_500 },
      },
    ]
    expect(
      shotTargets(shots, 12_500).map((x) => [x.shotId, x.targetMs])
    ).toEqual([
      ["s1", 6_500],
      ["s3", 6_000],
    ])
  })

  it("gives a single shot the whole narration", () => {
    expect(shotTargets([shot("s1", 2_000, 4_000)], 9_000)).toEqual([
      {
        shotId: "s1",
        pick: { assetId: "a", startMs: 0, endMs: 2_000 },
        targetMs: 9_000,
      },
    ])
  })

  it("merges a sub-second first shot into the next one", () => {
    expect(
      shotTargets([shot("s1", 0, 600), shot("s2", 600, 5_000, "b")], 5_000).map(
        (x) => [x.shotId, x.pick.assetId, x.targetMs]
      )
    ).toEqual([["s2", "b", 5_000]])
  })

  it("sorts the shots and drops the ones past the narration's end", () => {
    expect(
      shotTargets(
        [
          shot("s3", 9_000, 12_000),
          shot("s1", 0, 4_000),
          shot("s2", 4_000, 9_000),
        ],
        8_000
      ).map((x) => [x.shotId, x.targetMs])
    ).toEqual([
      ["s1", 4_000],
      ["s2", 4_000],
    ])
  })

  it("covers the narration when every shot is short", () => {
    const targets = shotTargets(
      [shot("s1", 0, 300), shot("s2", 300, 600), shot("s3", 600, 900)],
      900
    )
    expect(targets.map((x) => [x.shotId, x.targetMs])).toEqual([["s3", 900]])
  })
})

describe("swapPart", () => {
  it("swaps a part for an alternative and keeps its length", () => {
    const parts = [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 4_000 }]
    expect(
      swapPart(
        parts,
        0,
        { assetId: "b", startMs: 9_000, endMs: 10_000 },
        durationOf
      )
    ).toEqual([{ shotId: "s1", assetId: "b", startMs: 6_000, endMs: 10_000 }])
  })

  it("leaves the other parts alone", () => {
    const parts = [
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 4_000 },
      { shotId: "s2", assetId: "b", startMs: 2_000, endMs: 5_000 },
    ]
    expect(
      swapPart(
        parts,
        1,
        { assetId: "a", startMs: 5_000, endMs: 7_000 },
        durationOf
      )
    ).toEqual([
      parts[0],
      { shotId: "s2", assetId: "a", startMs: 5_000, endMs: 8_000 },
    ])
  })

  it("refits the clip when the new file is too short", () => {
    const parts = [
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 5_000 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 3_000 },
    ]
    expect(
      swapPart(
        parts,
        0,
        { assetId: "two", startMs: 0, endMs: 2_000 },
        durationOf
      )
    ).toEqual([
      { shotId: "s1", assetId: "two", startMs: 0, endMs: 2_000 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 6_000 },
    ])
  })

  it("refits to a short file by repeating the longest one", () => {
    const parts = [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 5_000 }]
    expect(
      swapPart(
        parts,
        0,
        { assetId: "two", startMs: 0, endMs: 2_000 },
        durationOf
      )?.map((p) => [p.assetId, p.startMs, p.endMs])
    ).toEqual([
      ["two", 0, 2_000],
      ["two", 0, 2_000],
      ["two", 0, 1_000],
    ])
  })

  it("refuses a file under 1 s", () => {
    const parts = [
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 5_000 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 3_000 },
    ]
    for (const assetId of ["tiny", "empty"]) {
      expect(
        swapPart(parts, 0, { assetId, startMs: 0, endMs: 800 }, durationOf)
      ).toBeNull()
    }
  })

  it("ignores an index outside the clip", () => {
    const parts = [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 4_000 }]
    expect(
      swapPart(parts, 3, { assetId: "b", startMs: 0, endMs: 1_000 }, durationOf)
    ).toEqual(parts)
  })
})

describe("swapShot", () => {
  it("gives a shot's later parts to its first and swaps the new pick in", () => {
    const parts = [
      { shotId: "s1", assetId: "short", startMs: 0, endMs: 3_000 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 2_000 },
      { shotId: "s1", assetId: "short", startMs: 0, endMs: 1_500 },
    ]
    const swapped = swapShot(
      parts,
      "s1",
      { assetId: "a", startMs: 1_000, endMs: 4_000 },
      durationOf
    )
    expect(swapped).toEqual([
      { shotId: "s1", assetId: "a", startMs: 1_000, endMs: 5_500 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 2_000 },
    ])
    expect(partsDuration(swapped!)).toBe(partsDuration(parts))
  })

  it("refits when the new file can't hold the shot, and gives up on a shot the clip lacks", () => {
    const parts = [
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 5_000 },
      { shotId: "s2", assetId: "b", startMs: 0, endMs: 3_000 },
    ]
    const swapped = swapShot(
      parts,
      "s1",
      { assetId: "two", startMs: 0, endMs: 2_000 },
      durationOf
    )
    expect(swapped![0]).toMatchObject({ shotId: "s1", assetId: "two" })
    expect(partsDuration(swapped!)).toBe(8_000)
    expect(
      swapShot(
        parts,
        "s9",
        { assetId: "a", startMs: 0, endMs: 1_000 },
        durationOf
      )
    ).toBeNull()
  })
})

describe("remapPick", () => {
  it("moves a pick of a remapped asset onto the new file, shifted", () => {
    const map = new Map([["card", { assetId: "held", shiftMs: 2_000 }]])
    expect(
      remapPick({ assetId: "card", startMs: 0, endMs: 3_000 }, map)
    ).toEqual({ assetId: "held", startMs: 2_000, endMs: 5_000 })
    const other = { assetId: "a", startMs: 1_000, endMs: 2_000 }
    expect(remapPick(other, map)).toBe(other)
  })
})
