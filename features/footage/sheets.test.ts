import { describe, expect, it } from "vitest"

import { framesToRange, rangeSheetArgs } from "./sheets"

describe("rangeSheetArgs", () => {
  it("samples evenly inside the range and tiles 8 across", () => {
    const { args, frames } = rangeSheetArgs({
      input: "in.mp4",
      startMs: 10_000,
      endMs: 22_000,
      frames: 12,
      output: "s.jpg",
    })
    expect(frames).toEqual([
      10_500, 11_500, 12_500, 13_500, 14_500, 15_500, 16_500, 17_500, 18_500,
      19_500, 20_500, 21_500,
    ])
    expect(args.join(" ")).toContain(
      "fps=1,scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=8x2"
    )
  })

  it("seeks the input to the range and writes one small JPEG", () => {
    const { args } = rangeSheetArgs({
      input: "in.mp4",
      startMs: 10_000,
      endMs: 22_000,
      frames: 48,
      output: "s.jpg",
    })
    expect(args).toEqual([
      "-ss",
      "10.000",
      "-t",
      "12.000",
      "-i",
      "in.mp4",
      "-vf",
      "fps=4,scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=8x6",
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "s.jpg",
    ])
  })

  it("refuses an empty range or no frames", () => {
    const base = { input: "i", output: "o", startMs: 0, endMs: 1_000 }
    expect(() => rangeSheetArgs({ ...base, frames: 0 })).toThrow()
    expect(() => rangeSheetArgs({ ...base, endMs: 0, frames: 4 })).toThrow()
  })
})

describe("framesToRange", () => {
  it("turns frame indices into a source range ending at the next frame", () => {
    expect(framesToRange([0, 1_000, 2_000, 3_000], 1, 2)).toEqual({
      startMs: 1_000,
      endMs: 3_000,
    })
    expect(framesToRange([0, 1_000], 1, 1)).toEqual({
      startMs: 1_000,
      endMs: 2_000,
    })
    expect(framesToRange([0, 1_000], 2, 1)).toBeNull()
  })

  it("keeps a pick inside the sheet's range", () => {
    const { frames } = rangeSheetArgs({
      input: "i",
      output: "o",
      startMs: 10_000,
      endMs: 22_000,
      frames: 12,
    })
    const sheet = { startMs: 10_000, endMs: 22_000 }
    expect(framesToRange(frames, 0, 2, sheet)).toEqual({
      startMs: 10_000,
      endMs: 13_500,
    })
    expect(framesToRange(frames, 9, 11, sheet)).toEqual({
      startMs: 19_500,
      endMs: 22_000,
    })
    expect(framesToRange(frames, 0, 11, sheet)).toEqual(sheet)
  })

  it("refuses frames outside the sheet", () => {
    expect(framesToRange([0, 1_000], -1, 0)).toBeNull()
    expect(framesToRange([0, 1_000], 0, 2)).toBeNull()
    expect(framesToRange([500], 0, 0)).toBeNull()
    expect(framesToRange([0, 1_000, 2_000], 0.5, 1)).toBeNull()
    expect(framesToRange([0, 1_000, 2_000], 0, 1.5)).toBeNull()
  })
})
