import type { Scene } from "../ai/schema"
import type { SearchHit } from "../downloads/downloader"
import { searchTokens } from "./own-media"
import type { Assignment, Match, ShotSlot } from "./plan"

export const CC_FILTER = "EgIwAQ%253D%253D"

export function ccSearchUrl(query: string) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=${CC_FILTER}`
}

export function channelSearchUrl(handle: string, query: string) {
  return `https://www.youtube.com/${handle}/search?query=${encodeURIComponent(query)}`
}

export function poolQueries(
  scenes: readonly Scene[],
  topic: string,
  max: number
): string[] {
  const counts = new Map<string, number>()
  for (const scene of scenes) {
    const terms = new Set(
      scene.searchTerms.map((term) => term.trim().toLowerCase())
    )
    for (const term of terms) {
      if (term) counts.set(term, (counts.get(term) ?? 0) + 1)
    }
  }
  const first = topic.trim()
  counts.delete(first.toLowerCase())
  const ranked = [...counts.entries()]
    .sort(([, a], [, b]) => b - a)
    .map(([term]) => term)
  return (first ? [first, ...ranked] : ranked).slice(0, Math.max(0, max))
}

export function rankPool(
  scenes: readonly Scene[],
  pool: readonly SearchHit[],
  perScene = 3
): Map<string, string[]> {
  const titles = pool.map((hit) => new Set(searchTokens(hit.title)))
  const wanted = new Map<string, Set<string>>()
  for (const scene of scenes) {
    const tokens = new Set(
      searchTokens([...scene.searchTerms, scene.visual].join(" "))
    )
    pool
      .map((hit, i) => ({
        hit,
        shared: [...tokens].filter((token) => titles[i]!.has(token)).length,
      }))
      .filter(({ shared }) => shared > 0)
      .sort((a, b) => b.shared - a.shared)
      .slice(0, perScene)
      .forEach(({ hit }) => {
        const sceneIds = wanted.get(hit.videoId) ?? new Set<string>()
        sceneIds.add(scene.id)
        wanted.set(hit.videoId, sceneIds)
      })
  }
  const ranked = new Map<string, string[]>()
  for (const hit of pool) {
    const sceneIds = wanted.get(hit.videoId)
    if (sceneIds && !ranked.has(hit.videoId)) {
      ranked.set(
        hit.videoId,
        scenes.flatMap((scene) => (sceneIds.has(scene.id) ? [scene.id] : []))
      )
    }
  }
  return ranked
}

export function judgeOrder(
  ranked: ReadonlyMap<string, readonly string[]>
): { videoId: string; sceneIds: string[] }[] {
  return [...ranked.entries()]
    .map(([videoId, sceneIds]) => ({ videoId, sceneIds: [...sceneIds] }))
    .sort((a, b) => b.sceneIds.length - a.sceneIds.length)
}

// YouTube offers CC BY only; anything narrower isn't ours to reuse.
export function isCcLicence(license: string | null) {
  return (
    license !== null && /^creative commons attribution(?![-\w])/i.test(license)
  )
}

const fromYouTube = (tier: number | undefined) => tier === 2 || tier === 3

export function pendingSlots(input: {
  slots: readonly ShotSlot[]
  planned: readonly Assignment[]
  final: readonly Assignment[]
  matchesByKey: ReadonlyMap<string, Match>
  youtubeSkipped: boolean
}): Set<string> {
  const { slots, planned, final, matchesByKey, youtubeSkipped } = input
  const tierIn = (assignments: readonly Assignment[], slot: ShotSlot) => {
    const chosen = assignments.find(
      (assignment) =>
        assignment.sceneId === slot.sceneId && assignment.slot === slot.slot
    )?.chosen
    return chosen ? matchesByKey.get(chosen.matchKey)?.tier : undefined
  }
  return new Set(
    slots
      .filter((slot) => {
        const got = tierIn(final, slot)
        if (got === 1 || fromYouTube(got)) return false
        return youtubeSkipped || fromYouTube(tierIn(planned, slot))
      })
      .map((slot) => `${slot.sceneId}:${slot.slot}`)
  )
}
