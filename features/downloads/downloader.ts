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
  // Scratch disk a download of about approxBytes needs, approxBytes if unset.
  scratchBytes?(approxBytes: number): number
}
