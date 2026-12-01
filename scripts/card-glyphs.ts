import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import prettier from "prettier"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CARD_FONT_FILES = {
  display: "assets/fonts/Oxanium-ExtraBold.ttf",
  body: "assets/fonts/NunitoSans-ExtraBold.ttf",
}
const OUTPUT = "features/footage/card-glyphs.ts"

function table(font: Buffer, tag: string) {
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const record = 12 + i * 16
    if (font.toString("latin1", record, record + 4) === tag) {
      return font.readUInt32BE(record + 8)
    }
  }
  throw new Error(`Font has no ${tag} table`)
}

function cmapSubtable(font: Buffer) {
  const cmap = table(font, "cmap")
  const subtables = new Map<number, number>()
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const record = cmap + 4 + i * 8
    const offset = cmap + font.readUInt32BE(record + 4)
    subtables.set(font.readUInt16BE(offset), offset)
  }
  const offset = subtables.get(12) ?? subtables.get(4)
  if (offset === undefined) throw new Error("Font has no Unicode cmap")
  return offset
}

/** Every codepoint the font maps to a glyph other than .notdef, with that glyph. */
export function fontGlyphs(font: Buffer) {
  const offset = cmapSubtable(font)
  const glyphs = new Map<number, number>()
  if (font.readUInt16BE(offset) === 12) {
    for (let i = 0; i < font.readUInt32BE(offset + 12); i++) {
      const group = offset + 16 + i * 12
      const start = font.readUInt32BE(group)
      const glyph = font.readUInt32BE(group + 8)
      for (let code = start; code <= font.readUInt32BE(group + 4); code++) {
        if (glyph + code - start !== 0) glyphs.set(code, glyph + code - start)
      }
    }
    return glyphs
  }
  const segments = font.readUInt16BE(offset + 6) / 2
  const ends = offset + 14
  const starts = ends + segments * 2 + 2
  const deltas = starts + segments * 2
  const rangeOffsets = deltas + segments * 2
  for (let i = 0; i < segments; i++) {
    const start = font.readUInt16BE(starts + i * 2)
    const delta = font.readInt16BE(deltas + i * 2)
    const rangeOffset = font.readUInt16BE(rangeOffsets + i * 2)
    for (let code = start; code <= font.readUInt16BE(ends + i * 2); code++) {
      if (code === 0xffff) continue
      let glyph: number
      if (rangeOffset === 0) {
        glyph = (code + delta) & 0xffff
      } else {
        const at = rangeOffsets + i * 2 + rangeOffset + (code - start) * 2
        glyph = font.readUInt16BE(at)
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff
      }
      if (glyph !== 0) glyphs.set(code, glyph)
    }
  }
  return glyphs
}

/** Each glyph's advance width in thousandths of an em, rounded up. */
function glyphAdvances(font: Buffer) {
  const unitsPerEm = font.readUInt16BE(table(font, "head") + 18)
  const metrics = font.readUInt16BE(table(font, "hhea") + 34)
  const hmtx = table(font, "hmtx")
  return (glyph: number) =>
    Math.ceil(
      (font.readUInt16BE(hmtx + Math.min(glyph, metrics - 1) * 4) * 1000) /
        unitsPerEm
    )
}

const cardFonts = () =>
  Object.fromEntries(
    Object.entries(CARD_FONT_FILES).map(([name, file]) => {
      const font = readFileSync(path.join(ROOT, file))
      return [name, { glyphs: fontGlyphs(font), advance: glyphAdvances(font) }]
    })
  ) as Record<
    keyof typeof CARD_FONT_FILES,
    { glyphs: Map<number, number>; advance: (glyph: number) => number }
  >

/** The printable codepoints every card font draws, as inclusive ranges. */
export function cardGlyphRanges() {
  const [first, ...rest] = Object.values(cardFonts()).map(({ glyphs }) =>
    glyphs.keys()
  )
  const others = rest.map((codes) => new Set(codes))
  const shared = [...first!]
    .filter((code) => code >= 0x20 && others.every((font) => font.has(code)))
    .sort((a, b) => a - b)
  const ranges: [number, number][] = []
  for (const code of shared) {
    const last = ranges.at(-1)
    if (last && last[1] === code - 1) last[1] = code
    else ranges.push([code, code])
  }
  return ranges
}

/** Each card font's advance for every codepoint of cardGlyphRanges, in order. */
export function cardAdvances() {
  const codes = cardGlyphRanges().flatMap(([start, end]) =>
    Array.from({ length: end - start + 1 }, (_, i) => start + i)
  )
  const fonts = cardFonts()
  return Object.fromEntries(
    Object.entries(fonts).map(([name, { glyphs, advance }]) => [
      name,
      codes.map((code) => advance(glyphs.get(code)!)),
    ])
  ) as Record<keyof typeof CARD_FONT_FILES, number[]>
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const hex = (code: number) => `0x${code.toString(16).padStart(4, "0")}`
  const ranges = cardGlyphRanges()
    .map(([start, end]) => `[${hex(start)}, ${hex(end)}]`)
    .join(", ")
  const advances = Object.entries(cardAdvances())
    .map(([name, widths]) => `${name}: [${widths.join(", ")}]`)
    .join(", ")
  const file = path.join(ROOT, OUTPUT)
  writeFileSync(
    file,
    await prettier.format(
      `// Generated by \`pnpm cards:glyphs\` from ${Object.values(CARD_FONT_FILES).join(" and ")}.
export const CARD_GLYPH_RANGES: readonly (readonly [number, number])[] = [${ranges}]

// Advance widths in thousandths of an em, one per codepoint of CARD_GLYPH_RANGES.
export const CARD_ADVANCES: Record<"display" | "body", readonly number[]> = {${advances}}
`,
      { ...(await prettier.resolveConfig(file)), filepath: file }
    )
  )
  console.log(`Wrote ${OUTPUT}`)
}
