import type { AudiencePoint } from "../analysis/schema"

export type VideoInfo = {
  title: string
  language: string | null
  durationMs: number | null
  isLive: boolean
  approxBytes: number | null
  thumbnailUrl: string | null
  heatmap: AudiencePoint[]
}

export type SearchHit = {
  videoId: string
  title: string
  channelId: string
  channelTitle: string
  durationMs: number | null
  views: number | null
}

export type Storyboard = {
  width: number
  height: number
  columns: number
  rows: number
  fps: number
  sheets: { url: string; durationMs: number }[]
}

export type VideoDetails = {
  videoId: string
  title: string
  durationMs: number | null
  channelId: string | null
  channelHandle: string | null
  channelTitle: string | null
  license: string | null
  storyboard: Storyboard | null
}

// File time 0 is source time offsetMs.
export type SectionFile = { file: string; offsetMs: number }

export type SectionInput = {
  videoId: string
  startMs: number
  endMs: number
  dir: string
  signal?: AbortSignal
}

export type DownloadInput = {
  url: string
  dir: string
  maxBytes: number
  signal?: AbortSignal
  onProgress?: (progress: DownloadProgress) => void
  onWaiting?: (waiting: boolean) => void
}

export type DownloadProgress = {
  percent: number
  downloadedBytes: number
  totalBytes: number | null
  bytesPerSecond: number | null
  etaSeconds: number | null
}

export interface Downloader {
  readonly id: string
  info(
    url: string,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ): Promise<VideoInfo>
  download(input: DownloadInput): Promise<string>
  search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ): Promise<SearchHit[]>
  // The captions' opening as plain text, or null when the video has none.
  captions(
    videoId: string,
    language: string,
    dir: string,
    signal?: AbortSignal
  ): Promise<string | null>
  listing(
    url: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]>
  details(videoId: string, signal?: AbortSignal): Promise<VideoDetails>
  // Storyboard sheets and thumbnails, from ytimg.com only.
  fetchImage(url: string, signal?: AbortSignal): Promise<Buffer>
  downloadSection(input: SectionInput): Promise<SectionFile>
  // Scratch disk a download of about approxBytes needs, approxBytes if unset.
  scratchBytes?(approxBytes: number): number
}
