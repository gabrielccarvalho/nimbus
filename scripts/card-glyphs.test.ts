import { describe, expect, it } from "vitest"

import { CARD_GLYPH_RANGES } from "@/features/footage/card-glyphs"

import { cardGlyphRanges } from "./card-glyphs"

describe("card glyphs", () => {
  it("match the card fonts (run pnpm cards:glyphs after changing a font)", () => {
    expect(CARD_GLYPH_RANGES).toEqual(cardGlyphRanges())
  })
})
