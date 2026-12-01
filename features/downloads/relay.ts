import "server-only"

import { createWriteStream } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"

import type { Db } from "@/lib/db"
import { AppError, isAppError, toAppError } from "@/lib/errors"
import type { Logger } from "@/lib/logger"
import { storageKeys, type StorageAdapter } from "@/lib/storage"
import type { UploadedPart } from "@/lib/storage/types"

import { FOOTAGE } from "../footage/config"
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
  SearchHit,
  SectionFile,
  SectionInput,
  VideoDetails,
  VideoInfo,
} from "./downloader"
import { isYouTubeUrl } from "./url"
import {
  IMAGE_MAX_BYTES,
  imageRefused,
  imageUrl,
  watchUrl,
  YtDlpDownloader,
  type YtDlpOptions,
} from "./yt-dlp"
import type { ResolvedFormat } from "./yt-dlp-parse"

export { RELAY_UNAVAILABLE } from "../relay/session"

type Upload = {
  index: number
  key: string
  uploadId: string
  partSize: number
  partCount: number
  format: ResolvedFormat
  parts: UploadedPart[]
  completed: boolean
}

const SOURCE_EXT = /^(mp4|mkv|webm|mov)$/

// Short PUTs suit slow home links and the extension's service-worker lifetime.
const RELAY_PART_BYTES = 16 * 1024 ** 2
// Part URLs are signed as their task is created, so a slow import never
// holds one past its expiry.
const MAX_OUTSTANDING_PARTS = 8

// yt-dlp's own socket timeout must outlast the session's, or its generic
// "timed out" error would hide the relay one.
const REQUEST_MARGIN_MS = 30_000

const YOUTUBE_HOME = "https://www.youtube.com/"

// Relayed media travels as transfer tasks, which can't take
// --download-sections, so footage moves a whole video-only file.
const FOOTAGE_RELAY_FORMAT = "bv*[height<=720][vcodec^=avc1]/bv*[height<=720]"

export class RelayDownloader implements Downloader {
  readonly id = "relay"

  private readonly timing: RelayTiming
  private streams = 0
  private readonly videos = new Map<string, Promise<string>>()

  constructor(
    private readonly options: {
      db: Db
      userId: string
      jobId: string
      ytDlp: YtDlpOptions
      storage: StorageAdapter
      logger?: Logger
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
      logger: this.options.logger,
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

  async search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ): Promise<SearchHit[]> {
    const session = this.session(signal, onWaiting)
    try {
      return await this.throughProxy(session, (ytDlp) =>
        ytDlp.search(query, limit, session.signal)
      )
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async captions(
    videoId: string,
    language: string,
    dir: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const session = this.session(signal)
    try {
      return await this.throughProxy(session, (ytDlp) =>
        ytDlp.captions(videoId, language, dir, session.signal)
      )
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async listing(
    url: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]> {
    const session = this.session(signal)
    try {
      return await this.throughProxy(session, (ytDlp) =>
        ytDlp.listing(url, limit, session.signal)
      )
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async details(videoId: string, signal?: AbortSignal): Promise<VideoDetails> {
    const session = this.session(signal)
    try {
      return await this.throughProxy(session, (ytDlp) =>
        ytDlp.details(videoId, session.signal)
      )
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async fetchImage(url: string, signal?: AbortSignal): Promise<Buffer> {
    const target = imageUrl(url)
    const session = this.session(signal)
    try {
      const response = await session.fetch({
        method: "GET",
        url: target,
        headers: {},
        body: null,
      })
      const contentType = Object.entries(response.headers).find(
        ([name]) => name.toLowerCase() === "content-type"
      )?.[1]
      if (
        response.status < 200 ||
        response.status > 299 ||
        !contentType?.startsWith("image/") ||
        response.body.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4
      ) {
        throw imageRefused()
      }
      const image = Buffer.from(response.body, "base64")
      if (image.length === 0) throw imageRefused()
      return image
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  async downloadSection({
    videoId,
    dir,
    signal,
  }: SectionInput): Promise<SectionFile> {
    let file = this.videos.get(videoId)
    if (!file) {
      file = this.wholeVideo(videoId, dir, signal)
      this.videos.set(videoId, file)
      file.catch(() => this.videos.delete(videoId))
    }
    return { file: await file, offsetMs: 0 }
  }

  private async wholeVideo(videoId: string, dir: string, signal?: AbortSignal) {
    const url = watchUrl(videoId)
    const session = this.session(signal)
    try {
      const formats = await this.throughProxy(session, (ytDlp) =>
        ytDlp.resolve(url, session.signal, FOOTAGE_RELAY_FORMAT)
      )
      const [format] = formats
      if (
        formats.length !== 1 ||
        !format!.video ||
        !SOURCE_EXT.test(format!.ext)
      ) {
        throw new AppError(
          "UNSUPPORTED_MEDIA",
          "The downloaded video isn't in a supported format"
        )
      }
      if (format!.bytes > FOOTAGE.youtubeMaxBytes) {
        throw new AppError(
          "TOO_LARGE",
          "This YouTube video is too large to use"
        )
      }
      const [stream] = await this.transferFormats(session, formats, dir)
      const out = path.join(dir, `yt-${videoId}.${format!.ext}`)
      await rename(stream!, out)
      return out
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  // The streams and the merged file sit side by side until the merge ends.
  scratchBytes(approxBytes: number) {
    return 2 * approxBytes
  }

  async download(input: DownloadInput): Promise<string> {
    const session = this.session(input.signal, input.onWaiting)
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
      const files = await this.transferFormats(
        session,
        formats,
        input.dir,
        input.onProgress
      )
      if (files.length === 1) {
        await rename(files[0]!, out)
      } else {
        const video = formats.findIndex((format) => format.video)
        try {
          await runFfmpeg(
            ["-i", files[video]!, "-i", files[1 - video]!, "-c", "copy", out],
            { signal: session.signal }
          )
        } finally {
          await Promise.all(files.map((file) => rm(file, { force: true })))
        }
      }
      return out
    } catch (error) {
      throw session.failure ?? error
    } finally {
      await session.close()
    }
  }

  private async transferFormats(
    session: RelaySession,
    formats: ResolvedFormat[],
    dir: string,
    onProgress?: (progress: DownloadProgress) => void
  ) {
    const { storage } = this.options
    const uploads: Upload[] = []
    const files: string[] = []
    try {
      for (const format of formats) {
        uploads.push(await this.open(this.streams++, format))
      }
      const total = formats.reduce((sum, format) => sum + format.bytes, 0)
      await this.transfer(session, uploads, transferProgress(total, onProgress))
      await mkdir(dir, { recursive: true })
      // Read straight into the job's dir: the S3 media cache would keep a
      // second copy of each stream around.
      return await Promise.all(
        uploads.map(async (upload) => {
          const file = path.join(
            dir,
            `stream-${upload.index}.${upload.format.ext}`
          )
          files.push(file)
          await pipeline(storage.read(upload.key), createWriteStream(file), {
            signal: session.signal,
          })
          return file
        })
      )
    } catch (error) {
      await Promise.allSettled([
        ...uploads
          .filter((upload) => !upload.completed)
          .map((upload) => storage.abortUpload(upload.key, upload.uploadId)),
        ...files.map((file) => rm(file, { force: true })),
      ])
      throw error
    } finally {
      await Promise.allSettled(
        uploads
          .filter((upload) => upload.completed)
          .map((upload) => storage.remove(upload.key))
      )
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
    return {
      index,
      key,
      uploadId,
      partSize,
      partCount,
      format,
      parts: [],
      completed: false,
    }
  }

  private async transfer(
    session: RelaySession,
    uploads: Upload[],
    onPart: (bytes: number) => void
  ) {
    const queue = uploads.flatMap((upload) =>
      Array.from({ length: upload.partCount }, (_, i) => ({
        upload,
        partNumber: i + 1,
      }))
    )
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await this.sendPart(session, next.upload, next.partNumber)
        onPart(partBytes(next.upload, next.partNumber))
      }
    }
    const results = await Promise.allSettled(
      Array.from(
        { length: Math.min(MAX_OUTSTANDING_PARTS, queue.length) },
        () =>
          worker().catch(async (error: unknown) => {
            queue.length = 0
            await session.fail(toAppError(error))
            throw error
          })
      )
    )
    const failed = results.find((result) => result.status === "rejected")
    if (failed) throw failed.reason
  }

  private async sendPart(
    session: RelaySession,
    upload: Upload,
    partNumber: number
  ) {
    const { storage } = this.options
    const { bytes, url } = upload.format
    const parts = await storage.signUploadParts(
      upload.key,
      { uploadId: upload.uploadId, bytes, partSize: upload.partSize },
      [partNumber]
    )
    const result = await session.transfer({
      url,
      bytes,
      partSize: upload.partSize,
      parts,
    })
    const uploaded = result.parts.find(
      (candidate) => candidate.partNumber === partNumber
    )
    if (!uploaded) throw relayUnavailable()
    upload.parts.push(uploaded)
    if (upload.parts.length === upload.partCount) {
      await storage.completeUpload(upload.key, upload.uploadId, upload.parts)
      upload.completed = true
    }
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
  private last: Downloader | undefined

  constructor(
    private readonly direct: Downloader,
    private readonly relay: Downloader,
    private readonly mode: "fallback" | "always" = "fallback"
  ) {}

  private async attempt<T>(
    url: string,
    run: (downloader: Downloader) => Promise<T>
  ) {
    const through = (downloader: Downloader) => {
      this.last = downloader
      return run(downloader)
    }
    if (!isYouTubeUrl(url)) return through(this.direct)
    if (this.mode === "fallback" && !this.relayed) {
      try {
        return await through(this.direct)
      } catch (error) {
        if (!isAppError(error) || error.details?.botCheck !== true) throw error
        this.relayed = true
      }
    }
    return through(this.relay)
  }

  scratchBytes(approxBytes: number) {
    const next = this.last ?? this.direct
    return next.scratchBytes?.(approxBytes) ?? approxBytes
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

  search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    onWaiting?: (waiting: boolean) => void
  ) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.search(query, limit, signal, onWaiting)
    )
  }

  captions(
    videoId: string,
    language: string,
    dir: string,
    signal?: AbortSignal
  ) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.captions(videoId, language, dir, signal)
    )
  }

  listing(url: string, limit: number, signal?: AbortSignal) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.listing(url, limit, signal)
    )
  }

  details(videoId: string, signal?: AbortSignal) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.details(videoId, signal)
    )
  }

  fetchImage(url: string, signal?: AbortSignal) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.fetchImage(url, signal)
    )
  }

  downloadSection(input: SectionInput) {
    return this.attempt(YOUTUBE_HOME, (downloader) =>
      downloader.downloadSection(input)
    )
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

  async search(): Promise<SearchHit[]> {
    throw relayUnavailable()
  }

  async captions(): Promise<string | null> {
    throw relayUnavailable()
  }

  async listing(): Promise<SearchHit[]> {
    throw relayUnavailable()
  }

  async details(): Promise<VideoDetails> {
    throw relayUnavailable()
  }

  async fetchImage(): Promise<Buffer> {
    throw relayUnavailable()
  }

  async downloadSection(): Promise<SectionFile> {
    throw relayUnavailable()
  }
}
