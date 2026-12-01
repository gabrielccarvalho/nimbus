import { describe, expect, it } from "vitest"

import {
  CARD_ICON_CODEPOINTS,
  CARD_ICONS,
  CARD_LANGUAGES,
  cardFontSet,
  cardFontsRender,
  cardLayoutSchema,
  cardText,
} from "./cards"

describe("cardText", () => {
  it("drops control and format characters and collapses whitespace", () => {
    expect(cardText("\u200b a\u0000b\u202ec \t\r\n d ")).toBe("abc d")
  })
})

describe("cardLayoutSchema", () => {
  it("cleans control and bidi characters before checking length", () => {
    expect(
      cardLayoutSchema.parse({
        kind: "number",
        value: "4\u202e2",
        label: " fans\n\nonline ",
      })
    ).toEqual({ kind: "number", value: "42", label: "fans online" })
  })

  it("refuses a layout that is empty after cleaning or too long", () => {
    expect(
      cardLayoutSchema.safeParse({
        kind: "number",
        value: "1",
        label: "\u0007",
      }).success
    ).toBe(false)
    expect(
      cardLayoutSchema.safeParse({
        kind: "quote",
        text: "a".repeat(141),
        source: null,
      }).success
    ).toBe(false)
    expect(
      cardLayoutSchema.safeParse({
        kind: "quote",
        text: "a".repeat(140),
        source: null,
      }).success
    ).toBe(true)
    expect(
      cardLayoutSchema.safeParse({
        kind: "comparison",
        title: null,
        left: { label: "a", value: "1".repeat(13) },
        right: { label: "b", value: "2" },
      }).success
    ).toBe(false)
  })

  it("reads an optional text that cleans to nothing as null", () => {
    expect(
      cardLayoutSchema.parse({
        kind: "icon",
        icon: "trophy",
        title: "Champions",
        subtitle: " \u200b ",
      })
    ).toEqual({
      kind: "icon",
      icon: "trophy",
      title: "Champions",
      subtitle: null,
    })
  })

  it("refuses an icon outside the set and a kind it doesn't know", () => {
    expect(
      cardLayoutSchema.safeParse({
        kind: "icon",
        icon: "skull",
        title: "x",
        subtitle: null,
      }).success
    ).toBe(false)
    expect(
      cardLayoutSchema.safeParse({ kind: "image", url: "https://x.test" })
        .success
    ).toBe(false)
  })

  it("keeps no field it wasn't given, like a colour or a font", () => {
    expect(
      cardLayoutSchema.parse({
        kind: "number",
        value: "3",
        label: "titles",
        color: "red",
        font: "/etc/passwd",
      })
    ).toEqual({ kind: "number", value: "3", label: "titles" })
  })
})

describe("CARD_ICON_CODEPOINTS", () => {
  it("maps every icon to one distinct private-use character", () => {
    const glyphs = CARD_ICONS.map((icon) => CARD_ICON_CODEPOINTS[icon])
    expect(new Set(glyphs).size).toBe(CARD_ICONS.length)
    for (const glyph of glyphs) expect(glyph).toMatch(/^[\ue000-\uf8ff]$/u)
  })
})

describe("cardFontsRender", () => {
  it("accepts what both card fonts draw and refuses the rest", () => {
    const quote = (text: string) =>
      cardLayoutSchema.parse({ kind: "quote", text, source: null })
    expect(cardFontsRender(quote("Ça a coûté 3 500 € — «enfin»"))).toBe(true)
    expect(cardFontsRender(quote("ゲームの発売日"))).toBe(false)
    expect(cardFontsRender(quote("Игра года"))).toBe(false)
    expect(cardFontsRender(quote("Game of the year 🏆"))).toBe(false)
    expect(cardFontsRender(quote("Nimbus© Clips® Pro™ STRAẞE"))).toBe(true)
    expect(cardFontsRender(quote("Before → after"))).toBe(false)
    expect(cardFontsRender(quote("ǅ is Latin but not in Oxanium"))).toBe(false)
    expect(
      cardFontsRender(
        cardLayoutSchema.parse({
          kind: "icon",
          icon: "trophy",
          title: "Game of the year",
          subtitle: null,
        })
      )
    ).toBe(true)
  })

  it("accepts a Japanese card the Japanese font draws", () => {
    const layout = cardLayoutSchema.parse({
      kind: "number",
      value: "2026年",
      label: "GTA 6 の発売日",
    })
    expect(cardFontsRender(layout, "ja")).toBe(true)
    expect(cardFontsRender(layout, "latin")).toBe(false)
  })

  it("checks each script against its own font", () => {
    const quote = (text: string) =>
      cardLayoutSchema.parse({ kind: "quote", text, source: null })
    expect(cardFontsRender(quote("올해의 게임"), "ko")).toBe(true)
    expect(cardFontsRender(quote("올해의 게임"), "ja")).toBe(false)
    expect(cardFontsRender(quote("年度最佳游戏，发售日！"), "zh")).toBe(true)
    expect(cardFontsRender(quote("Game of the year 🏆"), "ja")).toBe(false)
  })
})

describe("cardFontSet", () => {
  it("gives ja, ko and zh their script font and every other language Latin", () => {
    expect(cardFontSet("ja")).toBe("ja")
    expect(cardFontSet("ko")).toBe("ko")
    expect(cardFontSet("zh")).toBe("zh")
    expect(cardFontSet("zh-TW")).toBe("zh")
    expect(cardFontSet("pt")).toBe("latin")
    expect(cardFontSet("ru")).toBe("latin")
  })

  it("designs cards in every brief language but Russian", () => {
    expect(CARD_LANGUAGES).toEqual(
      expect.arrayContaining(["en", "pt", "ja", "ko", "zh"])
    )
    expect(CARD_LANGUAGES).not.toContain("ru")
  })
})
