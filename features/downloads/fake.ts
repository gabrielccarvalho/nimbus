import { copyFile, mkdir, stat } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"

import { fakeJpeg } from "../footage/fake-jpeg"
import type {
  DownloadInput,
  Downloader,
  SearchHit,
  SectionInput,
  VideoDetails,
  VideoInfo,
} from "./downloader"
import {
  FAKE_SEARCH_HITS,
  FAKE_SHORT_SUFFIX,
  findsOnlyShorts,
} from "./fake-search"

const FAKE_HEATMAP = Array.from({ length: 20 }, (_, i) => ({
  startMs: i * 1000,
  endMs: (i + 1) * 1000,
  value: i === 12 ? 1 : 0.2,
}))

const CC_FILTER = "sp=EgIwAQ"
const CC_LICENSE = "Creative Commons Attribution license (reuse allowed)"
const FAKE_FOOTAGE_MS = 20_000

const footageHit = (videoId: string, title: string): SearchHit => ({
  videoId,
  title,
  channelId: `UC-${videoId}`,
  channelTitle: title,
  durationMs: FAKE_FOOTAGE_MS,
  views: null,
})

export class FakeDownloader implements Downloader {
  readonly id = "fake"

  constructor(private readonly file: string | undefined) {}

  async info(url: string): Promise<VideoInfo> {
    if (url.includes("private")) {
      throw new AppError("VALIDATION", "This video is private")
    }
    return {
      title: "Imported recording",
      language: null,
      durationMs: null,
      isLive: url.includes("live"),
      approxBytes: null,
      thumbnailUrl: null,
      heatmap: url.includes("heatmap") ? FAKE_HEATMAP : [],
    }
  }

  async search(query: string): Promise<SearchHit[]> {
    const suffix = findsOnlyShorts(query) ? FAKE_SHORT_SUFFIX : ""
    return FAKE_SEARCH_HITS.map((hit) => ({
      ...hit,
      videoId: `${hit.videoId}${suffix}`,
      title: `${query}: ${hit.title}`,
    }))
  }

  async captions(videoId: string) {
    return `Fake opening for ${videoId}`
  }

  async listing(url: string): Promise<SearchHit[]> {
    const { searchParams } = new URL(url)
    const query = searchParams.get("search_query") ?? searchParams.get("query")
    return url.includes(CC_FILTER)
      ? [1, 2, 3].map((n) =>
          footageHit(`yt-cc-${n}`, `${query}: Fake CC footage ${n}`)
        )
      : [1, 2].map((n) =>
          footageHit(`yt-official-${n}`, `${query}: Fake official footage ${n}`)
        )
  }

  async details(videoId: string): Promise<VideoDetails> {
    const official = videoId.startsWith("yt-official-")
    return {
      videoId,
      title: `Fake footage ${videoId}`,
      durationMs: FAKE_FOOTAGE_MS,
      channelId: `UC-${videoId}`,
      channelHandle: official ? "@RockstarGames" : null,
      channelTitle: official ? "Rockstar Games" : "Fake Creator",
      license: videoId.startsWith("yt-cc-") ? CC_LICENSE : null,
      storyboard: {
        width: 160,
        height: 90,
        columns: 5,
        rows: 5,
        fps: 0.5,
        sheets: [
          {
            url: "https://i.ytimg.com/sb/fake/0.jpg",
            durationMs: FAKE_FOOTAGE_MS,
          },
        ],
      },
    }
  }

  fetchImage() {
    return fakeJpeg(800, 450)
  }

  async downloadSection({ videoId, dir, signal }: SectionInput) {
    return {
      file: await this.copy(dir, `yt-${videoId}`, signal),
      offsetMs: 0,
    }
  }

  async download({ dir, signal, onProgress }: DownloadInput) {
    const target = await this.copy(dir, "source", signal)
    const { size } = await stat(target)
    onProgress?.({
      percent: 100,
      downloadedBytes: size,
      totalBytes: size,
      bytesPerSecond: null,
      etaSeconds: null,
    })
    return target
  }

  private async copy(dir: string, name: string, signal?: AbortSignal) {
    if (!this.file) {
      throw new AppError(
        "DEPENDENCY_MISSING",
        "Set FAKE_DOWNLOAD_FILE to use the fake downloader"
      )
    }
    if (signal?.aborted)
      throw new AppError("CANCELLED", "Download was cancelled")
    await mkdir(dir, { recursive: true })
    const target = path.join(dir, `${name}${path.extname(this.file)}`)
    await copyFile(this.file, target)
    return target
  }
}
