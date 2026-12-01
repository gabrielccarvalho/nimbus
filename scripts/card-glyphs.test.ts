import { describe, expect, it } from "vitest"

import {
  CARD_ADVANCES,
  CARD_GLYPH_RANGES,
} from "@/features/footage/card-glyphs"

import { cardAdvances, cardGlyphRanges } from "./card-glyphs"

describe("card glyphs", () => {
  it("match the card fonts (run pnpm cards:glyphs after changing a font)", () => {
    expect(CARD_GLYPH_RANGES).toEqual(cardGlyphRanges())
    expect(CARD_ADVANCES).toEqual(cardAdvances())
  })

  it("leave out control characters", () => {
    expect(CARD_GLYPH_RANGES[0]![0]).toBe(0x20)
  })
})
