import { describe, expect, it } from "vitest"

import type { Storyboard } from "../downloads/downloader"
import {
  framesToRange,
  photoSheetArgs,
  rangeSheetArgs,
  storyboardFrames,
  storyboardSheetArgs,
} from "./sheets"

const board = ({
  columns = 5,
  rows = 5,
  sheets = [50_000, 50_000],
  fps = 0.5,
}: {
  columns?: number
  rows?: number
  sheets?: number[]
  fps?: number
} = {}): Storyboard => ({
  width: 160,
  height: 90,
  columns,
  rows,
  fps,
  sheets: sheets.map((durationMs, i) => ({
    url: `https://i.ytimg.com/sb/v/${i}.jpg`,
    durationMs,
  })),
})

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

describe("storyboardFrames", () => {
  it("samples storyboard frames evenly across the sheets with their times", () => {
    expect(
      storyboardFrames(
        board({ columns: 5, rows: 5, sheets: [50_000, 50_000] }),
        4
      )
    ).toEqual([
      { sheet: 0, index: 6, atMs: 12_000 },
      { sheet: 0, index: 18, atMs: 36_000 },
      { sheet: 1, index: 6, atMs: 62_000 },
      { sheet: 1, index: 18, atMs: 86_000 },
    ])
  })

  it("counts only the frames a shorter last sheet holds", () => {
    expect(
      storyboardFrames(board({ sheets: [50_000, 50_000, 20_000] }), 3)
    ).toEqual([
      { sheet: 0, index: 10, atMs: 20_000 },
      { sheet: 1, index: 5, atMs: 60_000 },
      { sheet: 2, index: 0, atMs: 100_000 },
    ])
  })

  it("times a single, partial sheet by the storyboard's frame rate", () => {
    expect(
      storyboardFrames(
        board({ columns: 10, rows: 10, sheets: [120_000], fps: 0.5 }),
        3
      )
    ).toEqual([
      { sheet: 0, index: 10, atMs: 20_000 },
      { sheet: 0, index: 30, atMs: 60_000 },
      { sheet: 0, index: 50, atMs: 100_000 },
    ])
  })

  it("takes every frame when there are fewer than asked", () => {
    const frames = storyboardFrames(
      board({ columns: 2, rows: 2, sheets: [8_000] }),
      48
    )
    expect(frames.map((frame) => frame.atMs)).toEqual([0, 2_000, 4_000, 6_000])
  })
})

describe("storyboardSheetArgs", () => {
  it("untiles the sheets, keeps the picked frames and tiles them 8 across", () => {
    expect(
      storyboardSheetArgs({
        sheets: ["s0.jpg", "s1.jpg"],
        storyboard: board(),
        picks: [
          { sheet: 0, index: 6 },
          { sheet: 1, index: 18 },
        ],
        output: "o.jpg",
      }).join(" ")
    ).toContain(
      "untile=5x5,select='eq(n\\,6)+eq(n\\,43)',scale=160:90,tile=8x1"
    )
  })

  it("reads each sheet as one frame and fits it to a full sheet", () => {
    expect(
      storyboardSheetArgs({
        sheets: ["s0.jpg"],
        storyboard: board({ sheets: [50_000] }),
        picks: Array.from({ length: 9 }, (_, index) => ({ sheet: 0, index })),
        output: "o.jpg",
      })
    ).toEqual([
      "-framerate",
      "1",
      "-i",
      "s0.jpg",
      "-filter_complex",
      "[0:v]scale=800:450:force_original_aspect_ratio=decrease,pad=800:450[s0];[s0]concat=n=1:v=1:a=0,untile=5x5,select='eq(n\\,0)+eq(n\\,1)+eq(n\\,2)+eq(n\\,3)+eq(n\\,4)+eq(n\\,5)+eq(n\\,6)+eq(n\\,7)+eq(n\\,8)',scale=160:90,tile=8x2",
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "o.jpg",
    ])
  })

  it("refuses no picks", () => {
    expect(() =>
      storyboardSheetArgs({
        sheets: ["s0.jpg"],
        storyboard: board(),
        picks: [],
        output: "o.jpg",
      })
    ).toThrow()
  })
})

describe("photoSheetArgs", () => {
  const tile =
    "scale=212:120:force_original_aspect_ratio=decrease,pad=212:120:(ow-iw)/2:(oh-ih)/2,setsar=1"

  it("tiles photos six to a row and fills a gap with black", () => {
    expect(
      photoSheetArgs({
        tiles: ["a.jpg", null, "b.jpg", ...Array<null>(4).fill(null), "c.jpg"],
        output: "o.jpg",
      })
    ).toEqual([
      "-i",
      "a.jpg",
      "-i",
      "b.jpg",
      "-i",
      "c.jpg",
      "-filter_complex",
      [
        `[0:v]${tile}[t0]`,
        "color=c=black:s=212x120:r=1:d=1[t1]",
        `[1:v]${tile}[t2]`,
        "color=c=black:s=212x120:r=1:d=1[t3]",
        "color=c=black:s=212x120:r=1:d=1[t4]",
        "color=c=black:s=212x120:r=1:d=1[t5]",
        "color=c=black:s=212x120:r=1:d=1[t6]",
        `[2:v]${tile}[t7]`,
        "[t0][t1][t2][t3][t4][t5][t6][t7]concat=n=8:v=1:a=0,tile=6x2",
      ].join(";"),
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "o.jpg",
    ])
  })

  it("refuses an empty sheet or more scenes than one sheet holds", () => {
    expect(() => photoSheetArgs({ tiles: [], output: "o.jpg" })).toThrow()
    expect(() =>
      photoSheetArgs({ tiles: [null, null], output: "o.jpg" })
    ).toThrow()
    expect(() =>
      photoSheetArgs({
        tiles: Array<string>(6 * 8 + 1).fill("a.jpg"),
        output: "o.jpg",
      })
    ).toThrow()
  })
})
