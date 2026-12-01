import type { Scene } from "../ai/schema"
import type { Segment } from "../transcription/schema"
import { FOOTAGE } from "./config"

export type OwnTranscript = {
  projectId: string
  name: string
  durationMs: number
  segments: readonly Segment[]
}

export type OwnMoment = {
  projectId: string
  startMs: number
  endMs: number
  sceneIds: string[]
  hits: number
}

export function searchTokens(text: string): string[] {
  const words = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[a-z]+|\d+/g)
  return (words ?? []).filter((word) => word.length >= 3 || /\d/.test(word))
}

function momentAround(
  { startMs, endMs }: Segment,
  durationMs: number
): { startMs: number; endMs: number } {
  const length = Math.min(
    Math.max(endMs - startMs, FOOTAGE.shotMaxMs),
    FOOTAGE.ownMomentMaxMs,
    durationMs
  )
  const start = Math.round((startMs + endMs - length) / 2)
  const clamped = Math.max(0, Math.min(start, durationMs - length))
  return { startMs: clamped, endMs: clamped + length }
}

function momentsOf(
  scenes: readonly { id: string; terms: string[][] }[],
  source: OwnTranscript
): OwnMoment[] {
  const found: OwnMoment[] = []
  for (const segment of source.segments) {
    const tokens = new Set(searchTokens(segment.text))
    const sceneIds: string[] = []
    let hits = 0
    for (const scene of scenes) {
      const matched = scene.terms.filter((term) =>
        term.every((token) => tokens.has(token))
      ).length
      if (matched === 0) continue
      sceneIds.push(scene.id)
      hits += matched
    }
    if (hits === 0) continue
    found.push({
      projectId: source.projectId,
      ...momentAround(segment, source.durationMs),
      sceneIds,
      hits,
    })
  }
  found.sort((a, b) => a.startMs - b.startMs)

  const merged: OwnMoment[] = []
  for (const moment of found) {
    const last = merged.at(-1)
    if (
      last &&
      moment.startMs < last.endMs &&
      Math.max(last.endMs, moment.endMs) - last.startMs <=
        FOOTAGE.ownMomentMaxMs
    ) {
      last.endMs = Math.max(last.endMs, moment.endMs)
      last.sceneIds = [...new Set([...last.sceneIds, ...moment.sceneIds])]
      last.hits += moment.hits
    } else {
      merged.push({ ...moment })
    }
  }
  return merged
}

export function findOwnMoments(
  scenes: readonly Scene[],
  sources: readonly OwnTranscript[],
  perScene = 3
): OwnMoment[] {
  const searchable = scenes.map((scene) => ({
    id: scene.id,
    terms: scene.searchTerms
      .map(searchTokens)
      .filter((term) => term.length > 0),
  }))
  // Stable, so ties stay in source order, then in time.
  const ranked = sources
    .flatMap((source) => momentsOf(searchable, source))
    .sort((a, b) => b.hits - a.hits)

  const kept = new Map<string, number>()
  return ranked.flatMap((moment) => {
    const sceneIds = moment.sceneIds.filter(
      (id) => (kept.get(id) ?? 0) < perScene
    )
    if (sceneIds.length === 0) return []
    for (const id of sceneIds) kept.set(id, (kept.get(id) ?? 0) + 1)
    return [{ ...moment, sceneIds }]
  })
}
