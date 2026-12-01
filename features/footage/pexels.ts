import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

import { z } from "zod"

import { AppError } from "@/lib/errors"
import { retryAfterMs } from "@/lib/retry-after"

import { FOOTAGE } from "./config"
import { downloadFile, onHosts } from "./download"
import type { StockLibrary, StockPhoto, StockVideo } from "./stock"

export const PEXELS_URL = "https://api.pexels.com"
export const PEXELS_FILE_HOSTS = [
  "videos.pexels.com",
  "images.pexels.com",
] as const

const SEARCH_TIMEOUT_MS = 15_000
const RATE_LIMIT_WAIT_MS = 1_000
const MAX_RETRY_AFTER_MS = 10_000
const MIN_VIDEO_WIDTH = 1280
const LARGE2X = { width: 1880, height: 1300 }
const PER_PAGE = "10"

const UNAVAILABLE_MESSAGE =
  "Pexels didn't answer. Stock footage is skipped for now."
const CANCELLED_MESSAGE = "Stock footage search was cancelled"

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>

const defaultWait: Wait = (ms, signal) => sleep(ms, undefined, { signal })

const user = z.object({ name: z.string().min(1), url: z.url() })

const videoFile = z.object({
  file_type: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  link: z.url(),
})

const video = z.object({
  id: z.union([z.number(), z.string()]),
  url: z.url(),
  duration: z.number().positive(),
  user,
  video_files: z.array(z.unknown()),
})

const photo = z.object({
  id: z.union([z.number(), z.string()]),
  url: z.url(),
  width: z.number().positive(),
  height: z.number().positive(),
  photographer: z.string().min(1),
  photographer_url: z.url(),
  src: z.object({ large2x: z.url(), small: z.url() }),
})

const onPexels = (link: string) => onHosts(link, PEXELS_FILE_HOSTS)

function bestFile(files: readonly unknown[]) {
  const mp4 = files
    .map((file) => videoFile.safeParse(file))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .filter((file) => file.file_type === "video/mp4" && onPexels(file.link))
  const wide = mp4
    .filter((file) => file.width >= MIN_VIDEO_WIDTH)
    .sort((a, b) => a.width - b.width)
  return wide[0] ?? mp4.sort((a, b) => b.width - a.width)[0]
}

function parseVideo(raw: unknown): StockVideo[] {
  const parsed = video.safeParse(raw)
  if (!parsed.success) return []
  const file = bestFile(parsed.data.video_files)
  if (!file) return []
  return [
    {
      id: String(parsed.data.id),
      pageUrl: parsed.data.url,
      durationMs: Math.round(parsed.data.duration * 1000),
      fileUrl: file.link,
      width: file.width,
      height: file.height,
      author: parsed.data.user.name,
      authorUrl: parsed.data.user.url,
    },
  ]
}

function parsePhoto(raw: unknown): StockPhoto[] {
  const parsed = photo.safeParse(raw)
  if (!parsed.success || !onPexels(parsed.data.src.large2x)) return []
  const { width, height } = parsed.data
  const scale = Math.min(1, LARGE2X.width / width, LARGE2X.height / height)
  return [
    {
      id: String(parsed.data.id),
      pageUrl: parsed.data.url,
      fileUrl: parsed.data.src.large2x,
      previewUrl: parsed.data.src.small,
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      author: parsed.data.photographer,
      authorUrl: parsed.data.photographer_url,
    },
  ]
}

function failure(response: Response) {
  const details = { status: response.status, stock: "pexels" }
  if (response.status === 401 || response.status === 403) {
    return new AppError(
      "UNAUTHORIZED",
      "Pexels refused the server's key. Stock footage is skipped.",
      { details }
    )
  }
  if (response.status === 429 || response.status >= 500) {
    return new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
      details,
      retryable: true,
    })
  }
  return new AppError("EXTERNAL", "Pexels refused the search", {
    details,
    retryable: false,
  })
}

export class PexelsLibrary implements StockLibrary {
  readonly id = "pexels"
  readonly licence = "pexels"

  constructor(
    private readonly apiKey: string,
    private readonly url = PEXELS_URL,
    private readonly wait: Wait = defaultWait
  ) {}

  async videos(query: string, signal?: AbortSignal) {
    const body = await this.search(
      "/v1/videos/search",
      { query, orientation: "landscape", size: "medium", per_page: PER_PAGE },
      "videos",
      signal
    )
    return body.flatMap(parseVideo)
  }

  async photos(query: string, signal?: AbortSignal) {
    const body = await this.search(
      "/v1/search",
      { query, orientation: "landscape", per_page: PER_PAGE },
      "photos",
      signal
    )
    return body.flatMap(parsePhoto)
  }

  async download(
    fileUrl: string,
    file: string,
    kind: "video" | "image",
    signal?: AbortSignal
  ) {
    await downloadFile({
      url: fileUrl,
      hosts: PEXELS_FILE_HOSTS,
      file,
      accept: kind,
      maxBytes:
        kind === "video" ? FOOTAGE.stockMaxBytes : FOOTAGE.photoMaxBytes,
      signal,
      provider: "pexels",
    })
  }

  private async search(
    pathname: string,
    params: Record<string, string>,
    field: "videos" | "photos",
    signal?: AbortSignal
  ): Promise<unknown[]> {
    const endpoint = new URL(pathname, this.url)
    for (const [name, value] of Object.entries(params)) {
      endpoint.searchParams.set(name, value)
    }
    let response = await this.send(endpoint, signal)
    if (response.status === 429) {
      await response.body?.cancel()
      try {
        await this.wait(
          retryAfterMs(response, RATE_LIMIT_WAIT_MS, MAX_RETRY_AFTER_MS),
          signal
        )
      } catch (cause) {
        if (signal?.aborted) {
          throw new AppError("CANCELLED", CANCELLED_MESSAGE)
        }
        throw cause
      }
      response = await this.send(endpoint, signal)
    }
    if (!response.ok) throw failure(response)
    const result = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null
    const list = result?.[field]
    if (!Array.isArray(list)) {
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        details: { status: response.status, stock: "pexels" },
        retryable: true,
      })
    }
    return list
  }

  private async send(endpoint: URL, signal: AbortSignal | undefined) {
    const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
    try {
      return await fetch(endpoint, {
        headers: { authorization: this.apiKey },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (cause) {
      if (signal?.aborted) {
        throw new AppError("CANCELLED", CANCELLED_MESSAGE)
      }
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        cause,
        details: { stock: "pexels" },
        retryable: true,
      })
    }
  }
}
