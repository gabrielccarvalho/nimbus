import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { http, HttpResponse } from "msw"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { Db } from "@/lib/db"
import { type AppError, isRetryable } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { server } from "@/tests/utils/msw"

import { FOOTAGE } from "./config"
import { PIXABAY_URL, PixabayLibrary } from "./pixabay"
import { type ProviderCache, providerCache } from "./provider-cache"

const videosUrl = `${PIXABAY_URL}/api/videos/`
const photosUrl = `${PIXABAY_URL}/api/`
const waits: number[] = []
let cached: Map<string, unknown>

function memoryCache(): ProviderCache {
  const keyless = (url: URL) => {
    const copy = new URL(url)
    copy.searchParams.delete("key")
    return copy.toString()
  }
  return {
    async get(provider, url) {
      return cached.get(`${provider} ${keyless(url)}`)
    },
    async set(provider, url, body) {
      cached.set(`${provider} ${keyless(url)}`, body)
    },
  }
}

const library = () =>
  new PixabayLibrary("secret-key", memoryCache(), PIXABAY_URL, (ms) => {
    waits.push(ms)
    return Promise.resolve()
  })

const file = (width: number, url: string, size = 5_000_000) => ({
  url,
  width,
  height: Math.round((width * 9) / 16),
  size,
  thumbnail: "https://cdn.pixabay.com/thumb.jpg",
})
const cdn = (name: string) =>
  `https://cdn.pixabay.com/video/2015/08/08/125-135736646_${name}.mp4`
const pixabayVideo = {
  id: 125,
  pageURL: "https://pixabay.com/videos/id-125/",
  type: "film",
  duration: 12,
  videos: {
    tiny: file(960, cdn("tiny")),
    small: file(1280, cdn("small"), 9e6),
    medium: file(1920, cdn("medium")),
    large: file(3840, "", 0),
  },
  user_id: 1281706,
  user: "Coverr-Free-Footage",
}
const pixabayPhoto = {
  id: 195893,
  pageURL: "https://pixabay.com/photos/blossom-bloom-flower-195893/",
  type: "photo",
  previewURL:
    "https://cdn.pixabay.com/photo/2013/10/15/09/12/flower-195893_150.jpg",
  largeImageURL: "https://pixabay.com/get/ed6a99fd0a76647_1280.jpg",
  imageWidth: 4000,
  imageHeight: 2250,
  user_id: 48777,
  user: "Josch13",
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
beforeEach(() => {
  cached = new Map()
})
afterEach(() => {
  server.resetHandlers()
  waits.length = 0
  vi.restoreAllMocks()
})
afterAll(() => server.close())

async function failure(promise: Promise<unknown>) {
  return (await promise.then(
    () => null,
    (error: unknown) => error
  )) as AppError
}

describe("PixabayLibrary.videos", () => {
  it("maps a video hit and picks the smallest file at least 1280 wide under the cap", async () => {
    server.use(
      http.get(videosUrl, () => HttpResponse.json({ hits: [pixabayVideo] }))
    )
    expect(await library().videos("rain")).toEqual([
      {
        id: "125",
        pageUrl: "https://pixabay.com/videos/id-125/",
        durationMs: 12_000,
        fileUrl: cdn("small"),
        width: 1280,
        height: 720,
        author: "Coverr-Free-Footage",
        authorUrl: "https://pixabay.com/users/Coverr-Free-Footage-1281706/",
      },
    ])
  })

  it("sends the fixed search parameters and cuts q to 100 characters", async () => {
    const query = "a".repeat(120)
    server.use(
      http.get(videosUrl, ({ request }) => {
        expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
          key: "secret-key",
          q: "a".repeat(100),
          video_type: "film",
          safesearch: "true",
          per_page: "10",
          min_width: "1280",
          lang: "en",
        })
        return HttpResponse.json({ hits: [] })
      })
    )
    expect(await library().videos(query)).toEqual([])
  })

  it("takes the widest file under the cap when none reaches 1280", async () => {
    server.use(
      http.get(videosUrl, () =>
        HttpResponse.json({
          hits: [
            {
              ...pixabayVideo,
              videos: {
                tiny: file(640, cdn("tiny")),
                small: file(960, cdn("small")),
                medium: file(1920, cdn("medium"), FOOTAGE.stockMaxBytes + 1),
              },
            },
          ],
        })
      )
    )
    expect((await library().videos("x")).map((v) => v.fileUrl)).toEqual([
      cdn("small"),
    ])
  })

  it("drops a hit whose files are all off-host, empty or over the cap", async () => {
    server.use(
      http.get(videosUrl, () =>
        HttpResponse.json({
          hits: [
            {
              ...pixabayVideo,
              videos: {
                tiny: file(1280, "https://evil.example/a.mp4"),
                small: file(1280, cdn("small").replace("https", "http")),
                medium: file(1920, cdn("medium"), 0),
                large: file(3840, cdn("large"), FOOTAGE.stockMaxBytes + 1),
              },
            },
            { ...pixabayVideo, id: 2, videos: {} },
            { id: "broken" },
          ],
        })
      )
    )
    expect(await library().videos("x")).toEqual([])
  })

  it("searches uncached when the cache's database fails", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {})
    let calls = 0
    server.use(
      http.get(videosUrl, () => {
        calls++
        return HttpResponse.json({ hits: [pixabayVideo] })
      })
    )
    const broken = new PixabayLibrary(
      "secret-key",
      providerCache({} as Db),
      PIXABAY_URL
    )
    expect(await broken.videos("rain")).toHaveLength(1)
    expect(await broken.videos("rain")).toHaveLength(1)
    expect(calls).toBe(2)
  })

  it("answers a repeated search from the cache", async () => {
    let calls = 0
    server.use(
      http.get(videosUrl, () => {
        calls++
        return HttpResponse.json({ hits: [pixabayVideo] })
      })
    )
    const first = await library().videos("rain")
    expect(await library().videos("rain")).toEqual(first)
    expect(calls).toBe(1)
    expect([...cached.keys()].join()).not.toContain("secret-key")
  })

  it("doesn't cache a reply that isn't a search result", async () => {
    server.use(http.get(videosUrl, () => HttpResponse.json({ hits: 3 })))
    expect(await failure(library().videos("x"))).toMatchObject({
      code: "EXTERNAL",
    })
    expect(cached.size).toBe(0)
  })

  it("waits once on a 429 and then gives up retryably", async () => {
    let calls = 0
    server.use(
      http.get(videosUrl, () => {
        calls++
        return new HttpResponse(null, {
          status: 429,
          headers: { "x-ratelimit-reset": "60" },
        })
      })
    )
    const error = await failure(library().videos("x"))
    expect(error).toMatchObject({ code: "EXTERNAL" })
    expect(isRetryable(error)).toBe(true)
    expect(calls).toBe(2)
    expect(waits).toEqual([10_000])
  })

  it("recovers when the retry after a 429 succeeds", async () => {
    let calls = 0
    server.use(
      http.get(videosUrl, () =>
        ++calls === 1
          ? new HttpResponse(null, {
              status: 429,
              headers: { "x-ratelimit-reset": "2" },
            })
          : HttpResponse.json({ hits: [pixabayVideo] })
      )
    )
    expect(await library().videos("x")).toHaveLength(1)
    expect(waits).toEqual([2_000])
  })

  it("reports a refused key as UNAUTHORIZED", async () => {
    for (const status of [400, 401, 403]) {
      server.use(
        http.get(
          videosUrl,
          () =>
            new HttpResponse("[ERROR 400] Invalid or missing API key", {
              status,
            })
        )
      )
      const error = await failure(library().videos("x"))
      expect(error).toMatchObject({
        code: "UNAUTHORIZED",
        message: "Pixabay refused the server's key. Stock footage is skipped.",
      })
      expect(isRetryable(error)).toBe(false)
    }
  })

  it("answers a 5xx and a network error as retryable EXTERNAL", async () => {
    server.use(
      http.get(videosUrl, () => new HttpResponse(null, { status: 503 }))
    )
    const down = await failure(library().videos("x"))
    expect(down).toMatchObject({
      code: "EXTERNAL",
      message: "Pixabay didn't answer. Stock footage is skipped for now.",
    })
    expect(isRetryable(down)).toBe(true)

    server.use(http.get(videosUrl, () => HttpResponse.error()))
    const offline = await failure(library().videos("x"))
    expect(offline).toMatchObject({ code: "EXTERNAL" })
    expect(isRetryable(offline)).toBe(true)
  })

  it("never puts the key in an error or log", async () => {
    const logged = vi.fn()
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation(logged)
    }
    const errors: AppError[] = []
    for (const reply of [
      () => new HttpResponse(null, { status: 401 }),
      () => new HttpResponse(null, { status: 500 }),
      () => new HttpResponse(null, { status: 418 }),
      () => HttpResponse.error(),
      () => HttpResponse.text("<html>"),
    ]) {
      server.use(http.get(videosUrl, reply))
      errors.push(await failure(library().videos("x")))
    }
    for (const error of errors) {
      expect(
        JSON.stringify([
          error,
          error.message,
          error.details,
          String(error.cause),
        ])
      ).not.toContain("secret-key")
    }
    expect(JSON.stringify(logged.mock.calls)).not.toContain("secret-key")
  })

  it("answers an abort as CANCELLED", async () => {
    server.use(http.get(videosUrl, () => HttpResponse.json({ hits: [] })))
    const controller = new AbortController()
    controller.abort()
    expect(
      await failure(library().videos("x", controller.signal))
    ).toMatchObject({ code: "CANCELLED" })
  })
})

describe("PixabayLibrary.photos", () => {
  it("maps a photo hit with its preview and large image at the large image's size", async () => {
    server.use(
      http.get(photosUrl, ({ request }) => {
        expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
          key: "secret-key",
          q: "flower",
          image_type: "photo",
          orientation: "horizontal",
          safesearch: "true",
          per_page: "10",
          min_width: "1280",
          lang: "en",
        })
        return HttpResponse.json({
          hits: [
            pixabayPhoto,
            {
              ...pixabayPhoto,
              id: 2,
              largeImageURL: "https://evil.example/a.jpg",
            },
          ],
        })
      })
    )
    expect(await library().photos("flower")).toEqual([
      {
        id: "195893",
        pageUrl: "https://pixabay.com/photos/blossom-bloom-flower-195893/",
        fileUrl: "https://pixabay.com/get/ed6a99fd0a76647_1280.jpg",
        previewUrl:
          "https://cdn.pixabay.com/photo/2013/10/15/09/12/flower-195893_150.jpg",
        width: 1280,
        height: 720,
        author: "Josch13",
        authorUrl: "https://pixabay.com/users/Josch13-48777/",
      },
    ])
  })
})

describe("PixabayLibrary.download", () => {
  it("downloads from Pixabay hosts only, without the key", async () => {
    server.use(
      http.get(cdn("small"), ({ request }) => {
        expect(request.url).not.toContain("secret-key")
        return new HttpResponse("video bytes", {
          headers: { "content-type": "video/mp4" },
        })
      })
    )
    const out = path.join(
      await mkdtemp(path.join(os.tmpdir(), "pixabay-")),
      "clip.mp4"
    )
    await library().download(cdn("small"), out, "video")
    expect(await readFile(out, "utf8")).toBe("video bytes")
    const photo = "https://pixabay.com/get/ed6a99fd0a76647_1280.jpg"
    server.use(
      http.get(
        photo,
        () =>
          new HttpResponse("jpeg bytes", {
            headers: { "content-type": "image/jpeg" },
          })
      )
    )
    await library().download(photo, out, "image")
    expect(await readFile(out, "utf8")).toBe("jpeg bytes")
    expect(
      await failure(
        library().download("https://evil.example/a.mp4", out, "video")
      )
    ).toMatchObject({
      code: "EXTERNAL",
      details: { provider: "pixabay", host: "evil.example" },
    })
  })
})
