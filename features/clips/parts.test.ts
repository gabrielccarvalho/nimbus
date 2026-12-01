import { describe, expect, it } from "vitest"

import {
  type ClipPart,
  clipParts,
  mergeParts,
  movePart,
  overlapsParts,
  partIndexAt,
  partSourceAt,
  partStarts,
  partsProblem,
  partsRange,
  remapItems,
  resizeParts,
  sourceRanges,
  splitPartAt,
  storedParts,
  timelineItems,
  timelinePoints,
  toSourceMs,
  toTimelineMs,
  trimPart,
} from "./parts"

const vertical = (durationMs: number) => ({
  format: "vertical" as const,
  durationOf: () => durationMs,
})

const parts = [
  { startMs: 60_000, endMs: 70_000 },
  { startMs: 10_000, endMs: 15_000 },
  { startMs: 300_000, endMs: 308_000 },
]

describe("a clip's timeline", () => {
  it("is the recording's for a clip with one part", () => {
    const clip = { startMs: 4000, endMs: 9000, parts: null }
    expect(clipParts(clip)).toEqual([{ startMs: 4000, endMs: 9000 }])
    expect(toSourceMs(clipParts(clip), 6500)).toBe(6500)
    expect(storedParts(clipParts(clip))).toEqual(clip)
  })

  it("starts at the first part and runs through the parts back to back", () => {
    expect(partsRange(parts)).toEqual({ startMs: 60_000, endMs: 83_000 })
    expect(storedParts(parts)).toEqual({
      startMs: 60_000,
      endMs: 83_000,
      parts,
    })
    expect(partIndexAt(parts, 69_999)).toBe(0)
    expect(partIndexAt(parts, 70_000)).toBe(1)
    expect(toSourceMs(parts, 61_000)).toBe(61_000)
    expect(toSourceMs(parts, 72_000)).toBe(12_000)
    expect(toSourceMs(parts, 75_000)).toBe(300_000)
    expect(toTimelineMs(parts, 12_000)).toBe(72_000)
    expect(toTimelineMs(parts, 20_000)).toBeNull()
  })

  it("keeps following the recording past either end", () => {
    expect(toSourceMs(parts, 58_000)).toBe(58_000)
    expect(toSourceMs(parts, 85_000)).toBe(310_000)
  })

  it("cuts a stretch of the timeline into the recording ranges under it", () => {
    expect(sourceRanges(parts, { startMs: 68_000, endMs: 76_000 })).toEqual([
      { startMs: 68_000, endMs: 70_000 },
      { startMs: 10_000, endMs: 15_000 },
      { startMs: 300_000, endMs: 301_000 },
    ])
    expect(sourceRanges(parts, { startMs: 59_000, endMs: 60_500 })).toEqual([
      { startMs: 59_000, endMs: 60_500 },
    ])
  })

  it("keeps each range on its part's file", () => {
    const shots = [
      { assetId: "a", startMs: 1_000, endMs: 6_000 },
      { assetId: "b", startMs: 0, endMs: 2_000 },
    ]
    expect(sourceRanges(shots, { startMs: 4_000, endMs: 6_000 })).toEqual([
      { assetId: "a", startMs: 5_000, endMs: 6_000 },
      { assetId: "b", startMs: 0, endMs: 1_000 },
    ])
  })
})

describe("moving things onto the timeline", () => {
  const words = [
    { text: "early", startMs: 11_000, endMs: 11_400 },
    { text: "gap", startMs: 20_000, endMs: 20_400 },
    { text: "first", startMs: 69_800, endMs: 70_600 },
    { text: "late", startMs: 301_000, endMs: 301_500 },
  ]

  it("places words by the part they are in and drops the rest", () => {
    expect(timelineItems(words, parts)).toEqual([
      { text: "first", startMs: 69_800, endMs: 70_000 },
      { text: "early", startMs: 71_000, endMs: 71_400 },
      { text: "late", startMs: 76_000, endMs: 76_500 },
    ])
  })

  it("leaves a one-part clip's words alone", () => {
    expect(timelineItems(words, [parts[0]!])).toEqual(words)
  })

  it("places beats and drops the ones between parts", () => {
    expect(
      timelinePoints(
        [
          { ms: 12_000, kind: "weird" },
          { ms: 40_000, kind: "weird" },
        ],
        parts
      )
    ).toEqual([{ ms: 72_000, kind: "weird" }])
  })
})

describe("editing parts", () => {
  it("moves the first part's start and the last part's end with the clip's ends", () => {
    expect(resizeParts(parts, { startMs: 58_000, endMs: 85_000 })).toEqual([
      { startMs: 58_000, endMs: 70_000 },
      parts[1],
      { startMs: 300_000, endMs: 310_000 },
    ])
  })

  it("keeps a second of each end part", () => {
    const resized = resizeParts(parts, { startMs: 69_900, endMs: 75_200 })
    expect(resized[0]).toEqual({ startMs: 69_000, endMs: 70_000 })
    expect(resized[2]).toEqual({ startMs: 300_000, endMs: 301_000 })
  })

  it("splits the part under the playhead, at least a second from its ends", () => {
    expect(splitPartAt(parts, 72_000)).toEqual([
      parts[0],
      { startMs: 10_000, endMs: 12_000 },
      { startMs: 12_000, endMs: 15_000 },
      parts[2],
    ])
    expect(splitPartAt(parts, 70_500)).toBeUndefined()
  })

  it("reorders parts", () => {
    expect(movePart(parts, 2, 0)).toEqual([parts[2], parts[0], parts[1]])
    expect(movePart(parts, 0, 5)).toEqual(parts)
  })

  it("joins neighbours that continue each other", () => {
    expect(
      mergeParts([
        { startMs: 0, endMs: 5000 },
        { startMs: 5000, endMs: 9000 },
        { startMs: 20_000, endMs: 22_000 },
      ])
    ).toEqual([
      { startMs: 0, endMs: 9000 },
      { startMs: 20_000, endMs: 22_000 },
    ])
  })

  it("keeps effects on the same moment when a part before them changes", () => {
    const shorter = [{ startMs: 62_000, endMs: 70_000 }, parts[1]!, parts[2]!]
    expect(
      remapItems(
        [
          { kind: "zoom", startMs: 71_000, endMs: 72_000 },
          { kind: "zoom", startMs: 60_500, endMs: 61_000 },
        ],
        parts,
        shorter
      )
    ).toEqual([{ kind: "zoom", startMs: 71_000, endMs: 72_000 }])
    expect(
      remapItems([{ kind: "zoom", startMs: 76_000, endMs: 77_000 }], parts, [
        parts[0]!,
        parts[2]!,
      ])
    ).toEqual([{ kind: "zoom", startMs: 71_000, endMs: 72_000 }])
  })
})

describe("checking parts", () => {
  it("accepts parts in any order that don't overlap", () => {
    expect(partsProblem(parts, vertical(400_000))).toBeNull()
  })

  it("names what is wrong", () => {
    expect(partsProblem(parts, vertical(200_000))).toBe(
      "The clip must stay inside the recording"
    )
    expect(
      partsProblem(
        [
          { startMs: 0, endMs: 5000 },
          { startMs: 4000, endMs: 9000 },
        ],
        vertical(60_000)
      )
    ).toBe("Two parts of the clip overlap")
    expect(partsProblem([{ startMs: 0, endMs: 400 }], vertical(60_000))).toBe(
      "Each part must be at least 1 second long"
    )
    expect(partsProblem([], vertical(60_000))).toBe(
      "The clip needs at least one part"
    )
  })

  it("compares clips by their parts, not by where they start and end", () => {
    const joined = { startMs: 60_000, endMs: 83_000, parts }
    expect(overlapsParts(joined, { startMs: 12_000, endMs: 14_000 })).toBe(true)
    expect(overlapsParts(joined, { startMs: 71_000, endMs: 74_000 })).toBe(
      false
    )
  })
})

describe("parts from several files", () => {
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
      partsProblem([shots[0]!], {
        format: "vertical",
        durationOf: () => 10_000,
      })
    ).toBe("This clip can only use the recording")
  })

  it("rejects a horizontal clip whose parts have no file", () => {
    expect(partsProblem([{ startMs: 0, endMs: 2_000 }], horizontal)).toBe(
      "Every shot of this clip needs its file"
    )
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
    const twelve = Array.from({ length: 13 }, (_, i) => ({
      startMs: i * 2_000,
      endMs: i * 2_000 + 1_000,
    }))
    expect(partsProblem(twelve, vertical(60_000))).toBe(
      "A clip can have at most 12 parts"
    )
  })

  it("keeps assetId through trim, split and storage", () => {
    expect(trimPart(shots, 1, 0, -1_000, 4_000)[1]).toEqual({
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

  it("merges only neighbours of the same file", () => {
    expect(
      mergeParts([
        { assetId: "a", startMs: 0, endMs: 2_000 },
        { assetId: "b", startMs: 2_000, endMs: 4_000 },
        { assetId: "b", startMs: 4_000, endMs: 6_000 },
      ])
    ).toEqual([
      { assetId: "a", startMs: 0, endMs: 2_000 },
      { assetId: "b", startMs: 2_000, endMs: 6_000 },
    ])
  })

  it("doesn't merge two contiguous parts of one file that belong to different shots", () => {
    const parts = [
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 2_000 },
      { shotId: "s2", assetId: "a", startMs: 2_000, endMs: 4_000 },
      { shotId: "s2", assetId: "a", startMs: 4_000, endMs: 6_000 },
    ]
    expect(mergeParts(parts)).toEqual([
      parts[0],
      { shotId: "s2", assetId: "a", startMs: 2_000, endMs: 6_000 },
    ])
  })

  it("keeps the shot on both halves of a split", () => {
    expect(
      splitPartAt(
        [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 4_000 }],
        2_000
      )
    ).toEqual([
      { shotId: "s1", assetId: "a", startMs: 0, endMs: 2_000 },
      { shotId: "s1", assetId: "a", startMs: 2_000, endMs: 4_000 },
    ])
  })
})
