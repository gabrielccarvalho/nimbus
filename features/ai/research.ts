import "server-only"

import { rm } from "node:fs/promises"
import path from "node:path"

import type { Db } from "@/lib/db"
import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import type { Downloader } from "../downloads/downloader"
import type { ResearchDetail } from "../pipeline/detail"
import { throwIfAborted } from "../pipeline/steps/common"
import { withGoogleToken } from "../publishing/google-token"
import { LIST_UNITS, pacificDay } from "../publishing/quota"
import { publishingRepository } from "../publishing/repository"
import type { PublicVideo, YouTubeClient } from "../publishing/youtube"
import { channelMedian, OUTLIER, scoreOutliers } from "./outliers"
import type { AiBrief, Angle, Outlier } from "./schema"
import { RESEARCH_CHANNEL_MESSAGE, type AiProject } from "./service"
import type { AiWriter } from "./writer"

export const RESEARCH = {
  perQuery: 25,
  maxQueries: 5,
  maxVideos: 150,
  maxChannels: 15,
  captionsFor: 5,
} as const

const IDS_PER_CALL = 50

// Retrying before the reset would only spend Claude and yt-dlp calls again.
const quotaSpent = () =>
  new AppError(
    "CONFLICT",
    "Today's YouTube quota is used up. Research again after the reset.",
    { retryable: false }
  )

export type ResearchContext = {
  db: Db
  project: AiProject
  downloader: Downloader
  youtube: YouTubeClient
  writer: AiWriter
  scratch: string
  signal: AbortSignal
  report: (detail: ResearchDetail, progress: number) => void
}

function researchQueries(brief: AiBrief, suggested: string[]) {
  const seen = new Set<string>()
  const queries: string[] = []
  for (const candidate of [brief.topic, brief.angle, ...suggested]) {
    const query = candidate?.trim()
    if (!query || seen.has(query.toLowerCase())) continue
    seen.add(query.toLowerCase())
    queries.push(query)
  }
  return queries.slice(0, RESEARCH.maxQueries)
}

const batches = <T>(items: readonly T[]) =>
  Array.from({ length: Math.ceil(items.length / IDS_PER_CALL) }, (_, i) =>
    items.slice(i * IDS_PER_CALL, (i + 1) * IDS_PER_CALL)
  )

export async function runResearch({
  db,
  project,
  downloader,
  youtube,
  writer,
  scratch,
  signal,
  report,
}: ResearchContext): Promise<{
  queries: string[]
  outliers: Outlier[]
  angles: Angle[]
}> {
  const { brief } = project
  const publishing = publishingRepository(db)
  const channel = project.workspaceId
    ? await publishing.getChannel(project.workspaceId)
    : undefined
  if (!channel) throw new AppError("UNAUTHORIZED", RESEARCH_CHANNEL_MESSAGE)

  const listCall = async <T>(call: (token: string) => Promise<T>) => {
    const booked = await publishing.spendQuota({
      day: pacificDay(new Date()),
      workspaceId: project.workspaceId,
      kind: "list",
      units: LIST_UNITS,
      budget: getEnv().YOUTUBE_DAILY_QUOTA,
    })
    if (!booked) throw quotaSpent()
    try {
      return await withGoogleToken(db, channel, call)
    } catch (error) {
      if (error instanceof AppError && error.cause === "quota") {
        throw quotaSpent()
      }
      throw error
    }
  }

  const videoStats = async (ids: readonly string[]) => {
    const videos: PublicVideo[] = []
    for (const batch of batches(ids)) {
      videos.push(
        ...(await listCall((token) => youtube.publicVideos(token, batch)))
      )
    }
    return videos
  }

  const queries = researchQueries(brief, await writer.queries(brief, signal))
  const searching = (done: number) =>
    report(
      { kind: "research", phase: "searching", done, total: queries.length },
      5 + (30 * done) / queries.length
    )
  searching(0)
  const hits: string[] = []
  for (const [index, query] of queries.entries()) {
    const found = await downloader.search(query, RESEARCH.perQuery, signal)
    hits.push(...found.map((hit) => hit.videoId))
    searching(index + 1)
  }
  throwIfAborted(signal)

  const videos = await videoStats(
    [...new Set(hits)].slice(0, RESEARCH.maxVideos)
  )
  const hitsPerChannel = new Map<string, number>()
  for (const video of videos) {
    hitsPerChannel.set(
      video.channelId,
      (hitsPerChannel.get(video.channelId) ?? 0) + 1
    )
  }
  const channelIds = [...hitsPerChannel]
    .sort((a, b) => b[1] - a[1])
    .slice(0, RESEARCH.maxChannels)
    .map(([channelId]) => channelId)
  const stats = (done: number) =>
    report(
      { kind: "research", phase: "stats", done, total: channelIds.length },
      35 + (25 * done) / Math.max(1, channelIds.length)
    )
  stats(0)
  const channels = []
  for (const batch of batches(channelIds)) {
    channels.push(
      ...(await listCall((token) => youtube.channelsById(token, batch)))
    )
  }
  const uploads = new Map<string, string[]>()
  for (const [index, { channelId, uploadsPlaylistId }] of channels.entries()) {
    if (uploadsPlaylistId) {
      const page = await listCall((token) =>
        youtube.playlistPage(token, uploadsPlaylistId, null)
      )
      uploads.set(
        channelId,
        page.items.slice(0, OUTLIER.recentUploads).map((item) => item.videoId)
      )
    }
    stats(index + 1)
  }
  const known = new Map(videos.map((video) => [video.videoId, video]))
  const unknown = [...new Set([...uploads.values()].flat())].filter(
    (id) => !known.has(id)
  )
  for (const video of await videoStats(unknown)) known.set(video.videoId, video)
  throwIfAborted(signal)

  const now = new Date()
  const medians = new Map(
    [...uploads].map(([channelId, ids]) => [
      channelId,
      channelMedian(
        ids.flatMap((id) => known.get(id) ?? []),
        now
      ),
    ])
  )
  const scored = scoreOutliers(videos, medians, now)
  if (scored.length === 0) {
    throw new AppError(
      "VALIDATION",
      "YouTube has no long videos on this topic yet. Try a broader topic."
    )
  }

  const captioned = scored.slice(0, RESEARCH.captionsFor)
  const outliers: Outlier[] = []
  for (const [index, outlier] of captioned.entries()) {
    report(
      {
        kind: "research",
        phase: "captions",
        done: index,
        total: captioned.length,
      },
      60 + (15 * index) / captioned.length
    )
    // captions reads the first .vtt in its directory, so each video gets its own.
    const dir = path.join(scratch, "captions", String(index))
    let opening: string | null = null
    try {
      opening = await downloader.captions(
        outlier.videoId,
        brief.language,
        dir,
        signal
      )
    } catch (error) {
      throwIfAborted(signal)
      logger.warn(
        { err: error, projectId: project.id, videoId: outlier.videoId },
        "couldn't read the video's captions"
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    outliers.push({ ...outlier, opening })
  }
  outliers.push(...scored.slice(captioned.length))

  report({ kind: "research", phase: "angles", done: 0, total: 1 }, 75)
  const found = new Set(outliers.map((outlier) => outlier.videoId))
  const angles = (await writer.angles({ brief, outliers }, signal))
    .map((angle) => ({
      ...angle,
      evidence: angle.evidence.filter((id) => found.has(id)),
    }))
    .filter((angle) => angle.evidence.length > 0)
  if (angles.length === 0) {
    throw new AppError(
      "EXTERNAL",
      "Claude's angles didn't cite the videos found"
    )
  }
  report({ kind: "research", phase: "angles", done: 1, total: 1 }, 95)
  return { queries, outliers, angles }
}
