import { describe, expect, it } from "vitest"

import { CAPTION_TOKENS, oklchToRgb } from "../captions/styles"
import {
  cutArgs,
  kenBurnsArgs,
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

describe("kenBurnsArgs", () => {
  const clip = { input: "in.jpg", durationMs: 7_500, output: "out.mp4" }
  const motion = (seed: number) => {
    const args = kenBurnsArgs({ ...clip, seed })
    const vf = args[args.indexOf("-vf") + 1]!
    return {
      x: /:x='([^']+)'/.exec(vf)![1]!,
      y: /:y='([^']+)'/.exec(vf)![1]!,
    }
  }

  it("moves a still over exactly the asked frames", () => {
    const args = kenBurnsArgs({ ...clip, seed: 1 })
    const vf = args[args.indexOf("-vf") + 1]
    expect(vf).toContain(
      "scale=3840:2160:force_original_aspect_ratio=increase:out_range=tv,crop=3840:2160,"
    )
    expect(vf).toContain("zoompan=z='1+0.08*on/224'")
    expect(vf).toContain(":d=225:s=1920x1080:fps=30,format=yuv420p")
    expect(args).toContain("-an")
    expect(args[args.indexOf("-frames:v") + 1]).toBe("225")
    expect(args.slice(0, 2)).toEqual(["-i", "in.jpg"])
    expect(args.slice(-3)).toEqual(["-movflags", "+faststart", "out.mp4"])
    const longer = kenBurnsArgs({ ...clip, durationMs: 7_510, seed: 1 })
    expect(longer[longer.indexOf("-frames:v") + 1]).toBe("226")
  })

  it("drifts by seed and never goes outside the frame", () => {
    const centre = { x: "(iw-iw/zoom)/2", y: "(ih-ih/zoom)/2" }
    expect(motion(0)).toEqual(centre)
    expect(motion(1)).toEqual({ ...centre, x: "(iw-iw/zoom)*on/224" })
    expect(motion(2)).toEqual({ ...centre, x: "(iw-iw/zoom)*(1-on/224)" })
    expect(motion(3)).toEqual({ ...centre, y: "(ih-ih/zoom)*on/224" })
    expect(motion(6)).toEqual(motion(2))
  })

  it("refuses a clip under half a second", () => {
    expect(() => kenBurnsArgs({ ...clip, durationMs: 499, seed: 0 })).toThrow()
    expect(() =>
      kenBurnsArgs({ ...clip, durationMs: 500, seed: 0 })
    ).not.toThrow()
  })

  it("refuses a seed that isn't a whole number and a length that isn't finite", () => {
    expect(() =>
      kenBurnsArgs({ ...clip, durationMs: 1_000, seed: 1.5 })
    ).toThrow()
    expect(() =>
      kenBurnsArgs({ ...clip, durationMs: Number.NaN, seed: 0 })
    ).toThrow()
    expect(() =>
      kenBurnsArgs({ ...clip, durationMs: Infinity, seed: 0 })
    ).toThrow()
  })
})
