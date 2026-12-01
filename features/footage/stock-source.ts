import "server-only"

import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"

import { FOOTAGE } from "./config"
import { type StagedAsset, stageFootage, stageStill } from "./media"
import type { Match } from "./plan"
import type { FootageOrigin } from "./schema"
import type { FootageSource } from "./sources"
import type { StockLibrary, StockPhoto, StockVideo } from "./stock"

const PHOTO_SCORE = Number((FOOTAGE.stockScore - 0.05).toFixed(2))

type Item =
  { kind: "footage"; video: StockVideo } | { kind: "still"; photo: StockPhoto }

function originOf(item: StockVideo | StockPhoto): FootageOrigin {
  return {
    tier: 4,
    licence: "pexels",
    sourceUrl: item.pageUrl,
    title: null,
    channel: item.author,
    channelUrl: item.authorUrl,
    sourceStartMs: 0,
  }
}

function videoMatch(video: StockVideo, sceneId: string): Match {
  const key = `pexels:${video.id}`
  return {
    key,
    sourceKey: key,
    tier: 4,
    kind: "footage",
    sceneId,
    startMs: 0,
    endMs: video.durationMs,
    score: FOOTAGE.stockScore,
    origin: originOf(video),
  }
}

function photoMatch(photo: StockPhoto, sceneId: string): Match {
  const key = `pexels-photo:${photo.id}`
  return {
    key,
    sourceKey: key,
    tier: 4,
    kind: "still",
    sceneId,
    startMs: 0,
    endMs: FOOTAGE.shotMaxMs,
    score: PHOTO_SCORE,
    origin: originOf(photo),
  }
}

function termsOf(searchTerms: readonly string[]) {
  return searchTerms
    .slice(0, 2)
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean)
}

export function stockSource(library: StockLibrary): FootageSource {
  const items = new Map<string, Item>()
  const assets = new Map<string, Promise<StagedAsset>>()
  let downloads = 0

  async function stage(
    item: Item,
    projectId: string,
    scratch: string,
    signal: AbortSignal
  ) {
    if (downloads >= FOOTAGE.stockDownloads) {
      throw new AppError(
        "EXTERNAL",
        "This AI video reached its stock footage download limit",
        { retryable: false }
      )
    }
    downloads++
    const file = path.join(
      scratch,
      `${randomUUID()}-stock.${item.kind === "footage" ? "mp4" : "jpg"}`
    )
    try {
      if (item.kind === "footage") {
        await library.download(item.video.fileUrl, file, signal)
        return await stageFootage({
          projectId,
          input: file,
          startMs: 0,
          endMs: item.video.durationMs,
          origin: originOf(item.video),
          scratch,
          signal,
        })
      }
      await library.download(item.photo.fileUrl, file, signal)
      return await stageStill({
        projectId,
        image: file,
        origin: originOf(item.photo),
        scratch,
        signal,
      })
    } finally {
      await rm(file, { force: true })
    }
  }

  return {
    id: "stock",

    async matches({ scenes, signal, onProgress }) {
      const videoCache = new Map<string, StockVideo[]>()
      const photoCache = new Map<string, StockPhoto[]>()
      const matches: Match[] = []
      let searches = 0
      let stopped = false

      async function search<T>(
        cache: Map<string, T[]>,
        term: string,
        run: () => Promise<T[]>
      ) {
        const cached = cache.get(term)
        if (cached) return cached
        if (stopped || searches >= FOOTAGE.stockSearches) return []
        searches++
        try {
          const result = await run()
          cache.set(term, result)
          return result
        } catch (error) {
          if (error instanceof AppError && error.code === "EXTERNAL") {
            stopped = true
            return []
          }
          throw error
        }
      }

      for (const [done, scene] of scenes.entries()) {
        const terms = termsOf(scene.searchTerms)
        let videos: StockVideo[] = []
        for (const term of terms) {
          videos = await search(videoCache, term, () =>
            library.videos(term, signal)
          )
          if (videos.length) break
        }
        if (videos.length) {
          for (const video of videos) {
            items.set(`pexels:${video.id}`, { kind: "footage", video })
            matches.push(videoMatch(video, scene.id))
          }
        } else {
          for (const term of terms) {
            const photos = await search(photoCache, term, () =>
              library.photos(term, signal)
            )
            for (const photo of photos) {
              items.set(`pexels-photo:${photo.id}`, { kind: "still", photo })
              matches.push(photoMatch(photo, scene.id))
            }
            if (photos.length) break
          }
        }
        onProgress(done + 1, scenes.length)
      }
      return { matches, skipped: stopped && matches.length === 0 }
    },

    async fetch({ match, windows, projectId, scratch, signal }) {
      const item = items.get(match.sourceKey)
      if (!item) {
        throw new AppError("NOT_FOUND", "That stock footage wasn't searched")
      }
      let asset = assets.get(match.sourceKey)
      if (!asset) {
        asset = stage(item, projectId, scratch, signal)
        assets.set(match.sourceKey, asset)
        asset.catch(() => assets.delete(match.sourceKey))
      }
      const staged = await asset
      return windows.map(() => ({ asset: staged, offsetMs: 0 }))
    },
  }
}
