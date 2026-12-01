import {
  CAPTION_TOKENS,
  oklchToRgb,
  type CaptionColorToken,
} from "../captions/styles"
import { escapeFilterPath, seconds } from "../render/filtergraph"
import {
  CARD_FONT_METRICS,
  type CardFontMetrics,
  TITLE_CARD_METRICS,
} from "./card-glyphs"
import {
  CARD_WIDE_FROM,
  cardFields,
  inRanges,
  type CardFontSet,
  type CardLayout,
} from "./cards"
import { FOOTAGE } from "./config"

const CAP_WIDTH = "scale='min(1920,iw)':-2"

const hexColor = (value: string) =>
  oklchToRgb(value)
    .map((n) => n.toString(16).toUpperCase().padStart(2, "0"))
    .join("")

export function cutArgs({
  input,
  startMs,
  endMs,
  output,
}: {
  input: string
  startMs: number
  endMs: number
  output: string
}): string[] {
  if (endMs <= startMs) {
    throw new Error(`Empty footage range: ${startMs}–${endMs} ms`)
  }
  return [
    "-ss",
    seconds(startMs),
    "-t",
    seconds(endMs - startMs),
    "-i",
    input,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    `${CAP_WIDTH},fps=30,format=yuv420p`,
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
    output,
  ]
}

export const KEN_BURNS_MIN_MS = 500

// Narrower than this, a 16:9 crop is upscaled past what still looks sharp.
// The slack covers sizes the providers round when they resize (6000×3370 → 1280×719).
const ROUNDING_PX = 2

export const cropsClean = (width: number, height: number) =>
  Math.min(width, (height * 16) / 9) + ROUNDING_PX >= FOOTAGE.photoMinCropWidth

export function kenBurnsArgs({
  input,
  durationMs,
  seed,
  output,
}: {
  input: string
  durationMs: number
  seed: number
  output: string
}): string[] {
  if (!Number.isFinite(durationMs) || durationMs < KEN_BURNS_MIN_MS) {
    throw new Error(`Ken Burns clip too short: ${durationMs} ms`)
  }
  if (!Number.isInteger(seed)) {
    throw new Error(`Ken Burns seed must be a whole number: ${seed}`)
  }
  const { zoomTo, fps } = FOOTAGE.kenBurns
  const frames = Math.ceil((durationMs * fps) / 1000)
  const last = frames - 1
  const centreX = "(iw-iw/zoom)/2"
  const centreY = "(ih-ih/zoom)/2"
  const [x, y] = [
    [centreX, centreY],
    [`(iw-iw/zoom)*on/${last}`, centreY],
    [`(iw-iw/zoom)*(1-on/${last})`, centreY],
    [centreX, `(ih-ih/zoom)*on/${last}`],
  ][((seed % 4) + 4) % 4]!
  const zoom = Number((zoomTo - 1).toFixed(4))
  // Supersampled at 2× so zoompan's whole-pixel steps don't read as jitter.
  return [
    "-i",
    input,
    "-vf",
    `scale=3840:2160:force_original_aspect_ratio=increase:out_range=tv,crop=3840:2160,zoompan=z='1+${zoom}*on/${last}':x='${x}':y='${y}':d=${frames}:s=1920x1080:fps=${fps},format=yuv420p`,
    "-frames:v",
    String(frames),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-an",
    "-movflags",
    "+faststart",
    output,
  ]
}

export function heldStillArgs({
  input,
  durationMs,
  output,
}: {
  input: string
  durationMs: number
  output: string
}): string[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`Held still too short: ${durationMs} ms`)
  }
  return [
    "-loop",
    "1",
    "-framerate",
    "30",
    "-t",
    seconds(durationMs),
    "-i",
    input,
    "-vf",
    "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,format=yuv420p",
    "-r",
    "30",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-tune",
    "stillimage",
    "-crf",
    "20",
    "-an",
    "-movflags",
    "+faststart",
    output,
  ]
}

type Measure = (text: string) => number

// Kinsoku basics: these never start a line, and an opening bracket never ends one.
const NO_LINE_START =
  /^[、。，．,.:;!?！？：；）〕］｝〉》」』】〙〗’”・ーゝゞヽヾぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ々〻‐゠–〜…‥)\]}]/u
const NO_LINE_END = /[（〔［｛〈《「『【〘〖‘“([{]$/u

// Japanese and Chinese don't space their words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

// A line may break after any CJK character or full-width form; a run of
// anything else stays whole unless it alone is wider than the line.
const BREAK_UNITS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fc\uff01-\uff60]|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fc\uff01-\uff60]+/gu

function hardBreak(word: string, measure: Measure, max: number) {
  const units = (word.match(BREAK_UNITS) ?? []).flatMap((unit) =>
    measure(unit) > max ? [...unit] : [unit]
  )
  const lines: string[][] = [[]]
  for (const unit of units) {
    const line = lines.at(-1)!
    if (line.length && measure(line.join("") + unit) > max) {
      let cut = line.length
      while (
        cut > 1 &&
        (NO_LINE_START.test(line[cut] ?? unit) ||
          NO_LINE_END.test(line[cut - 1]!))
      ) {
        cut--
      }
      lines.splice(-1, 1, line.slice(0, cut), line.slice(cut))
    }
    lines.at(-1)!.push(unit)
  }
  return lines.map((line) => line.join("").trim())
}

function breakLines(text: string, measure: Measure, max: number) {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1)
    if (last !== undefined && measure(`${last} ${word}`) <= max) {
      lines[lines.length - 1] = `${last} ${word}`
    } else if (last !== undefined && UNSPACED.test(word)) {
      lines.splice(-1, 1, ...hardBreak(`${last} ${word}`, measure, max))
    } else {
      lines.push(...hardBreak(word, measure, max))
    }
  }
  return lines
}

// expansion=none: narration may hold a "%", which drawtext would read as a
// placeholder.
export function titleCardArgs({
  textFile,
  font,
  size,
  output,
}: {
  textFile: string
  font: string
  size: number
  output: string
}): string[] {
  const drawtext = [
    `drawtext=fontfile=${escapeFilterPath(font)}`,
    `textfile=${escapeFilterPath(textFile)}`,
    `fontcolor=0x${hexColor(CAPTION_TOKENS.background)}`,
    `fontsize=${size}`,
    `line_spacing=${Math.round(size / 4)}`,
    "x=(w-text_w)/2",
    "y=(h-text_h)/2",
    "expansion=none",
  ].join(":")
  return [
    "-f",
    "lavfi",
    "-i",
    `color=c=0x${hexColor(CAPTION_TOKENS.foreground)}:s=1920x1080:d=1`,
    "-vf",
    drawtext,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    output,
  ]
}

type CardFont = "display" | "body" | "icons"
type CardElement = {
  key: string
  font: CardFont
  size: number
  // Widest a line may be, in pixels, and how many lines the text may take.
  box?: { width: number; lines: number }
  color: CaptionColorToken
  x: string
  y: string
}

const CENTRE = "(w-text_w)/2"
const LEFT_HALF = "(w/2-text_w)/2"
const RIGHT_HALF = "w/2+(w/2-text_w)/2"
const FULL = 1760
const HALF = 880

const CARD_ELEMENTS: Record<CardLayout["kind"], CardElement[]> = {
  number: [
    {
      key: "value",
      font: "display",
      size: 300,
      box: { width: FULL, lines: 1 },
      color: "primary",
      x: CENTRE,
      y: "430-text_h",
    },
    {
      key: "label",
      font: "body",
      size: 72,
      box: { width: 1400, lines: 2 },
      color: "background",
      x: CENTRE,
      y: "520",
    },
  ],
  quote: [
    {
      key: "text",
      font: "body",
      size: 72,
      box: { width: 1600, lines: 5 },
      color: "background",
      x: CENTRE,
      y: "(h-text_h)/2-60",
    },
    {
      key: "source",
      font: "display",
      size: 48,
      box: { width: FULL, lines: 1 },
      color: "primary",
      x: CENTRE,
      y: "860",
    },
  ],
  icon: [
    {
      key: "icon",
      font: "icons",
      size: 220,
      color: "primary",
      x: CENTRE,
      y: "180",
    },
    {
      key: "title",
      font: "display",
      size: 96,
      box: { width: 1400, lines: 2 },
      color: "background",
      x: CENTRE,
      y: "480",
    },
    {
      key: "subtitle",
      font: "body",
      size: 56,
      box: { width: 1440, lines: 3 },
      color: "background",
      x: CENTRE,
      y: "740",
    },
  ],
  comparison: [
    {
      key: "title",
      font: "display",
      size: 72,
      box: { width: 1400, lines: 2 },
      color: "background",
      x: CENTRE,
      y: "140",
    },
    {
      key: "left.value",
      font: "display",
      size: 120,
      box: { width: HALF, lines: 1 },
      color: "primary",
      x: LEFT_HALF,
      y: "560-text_h",
    },
    {
      key: "left.label",
      font: "body",
      size: 56,
      box: { width: HALF, lines: 2 },
      color: "background",
      x: LEFT_HALF,
      y: "640",
    },
    {
      key: "right.value",
      font: "display",
      size: 120,
      box: { width: HALF, lines: 1 },
      color: "primary",
      x: RIGHT_HALF,
      y: "560-text_h",
    },
    {
      key: "right.label",
      font: "body",
      size: 56,
      box: { width: HALF, lines: 2 },
      color: "background",
      x: RIGHT_HALF,
      y: "640",
    },
  ],
}

const CARD_SHRINK = [1, 0.9, 0.8, 0.7, 0.6]

function advances(metrics: CardFontMetrics) {
  const index = new Map<number, number>()
  for (const [start, end] of metrics.ranges) {
    for (let code = start; code <= Math.min(end, CARD_WIDE_FROM - 1); code++) {
      index.set(code, index.size)
    }
  }
  return (font: "display" | "body", code: number) => {
    if (code >= CARD_WIDE_FROM) {
      return inRanges(metrics.ranges, code) ? metrics.wide : undefined
    }
    const at = index.get(code)
    return at === undefined ? undefined : metrics.advances[font][at]! / 1000
  }
}

const CARD_ADVANCE = Object.fromEntries(
  Object.entries(CARD_FONT_METRICS).map(([set, metrics]) => [
    set,
    advances(metrics),
  ])
) as Record<CardFontSet, ReturnType<typeof advances>>
const TITLE_ADVANCE = advances(TITLE_CARD_METRICS)

// Without kerning, so a line measures a little wider than drawtext sets it.
export function cardTextWidth(
  font: "display" | "body",
  text: string,
  set: CardFontSet = "latin"
) {
  let width = 0
  for (const char of text) {
    const em = CARD_ADVANCE[set](font, char.codePointAt(0)!)
    if (em === undefined) return Infinity
    width += em
  }
  return width
}

function fitCardText(value: string, element: CardElement, set: CardFontSet) {
  const { font, box } = element
  if (font === "icons" || !box) return { text: value, size: element.size }
  for (const scale of CARD_SHRINK) {
    const size = Math.round(element.size * scale)
    const measure = (line: string) => cardTextWidth(font, line, set) * size
    const lines = breakLines(value, measure, box.width)
    if (
      lines.length <= box.lines &&
      lines.every((line) => measure(line) <= box.width)
    ) {
      return { text: lines.join("\n"), size }
    }
  }
  return null
}

const TITLE_CARD = { size: 72, width: FULL, lines: 4 }

// Narration isn't checked against the font, so a character it lacks counts as
// 1 em. A Latin title card is drawn in Nunito Sans alone.
export function fitTitleCard(text: string, set: CardFontSet) {
  const advance = set === "latin" ? TITLE_ADVANCE : CARD_ADVANCE[set]
  const lineWidth = (line: string) =>
    [...line].reduce(
      (sum, char) => sum + (advance("body", char.codePointAt(0)!) ?? 1),
      0
    )
  let size = TITLE_CARD.size
  let measure: Measure = () => 0
  let lines: string[] = []
  for (const scale of CARD_SHRINK) {
    size = Math.round(TITLE_CARD.size * scale)
    measure = (line) => lineWidth(line) * size
    lines = breakLines(text, measure, TITLE_CARD.width)
    if (lines.length <= TITLE_CARD.lines) return { lines, size }
  }
  const kept = lines.slice(0, TITLE_CARD.lines)
  let tail = kept.at(-1)!
  while (tail && measure(`${tail}…`) > TITLE_CARD.width) {
    const space = tail.lastIndexOf(" ")
    tail =
      space > 0 && !UNSPACED.test(tail.slice(space + 1))
        ? tail.slice(0, space)
        : [...tail].slice(0, -1).join("")
  }
  kept[kept.length - 1] = `${tail}…`
  return { lines: kept, size }
}

export type CardText = { text: string; size: number }

export function cardTexts(
  layout: CardLayout,
  set: CardFontSet = "latin"
): Record<string, CardText> | null {
  const fields = cardFields(layout)
  const texts: Record<string, CardText> = {}
  for (const element of CARD_ELEMENTS[layout.kind]) {
    const value = fields[element.key]
    if (!value) continue
    const fitted = fitCardText(value, element, set)
    if (!fitted) return null
    texts[element.key] = fitted
  }
  return texts
}

export function cardArgs({
  layout,
  texts,
  fonts,
  output,
}: {
  layout: CardLayout
  texts: Record<string, { file: string; size: number }>
  fonts: Record<CardFont, string>
  output: string
}): string[] {
  const fields = cardFields(layout)
  const filters = CARD_ELEMENTS[layout.kind].flatMap((element) => {
    if (!fields[element.key]) return []
    const text = texts[element.key]
    if (!text) throw new Error(`Card text file missing: ${element.key}`)
    return [
      [
        `drawtext=fontfile=${escapeFilterPath(fonts[element.font])}`,
        `textfile=${escapeFilterPath(text.file)}`,
        `fontcolor=0x${hexColor(CAPTION_TOKENS[element.color])}`,
        `fontsize=${text.size}`,
        "line_spacing=16",
        "text_align=C",
        `x=${element.x}`,
        `y=${element.y}`,
        "expansion=none",
      ].join(":"),
    ]
  })
  return [
    "-f",
    "lavfi",
    "-i",
    `color=c=0x${hexColor(CAPTION_TOKENS.foreground)}:s=1920x1080:d=1`,
    "-vf",
    filters.join(","),
    "-frames:v",
    "1",
    "-q:v",
    "3",
    output,
  ]
}
