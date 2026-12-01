import { existsSync } from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

import {
  CARD_FONT_METRICS,
  TITLE_CARD_METRICS,
} from "@/features/footage/card-glyphs"

import {
  CARD_FONT_FILES,
  cardFontMetrics,
  titleCardMetrics,
} from "./card-glyphs"

const installed = (set: keyof typeof CARD_FONT_FILES) =>
  Object.values(CARD_FONT_FILES[set]).every((file) =>
    existsSync(path.resolve(process.cwd(), file))
  )

describe("card glyphs", () => {
  it("match the Latin card fonts (run pnpm cards:glyphs after changing a font)", () => {
    expect(CARD_FONT_METRICS.latin).toEqual(cardFontMetrics("latin"))
    expect(TITLE_CARD_METRICS).toEqual(titleCardMetrics())
  })

  for (const set of ["ja", "ko", "zh"] as const) {
    it.skipIf(!installed(set))(
      `match the ${set} script font (run pnpm fonts:cjk && pnpm cards:glyphs)`,
      () => {
        expect(CARD_FONT_METRICS[set]).toEqual(cardFontMetrics(set))
      }
    )
  }

  it("leave out control characters", () => {
    for (const { ranges } of Object.values(CARD_FONT_METRICS)) {
      expect(ranges[0]![0]).toBe(0x20)
    }
  })

  it("measure every CJK character at the widest, so Hangul's 0.92 em counts as 1", () => {
    expect(CARD_FONT_METRICS.ja.wide).toBe(1)
    expect(CARD_FONT_METRICS.ko.wide).toBe(1)
    expect(CARD_FONT_METRICS.zh.wide).toBe(1)
  })
})
