import "server-only"

import type { CommonsFile, CommonsLibrary } from "./commons"
import { FOOTAGE } from "./config"
import { firstTerms } from "./sources"
import type { StillCandidate, StillSource } from "./still-sources"

export function commonsSource(library: CommonsLibrary): StillSource {
  const searched = new Map<string, CommonsFile[]>()
  const files = new Map<string, CommonsFile>()
  let searches = 0

  async function search(term: string, signal: AbortSignal) {
    const cached = searched.get(term)
    if (cached) return cached
    if (searches >= FOOTAGE.commonsSearches) return []
    searches++
    const found = await library.search(term, signal)
    searched.set(term, found)
    return found
  }

  function toCandidate(file: CommonsFile): StillCandidate {
    const key = `commons:${file.pageId}`
    files.set(key, file)
    return {
      key,
      previewUrl: file.previewUrl,
      origin: {
        tier: 5,
        licence: "commons",
        sourceUrl: file.pageUrl,
        title: file.title.replace(/^File:/, ""),
        channel: file.artist.name || null,
        channelUrl: file.artist.url,
        sourceStartMs: null,
        sourceKey: key,
        licenceName: file.licence.name,
        ...(file.licence.url ? { licenceUrl: file.licence.url } : {}),
      },
    }
  }

  const fileOf = (candidate: StillCandidate) => {
    const file = files.get(candidate.key)
    if (!file) throw new Error(`Unknown Commons file ${candidate.key}`)
    return file
  }

  return {
    id: "commons",

    async candidates(scene, signal) {
      for (const term of firstTerms(scene.searchTerms)) {
        const found = await search(term, signal)
        if (found.length) {
          return found.slice(0, FOOTAGE.stillCandidates).map(toCandidate)
        }
      }
      return []
    },

    async download(candidate, file, signal) {
      const link = await library.fileUrl(fileOf(candidate).title, signal)
      await library.download(link, file, signal)
    },

    downloadPreview: (candidate, file, signal) =>
      library.download(candidate.previewUrl, file, signal),
  }
}
