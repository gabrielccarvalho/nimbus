import { describe, expect, it } from "vitest"

import { CAPTION_TOKENS, oklchToRgb } from "../captions/styles"
import {
  cutArgs,
  stillArgs,
  textColumns,
  titleCardArgs,
  wrapCardLines,
} from "./media-args"

const hex = (token: string) =>
  oklchToRgb(token)
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()

describe("cutArgs", () => {
  it("cuts, caps the width at 1080p and keeps audio only when there is some", () => {
    expect(
      cutArgs({
        input: "in.mp4",
        startMs: 2_000,
        endMs: 5_500,
        output: "out.mp4",
      })
    ).toEqual([
      "-ss",
      "2.000",
      "-t",
      "3.500",
      "-i",
      "in.mp4",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "scale='min(1920,iw)':-2,fps=30,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      "out.mp4",
    ])
  })

  it("refuses an empty range", () => {
    const cut = { input: "in.mp4", output: "out.mp4" }
    expect(() => cutArgs({ ...cut, startMs: 5_000, endMs: 5_000 })).toThrow()
    expect(() => cutArgs({ ...cut, startMs: 5_000, endMs: 4_000 })).toThrow()
  })
})

describe("stillArgs", () => {
  it("writes one capped jpeg frame", () => {
    expect(stillArgs({ input: "in.png", output: "out.jpg" })).toEqual([
      "-i",
      "in.png",
      "-vf",
      "scale='min(1920,iw)':-2",
      "-frames:v",
      "1",
      "-q:v",
      "3",
      "out.jpg",
    ])
  })
})

describe("wrapCardLines", () => {
  it("wraps a narration line into at most 4 lines with an ellipsis", () => {
    expect(
      wrapCardLines(
        "GTA 6 ends with a twist nobody saw coming, and here is why it matters so much for the series",
        34
      )
    ).toEqual([
      "GTA 6 ends with a twist nobody saw",
      "coming, and here is why it matters",
      "so much for the series",
    ])
    expect(wrapCardLines("word ".repeat(60)).length).toBe(4)
    expect(wrapCardLines("word ".repeat(60)).at(-1)).toMatch(/…$/)
  })

  it("keeps the ellipsis line within the width", () => {
    for (const line of wrapCardLines("word ".repeat(60))) {
      expect(line.length).toBeLessThanOrEqual(34)
    }
  })

  it("breaks unspaced CJK text by character, counting each as two columns", () => {
    const lines = wrapCardLines("結".repeat(100))
    expect(lines).toHaveLength(4)
    expect(lines.slice(0, 3)).toEqual(Array(3).fill("結".repeat(17)))
    expect(lines.at(-1)).toBe(`${"結".repeat(16)}…`)
    for (const line of lines) expect(textColumns(line)).toBeLessThanOrEqual(34)
  })

  it("hard-breaks a token longer than a line", () => {
    const url = `https://example.com/${"a".repeat(40)}`
    expect(wrapCardLines(`see ${url} now`)).toEqual([
      "see",
      url.slice(0, 34),
      `${url.slice(34)} now`,
    ])
  })

  it("wraps mixed Latin and CJK text within the width", () => {
    const text =
      "GTA 6 の結末は誰も予想できなかった展開で、シリーズにとって大きな意味を持つ"
    const lines = wrapCardLines(text)
    for (const line of lines) expect(textColumns(line)).toBeLessThanOrEqual(34)
    expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""))
  })

  it("counts emoji as one code point", () => {
    expect(wrapCardLines("😀".repeat(40))).toEqual([
      "😀".repeat(34),
      "😀".repeat(6),
    ])
  })
})

describe("titleCardArgs", () => {
  it("draws the card in the caption colours on a 1080p frame", () => {
    const args = titleCardArgs({
      textFile: "t.txt",
      font: "f.ttf",
      output: "c.jpg",
    })
    expect(args.join(" ")).toContain("color=c=0x")
    expect(args.join(" ")).toContain(":s=1920x1080")
    expect(args.join(" ")).toContain("drawtext=fontfile=f.ttf:textfile=t.txt")
    expect(args.join(" ")).toContain(
      `color=c=0x${hex(CAPTION_TOKENS.foreground)}`
    )
    expect(args.join(" ")).toContain(
      `fontcolor=0x${hex(CAPTION_TOKENS.background)}`
    )
    expect(args.slice(-1)).toEqual(["c.jpg"])
  })
})
