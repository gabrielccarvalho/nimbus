import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import prettier from "prettier"

import { SCRIPT_FONTS } from "../features/captions/styles"
import * as generated from "../features/footage/card-glyphs"
import { CARD_WIDE_FROM, type CardFontSet } from "../features/footage/cards"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const script = (set: keyof typeof SCRIPT_FONTS) => {
  const file = `assets/fonts/${SCRIPT_FONTS[set].file}`
  return { display: file, body: file }
}
export const CARD_FONT_FILES: Record<
  CardFontSet,
  Record<"display" | "body", string>
> = {
  latin: {
    display: "assets/fonts/Oxanium-ExtraBold.ttf",
    body: "assets/fonts/NunitoSans-ExtraBold.ttf",
  },
  ja: script("ja"),
  ko: script("ko"),
  zh: script("zh"),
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

type CardFontMetrics = {
  ranges: [number, number][]
  advances: Record<"display" | "body", number[]>
  wide: number
}
type CardFontMetricsLike = (typeof generated.CARD_FONT_METRICS)[CardFontSet]

/**
 * The printable code points every font of the set draws, as inclusive ranges;
 * each font's advance for those below CARD_WIDE_FROM, in order; and the
 * widest advance from CARD_WIDE_FROM up, in em, which stands for all of them
 * (a code point there wider than 1 em is left out). Null when a font file is
 * missing.
 */
function fontMetrics(
  files: Record<"display" | "body", string>
): CardFontMetrics | null {
  if (
    !Object.values(files).every((file) => existsSync(path.join(ROOT, file)))
  ) {
    return null
  }
  const fonts = new Map(
    [...new Set(Object.values(files))].map((file) => {
      const font = readFileSync(path.join(ROOT, file))
      return [file, { glyphs: fontGlyphs(font), advance: glyphAdvances(font) }]
    })
  )
  const advanceIn = (file: string) => (code: number) => {
    const { glyphs, advance } = fonts.get(file)!
    return advance(glyphs.get(code)!)
  }
  const widest = (code: number) =>
    Math.max(...[...fonts.keys()].map((file) => advanceIn(file)(code)))
  const codes = [...fonts.get(files.display)!.glyphs.keys()]
    .filter(
      (code) =>
        code >= 0x20 &&
        [...fonts.values()].every(({ glyphs }) => glyphs.has(code)) &&
        (code < CARD_WIDE_FROM || widest(code) <= 1000)
    )
    .sort((a, b) => a - b)
  const ranges: [number, number][] = []
  for (const code of codes) {
    const last = ranges.at(-1)
    if (last && last[1] === code - 1) last[1] = code
    else ranges.push([code, code])
  }
  const narrow = codes.filter((code) => code < CARD_WIDE_FROM)
  return {
    ranges,
    advances: {
      display: narrow.map(advanceIn(files.display)),
      body: narrow.map(advanceIn(files.body)),
    },
    wide:
      codes
        .filter((code) => code >= CARD_WIDE_FROM)
        .reduce((max, code) => Math.max(max, widest(code)), 0) / 1000,
  }
}

export const cardFontMetrics = (set: CardFontSet) =>
  fontMetrics(CARD_FONT_FILES[set])

// Title cards draw in Nunito Sans alone, so they may use what Oxanium lacks.
export const titleCardMetrics = () =>
  fontMetrics({
    display: CARD_FONT_FILES.latin.body,
    body: CARD_FONT_FILES.latin.body,
  })!

const packed = (items: string[]) => {
  const lines = [""]
  for (const item of items) {
    if (lines.at(-1)!.length + item.length > 76) lines.push("")
    lines[lines.length - 1] += `${item}, `
  }
  return `[\n  ${lines.map((line) => line.trimEnd()).join("\n  ")}\n]`
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const hex = (code: number) => `0x${code.toString(16).padStart(4, "0")}`
  const arrays = new Map<string, string>()
  const name = (body: string, declaration: string) => {
    if (!arrays.has(body)) arrays.set(body, declaration)
    return arrays.get(body)!.split(":")[0]!
  }
  const entry = (prefix: string, metrics: CardFontMetricsLike) => {
    const ranges = name(
      packed(
        metrics.ranges.map(([start, end]) => `[${hex(start)}, ${hex(end)}]`)
      ),
      `${prefix}_RANGES: (readonly [number, number])[]`
    )
    const advances = (["display", "body"] as const).map(
      (font) =>
        `${font}: ${name(
          packed(metrics.advances[font].map(String)),
          `${prefix}_${font.toUpperCase()}: number[]`
        )}`
    )
    return `{ ranges: ${ranges}, advances: { ${advances.join(", ")} }, wide: ${metrics.wide} }`
  }
  const sets = (Object.keys(CARD_FONT_FILES) as CardFontSet[]).map((set) => {
    const metrics = cardFontMetrics(set) ?? generated.CARD_FONT_METRICS?.[set]
    if (!metrics) {
      throw new Error(`${set} fonts are missing; run pnpm fonts:cjk first`)
    }
    return `${set}: ${entry(set.toUpperCase(), metrics)}`
  })
  const title = entry("TITLE", titleCardMetrics())
  const consts = [...arrays]
    .map(
      ([body, declaration]) =>
        `// prettier-ignore\nconst ${declaration} = ${body}`
    )
    .join("\n\n")
  const sources = [
    ...new Set(Object.values(CARD_FONT_FILES).flatMap(Object.values)),
  ]
  const file = path.join(ROOT, OUTPUT)
  writeFileSync(
    file,
    await prettier.format(
      `// Generated by \`pnpm cards:glyphs\` from ${sources.join(", ")}.
// A missing CJK file keeps its set as it was.
import type { CardFontSet } from "./cards"

${consts}

// Advances in thousandths of an em, one per code point of the ranges below
// CARD_WIDE_FROM; \`wide\`, in em, for every code point from there up.
export type CardFontMetrics = {
  ranges: readonly (readonly [number, number])[]
  advances: Record<"display" | "body", readonly number[]>
  wide: number
}

export const CARD_FONT_METRICS: Record<CardFontSet, CardFontMetrics> = {${sets.join(", ")}}

export const TITLE_CARD_METRICS: CardFontMetrics = ${title}
`,
      { ...(await prettier.resolveConfig(file)), filepath: file }
    )
  )
  console.log(`Wrote ${OUTPUT}`)
}
