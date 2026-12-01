import {
  CLIP_MAX_PARTS_HORIZONTAL,
  CLIP_PART_MIN_MS,
  type ClipPart,
} from "../clips/parts"
import type { ShotPick } from "./schema"

export type ShotTarget = { shotId: string; pick: ShotPick; targetMs: number }

type Shot = { id: string; startMs: number; endMs: number; chosen: ShotPick }

type FittedPart = ClipPart & { shotId: string; assetId: string }

export type PickRemap = ReadonlyMap<
  string,
  { assetId: string; shiftMs: number }
>

export function remapPick(pick: ShotPick, map: PickRemap): ShotPick {
  const to = map.get(pick.assetId)
  return to
    ? {
        assetId: to.assetId,
        startMs: pick.startMs + to.shiftMs,
        endMs: pick.endMs + to.shiftMs,
      }
    : pick
}

const length = (part: ClipPart) => part.endMs - part.startMs

// The first shot also covers the lead-in before it, and the last one runs to
// the narration's end.
export function shotTargets(
  shots: readonly Shot[],
  totalMs: number
): ShotTarget[] {
  const sorted = [...shots].sort((a, b) => a.startMs - b.startMs)
  const endMs = Math.max(0, totalMs)
  const bounds = sorted.map((shot, i) =>
    i === 0 ? 0 : Math.min(Math.max(0, shot.startMs), endMs)
  )
  const targets: ShotTarget[] = []
  let leadMs = 0
  sorted.forEach((shot, i) => {
    const targetMs = leadMs + (bounds[i + 1] ?? endMs) - bounds[i]!
    const previous = targets.at(-1)
    if (targetMs < CLIP_PART_MIN_MS && previous) previous.targetMs += targetMs
    else if (targetMs < CLIP_PART_MIN_MS && i < sorted.length - 1)
      leadMs = targetMs
    else {
      targets.push({ shotId: shot.id, pick: shot.chosen, targetMs })
      leadMs = 0
    }
  })
  return targets
}

function pickWindow(pick: ShotPick, wantMs: number, durationMs: number) {
  const startMs = Math.max(0, Math.min(pick.startMs, durationMs - wantMs))
  return { startMs, endMs: Math.min(durationMs, startMs + wantMs) }
}

// A pick shorter than its shot runs on in its own file; what the file can't
// give goes to the next shot, then back to the earlier ones, and only then
// does the longest file repeat. A file under CLIP_PART_MIN_MS can't hold a
// part, so its whole shot carries on. Null when no file can hold a part or
// the clip would need more than maxParts.
export function fitTimeline(
  targets: readonly ShotTarget[],
  durationOf: (assetId: string) => number,
  maxParts = CLIP_MAX_PARTS_HORIZONTAL
): ClipPart[] | null {
  const parts: FittedPart[] = []
  let carryMs = 0
  for (const { shotId, pick, targetMs } of targets) {
    const durationMs = durationOf(pick.assetId)
    carryMs += targetMs
    if (durationMs < CLIP_PART_MIN_MS) continue
    const part = {
      shotId,
      assetId: pick.assetId,
      ...pickWindow(pick, carryMs, durationMs),
    }
    carryMs -= length(part)
    parts.push(part)
  }
  for (let i = parts.length - 1; i >= 0 && carryMs > 0; i--) {
    const part = parts[i]!
    const endMs = Math.min(durationOf(part.assetId), part.endMs + carryMs)
    carryMs -= endMs - part.endMs
    const startMs = Math.max(0, part.startMs - carryMs)
    carryMs -= part.startMs - startMs
    parts[i] = { ...part, startMs, endMs }
  }
  const longest = parts.reduce<FittedPart | undefined>(
    (best, part) => (best && length(best) >= length(part) ? best : part),
    undefined
  )
  if (carryMs > 0 && !longest) return null
  while (longest && carryMs > 0 && parts.length <= maxParts) {
    const repeatMs = Math.min(
      length(longest),
      Math.max(carryMs, CLIP_PART_MIN_MS)
    )
    parts.push({ ...longest, endMs: longest.startMs + repeatMs })
    carryMs -= repeatMs
  }
  return parts.length > maxParts ? null : parts
}

// Null when the new file can't hold the part or the refit clip can't be made.
export function swapPart(
  parts: readonly ClipPart[],
  index: number,
  pick: ShotPick,
  durationOf: (assetId: string) => number
): ClipPart[] | null {
  const part = parts[index]
  if (!part) return [...parts]
  const durationMs = durationOf(pick.assetId)
  if (durationMs < CLIP_PART_MIN_MS) return null
  if (durationMs >= length(part)) {
    const swapped = {
      ...part,
      assetId: pick.assetId,
      ...pickWindow(pick, length(part), durationMs),
    }
    return parts.map((p, i) => (i === index ? swapped : { ...p }))
  }
  return fitTimeline(
    parts.map((p, i) => ({
      shotId: p.shotId!,
      pick:
        i === index
          ? pick
          : { assetId: p.assetId!, startMs: p.startMs, endMs: p.endMs },
      targetMs: length(p),
    })),
    durationOf
  )
}

// A shot's later parts (its repeats) give their time to its first part, which
// then takes the new pick. Null when the clip lacks the shot or can't refit.
export function swapShot(
  parts: readonly ClipPart[],
  shotId: string,
  pick: ShotPick,
  durationOf: (assetId: string) => number
): ClipPart[] | null {
  const first = parts.findIndex((part) => part.shotId === shotId)
  if (first < 0) return null
  const shotMs = parts
    .filter((part) => part.shotId === shotId)
    .reduce((sum, part) => sum + length(part), 0)
  const merged = parts.flatMap((part, i) =>
    part.shotId !== shotId
      ? [part]
      : i === first
        ? [{ ...part, endMs: part.startMs + shotMs }]
        : []
  )
  return swapPart(merged, first, pick, durationOf)
}
