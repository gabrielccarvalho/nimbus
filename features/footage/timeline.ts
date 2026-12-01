import { CLIP_PART_MIN_MS, type ClipPart } from "../clips/parts"
import type { ShotPick } from "./schema"

export type ShotTarget = { shotId: string; pick: ShotPick; targetMs: number }

type Shot = { id: string; startMs: number; endMs: number; chosen: ShotPick }

type FittedPart = ClipPart & { shotId: string; assetId: string }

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

function window(pick: ShotPick, wantMs: number, durationMs: number) {
  const startMs = Math.max(0, Math.min(pick.startMs, durationMs - wantMs))
  return { startMs, endMs: Math.min(durationMs, startMs + wantMs) }
}

// A pick shorter than its shot runs on in its own file; what the file can't
// give goes to the next shot, then back to the earlier ones, and only then
// does the last shot repeat.
export function fitTimeline(
  targets: readonly ShotTarget[],
  durationOf: (assetId: string) => number
): ClipPart[] {
  const parts: FittedPart[] = []
  let carryMs = 0
  for (const { shotId, pick, targetMs } of targets) {
    const part = {
      shotId,
      assetId: pick.assetId,
      ...window(pick, targetMs + carryMs, durationOf(pick.assetId)),
    }
    carryMs = targetMs + carryMs - length(part)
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
  const last = parts.at(-1)
  while (last && length(last) > 0 && carryMs > 0) {
    const repeatMs = Math.min(length(last), Math.max(carryMs, CLIP_PART_MIN_MS))
    parts.push({ ...last, endMs: last.startMs + repeatMs })
    carryMs -= repeatMs
  }
  return parts
}

export function swapPart(
  parts: readonly ClipPart[],
  index: number,
  pick: ShotPick,
  durationOf: (assetId: string) => number
): ClipPart[] {
  const part = parts[index]
  if (!part) return [...parts]
  const durationMs = durationOf(pick.assetId)
  if (durationMs >= length(part)) {
    const swapped = {
      ...part,
      assetId: pick.assetId,
      ...window(pick, length(part), durationMs),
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
