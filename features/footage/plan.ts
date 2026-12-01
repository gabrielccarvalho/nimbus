import type { VoicedScene } from "../ai/schema"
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
  kind: "footage" | "still"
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
  if (match.kind === "still") return { startMs: 0, endMs: length }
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
  const usedStills = new Set<string>()

  return slots.map((slot) => {
    const length = slot.endMs - slot.startMs
    const eligible = matches
      .filter(
        (match) =>
          match.sceneId === slot.sceneId &&
          !excluded?.has(match.key) &&
          match.score >= FOOTAGE.matchThreshold &&
          !(match.kind === "still" && usedStills.has(match.key)) &&
          (match.kind === "still" || match.endMs - match.startMs >= length)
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
      ({ match }) =>
        match.kind === "still" ||
        (usedMs.get(match.sourceKey) ?? 0) + length <= shareMs
    )
    if (!chosen) {
      return {
        sceneId: slot.sceneId,
        slot: slot.slot,
        chosen: null,
        alternatives: [],
      }
    }

    if (chosen.match.kind === "still") usedStills.add(chosen.match.key)
    else {
      const key = chosen.match.sourceKey
      usedRanges.set(key, [...(usedRanges.get(key) ?? []), chosen.window])
      usedMs.set(key, (usedMs.get(key) ?? 0) + length)
    }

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
