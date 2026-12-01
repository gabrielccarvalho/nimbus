import "server-only"

import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import { FOOTAGE } from "./config"
import { type StagedAsset, stageFootage } from "./media"
import type { Match } from "./plan"
import type { FootageOrigin } from "./schema"
import { firstTerms, type FootageSource } from "./sources"
import type { StockLibrary, StockVideo } from "./stock"

function originOf(library: StockLibrary, video: StockVideo): FootageOrigin {
  return {
    tier: 4,
    licence: library.licence,
    sourceUrl: video.pageUrl,
    title: null,
    channel: video.author,
    channelUrl: video.authorUrl,
    sourceStartMs: 0,
  }
}

const videoKey = (library: StockLibrary, video: StockVideo) =>
  `${library.id}:${video.id}`

function videoMatch(
  library: StockLibrary,
  video: StockVideo,
  sceneId: string
): Match {
  const key = videoKey(library, video)
  return {
    key,
    sourceKey: key,
    tier: 4,
    kind: "footage",
    sceneId,
    startMs: 0,
    endMs: video.durationMs,
    score: FOOTAGE.stockScore,
    origin: originOf(library, video),
  }
}

export function stockSource(library: StockLibrary): FootageSource {
  const videos = new Map<string, StockVideo>()
  const assets = new Map<string, Promise<StagedAsset | null>>()
  let downloads = 0

  async function stage(
    video: StockVideo,
    projectId: string,
    scratch: string,
    signal: AbortSignal
  ) {
    if (downloads >= FOOTAGE.stockDownloads) return null
    const file = path.join(scratch, `${randomUUID()}-stock.mp4`)
    try {
      await library.download(video.fileUrl, file, "video", signal)
      const staged = await stageFootage({
        projectId,
        input: file,
        startMs: 0,
        endMs: video.durationMs,
        origin: originOf(library, video),
        scratch,
        signal,
      })
      downloads++
      return staged
    } catch (error) {
      if (!(error instanceof AppError) || error.code === "CANCELLED")
        throw error
      logger.warn(
        { code: error.code, message: error.message, stock: library.id },
        "couldn't stage a stock file, dropping the candidate"
      )
      return null
    } finally {
      await rm(file, { force: true })
    }
  }

  return {
    id: "stock",

    async matches({ scenes, signal, onProgress }) {
      const cache = new Map<string, StockVideo[]>()
      const matches: Match[] = []
      let searches = 0
      let stopped = false

      async function search(term: string) {
        const cached = cache.get(term)
        if (cached) return cached
        if (stopped || searches >= FOOTAGE.stockSearches) return []
        searches++
        try {
          const result = await library.videos(term, signal)
          cache.set(term, result)
          return result
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === "EXTERNAL" || error.code === "UNAUTHORIZED")
          ) {
            stopped = true
            logger.warn(
              { code: error.code, message: error.message, stock: library.id },
              "stock search failed, skipping the rest of tier 4"
            )
            return []
          }
          throw error
        }
      }

      for (const [done, scene] of scenes.entries()) {
        let found: StockVideo[] = []
        for (const term of firstTerms(scene.searchTerms)) {
          found = await search(term)
          if (found.length) break
        }
        for (const video of found) {
          videos.set(videoKey(library, video), video)
          matches.push(videoMatch(library, video, scene.id))
        }
        onProgress(done + 1, scenes.length)
      }
      return { matches, skipped: stopped && matches.length === 0 }
    },

    async fetch({ match, windows, projectId, scratch, signal }) {
      const video = videos.get(match.sourceKey)
      if (!video) return null
      let asset = assets.get(match.sourceKey)
      if (!asset) {
        asset = stage(video, projectId, scratch, signal)
        assets.set(match.sourceKey, asset)
        asset.catch(() => assets.delete(match.sourceKey))
      }
      const staged = await asset
      if (!staged) return null
      return windows.map(() => ({ asset: staged, offsetMs: 0 }))
    },
  }
}
