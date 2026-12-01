import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

import { z } from "zod"

import { AppError } from "@/lib/errors"
import { retryAfterMs } from "@/lib/retry-after"

import { FOOTAGE } from "./config"
import { downloadFile, onHosts } from "./download"
import type { ProviderCache } from "./provider-cache"
import type { StockLibrary, StockPhoto, StockVideo } from "./stock"

export const PIXABAY_URL = "https://pixabay.com"
export const PIXABAY_FILE_HOSTS = ["pixabay.com", "cdn.pixabay.com"] as const

const PROVIDER = "pixabay"
const SEARCH_TIMEOUT_MS = 15_000
const RATE_LIMIT_WAIT_MS = 1_000
const MAX_RETRY_AFTER_MS = 10_000
const MIN_VIDEO_WIDTH = 1280
const LARGE_IMAGE_SIDE = 1280
const MAX_QUERY_LENGTH = 100
const VIDEO_SIZES = ["tiny", "small", "medium", "large"] as const
const COMMON_PARAMS = {
  safesearch: "true",
  per_page: "10",
  min_width: String(MIN_VIDEO_WIDTH),
  lang: "en",
}

const UNAVAILABLE_MESSAGE =
  "Pixabay didn't answer. Stock footage is skipped for now."
const CANCELLED_MESSAGE = "Stock footage search was cancelled"

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>

const defaultWait: Wait = (ms, signal) => sleep(ms, undefined, { signal })

const author = {
  user: z.string().min(1),
  user_id: z.number().int().nonnegative(),
}

const videoFile = z.object({
  url: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  size: z.number(),
})

const video = z.object({
  id: z.union([z.number(), z.string()]),
  pageURL: z.url(),
  duration: z.number().positive(),
  videos: z.record(z.string(), z.unknown()),
  ...author,
})

const photo = z.object({
  id: z.union([z.number(), z.string()]),
  pageURL: z.url(),
  previewURL: z.url(),
  largeImageURL: z.url(),
  imageWidth: z.number().positive(),
  imageHeight: z.number().positive(),
  ...author,
})

const hitsOf = (body: unknown) => {
  const hits = (body as { hits?: unknown } | null)?.hits
  return Array.isArray(hits) ? hits : null
}

const onPixabay = (link: string) => onHosts(link, PIXABAY_FILE_HOSTS)

const authorUrl = (hit: { user: string; user_id: number }) =>
  `https://pixabay.com/users/${encodeURIComponent(hit.user)}-${hit.user_id}/`

function bestFile(files: Record<string, unknown>) {
  const usable = VIDEO_SIZES.flatMap((size) => {
    const parsed = videoFile.safeParse(files[size])
    return parsed.success ? [parsed.data] : []
  }).filter(
    (file) =>
      file.size > 0 &&
      file.size <= FOOTAGE.stockMaxBytes &&
      file.url !== "" &&
      onPixabay(file.url)
  )
  const wide = usable
    .filter((file) => file.width >= MIN_VIDEO_WIDTH)
    .sort((a, b) => a.width - b.width)
  return wide[0] ?? usable.sort((a, b) => b.width - a.width)[0]
}

function parseVideo(raw: unknown): StockVideo[] {
  const parsed = video.safeParse(raw)
  if (!parsed.success) return []
  const file = bestFile(parsed.data.videos)
  if (!file) return []
  return [
    {
      id: String(parsed.data.id),
      pageUrl: parsed.data.pageURL,
      durationMs: Math.round(parsed.data.duration * 1000),
      fileUrl: file.url,
      width: file.width,
      height: file.height,
      author: parsed.data.user,
      authorUrl: authorUrl(parsed.data),
    },
  ]
}

function parsePhoto(raw: unknown): StockPhoto[] {
  const parsed = photo.safeParse(raw)
  if (!parsed.success || !onPixabay(parsed.data.largeImageURL)) return []
  const { imageWidth, imageHeight } = parsed.data
  const scale = Math.min(
    1,
    LARGE_IMAGE_SIDE / Math.max(imageWidth, imageHeight)
  )
  return [
    {
      id: String(parsed.data.id),
      pageUrl: parsed.data.pageURL,
      fileUrl: parsed.data.largeImageURL,
      previewUrl: parsed.data.previewURL,
      width: Math.round(imageWidth * scale),
      height: Math.round(imageHeight * scale),
      author: parsed.data.user,
      authorUrl: authorUrl(parsed.data),
    },
  ]
}

function failure(response: Response) {
  const details = { status: response.status, stock: PROVIDER }
  if ([400, 401, 403].includes(response.status)) {
    return new AppError(
      "UNAUTHORIZED",
      "Pixabay refused the server's key. Stock footage is skipped.",
      { details }
    )
  }
  if (response.status === 429 || response.status >= 500) {
    return new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
      details,
      retryable: true,
    })
  }
  return new AppError("EXTERNAL", "Pixabay refused the search", {
    details,
    retryable: false,
  })
}

export class PixabayLibrary implements StockLibrary {
  readonly id = "pixabay"
  readonly licence = "pixabay"

  constructor(
    private readonly apiKey: string,
    private readonly cache: ProviderCache,
    private readonly url = PIXABAY_URL,
    private readonly wait: Wait = defaultWait
  ) {}

  async videos(query: string, signal?: AbortSignal) {
    const hits = await this.search(
      "/api/videos/",
      { q: query.slice(0, MAX_QUERY_LENGTH), video_type: "film" },
      signal
    )
    return hits.flatMap(parseVideo)
  }

  async photos(query: string, signal?: AbortSignal) {
    const hits = await this.search(
      "/api/",
      {
        q: query.slice(0, MAX_QUERY_LENGTH),
        image_type: "photo",
        orientation: "horizontal",
      },
      signal
    )
    return hits.flatMap(parsePhoto)
  }

  async download(
    fileUrl: string,
    file: string,
    kind: "video" | "image",
    signal?: AbortSignal
  ) {
    await downloadFile({
      url: fileUrl,
      hosts: PIXABAY_FILE_HOSTS,
      file,
      accept: kind,
      maxBytes:
        kind === "video" ? FOOTAGE.stockMaxBytes : FOOTAGE.photoMaxBytes,
      signal,
      provider: PROVIDER,
    })
  }

  private async search(
    pathname: string,
    params: Record<string, string>,
    signal?: AbortSignal
  ): Promise<unknown[]> {
    const endpoint = new URL(pathname, this.url)
    endpoint.searchParams.set("key", this.apiKey)
    for (const [name, value] of Object.entries({
      ...params,
      ...COMMON_PARAMS,
    })) {
      endpoint.searchParams.set(name, value)
    }
    const cached = hitsOf(await this.cache.get(PROVIDER, endpoint))
    if (cached) return cached

    let response = await this.send(endpoint, signal)
    if (response.status === 429) {
      await response.body?.cancel()
      try {
        await this.wait(
          retryAfterMs(
            response,
            RATE_LIMIT_WAIT_MS,
            MAX_RETRY_AFTER_MS,
            "x-ratelimit-reset"
          ),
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
    if (!response.ok) {
      await response.body?.cancel()
      throw failure(response)
    }
    const body: unknown = await response.json().catch(() => null)
    const hits = hitsOf(body)
    if (!hits) {
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        details: { status: response.status, stock: PROVIDER },
        retryable: true,
      })
    }
    await this.cache.set(PROVIDER, endpoint, body)
    return hits
  }

  // The key rides in the query string, so a fetch failure's cause is never kept.
  private async send(endpoint: URL, signal: AbortSignal | undefined) {
    const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
    try {
      return await fetch(endpoint, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch {
      if (signal?.aborted) {
        throw new AppError("CANCELLED", CANCELLED_MESSAGE)
      }
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        details: { stock: PROVIDER },
        retryable: true,
      })
    }
  }
}
