import type { VoicedScene } from "../ai/schema"
import type { ClipPart } from "../clips/parts"
import { FOOTAGE } from "./config"
import type { FootageOrigin, FootageTier, ShotPick } from "./schema"

export type ShotSlot = {
  sceneId: string
  slot: number
  startMs: number
  endMs: number
}

export type Match = {
  key: string
  sourceKey: string
  tier: FootageTier
  sceneId: string
  startMs: number
  endMs: number
  score: number
  origin: FootageOrigin
}

export type Pick = { matchKey: string; startMs: number; endMs: number }

export type Assignment = {
  sceneId: string
  slot: number
  chosen: Pick | null
  alternatives: Pick[]
}

type Range = { startMs: number; endMs: number }

export const sourceShareMs = (totalMs: number) =>
  Math.floor(FOOTAGE.sourceMaxShare * totalMs + 1e-6)

export const SOURCE_SHARE_MESSAGE = `At most ${Math.round(FOOTAGE.sourceMaxShare * 100)}% of the video can come from one source`

export const swappedIn = (part: ClipPart, before: readonly ClipPart[]) =>
  !before.some(
    (old) => old.shotId === part.shotId && old.assetId === part.assetId
  )

// A source is held to its share only when a swap brings time to it, so a trim
// never fails on a share the draft had when composed.
export function newSourceShareProblem(
  before: readonly ClipPart[],
  after: readonly ClipPart[],
  sourceOf: (assetId: string) => string | null,
  totalMs: number
): string | null {
  const sourceOfPart = (part: ClipPart) =>
    part.assetId === undefined ? null : sourceOf(part.assetId)
  const used = new Map<string, number>()
  const gained = new Set<string>()
  for (const part of after) {
    const source = sourceOfPart(part)
    if (source === null) continue
    used.set(source, (used.get(source) ?? 0) + part.endMs - part.startMs)
    if (swappedIn(part, before)) gained.add(source)
  }
  const shareMs = sourceShareMs(totalMs)
  return [...gained].some((source) => used.get(source)! > shareMs)
    ? SOURCE_SHARE_MESSAGE
    : null
}

export function shotSlots(
  scenes: readonly VoicedScene[],
  durationMs: number
): ShotSlot[] {
  const ordered = [...scenes].sort((a, b) => a.startMs - b.startMs)
  return ordered.flatMap((scene, i) => {
    const end = ordered[i + 1]?.startMs ?? durationMs
    const span = end - scene.startMs
    if (span <= 0) return []
    const count = Math.ceil(span / FOOTAGE.shotMaxMs)
    const edge = (n: number) =>
      n === count ? end : scene.startMs + Math.floor((n * span) / count)
    return Array.from({ length: count }, (_, n) => ({
      sceneId: scene.sceneId,
      slot: n,
      startMs: edge(n),
      endMs: edge(n + 1),
    }))
  })
}

export function clampPick(
  pick: ShotPick,
  durationMs: number | null
): ShotPick | null {
  if (durationMs === null) return pick
  if (durationMs <= 0) return null
  if (pick.endMs <= durationMs) return pick
  const length = pick.endMs - pick.startMs
  const startMs = Math.max(0, durationMs - length)
  if ((durationMs - startMs) * 2 < length) return null
  return { ...pick, startMs, endMs: durationMs }
}

function windowFor(
  match: Match,
  length: number,
  used: readonly Range[]
): Range | null {
  let start = match.startMs
  for (;;) {
    const end = start + length
    if (end > match.endMs) return null
    const clash = used.find((r) => r.startMs < end && r.endMs > start)
    if (!clash) return { startMs: start, endMs: end }
    start = clash.endMs
  }
}

function byPreference(a: Match, b: Match) {
  return (
    a.tier - b.tier ||
    b.score - a.score ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
}

export function assignShots(input: {
  slots: readonly ShotSlot[]
  matches: readonly Match[]
  totalMs: number
  excluded?: ReadonlySet<string>
}): Assignment[] {
  const { slots, matches, totalMs, excluded } = input
  const shareMs = sourceShareMs(totalMs)
  const usedRanges = new Map<string, Range[]>()
  const usedMs = new Map<string, number>()

  return slots.map((slot) => {
    const length = slot.endMs - slot.startMs
    const eligible = matches
      .filter(
        (match) =>
          match.sceneId === slot.sceneId &&
          !excluded?.has(match.key) &&
          match.score >= FOOTAGE.matchThreshold &&
          match.endMs - match.startMs >= length
      )
      .sort(byPreference)

    const candidates = eligible.flatMap((match) => {
      const window = windowFor(
        match,
        length,
        usedRanges.get(match.sourceKey) ?? []
      )
      return window ? [{ match, window }] : []
    })

    const chosen = candidates.find(
      ({ match }) => (usedMs.get(match.sourceKey) ?? 0) + length <= shareMs
    )
    if (!chosen) {
      return {
        sceneId: slot.sceneId,
        slot: slot.slot,
        chosen: null,
        alternatives: [],
      }
    }

    const key = chosen.match.sourceKey
    usedRanges.set(key, [...(usedRanges.get(key) ?? []), chosen.window])
    usedMs.set(key, (usedMs.get(key) ?? 0) + length)

    const seen = new Set([chosen.match.sourceKey])
    const alternatives: Pick[] = []
    for (const { match, window } of candidates) {
      if (alternatives.length === FOOTAGE.alternatives) break
      if (match === chosen.match || seen.has(match.sourceKey)) continue
      seen.add(match.sourceKey)
      alternatives.push({ matchKey: match.key, ...window })
    }

    return {
      sceneId: slot.sceneId,
      slot: slot.slot,
      chosen: { matchKey: chosen.match.key, ...chosen.window },
      alternatives,
    }
  })
}
