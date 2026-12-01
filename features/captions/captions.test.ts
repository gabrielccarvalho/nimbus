import { readFile } from "node:fs/promises"

import { describe, expect, it } from "vitest"

import { FRAMES } from "../layout/geometry"
import { defaultProjectSettings } from "../projects/schema"
import { assTime, buildAss, escapeAssText } from "./ass"
import {
  defaultOverlayText,
  overlayFontSize,
  overlaysInClip,
  textOverlaySchema,
} from "./overlay"
import {
  activeWordIndex,
  applyPageOverrides,
  breakLines,
  buildCaptionPages,
  captionLanes,
  clipCaptionLanes,
  clipCaptionsEnabled,
  editCaptionPages,
  manualPages,
  pageRoom,
  DEFAULT_PAGING,
  pageAt,
  spokenEnd,
  wordsInRange,
  type CaptionWord,
} from "./pages"
import {
  assColor,
  CAPTION_FONTS,
  captionBaseline,
  captionFace,
  cssCaptionStyle,
  placeCaption,
  oklchToRgb,
  resolveCaptionStyle,
  SCRIPT_FONTS,
  scriptFontFor,
} from "./styles"

const w = (text: string, startMs: number, endMs: number): CaptionWord => ({
  text,
  startMs,
  endMs,
})

const sample = [
  w("Wait,", 0, 300),
  w("what", 320, 600),
  w("just", 620, 800),
  w("happened?", 820, 1300),
  w("Did", 2400, 2600),
  w("you", 2620, 2800),
  w("see", 2820, 3000),
  w("that", 3020, 3300),
  w("insane", 3320, 3700),
  w("clutch", 3720, 4200),
]

describe("breakLines", () => {
  it("keeps short text on one line and balances two lines", () => {
    expect(breakLines(["one", "two"], 28, 2)).toEqual([2])
    expect(breakLines(["aaaa", "bb", "cccc", "dd"], 8, 2)).toEqual([2, 2])
    expect(breakLines(["aaaa", "bbbb", "cccc"], 9, 2)).toEqual([2, 1])
  })

  it("gives up when the words can't fit", () => {
    expect(breakLines(["aaaa", "bbbb", "cccc"], 4, 2)).toBeNull()
    expect(breakLines(["aaaa", "bbbb"], 4, 1)).toBeNull()
  })

  it("lets a single long word overflow its own line", () => {
    expect(breakLines(["supercalifragilistic"], 8, 2)).toEqual([1])
    expect(breakLines(["supercalifragilistic", "ok"], 8, 2)).toEqual([1, 1])
  })
})

describe("buildCaptionPages", () => {
  it("breaks on sentence ends, silences and word limits", () => {
    const pages = buildCaptionPages(sample, 5000, { maxWordsPerPage: 4 })
    expect(pages.map((p) => p.words.map((x) => x.text).join(" "))).toEqual([
      "Wait, what just happened?",
      "Did you see that",
      "insane clutch",
    ])
  })

  it("never crosses a long gap and holds pages until the next one", () => {
    const pages = buildCaptionPages(sample, 5000)
    expect(pages[0]!.endMs).toBe(1600)
    expect(pages[1]!.startMs).toBe(2400)
    expect(pages[1]!.endMs).toBe(pages[2]!.startMs)
    expect(pages.at(-1)!.endMs).toBe(4500)
  })

  it("clears the screen when a word is stretched over a silence", () => {
    const pages = buildCaptionPages(
      [w("então", 0, 300), w("conhecessem,", 320, 7480), w("né?", 7500, 7800)],
      9000
    )
    expect(pages.map((p) => p.words.map((x) => x.text).join(" "))).toEqual([
      "então conhecessem,",
      "né?",
    ])
    expect(pages[0]!.endMs).toBeLessThan(2000)
    expect(spokenEnd(w("conhecessem,", 320, 7480), DEFAULT_PAGING)).toBe(1520)
  })

  it("holds the paging invariants for random input", () => {
    let seed = 11
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const vocab = [
      "a",
      "go",
      "nice",
      "clutch!",
      "what?",
      "absolutely",
      "insane.",
      "ok",
    ]
    for (let run = 0; run < 200; run++) {
      let t = 0
      const words = Array.from({ length: 30 }, () => {
        t += Math.floor(rand() * (rand() > 0.9 ? 1500 : 250))
        const start = t
        t += 80 + Math.floor(rand() * 400)
        return w(vocab[Math.floor(rand() * vocab.length)]!, start, t)
      })
      const options = {
        maxWordsPerPage: 1 + Math.floor(rand() * 5),
        maxCharsPerLine: 10 + Math.floor(rand() * 20),
      }
      const pages = buildCaptionPages(words, t + 1000, options)
      const paged = pages.flatMap((p) => p.words)
      expect(paged.map((x) => [x.text, x.startMs])).toEqual(
        words.map((x) => [x.text, x.startMs])
      )
      paged.forEach((x, i) =>
        expect(x.endMs).toBeLessThanOrEqual(words[i]!.endMs)
      )
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i]!
        expect(page.words.length).toBeLessThanOrEqual(options.maxWordsPerPage)
        expect(page.lines.reduce((a, b) => a + b, 0)).toBe(page.words.length)
        expect(page.lines.length).toBeLessThanOrEqual(2)
        expect(page.endMs).toBeGreaterThan(page.startMs)
        if (i > 0)
          expect(page.startMs).toBeGreaterThanOrEqual(pages[i - 1]!.endMs)
        for (let j = 1; j < page.words.length; j++) {
          expect(
            page.words[j]!.startMs - page.words[j - 1]!.endMs
          ).toBeLessThanOrEqual(DEFAULT_PAGING.gapMs)
        }
        let at = 0
        for (const count of page.lines) {
          const line = page.words
            .slice(at, at + count)
            .map((x) => x.text)
            .join(" ")
          if (count > 1)
            expect(line.length).toBeLessThanOrEqual(options.maxCharsPerLine)
          at += count
        }
      }
    }
  })
})

describe("wordsInRange and lookup", () => {
  const transcript = sample.map((x) => ({
    ...x,
    startMs: x.startMs + 10_000,
    endMs: x.endMs + 10_000,
    confidence: 1,
  }))

  it("keeps words starting inside the clip, relative to its start", () => {
    const words = wordsInRange(transcript, 10_320, 13_000)
    expect(words[0]).toEqual({ text: "what", startMs: 0, endMs: 280 })
    expect(words.at(-1)!.text).toBe("see")
  })

  it("finds the page and active word at a time", () => {
    const pages = buildCaptionPages(sample, 5000)
    const page = pageAt(pages, 2900)!
    expect(page.index).toBe(1)
    expect(activeWordIndex(page, 2900)).toBe(2)
    expect(pageAt(pages, 2000)).toBeUndefined()
  })

  it("applies edited page text across the page's time", () => {
    const pages = buildCaptionPages(sample, 5000)
    const edited = applyPageOverrides(pages, [
      { index: 0, text: "wait what HAPPENED" },
      { index: 2, text: "  " },
    ])
    expect(edited).toHaveLength(pages.length - 1)
    expect(edited[0]!.words.map((x) => x.text)).toEqual([
      "wait",
      "what",
      "HAPPENED",
    ])
    expect(edited[0]!.words.at(-1)!.endMs).toBe(1300)
  })

  it("moves a page and its words to a hand-set time", () => {
    const pages = buildCaptionPages(sample, 5000)
    const [moved] = applyPageOverrides(pages, [
      {
        index: 0,
        startMs: 200,
        endMs: 200 + (pages[0]!.endMs - pages[0]!.startMs) * 2,
      },
    ])
    expect(moved!.startMs).toBe(200)
    expect(moved!.words[0]!.startMs).toBe(200)
    const original = pages[0]!.words.at(-1)!
    expect(moved!.words.at(-1)!.startMs).toBe(
      200 + (original.startMs - pages[0]!.startMs) * 2
    )
  })

  it("keeps edited text when the page is retimed", () => {
    const pages = buildCaptionPages(sample, 5000)
    const [edited] = applyPageOverrides(pages, [
      { index: 0, text: "one two", startMs: 1000, endMs: 2000 },
    ])
    expect(edited!.words.map((w) => w.text)).toEqual(["one", "two"])
    expect(edited!.startMs).toBe(1000)
    expect(edited!.endMs).toBe(2000)
    expect(
      edited!.words.every((w) => w.startMs >= 1000 && w.endMs <= 2000)
    ).toBe(true)
  })

  it("shifts every page by the clip offset and drops what falls outside", () => {
    const pages = buildCaptionPages(sample, 5000)
    const later = editCaptionPages(pages, { offsetMs: 250 }, 5000)
    expect(later.map((p) => p.startMs)).toEqual(
      pages.map((p) => Math.min(5000, p.startMs + 250))
    )
    const earlier = editCaptionPages(
      pages,
      { offsetMs: -pages[0]!.endMs },
      5000
    )
    expect(earlier).toHaveLength(pages.length - 1)
    expect(earlier.every((p) => p.startMs >= 0)).toBe(true)
  })

  it("applies the offset after a page's own timing", () => {
    const pages = buildCaptionPages(sample, 5000)
    const [first] = editCaptionPages(
      pages,
      { offsetMs: 100, pages: [{ index: 0, startMs: 0, endMs: 400 }] },
      5000
    )
    expect(first!.startMs).toBe(100)
    expect(first!.endMs).toBe(500)
  })

  it("limits a page to the gap between its neighbours", () => {
    const pages = buildCaptionPages(sample, 5000)
    expect(pageRoom(pages, 0, 5000)).toEqual({
      minMs: 0,
      maxMs: pages[1]!.startMs,
    })
    expect(pageRoom(pages, pages.at(-1)!.index, 5000)).toEqual({
      minMs: pages.at(-2)!.endMs,
      maxMs: 5000,
    })
  })

  it("builds a clip's lanes from its range, style and page overrides", () => {
    const style = { maxWordsPerPage: 2, maxCharsPerLine: 28 }
    const [lane, ...rest] = clipCaptionLanes(
      transcript,
      {
        startMs: 10_000,
        endMs: 15_000,
        captionOverrides: { pages: [{ index: 0, text: "WAIT" }] },
      },
      style,
      0.7
    )
    expect(rest).toEqual([])
    expect(lane!.baseline).toBe(0.7)
    expect(lane!.pages[0]!.words.map((x) => x.text)).toEqual(["WAIT"])
    expect(lane!.pages.slice(1)).toEqual(
      buildCaptionPages(sample, 5000, style).slice(1)
    )
    expect(
      clipCaptionLanes(
        transcript,
        { startMs: 10_000, endMs: 15_000, captionOverrides: null },
        style,
        null
      )
    ).toEqual([
      { baseline: null, pages: buildCaptionPages(sample, 5000, style) },
    ])
  })

  it("times a hand-written caption's words evenly and cuts it at the clip end", () => {
    expect(
      manualPages(
        [
          { startMs: 1000, endMs: 2000, text: "hello  there friend" },
          { startMs: 4500, endMs: 6000, text: "late" },
          { startMs: 7000, endMs: 8000, text: "gone" },
        ],
        5000
      )
    ).toEqual([
      {
        index: -1,
        startMs: 1000,
        endMs: 2000,
        words: [
          { text: "hello", startMs: 1000, endMs: 1333 },
          { text: "there", startMs: 1333, endMs: 1667 },
          { text: "friend", startMs: 1667, endMs: 2000 },
        ],
        lines: [3],
      },
      {
        index: -2,
        startMs: 4500,
        endMs: 5000,
        words: [{ text: "late", startMs: 4500, endMs: 5000 }],
        lines: [1],
      },
    ])
  })

  it("adds hand-written captions to the transcript lane without shifting them", () => {
    const pages = buildCaptionPages(sample, 5000)
    const edited = editCaptionPages(
      pages,
      {
        offsetMs: 300,
        added: [{ startMs: 0, endMs: 200, text: "Intro" }],
      },
      5000
    )
    expect(edited[0]!.words.map((w) => w.text)).toEqual(["Intro"])
    expect(edited[0]!.startMs).toBe(0)
    expect(edited[1]!.startMs).toBe(pages[0]!.startMs + 300)
  })

  it("gives every extra lane its own height and captions", () => {
    const lanes = captionLanes(
      [],
      {
        lanes: [
          {
            baseline: 0.3,
            captions: [{ startMs: 0, endMs: 900, text: "Top" }],
          },
        ],
      },
      5000,
      0.8
    )
    expect(lanes.map((lane) => lane.baseline)).toEqual([0.8, 0.3])
    expect(lanes[0]!.pages).toEqual([])
    expect(lanes[1]!.pages[0]!.words[0]!.text).toBe("Top")
  })

  it("lets a clip override the project's captions setting", () => {
    const on = { captionsEnabled: true }
    const off = { captionsEnabled: false }
    expect(clipCaptionsEnabled({ captionOverrides: null }, on)).toBe(true)
    expect(clipCaptionsEnabled({ captionOverrides: {} }, off)).toBe(false)
    expect(
      clipCaptionsEnabled({ captionOverrides: { enabled: false } }, on)
    ).toBe(false)
    expect(
      clipCaptionsEnabled({ captionOverrides: { enabled: true } }, off)
    ).toBe(true)
  })
})

describe("styles", () => {
  it("converts OKLCH to sRGB and ASS colors", () => {
    expect(oklchToRgb("oklch(1 0 0)")).toEqual([255, 255, 255])
    expect(oklchToRgb("oklch(0 0 0)")).toEqual([0, 0, 0])
    expect(oklchToRgb("oklch(0.628 0.2577 29.23)")).toEqual([255, 0, 0])
    expect(assColor("background")).toBe("&H00FFFFFF")
    expect(assColor("foreground", 0.5)).toMatch(/^&H80[0-9A-F]{6}$/)
  })

  it("applies valid overrides and ignores invalid ones", () => {
    const style = resolveCaptionStyle({
      presetId: "clean",
      overrides: { fontSize: 100, uppercase: "yes", position: "top", bogus: 1 },
    })
    expect(style).toMatchObject({
      id: "clean",
      fontSize: 100,
      uppercase: false,
      position: "top",
    })
    expect(resolveCaptionStyle({ presetId: "missing" }).id).toBe("punch")
    expect(
      resolveCaptionStyle({ presetId: "punch", overrides: { font: "comic" } })
        .font
    ).toBe("oxanium")
    expect(captionBaseline(style, { mode: "cam-top" })).toBe(0.22)
    expect(
      captionBaseline({ position: "auto" }, { mode: "no-cam-blur-fill" })
    ).toBe(0.8)
  })

  it("defaults new projects to Clean, middle, three words", () => {
    expect(
      resolveCaptionStyle(defaultProjectSettings.captionStyle)
    ).toMatchObject({ id: "clean", position: "middle", maxWordsPerPage: 3 })
  })

  it("places captions at a dragged height, clamped and rounded", () => {
    const ref = { presetId: "punch", overrides: { font: "nunito" } }
    const placed = placeCaption(ref, 0.4321)
    expect(placed.overrides).toEqual({
      font: "nunito",
      position: "custom",
      positionY: 0.43,
    })
    const style = resolveCaptionStyle(placed)
    expect(captionBaseline(style, { mode: "cam-top" })).toBe(0.43)
    expect(
      captionBaseline(style, { mode: "cam-top", camPosition: "bottom" })
    ).toBe(0.43)
    expect(placeCaption(ref, -1).overrides.positionY).toBe(0.1)
    expect(placeCaption(ref, 2).overrides.positionY).toBe(0.95)
    expect(
      resolveCaptionStyle({
        presetId: "punch",
        overrides: { position: "custom", positionY: 3 },
      }).positionY
    ).toBe(0.72)
  })

  it("keeps auto captions on the gameplay when the camera is at the bottom", () => {
    const top = captionBaseline({ position: "auto" }, { mode: "cam-top" })
    const bottom = captionBaseline(
      { position: "auto" },
      { mode: "cam-top", camPosition: "bottom" }
    )
    expect(top).toBe(0.72)
    expect(bottom).toBeGreaterThan(0.3)
    expect(bottom).toBeLessThan(1 - 672 / 1920)
  })
})

describe("ASS", () => {
  it("formats times and escapes override characters", () => {
    expect(assTime(0)).toBe("0:00:00.00")
    expect(assTime(3_723_456)).toBe("1:02:03.46")
    expect(escapeAssText("a{\\b}c\nd")).toBe("a｛＼b｝c d")
  })

  it("matches the golden file", async () => {
    const pages = buildCaptionPages(sample, 5000, {
      maxWordsPerPage: 3,
      maxCharsPerLine: 16,
    })
    const ass = buildAss({
      lanes: [{ baseline: 0.72, pages }],
      style: resolveCaptionStyle({ presetId: "punch" }),
    })
    await expect(ass).toMatchFileSnapshot("./__golden__/punch.ass")
  })

  it("uses the selected font's family name", () => {
    const ass = buildAss({
      lanes: [],
      style: resolveCaptionStyle({
        presetId: "punch",
        overrides: { font: "pricedown" },
      }),
    })
    expect(ass).toContain("Style: Caption,Pricedown Black,92,")
  })

  it("emits one event per page without highlighting", () => {
    const pages = buildCaptionPages(sample, 5000)
    const ass = buildAss({
      lanes: [{ baseline: 0.8, pages }],
      style: resolveCaptionStyle({
        presetId: "boxed",
        overrides: { highlight: false },
      }),
    })
    const events = ass
      .split("\n")
      .filter((line) => line.startsWith("Dialogue:"))
    expect(events).toHaveLength(pages.length)
    expect(ass).toContain(",3,16,0,2,")
    expect(events[0]).toContain("\\pos(540,1536)")
  })

  it("puts every lane at its own height on its own layer", () => {
    const pages = buildCaptionPages(sample, 5000)
    const ass = buildAss({
      lanes: [
        { baseline: 0.8, pages: pages.slice(0, 1) },
        { baseline: 0.25, pages: pages.slice(0, 1) },
      ],
      style: resolveCaptionStyle({
        presetId: "boxed",
        overrides: { highlight: false },
      }),
    })
    const events = ass
      .split("\n")
      .filter((line) => line.startsWith("Dialogue:"))
    expect(events).toHaveLength(2)
    expect(events[0]).toMatch(/^Dialogue: 0,.*\\pos\(540,1536\)/)
    expect(events[1]).toMatch(/^Dialogue: 1,.*\\pos\(540,480\)/)
  })
})

describe("script fonts", () => {
  const punch = resolveCaptionStyle({ presetId: "punch", overrides: {} })

  it("writes Japanese captions in the Japanese font, whatever the style's font", () => {
    const ass = buildAss({
      lanes: [],
      style: punch,
      overlays: [{ text: "見て", position: "top", startMs: 0, endMs: 1000 }],
      ...FRAMES.horizontal,
      language: "ja",
    })
    expect(ass).toMatch(
      /^Style: Caption,Noto Sans JP,92,[^,]+,[^,]+,[^,]+,[^,]+,-1,/m
    )
    expect(ass).toMatch(/^Style: Title,Noto Sans JP,/m)
  })

  it("keeps the style's font for Latin languages", () => {
    for (const language of ["pt", "en-US", null, undefined]) {
      const ass = buildAss({ lanes: [], style: punch, language })
      expect(ass).toMatch(
        /^Style: Caption,Oxanium ExtraBold,92,[^,]+,[^,]+,[^,]+,[^,]+,0,/m
      )
    }
    expect(captionFace(punch, "ru")).toEqual(CAPTION_FONTS.oxanium)
  })

  it("picks the font by the language's two-letter prefix", () => {
    expect(scriptFontFor("zh-Hans")).toBe(SCRIPT_FONTS.zh)
    expect(scriptFontFor("KO")).toBe(SCRIPT_FONTS.ko)
    expect(scriptFontFor("jav")).toBeNull()
    expect(scriptFontFor("")).toBeNull()
  })

  it("uses the same face in the preview", () => {
    expect(cssCaptionStyle(punch, "ko").fontFamily).toBe(
      SCRIPT_FONTS.ko.cssFontFamily
    )
    expect(cssCaptionStyle(punch).fontFamily).toBe(
      CAPTION_FONTS.oxanium.cssFontFamily
    )
  })

  it("declares each script font for the preview, served by /api/fonts", async () => {
    const css = await readFile(
      new URL("../../app/globals.css", import.meta.url),
      "utf8"
    )
    for (const font of Object.values(SCRIPT_FONTS)) {
      const family = /^"([^"]+)"/.exec(font.cssFontFamily)![1]
      expect(css).toContain(
        `font-family: "${family}";\n  src: url("/api/fonts/${font.slug}") format("opentype");`
      )
    }
  })

  it("pins one bold OpenType file per script under 10 MB", () => {
    for (const font of Object.values(SCRIPT_FONTS)) {
      expect(font.url).toMatch(/^https:\/\/.+\.otf$/)
      expect(font.url.endsWith(`/${font.file}`)).toBe(true)
      expect(font.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(font.bytes).toBeLessThan(10_000_000)
    }
  })
})

describe("text overlay", () => {
  const punch = resolveCaptionStyle({ presetId: "punch" })
  const overlay = {
    text: "Wait for it",
    position: "top" as const,
    startMs: 0,
    endMs: 3000,
  }
  const events = (ass: string) =>
    ass.split("\n").filter((line) => line.startsWith("Dialogue:"))

  it("parses with defaults and bounds", () => {
    const base = { startMs: 0, endMs: 3000 }
    expect(
      textOverlaySchema.parse({ text: "  Wait for it ", ...base })
    ).toEqual({ text: "Wait for it", position: "top", lane: 0, ...base })
    const ok = (input: object) =>
      textOverlaySchema.safeParse({ text: "Go", ...base, ...input }).success
    expect(ok({ text: "a".repeat(80) })).toBe(true)
    expect(ok({ text: "a".repeat(81) })).toBe(false)
    expect(ok({ text: "   " })).toBe(false)
    expect(ok({ position: "bottom" })).toBe(false)
    expect(ok({ startMs: 1000, endMs: 1500 })).toBe(true)
    expect(ok({ startMs: 1000, endMs: 1499 })).toBe(false)
    expect(ok({ lane: 3 })).toBe(true)
    expect(ok({ lane: 4 })).toBe(false)
    expect(ok({ endMs: 1500.5 })).toBe(false)
    expect(
      textOverlaySchema.safeParse({ text: " ", ...base }).error?.issues[0]
        ?.message
    ).toBe("Write the text or delete it")
  })

  it("defaults to the hook, then the title, cut at a word boundary", () => {
    expect(defaultOverlayText("Wait for it", "Clip")).toBe("Wait for it")
    expect(defaultOverlayText("  ", "Clip")).toBe("Clip")
    expect(defaultOverlayText(" ", "")).toBe("Title")
    const long = defaultOverlayText("word ".repeat(30), "Clip")
    expect(long.length).toBeLessThanOrEqual(80)
    expect(long.endsWith("word…")).toBe(true)
  })

  it("sizes the title and cuts texts at the clip end", () => {
    expect(overlayFontSize({ fontSize: 92 })).toBe(110)
    expect(overlayFontSize({ fontSize: 160 })).toBe(192)
    const text = { ...overlay, lane: 0 }
    expect(
      overlaysInClip(
        [
          { ...text, startMs: 0, endMs: 3000 },
          { ...text, startMs: 18_000, endMs: 30_000 },
          { ...text, startMs: 19_800, endMs: 25_000 },
        ],
        20_000
      )
    ).toEqual([
      { ...text, startMs: 0, endMs: 3000 },
      { ...text, startMs: 18_000, endMs: 20_000 },
    ])
  })

  it("matches the golden file and leaves captions untouched", async () => {
    const pages = buildCaptionPages(sample, 5000, {
      maxWordsPerPage: 3,
      maxCharsPerLine: 16,
    })
    const ass = buildAss({
      lanes: [{ baseline: 0.72, pages }],
      style: punch,
      overlays: [overlay],
    })
    await expect(ass).toMatchFileSnapshot("./__golden__/overlay.ass")
    expect(ass).toContain(
      "Style: Title,Oxanium ExtraBold,110,&H00FFFFFF,&H00FFFFFF,&H00231415,&H66231415,-1,0,0,0,100,100,0,0,1,8,0,8,90,90,240,1"
    )
    expect(events(ass).at(-1)).toBe(
      "Dialogue: 1,0:00:00.00,0:00:03.00,Title,,0,0,0,,{\\q0}Wait for it"
    )
  })

  it("shows every text in its own window", () => {
    const ass = buildAss({
      lanes: [],
      style: punch,
      overlays: [
        overlay,
        {
          ...overlay,
          text: "Now",
          position: "center",
          startMs: 4000,
          endMs: 6500,
        },
      ],
    })
    expect(events(ass)).toEqual([
      "Dialogue: 1,0:00:00.00,0:00:03.00,Title,,0,0,0,,{\\q0}Wait for it",
      "Dialogue: 1,0:00:04.00,0:00:06.50,Title,,0,0,0,,{\\an5\\q0}Now",
    ])
  })

  it("escapes override codes and keeps emoji", () => {
    const ass = buildAss({
      lanes: [],
      style: punch,
      overlays: [{ ...overlay, text: "{\\fs200}big\\Nline\ntwo 🔥" }],
    })
    expect(events(ass).at(-1)).toContain("{\\q0}｛＼fs200｝big＼Nline two 🔥")
  })

  it("emits only the title event without caption lanes", () => {
    const ass = buildAss({ lanes: [], style: punch, overlays: [overlay] })
    expect(events(ass)).toHaveLength(1)
    expect(ass).not.toContain(",Caption,,")
  })
})
