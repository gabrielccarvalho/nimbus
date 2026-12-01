import "server-only"

import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import type {
  Downloader,
  SearchHit,
  Storyboard,
  VideoDetails,
} from "../downloads/downloader"
import { isYouTubeVideoId } from "../downloads/url"
import { RELAY_UNAVAILABLE } from "../relay/session"
import { runFfmpeg } from "../render/ffmpeg-runner"
import { FOOTAGE } from "./config"
import type { ContactSheet, JudgeMatch } from "./judge"
import { removeStaged, stageFootage } from "./media"
import { officialChannelsFor, type OfficialChannel } from "./official-channels"
import type { Match } from "./plan"
import type { FootageOrigin } from "./schema"
import { storyboardFrames, storyboardSheetArgs } from "./sheets"
import type { FetchedWindow, FootageSource } from "./sources"
import {
  ccSearchUrl,
  channelSearchUrl,
  isCcLicence,
  judgeOrder,
  poolQueries,
  rankPool,
} from "./youtube"

// --max-filesize doesn't apply to --download-sections, so a section's length is the cap.
const SECTION_MAX_MS = FOOTAGE.shotMaxMs + 2 * FOOTAGE.handleMs

type Pooled = { hit: SearchHit; cc: boolean; channels: OfficialChannel[] }
type Found = { origin: FootageOrigin; durationMs: number }

const relayGone = (error: unknown): error is AppError =>
  error instanceof AppError && error.message === RELAY_UNAVAILABLE

function inBounds(durationMs: number | null): durationMs is number {
  return (
    durationMs !== null &&
    durationMs >= FOOTAGE.youtubeMinVideoMs &&
    durationMs <= FOOTAGE.youtubeMaxVideoMs
  )
}

// Tier 2 needs the video's own licence, tier 3 the handle it was searched by.
function originOf(pooled: Pooled, details: VideoDetails): FootageOrigin | null {
  const handle = details.channelHandle?.toLowerCase()
  const official = pooled.channels.find(
    (channel) => channel.handle.toLowerCase() === handle
  )
  const tier =
    pooled.cc && isCcLicence(details.license) ? 2 : official ? 3 : null
  if (!tier) return null
  // A channel's id outlives its handle.
  const channelUrl = details.channelId
    ? `https://www.youtube.com/channel/${details.channelId}`
    : details.channelHandle
      ? `https://www.youtube.com/${details.channelHandle}`
      : null
  return {
    tier,
    licence: tier === 2 ? "cc_by" : "official",
    sourceUrl: `https://www.youtube.com/watch?v=${pooled.hit.videoId}`,
    title: (details.title || pooled.hit.title).slice(0, 300),
    channel: (details.channelTitle ?? official?.name)?.slice(0, 200) ?? null,
    channelUrl,
    sourceStartMs: 0,
  }
}

function toMatch(videoId: string, found: Found, judged: JudgeMatch): Match {
  return {
    key: `yt:${videoId}`,
    sourceKey: videoId,
    tier: found.origin.tier,
    kind: "footage",
    sceneId: judged.sceneId,
    startMs: judged.startMs,
    endMs: judged.endMs,
    score: judged.score,
    origin: found.origin,
  }
}

export function youtubeSource(
  downloader: Downloader,
  options: { relayed: boolean }
): FootageSource {
  const videos = new Map<string, Found>()
  const downloaded = new Set<string>()
  let relayDown = false

  async function storyboardSheet(
    storyboard: Storyboard,
    durationMs: number,
    dir: string,
    signal: AbortSignal
  ): Promise<ContactSheet> {
    const frames = storyboardFrames(storyboard, FOOTAGE.sheetFrames)
    const used = [...new Set(frames.map((frame) => frame.sheet))]
    const sheets: string[] = []
    for (const sheet of used) {
      const file = path.join(dir, `${randomUUID()}.jpg`)
      await writeFile(
        file,
        await downloader.fetchImage(storyboard.sheets[sheet]!.url, signal)
      )
      sheets.push(file)
    }
    const output = path.join(dir, `${randomUUID()}-sheet.jpg`)
    await runFfmpeg(
      storyboardSheetArgs({
        sheets,
        storyboard,
        picks: frames.map((frame) => ({
          sheet: used.indexOf(frame.sheet),
          index: frame.index,
        })),
        output,
      }),
      { signal }
    )
    return {
      image: await readFile(output),
      frames: frames.map((frame) => frame.atMs),
      startMs: 0,
      endMs: durationMs,
    }
  }

  return {
    id: "youtube",

    async matches({
      project,
      scenes,
      scratch,
      signal,
      judge,
      vision,
      onProgress,
    }) {
      if (!judge || scenes.length === 0) return { matches: [], skipped: false }
      const { topic } = project.brief
      const top = poolQueries(scenes, topic, 2)
      const searches = [
        ...poolQueries(
          scenes,
          topic,
          Math.floor(FOOTAGE.youtubeSearches / 2)
        ).map((query) => ({ url: ccSearchUrl(query), channel: null })),
        ...officialChannelsFor(topic).flatMap((channel) =>
          top.map((query) => ({
            url: channelSearchUrl(channel.handle, query),
            channel,
          }))
        ),
      ].slice(0, FOOTAGE.youtubeSearches)

      const pool = new Map<string, Pooled>()
      for (const { url, channel } of searches) {
        let hits: SearchHit[]
        try {
          hits = await downloader.listing(url, FOOTAGE.youtubePerSearch, signal)
        } catch (error) {
          if (relayGone(error)) {
            relayDown = true
            logger.warn("the relay didn't answer, skipping YouTube footage")
            return { matches: [], skipped: true }
          }
          if (!(error instanceof AppError) || error.code === "CANCELLED")
            throw error
          logger.warn(
            { code: error.code, message: error.message },
            "couldn't search YouTube for footage, skipping the search"
          )
          continue
        }
        for (const hit of hits) {
          if (!inBounds(hit.durationMs) || !isYouTubeVideoId(hit.videoId))
            continue
          const pooled = pool.get(hit.videoId) ?? {
            hit,
            cc: false,
            channels: [],
          }
          if (channel) pooled.channels.push(channel)
          else pooled.cc = true
          pool.set(hit.videoId, pooled)
        }
      }

      const order = judgeOrder(
        rankPool(
          scenes,
          [...pool.values()].map((pooled) => pooled.hit)
        )
      )
      const total = Math.min(order.length, vision.left)
      const byId = new Map(scenes.map((scene) => [scene.id, scene]))
      const matches: Match[] = []
      let calls = 0
      const dir = await mkdtemp(path.join(scratch, "youtube-"))
      try {
        for (const { videoId, sceneIds } of order) {
          if (vision.left === 0) break
          const pooled = pool.get(videoId)!
          let found: Found
          let sheet: ContactSheet
          try {
            const details = await downloader.details(videoId, signal)
            const origin = originOf(pooled, details)
            const durationMs = details.durationMs ?? pooled.hit.durationMs
            if (!origin || !details.storyboard || !inBounds(durationMs))
              continue
            found = { origin, durationMs }
            sheet = await storyboardSheet(
              details.storyboard,
              durationMs,
              dir,
              signal
            )
          } catch (error) {
            if (relayGone(error)) {
              relayDown = true
              logger.warn(
                "the relay stopped answering, skipping YouTube footage"
              )
              return { matches: [], skipped: true }
            }
            if (!(error instanceof AppError) || error.code === "CANCELLED")
              throw error
            logger.warn(
              { code: error.code, message: error.message, videoId },
              "couldn't read a YouTube video's storyboard, skipping it"
            )
            continue
          }
          if (!vision.take()) break
          calls++
          try {
            const judged = await judge.judge(
              {
                title: found.origin.title ?? pooled.hit.title,
                sheet,
                scenes: sceneIds.map((sceneId) => {
                  const { visual, narration } = byId.get(sceneId)!
                  return { sceneId, visual, narration }
                }),
              },
              signal
            )
            if (judged.length) videos.set(videoId, found)
            for (const match of judged)
              matches.push(toMatch(videoId, found, match))
          } catch (error) {
            if (error instanceof AppError && error.code === "CANCELLED")
              throw error
            logger.warn(
              {
                message: error instanceof Error ? error.message : String(error),
                judge: judge.id,
              },
              "couldn't judge a YouTube video's storyboard, skipping it"
            )
          }
          onProgress(calls, total)
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
      return { matches, skipped: relayDown }
    },

    async fetch({ match, windows, projectId, scratch, signal }) {
      const video = videos.get(match.sourceKey)
      if (!video || relayDown) return null
      const ranges = windows.map(({ startMs, endMs }) => ({
        startMs: Math.max(0, startMs - FOOTAGE.handleMs),
        endMs: Math.min(video.durationMs, endMs + FOOTAGE.handleMs),
      }))
      if (
        ranges.some(
          ({ startMs, endMs }) =>
            !Number.isInteger(startMs) ||
            !Number.isInteger(endMs) ||
            startMs >= endMs ||
            endMs - startMs > SECTION_MAX_MS
        )
      ) {
        return null
      }
      if (!downloaded.has(match.sourceKey)) {
        if (downloaded.size >= FOOTAGE.youtubeDownloads) return null
        downloaded.add(match.sourceKey)
      }

      const dir = path.join(scratch, "youtube-sections")
      const fetched: FetchedWindow[] = []
      try {
        for (const range of ranges) {
          const section = await downloader.downloadSection({
            videoId: match.sourceKey,
            ...range,
            dir,
            signal,
          })
          try {
            const asset = await stageFootage({
              projectId,
              input: section.file,
              startMs: range.startMs - section.offsetMs,
              endMs: range.endMs - section.offsetMs,
              origin: { ...video.origin, sourceStartMs: range.startMs },
              scratch,
              signal,
            })
            fetched.push({ asset, offsetMs: range.startMs })
          } finally {
            // The relay keeps one whole file per video for the run's later windows.
            if (!options.relayed) await rm(section.file, { force: true })
          }
        }
        return fetched
      } catch (error) {
        await removeStaged(fetched.map((window) => window.asset))
        if (error instanceof AppError && error.code === "CANCELLED") {
          await rm(dir, { recursive: true, force: true })
          throw error
        }
        if (!(error instanceof AppError)) throw error
        if (relayGone(error)) relayDown = true
        logger.warn(
          {
            code: error.code,
            message: error.message,
            videoId: match.sourceKey,
          },
          "couldn't fetch YouTube footage, dropping the candidate"
        )
        return null
      }
    },
  }
}
