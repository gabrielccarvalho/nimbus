import { CAPTION_TOKENS, oklchToRgb } from "../captions/styles"
import { escapeFilterPath, seconds } from "../render/filtergraph"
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
