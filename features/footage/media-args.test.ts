import { describe, expect, it } from "vitest"

import { CAPTION_TOKENS, oklchToRgb } from "../captions/styles"
import { CARD_ICON_CODEPOINTS, type CardLayout } from "./cards"
import {
  cardArgs,
  cardTexts,
  cardTextWidth,
  cutArgs,
  fitTitleCard,
  heldStillArgs,
  kenBurnsArgs,
  titleCardArgs,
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

describe("fitTitleCard", () => {
  const fits = ({ lines, size }: { lines: string[]; size: number }) =>
    lines.every((line) => cardTextWidth("body", line, "ja") * size <= 1760)

  it("keeps a short narration at full size", () => {
    expect(fitTitleCard("Scene one", "latin")).toEqual({
      lines: ["Scene one"],
      size: 72,
    })
  })

  it("fits long all-caps narration by width instead of columns", () => {
    const fitted = fitTitleCard("WWWWWWWWWW ".repeat(12).trim(), "latin")
    expect(
      fitted.lines.every(
        (line) => cardTextWidth("body", line) * fitted.size <= 1760
      )
    ).toBe(true)
  })

  it("breaks Japanese narration between characters", () => {
    expect(
      fitTitleCard("東京ゲームショウで新作が発表されました".repeat(3), "ja")
        .lines.length
    ).toBeGreaterThan(1)
  })

  it("shrinks in 10% steps until the text takes at most 4 lines", () => {
    const fitted = fitTitleCard("結".repeat(100), "ja")
    expect(fitted.size).toBe(65)
    expect(fitted.lines.map((line) => [...line].length)).toEqual([
      27, 27, 27, 19,
    ])
    expect(fits(fitted)).toBe(true)
  })

  it("cuts with an ellipsis only at 60%", () => {
    const latin = fitTitleCard("word ".repeat(200), "latin")
    expect(latin.size).toBe(43)
    expect(latin.lines).toHaveLength(4)
    expect(latin.lines.at(-1)).toMatch(/…$/)
    for (const line of latin.lines) {
      expect(cardTextWidth("body", line) * 43).toBeLessThanOrEqual(1760)
    }
    const ja = fitTitleCard("結".repeat(200), "ja")
    expect(ja.size).toBe(43)
    expect(ja.lines.at(-1)).toMatch(/結…$/)
    expect(fits(ja)).toBe(true)
    expect(fitTitleCard("結".repeat(100), "ja").lines.join("")).not.toContain(
      "…"
    )
  })

  it("never starts a line with closing punctuation or ends one with an opening bracket", () => {
    const closing = fitTitleCard(`${"結".repeat(24)}。${"結".repeat(10)}`, "ja")
    expect(closing.lines).toEqual(["結".repeat(23), `結。${"結".repeat(10)}`])
    const opening = fitTitleCard(`${"結".repeat(23)}「結結」`, "ja")
    expect(opening.lines).toEqual(["結".repeat(23), "「結結」"])
  })

  it("carries on a line after a Latin word instead of starting a new one", () => {
    const text =
      "GTA 6 の結末は誰も予想できなかった展開で、シリーズにとって大きな意味を持つ"
    const fitted = fitTitleCard(text, "ja")
    expect(fitted.lines[0]).toMatch(/^GTA 6 の結末/)
    expect(fitted.lines.join("").replaceAll(" ", "")).toBe(
      text.replaceAll(" ", "")
    )
    expect(fits(fitted)).toBe(true)
  })

  it("keeps a Latin run whole inside Japanese text", () => {
    const fitted = fitTitleCard(`${"結".repeat(20)}PlayStation5で発売`, "ja")
    expect(fitted.lines).toEqual(["結".repeat(20), "PlayStation5で発売"])
    const long = fitTitleCard(`結結${"W".repeat(60)}結`, "ja")
    expect(long.lines.length).toBeGreaterThan(1)
    expect(fits(long)).toBe(true)
  })

  it("measures a Latin title card by Nunito Sans alone, Cyrillic included", () => {
    const russian =
      "Игра года получила новый трейлер и дату выхода, и фанаты ждут осени."
    expect(fitTitleCard(`${russian} ${russian}`, "latin").size).toBe(72)
  })

  it("wraps Korean at its spaces", () => {
    const words =
      "올해 가장 기대되는 게임이 드디어 발매일을 공개했습니다".split(" ")
    const fitted = fitTitleCard(Array(3).fill(words.join(" ")).join(" "), "ko")
    expect(fitted.lines.length).toBeGreaterThan(1)
    for (const line of fitted.lines) {
      for (const word of line.split(" ")) expect(words).toContain(word)
    }
  })

  it("counts a character the font lacks as 1 em", () => {
    expect(fitTitleCard("😀".repeat(40), "latin")).toEqual({
      lines: ["😀".repeat(24), "😀".repeat(16)],
      size: 72,
    })
    const fallback = fitTitleCard("結".repeat(100), "latin")
    expect(fallback.size).toBe(65)
  })
})

describe("titleCardArgs", () => {
  it("draws the card in the caption colours on a 1080p frame", () => {
    const args = titleCardArgs({
      textFile: "t.txt",
      font: "f.ttf",
      size: 58,
      output: "c.jpg",
    })
    expect(args.join(" ")).toContain(":fontsize=58:")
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

const fonts = {
  display: "/f/Oxanium.ttf",
  body: "/f/Nunito.ttf",
  icons: "/f/Phosphor.ttf",
}

const drawtexts = (args: string[]) =>
  args[args.indexOf("-vf") + 1]!.split(",").filter((filter) =>
    filter.startsWith("drawtext=")
  )

const drawn = (args: string[], file: string) =>
  drawtexts(args).find((filter) => filter.includes(`textfile=${file}:`))!

const at = (file: string, size = 72) => ({ file, size })

describe("cardArgs", () => {
  it("draws every card text from its own file, never inline", () => {
    const args = cardArgs({
      layout: { kind: "quote", text: "100% a:b\\c 'x'", source: null },
      texts: { text: at("/s/t.txt") },
      fonts,
      output: "o.jpg",
    })
    const vf = args[args.indexOf("-vf") + 1]!
    expect(vf).toContain("textfile=/s/t.txt")
    expect(vf).toContain("expansion=none")
    expect(vf).not.toContain("100%")
    expect(vf).not.toMatch(/:text=/)
    expect(drawtexts(args)).toHaveLength(1)
    expect(args.slice(-1)).toEqual(["o.jpg"])
  })

  it("uses the caption tokens and fonts for each layout", () => {
    const number = cardArgs({
      layout: { kind: "number", value: "42", label: "fans" },
      texts: { value: at("/s/v.txt", 240), label: at("/s/l.txt") },
      fonts,
      output: "o.jpg",
    })
    expect(number.join(" ")).toContain(
      `color=c=0x${hex(CAPTION_TOKENS.foreground)}:s=1920x1080`
    )
    expect(drawn(number, "/s/v.txt")).toContain("fontfile=/f/Oxanium.ttf")
    expect(drawn(number, "/s/v.txt")).toContain("fontsize=240")
    expect(drawn(number, "/s/v.txt")).toContain(
      `fontcolor=0x${hex(CAPTION_TOKENS.primary)}`
    )
    expect(drawn(number, "/s/l.txt")).toContain("fontfile=/f/Nunito.ttf")
    expect(drawn(number, "/s/l.txt")).toContain(
      `fontcolor=0x${hex(CAPTION_TOKENS.background)}`
    )

    const icon = cardArgs({
      layout: { kind: "icon", icon: "trophy", title: "Won", subtitle: "x" },
      texts: {
        icon: at("/s/i.txt", 220),
        title: at("/s/t.txt"),
        subtitle: at("/s/s.txt"),
      },
      fonts,
      output: "o.jpg",
    })
    expect(drawn(icon, "/s/i.txt")).toContain("fontfile=/f/Phosphor.ttf")
    expect(drawn(icon, "/s/i.txt")).toContain("fontsize=220")
    expect(drawn(icon, "/s/i.txt")).toContain(
      `fontcolor=0x${hex(CAPTION_TOKENS.primary)}`
    )
    expect(drawn(icon, "/s/t.txt")).toContain("fontfile=/f/Oxanium.ttf")
    expect(drawtexts(icon)).toHaveLength(3)

    const comparison = cardArgs({
      layout: {
        kind: "comparison",
        title: null,
        left: { label: "GTA 5", value: "$265M" },
        right: { label: "GTA 6", value: "$2B" },
      },
      texts: {
        "left.label": at("/s/ll.txt"),
        "left.value": at("/s/lv.txt"),
        "right.label": at("/s/rl.txt"),
        "right.value": at("/s/rv.txt"),
      },
      fonts,
      output: "o.jpg",
    })
    expect(drawtexts(comparison)).toHaveLength(4)
    for (const value of ["/s/lv.txt", "/s/rv.txt"]) {
      expect(drawn(comparison, value)).toContain(
        `fontcolor=0x${hex(CAPTION_TOKENS.primary)}`
      )
    }
    for (const filter of drawtexts(comparison)) {
      expect(filter).toContain("expansion=none")
    }
  })

  it("refuses a layout text without its file", () => {
    expect(() =>
      cardArgs({
        layout: { kind: "number", value: "42", label: "fans" },
        texts: { value: at("/s/v.txt") },
        fonts,
        output: "o.jpg",
      })
    ).toThrow(/label/)
  })
})

describe("cardTexts", () => {
  const wide = (length: number) =>
    "MWMWMWMW ".repeat(20).slice(0, length).trim()
  const side = { label: wide(24), value: "W".repeat(12) }
  const widest: CardLayout[] = [
    { kind: "number", value: "W".repeat(10), label: wide(60) },
    { kind: "quote", text: wide(140), source: wide(40) },
    { kind: "icon", icon: "star", title: wide(48), subtitle: wide(80) },
    { kind: "comparison", title: wide(48), left: side, right: side },
  ]

  it("wraps each text to its box and leaves out empty fields", () => {
    const words = "word ".repeat(40).trim()
    const texts = cardTexts({ kind: "quote", text: words, source: null })!
    expect(Object.keys(texts)).toEqual(["text"])
    expect(texts.text!.size).toBe(72)
    const lines = texts.text!.text.split("\n")
    expect(lines.length).toBeLessThanOrEqual(5)
    expect(lines.join(" ")).toBe(words)
    for (const line of lines) {
      expect(cardTextWidth("body", line) * 72).toBeLessThanOrEqual(1600)
    }
  })

  it("shrinks the widest all-caps texts until every line fits its half or the frame", () => {
    for (const layout of widest) {
      for (const [key, { text, size }] of Object.entries(cardTexts(layout)!)) {
        if (key === "icon") continue
        const font = /value|title|source/.test(key) ? "display" : "body"
        const box = key.includes(".") ? 880 : 1760
        for (const line of text.split("\n")) {
          expect(cardTextWidth(font, line) * size).toBeLessThanOrEqual(box)
        }
      }
    }
    const number = cardTexts(widest[0]!)!
    expect(number.value!.size).toBeLessThan(300)
    expect(number.value!.text).toBe("W".repeat(10))
    expect(cardTexts(widest[3]!)!["left.value"]!.size).toBeLessThan(120)
  })

  it("keeps a text that fits at its full size", () => {
    const texts = cardTexts({
      kind: "number",
      value: "10 MILHÕES",
      label: "de cópias vendidas",
    })!
    expect(texts.value).toEqual({ text: "10 MILHÕES", size: 300 })
    expect(texts.label).toEqual({ text: "de cópias vendidas", size: 72 })
  })

  it("gives up on a text too wide at the smallest size or a character the fonts lack", () => {
    expect(
      cardTexts({ kind: "number", value: "‰".repeat(10), label: "per mille" })
    ).toBeNull()
    expect(
      cardTexts({ kind: "quote", text: "ゲーム", source: null })
    ).toBeNull()
  })

  it("fits a CJK card by its script font's widths", () => {
    expect(
      cardTexts({ kind: "quote", text: "ゲーム", source: null }, "ja")
    ).toEqual({ text: { text: "ゲーム", size: 72 } })
    expect(cardTextWidth("body", "게임", "ko")).toBe(2)
    expect(cardTextWidth("display", "GTA", "zh")).toBe(
      cardTextWidth("body", "GTA", "zh")
    )
    const label = cardTexts(
      { kind: "number", value: "1位", label: "結".repeat(60) },
      "ja"
    )!.label!
    expect(label.size).toBe(43)
    for (const line of label.text.split("\n")) {
      expect(cardTextWidth("body", line, "ja") * 43).toBeLessThanOrEqual(1400)
    }
  })

  it("never cuts a quote or a subtitle at its cap", () => {
    const words = (length: number) =>
      "a cartographer's extraordinarily ".repeat(10).slice(0, length).trim()
    const quote = cardTexts({ kind: "quote", text: words(140), source: null })!
    expect(quote.text!.text.replaceAll("\n", " ")).toBe(words(140))
    const icon = cardTexts({
      kind: "icon",
      icon: "star",
      title: "Title",
      subtitle: words(80),
    })!
    expect(icon.subtitle!.text.replaceAll("\n", " ")).toBe(words(80))
  })

  it("writes an icon as its font's character", () => {
    expect(
      cardTexts({
        kind: "icon",
        icon: "sword",
        title: "The longest title anyone could write here",
        subtitle: "Out now",
      })
    ).toEqual({
      icon: { text: CARD_ICON_CODEPOINTS.sword, size: 220 },
      title: { text: "The longest title anyone\ncould write here", size: 96 },
      subtitle: { text: "Out now", size: 56 },
    })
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

describe("heldStillArgs", () => {
  it("holds a still as a 1080p 30 fps video", () => {
    const args = heldStillArgs({
      input: "/s/card.jpg",
      durationMs: 9_000,
      output: "/s/out.mp4",
    })
    expect(args.slice(0, 7)).toEqual([
      "-loop",
      "1",
      "-framerate",
      "30",
      "-t",
      "9.000",
      "-i",
    ])
    expect(args.join(" ")).toContain("crop=1920:1080")
    expect(args.join(" ")).toContain("-tune stillimage")
    expect(args).toContain("-an")
    expect(args.at(-1)).toBe("/s/out.mp4")
  })

  it("refuses a length that isn't positive", () => {
    const still = { input: "a.jpg", output: "b.mp4" }
    expect(() => heldStillArgs({ ...still, durationMs: 0 })).toThrow()
    expect(() => heldStillArgs({ ...still, durationMs: Number.NaN })).toThrow()
  })
})
