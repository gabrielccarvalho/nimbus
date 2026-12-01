import type { Storyboard } from "../downloads/downloader"
import { seconds } from "../render/filtergraph"

export const SHEET_COLUMNS = 8
export const SHEET_TILE = { width: 160, height: 90 }

const { width, height } = SHEET_TILE
const TILE = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`

export function rangeSheetArgs({
  input,
  startMs,
  endMs,
  frames,
  output,
}: {
  input: string
  startMs: number
  endMs: number
  frames: number
  output: string
}): { args: string[]; frames: number[] } {
  if (endMs <= startMs || frames < 1) {
    throw new Error(`Empty sheet: ${frames} frames over ${startMs}–${endMs} ms`)
  }
  const step = (endMs - startMs) / frames
  const fps = Number((1000 / step).toFixed(6))
  const rows = Math.ceil(frames / SHEET_COLUMNS)
  return {
    args: [
      "-ss",
      seconds(startMs),
      "-t",
      seconds(endMs - startMs),
      "-i",
      input,
      "-vf",
      `fps=${fps},${TILE},tile=${SHEET_COLUMNS}x${rows}`,
      "-frames:v",
      "1",
      "-q:v",
      "4",
      output,
    ],
    frames: Array.from({ length: frames }, (_, i) =>
      Math.round(startMs + step * (i + 0.5))
    ),
  }
}

export function framesToRange(
  frames: readonly number[],
  first: number,
  last: number,
  sheet?: { startMs: number; endMs: number }
): { startMs: number; endMs: number } | null {
  if (!Number.isInteger(first) || !Number.isInteger(last)) return null
  if (first < 0 || last < first || last >= frames.length) return null
  if (frames.length < 2) return null
  const startMs = first === 0 && sheet ? sheet.startMs : frames[first]!
  const next =
    frames[last + 1] ?? frames[last]! + (frames[last]! - frames[last - 1]!)
  const endMs = sheet ? Math.min(next, sheet.endMs) : next
  return endMs > startMs ? { startMs, endMs } : null
}

export function storyboardFrames(
  storyboard: Storyboard,
  max: number
): { sheet: number; index: number; atMs: number }[] {
  const { columns, rows, sheets } = storyboard
  const perSheet = columns * rows
  // A shorter last sheet holds fewer frames, at the full sheets' interval.
  const intervalMs =
    Math.max(...sheets.map((sheet) => sheet.durationMs)) / perSheet
  const counts = sheets.map((sheet) =>
    Math.min(
      perSheet,
      Math.max(1, Math.ceil(sheet.durationMs / intervalMs - 1e-6))
    )
  )
  const total = counts.reduce((sum, count) => sum + count, 0)
  const n = Math.min(max, total)
  const frames: { sheet: number; index: number; atMs: number }[] = []
  for (let i = 0; i < n; i++) {
    let index = Math.floor((total / n) * (i + 0.5))
    let sheet = 0
    let startMs = 0
    while (index >= counts[sheet]!) {
      index -= counts[sheet]!
      startMs += sheets[sheet]!.durationMs
      sheet++
    }
    frames.push({
      sheet,
      index,
      atMs: Math.round(startMs + index * intervalMs),
    })
  }
  return frames
}

export function storyboardSheetArgs({
  sheets,
  storyboard,
  picks,
  output,
}: {
  sheets: string[]
  storyboard: Storyboard
  picks: readonly { sheet: number; index: number }[]
  output: string
}): string[] {
  if (picks.length === 0 || sheets.length === 0) {
    throw new Error("Empty storyboard sheet")
  }
  const { columns, rows } = storyboard
  const sheetWidth = storyboard.width * columns
  const sheetHeight = storyboard.height * rows
  const fit = sheets.map(
    (_, i) =>
      `[${i}:v]scale=${sheetWidth}:${sheetHeight}:force_original_aspect_ratio=decrease,pad=${sheetWidth}:${sheetHeight}[s${i}]`
  )
  const joined = `${sheets.map((_, i) => `[s${i}]`).join("")}concat=n=${sheets.length}:v=1:a=0`
  const select = picks
    .map(({ sheet, index }) => `eq(n\\,${sheet * columns * rows + index})`)
    .join("+")
  const tileRows = Math.ceil(picks.length / SHEET_COLUMNS)
  return [
    ...sheets.flatMap((sheet) => ["-framerate", "1", "-i", sheet]),
    "-filter_complex",
    `${fit.join(";")};${joined},untile=${columns}x${rows},select='${select}',scale=${width}:${height},tile=${SHEET_COLUMNS}x${tileRows}`,
    "-frames:v",
    "1",
    "-q:v",
    "4",
    output,
  ]
}
