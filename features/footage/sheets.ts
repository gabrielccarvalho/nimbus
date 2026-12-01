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
