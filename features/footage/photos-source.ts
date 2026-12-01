import "server-only"

import { FOOTAGE } from "./config"
import { firstTerms } from "./sources"
import type { StillCandidate, StillSource } from "./still-sources"
import type { StockLibrary, StockPhoto } from "./stock"

// Narrower than this, a 16:9 crop is upscaled past what still looks sharp.
// The slack covers sizes the providers round when they resize (6000×3370 → 1280×719).
const ROUNDING_PX = 2

const cropsClean = (photo: StockPhoto) =>
  Math.min(photo.width, (photo.height * 16) / 9) + ROUNDING_PX >=
  FOOTAGE.photoMinCropWidth

const landscape = (photo: StockPhoto) => (photo.width > photo.height ? 0 : 1)

export function photosSource(library: StockLibrary): StillSource {
  const searched = new Map<string, StockPhoto[]>()
  const photos = new Map<string, StockPhoto>()
  let searches = 0

  async function search(term: string, signal: AbortSignal) {
    const cached = searched.get(term)
    if (cached) return cached
    if (searches >= FOOTAGE.photoSearches) return []
    searches++
    const found = (await library.photos(term, signal))
      .filter(cropsClean)
      .sort((a, b) => landscape(a) - landscape(b))
    searched.set(term, found)
    return found
  }

  function toCandidate(photo: StockPhoto): StillCandidate {
    const key = `${library.id}-photo:${photo.id}`
    photos.set(key, photo)
    return {
      key,
      previewUrl: photo.previewUrl,
      origin: {
        tier: 5,
        licence: library.licence,
        sourceUrl: photo.pageUrl,
        title: null,
        channel: photo.author,
        channelUrl: photo.authorUrl,
        sourceStartMs: null,
        sourceKey: key,
      },
    }
  }

  const photoOf = (candidate: StillCandidate) => {
    const photo = photos.get(candidate.key)
    if (!photo) throw new Error(`Unknown photo ${candidate.key}`)
    return photo
  }

  return {
    id: "photos",

    async candidates(scene, signal) {
      for (const term of firstTerms(scene.searchTerms)) {
        const found = await search(term, signal)
        if (found.length) {
          return found.slice(0, FOOTAGE.stillCandidates).map(toCandidate)
        }
      }
      return []
    },

    download: (candidate, file, signal) =>
      library.download(photoOf(candidate).fileUrl, file, "image", signal),

    downloadPreview: (candidate, file, signal) =>
      library.download(candidate.previewUrl, file, "image", signal),
  }
}
