import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

import { z } from "zod"

import { AppError } from "@/lib/errors"
import { retryAfterMs } from "@/lib/retry-after"

import {
  COMMONS_FILE_WIDTH,
  commonsLicence,
  plainArtist,
  usableImage,
} from "./commons-licence"
import { FOOTAGE } from "./config"
import { downloadFile, onHosts } from "./download"

export const COMMONS_API = "https://commons.wikimedia.org/w/api.php"
export const COMMONS_FILE_HOSTS = [
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
] as const

const PROVIDER = "commons"
const PAGE_HOSTS = ["commons.wikimedia.org"]
const SEARCH_TIMEOUT_MS = 15_000
const LAG_WAIT_MS = 5_000
const MAX_RETRY_AFTER_MS = 10_000
const MAX_TERM_LENGTH = 100
const PREVIEW_WIDTH = 320
const COMMON_PARAMS = {
  action: "query",
  format: "json",
  formatversion: "2",
  maxlag: "5",
}

const UNAVAILABLE_MESSAGE =
  "Wikimedia Commons didn't answer. Its images are skipped for now."
const CANCELLED_MESSAGE = "Commons image search was cancelled"

export type CommonsFile = {
  pageId: number
  title: string
  pageUrl: string
  previewUrl: string
  licence: { name: string; url: string | null }
  artist: { name: string; url: string | null }
}

export interface CommonsLibrary {
  search(term: string, signal?: AbortSignal): Promise<CommonsFile[]>
  /** A link to the file at most 1920 px wide. */
  fileUrl(title: string, signal?: AbortSignal): Promise<string>
  download(fileUrl: string, file: string, signal?: AbortSignal): Promise<void>
}

export const commonsUserAgent = (contact?: string) =>
  contact
    ? `NimbusFootageBot/1.0 (+${contact}) bot`
    : "NimbusFootageBot/1.0 bot"

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>

const defaultWait: Wait = (ms, signal) => sleep(ms, undefined, { signal })

const imagePage = z.object({
  pageid: z.number().int().positive(),
  title: z.string().min(1),
  index: z.number().default(Number.MAX_SAFE_INTEGER),
  imageinfo: z
    .array(
      z.object({
        mime: z.string(),
        width: z.number(),
        height: z.number(),
        thumburl: z.string(),
        descriptionurl: z.string(),
        extmetadata: z
          .record(z.string(), z.object({ value: z.unknown() }).partial())
          .default({}),
      })
    )
    .min(1),
})

const filePage = z.object({
  imageinfo: z.array(z.object({ thumburl: z.string() })).min(1),
})

const answer = z.object({
  query: z.object({ pages: z.array(z.unknown()) }).optional(),
})

const textValues = (meta: Record<string, { value?: unknown }>) =>
  Object.fromEntries(
    Object.entries(meta).map(([name, { value }]) => [
      name,
      typeof value === "string" ? value : undefined,
    ])
  )

function toFile({
  pageid,
  title,
  imageinfo,
}: z.infer<typeof imagePage>): CommonsFile[] {
  const info = imageinfo[0]!
  const meta = textValues(info.extmetadata)
  const licence = commonsLicence(meta)
  if (
    !licence ||
    !usableImage(info) ||
    !onHosts(info.thumburl, COMMONS_FILE_HOSTS) ||
    !onHosts(info.descriptionurl, PAGE_HOSTS)
  ) {
    return []
  }
  return [
    {
      pageId: pageid,
      title,
      pageUrl: info.descriptionurl,
      previewUrl: info.thumburl,
      licence,
      artist: plainArtist(meta.Artist ?? ""),
    },
  ]
}

const away = (details: Record<string, unknown>) =>
  new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
    details: { ...details, provider: PROVIDER },
    retryable: true,
  })

export class WikimediaCommons implements CommonsLibrary {
  constructor(
    private readonly userAgent: string,
    private readonly url = COMMONS_API,
    private readonly wait: Wait = defaultWait
  ) {}

  async search(term: string, signal?: AbortSignal) {
    const pages = await this.query(
      {
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: `${term.slice(0, MAX_TERM_LENGTH)} filetype:bitmap`,
        gsrlimit: "20",
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: String(PREVIEW_WIDTH),
        iiextmetadatafilter:
          "LicenseShortName|License|LicenseUrl|Artist|Restrictions|NonFree",
        iiextmetadatalanguage: "en",
      },
      signal
    )
    return pages
      .flatMap((page) => {
        const parsed = imagePage.safeParse(page)
        return parsed.success ? [parsed.data] : []
      })
      .sort((a, b) => a.index - b.index)
      .flatMap(toFile)
  }

  async fileUrl(title: string, signal?: AbortSignal) {
    const [page] = await this.query(
      {
        titles: title,
        prop: "imageinfo",
        iiprop: "url",
        iiurlwidth: String(COMMONS_FILE_WIDTH),
      },
      signal
    )
    const parsed = filePage.safeParse(page)
    if (!parsed.success) {
      throw new AppError("EXTERNAL", "This file couldn't be downloaded", {
        retryable: false,
        details: { provider: PROVIDER },
      })
    }
    return parsed.data.imageinfo[0]!.thumburl
  }

  async download(fileUrl: string, file: string, signal?: AbortSignal) {
    await downloadFile({
      url: fileUrl,
      hosts: COMMONS_FILE_HOSTS,
      file,
      accept: "image",
      maxBytes: FOOTAGE.photoMaxBytes,
      signal,
      headers: { "user-agent": this.userAgent },
      provider: PROVIDER,
    })
  }

  private async query(
    params: Record<string, string>,
    signal?: AbortSignal
  ): Promise<unknown[]> {
    const endpoint = new URL(this.url)
    for (const [name, value] of Object.entries({
      ...COMMON_PARAMS,
      ...params,
    })) {
      endpoint.searchParams.set(name, value)
    }
    for (let attempt = 0; ; attempt++) {
      const response = await this.send(endpoint, signal)
      let body: unknown = null
      if (response.ok) body = await response.json().catch(() => null)
      else await response.body?.cancel()
      const error = (body as { error?: { code?: unknown } } | null)?.error
      const lagged =
        response.status === 429 ||
        response.status === 503 ||
        error?.code === "maxlag"
      if (lagged && attempt === 0) {
        await this.pause(response, signal)
        continue
      }
      const parsed = answer.safeParse(body)
      if (!response.ok || error || body === null || !parsed.success) {
        throw away({
          status: response.status,
          code: typeof error?.code === "string" ? error.code : null,
        })
      }
      return parsed.data.query?.pages ?? []
    }
  }

  private async pause(response: Response, signal: AbortSignal | undefined) {
    try {
      await this.wait(
        retryAfterMs(response, LAG_WAIT_MS, MAX_RETRY_AFTER_MS),
        signal
      )
    } catch (cause) {
      if (signal?.aborted) throw new AppError("CANCELLED", CANCELLED_MESSAGE)
      throw cause
    }
  }

  private async send(endpoint: URL, signal: AbortSignal | undefined) {
    const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
    try {
      return await fetch(endpoint, {
        headers: { "user-agent": this.userAgent },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (cause) {
      if (signal?.aborted) throw new AppError("CANCELLED", CANCELLED_MESSAGE)
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        cause,
        details: { provider: PROVIDER },
        retryable: true,
      })
    }
  }
}
