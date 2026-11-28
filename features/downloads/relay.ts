import "server-only"

import { mkdir, rename } from "node:fs/promises"
import path from "node:path"

import type { Db } from "@/lib/db"
import { AppError, isAppError } from "@/lib/errors"
import { storageKeys, type StorageAdapter } from "@/lib/storage"

import { runFfmpeg } from "../render/ffmpeg-runner"
import { isRelayHost, startRelayProxy } from "../relay/proxy"
import {
  RELAY_TIMING,
  RelaySession,
  relayUnavailable,
  type RelayTiming,
} from "../relay/session"
import type {
  DownloadInput,
  DownloadProgress,
  Downloader,
  VideoInfo,
} from "./downloader"
import { isYouTubeUrl } from "./url"
import { YtDlpDownloader, type YtDlpOptions } from "./yt-dlp"
import type { ResolvedFormat } from "./yt-dlp-parse"

export { RELAY_UNAVAILABLE } from "../relay/session"

type Upload = {
  key: string
  uploadId: string
  partSize: number
  partCount: number
  format: ResolvedFormat
  completed: boolean
}

const SOURCE_EXT = /^(mp4|mkv|webm|mov)$/

// Short PUTs suit slow home links and the extension's service-worker lifetime.
const RELAY_PART_BYTES = 16 * 1024 ** 2

// yt-dlp's own socket timeout must outlast the session's, or its generic
// "timed out" error would hide the relay one.
const REQUEST_MARGIN_MS = 30_000

export class RelayDownloader implements Downloader {
  readonly id = "relay"

  private readonly timing: RelayTiming

  constructor(
    private readonly options: {
      db: Db
      userId: string
      jobId: string
      ytDlp: YtDlpOptions
      storage: StorageAdapter
      firstPickupMs?: number
      timing?: Partial<Omit<RelayTiming, "firstPickupMs">>
    }
  ) {
    this.timing = {
      ...RELAY_TIMING,
      ...options.timing,
      firstPickupMs: options.firstPickupMs ?? RELAY_TIMING.firstPickupMs,
    }
  }

  private session(
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ) {
    const { db, jobId, userId } = this.options
    return new RelaySession({
      db,
      jobId,
      userId,
      timing: this.timing,
      signal,
      onWaiting,
    })
  }

  private async throughProxy<T>(
    session: RelaySession,
    run: (ytDlp: YtDlpDownloader) => Promise<T>
  ) {
    const proxy = await startRelayProxy({
      allowHost: isRelayHost,
      perform: (request, signal) => session.fetch(request, signal),
      signal: session.signal,
    })
    try {
      return await run(
        new YtDlpDownloader({
          ...this.options.ytDlp,
          proxy: { url: proxy.url, timeoutMs: requestTimeoutMs(this.timing) },
        })
      )
    } finally {
      await proxy.close()
    }
  }

  async info(
    url: string,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ): Promise<VideoInfo> {
    const session = this.session(signal, onWaiting)
    try {
      return await this.throughProxy(session, (ytDlp) =>
        ytDlp.info(url, session.signal)
      )
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async download(input: DownloadInput): Promise<string> {
    const { storage } = this.options
    const session = this.session(input.signal, input.onWaiting)
    const uploads: Upload[] = []
    try {
      const formats = await this.throughProxy(session, (ytDlp) =>
        ytDlp.resolve(input.url, session.signal)
      )
      const out = path.join(input.dir, sourceName(formats))
      const total = formats.reduce((sum, format) => sum + format.bytes, 0)
      if (total > input.maxBytes) {
        throw new AppError(
          "TOO_LARGE",
          "This video is larger than the upload limit"
        )
      }
      for (const [index, format] of formats.entries()) {
        uploads.push(await this.open(index, format))
      }
      const progress = transferProgress(total, input.onProgress)
      await Promise.all(
        uploads.map((upload) => this.transfer(session, upload, progress))
      )
      await mkdir(input.dir, { recursive: true })
      const files = await Promise.all(
        uploads.map((upload) =>
          storage.localCopy(upload.key, input.dir, session.signal)
        )
      )
      if (files.length === 1) {
        await rename(files[0]!, out)
      } else {
        const video = formats.findIndex((format) => format.video)
        await runFfmpeg(
          ["-i", files[video]!, "-i", files[1 - video]!, "-c", "copy", out],
          { signal: session.signal }
        )
      }
      return out
    } catch (error) {
      await Promise.allSettled(
        uploads
          .filter((upload) => !upload.completed)
          .map((upload) => storage.abortUpload(upload.key, upload.uploadId))
      )
      throw session.failure ?? error
    } finally {
      await Promise.allSettled(
        uploads
          .filter((upload) => upload.completed)
          .map((upload) => storage.remove(upload.key))
      )
      await session.close()
    }
  }

  private async open(index: number, format: ResolvedFormat): Promise<Upload> {
    const key = storageKeys.relayStream(this.options.jobId, index)
    const target = await this.options.storage.uploadTarget(key, {
      bytes: format.bytes,
      contentType: "application/octet-stream",
      partBytes: RELAY_PART_BYTES,
    })
    if (target?.kind !== "multipart") {
      throw new AppError(
        "DEPENDENCY_MISSING",
        "Importing through the browser needs S3 storage"
      )
    }
    const { uploadId, partSize, partCount } = target
    return { key, uploadId, partSize, partCount, format, completed: false }
  }

  private async transfer(
    session: RelaySession,
    upload: Upload,
    onPart: (bytes: number) => void
  ) {
    const { bytes, url } = upload.format
    const signed = await this.options.storage.signUploadParts(
      upload.key,
      { uploadId: upload.uploadId, bytes, partSize: upload.partSize },
      Array.from({ length: upload.partCount }, (_, i) => i + 1)
    )
    const parts = await Promise.all(
      signed.map(async (part) => {
        const result = await session.transfer({
          url,
          bytes,
          partSize: upload.partSize,
          parts: [part],
        })
        const uploaded = result.parts.find(
          (candidate) => candidate.partNumber === part.partNumber
        )
        if (!uploaded) throw relayUnavailable()
        onPart(partBytes(upload, part.partNumber))
        return uploaded
      })
    )
    await this.options.storage.completeUpload(
      upload.key,
      upload.uploadId,
      parts
    )
    upload.completed = true
  }
}

function requestTimeoutMs(timing: RelayTiming) {
  return (
    Math.max(timing.firstPickupMs, timing.pendingMs) +
    timing.fetchMs +
    REQUEST_MARGIN_MS
  )
}

function partBytes(upload: Upload, partNumber: number) {
  return partNumber < upload.partCount
    ? upload.partSize
    : upload.format.bytes - (upload.partCount - 1) * upload.partSize
}

function transferProgress(
  total: number,
  onProgress?: (progress: DownloadProgress) => void
) {
  const started = Date.now()
  let done = 0
  return (bytes: number) => {
    done += bytes
    const seconds = (Date.now() - started) / 1000
    const rate = seconds > 0 ? done / seconds : null
    onProgress?.({
      percent: (done / total) * 100,
      downloadedBytes: done,
      totalBytes: total,
      bytesPerSecond: rate,
      etaSeconds: rate ? (total - done) / rate : null,
    })
  }
}

function sourceName(formats: ResolvedFormat[]) {
  const [single] = formats
  if (formats.length === 1 && single!.video && SOURCE_EXT.test(single!.ext)) {
    return `source.${single!.ext}`
  }
  const video = formats.find((format) => format.video && !format.audio)
  const audio = formats.find((format) => format.audio && !format.video)
  if (formats.length !== 2 || !video || !audio) {
    throw new AppError(
      "UNSUPPORTED_MEDIA",
      "The downloaded video isn't in a supported format"
    )
  }
  return video.ext === "mp4" && ["m4a", "mp4"].includes(audio.ext)
    ? "source.mp4"
    : "source.mkv"
}

export class FallbackDownloader implements Downloader {
  readonly id = "fallback"
  private relayed = false

  constructor(
    private readonly direct: Downloader,
    private readonly relay: Downloader,
    private readonly mode: "fallback" | "always" = "fallback"
  ) {}

  private async attempt<T>(
    url: string,
    run: (downloader: Downloader) => Promise<T>
  ) {
    if (!isYouTubeUrl(url)) return run(this.direct)
    if (this.mode === "fallback" && !this.relayed) {
      try {
        return await run(this.direct)
      } catch (error) {
        if (!isAppError(error) || error.details?.botCheck !== true) throw error
        this.relayed = true
      }
    }
    return run(this.relay)
  }

  info(
    url: string,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ) {
    return this.attempt(url, (downloader) =>
      downloader.info(url, signal, onWaiting)
    )
  }

  download(input: DownloadInput) {
    return this.attempt(input.url, (downloader) => downloader.download(input))
  }
}

export class UnavailableRelay implements Downloader {
  readonly id = "relay"

  async info(): Promise<VideoInfo> {
    throw relayUnavailable()
  }

  async download(): Promise<string> {
    throw relayUnavailable()
  }
}
