import {
  CAPTION_TOKENS,
  oklchToRgb,
  type CaptionColorToken,
} from "../captions/styles"
import { escapeFilterPath, seconds } from "../render/filtergraph"
import { CARD_ICON_CODEPOINTS, type CardLayout } from "./cards"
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

const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿！-｠]/u

// CJK glyphs take about two Latin columns.
export const textColumns = (text: string) =>
  [...text].reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0)

function hardBreak(word: string, maxChars: number) {
  const pieces = [""]
  for (const char of word) {
    if (textColumns(pieces.at(-1)! + char) > maxChars) pieces.push("")
    pieces[pieces.length - 1] += char
  }
  return pieces
}

export function wrapCardLines(text: string, maxChars = 34, maxLines = 4) {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1)
    if (last !== undefined && textColumns(`${last} ${word}`) <= maxChars) {
      lines[lines.length - 1] = `${last} ${word}`
    } else {
      lines.push(...hardBreak(word, maxChars))
    }
  }
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  let tail = kept[maxLines - 1]!
  while (tail && textColumns(`${tail}…`) > maxChars) {
    const space = tail.lastIndexOf(" ")
    tail = space > 0 ? tail.slice(0, space) : [...tail].slice(0, -1).join("")
  }
  kept[maxLines - 1] = `${tail}…`
  return kept
}

// expansion=none: narration may hold a "%", which drawtext would read as a
// placeholder.
export function titleCardArgs({
  textFile,
  font,
  output,
}: {
  textFile: string
  font: string
  output: string
}): string[] {
  const drawtext = [
    `drawtext=fontfile=${escapeFilterPath(font)}`,
    `textfile=${escapeFilterPath(textFile)}`,
    `fontcolor=0x${hexColor(CAPTION_TOKENS.background)}`,
    "fontsize=72",
    "line_spacing=18",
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
  color: CaptionColorToken
  x: string
  y: string
}

const CENTRE = "(w-text_w)/2"
const LEFT_HALF = "(w/2-text_w)/2"
const RIGHT_HALF = "w/2+(w/2-text_w)/2"

const CARD_ELEMENTS: Record<CardLayout["kind"], CardElement[]> = {
  number: [
    {
      key: "value",
      font: "display",
      size: 300,
      color: "primary",
      x: CENTRE,
      y: "430-text_h",
    },
    {
      key: "label",
      font: "body",
      size: 72,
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
      color: "background",
      x: CENTRE,
      y: "(h-text_h)/2-60",
    },
    {
      key: "source",
      font: "display",
      size: 48,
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
      color: "background",
      x: CENTRE,
      y: "480",
    },
    {
      key: "subtitle",
      font: "body",
      size: 56,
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
      color: "background",
      x: CENTRE,
      y: "140",
    },
    {
      key: "left.value",
      font: "display",
      size: 120,
      color: "primary",
      x: LEFT_HALF,
      y: "560-text_h",
    },
    {
      key: "left.label",
      font: "body",
      size: 56,
      color: "background",
      x: LEFT_HALF,
      y: "640",
    },
    {
      key: "right.value",
      font: "display",
      size: 120,
      color: "primary",
      x: RIGHT_HALF,
      y: "560-text_h",
    },
    {
      key: "right.label",
      font: "body",
      size: 56,
      color: "background",
      x: RIGHT_HALF,
      y: "640",
    },
  ],
}

// Columns and lines per text; a text not listed fits on one line by its cap.
const CARD_WRAP: Record<string, [number, number]> = {
  label: [34, 2],
  text: [30, 4],
  title: [26, 2],
  subtitle: [34, 2],
}

function cardFields(layout: CardLayout): Record<string, string | null> {
  switch (layout.kind) {
    case "number":
      return { value: layout.value, label: layout.label }
    case "quote":
      return { text: layout.text, source: layout.source }
    case "icon":
      return {
        icon: CARD_ICON_CODEPOINTS[layout.icon],
        title: layout.title,
        subtitle: layout.subtitle,
      }
    case "comparison":
      return {
        title: layout.title,
        "left.label": layout.left.label,
        "left.value": layout.left.value,
        "right.label": layout.right.label,
        "right.value": layout.right.value,
      }
  }
}

export function cardTexts(layout: CardLayout): Record<string, string> {
  const texts: Record<string, string> = {}
  for (const [key, value] of Object.entries(cardFields(layout))) {
    if (!value) continue
    const wrap = CARD_WRAP[key]
    texts[key] = wrap ? wrapCardLines(value, ...wrap).join("\n") : value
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
  texts: Record<string, string>
  fonts: Record<CardFont, string>
  output: string
}): string[] {
  const fields = cardFields(layout)
  const filters = CARD_ELEMENTS[layout.kind].flatMap((element) => {
    if (!fields[element.key]) return []
    const file = texts[element.key]
    if (!file) throw new Error(`Card text file missing: ${element.key}`)
    return [
      [
        `drawtext=fontfile=${escapeFilterPath(fonts[element.font])}`,
        `textfile=${escapeFilterPath(file)}`,
        `fontcolor=0x${hexColor(CAPTION_TOKENS[element.color])}`,
        `fontsize=${element.size}`,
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
