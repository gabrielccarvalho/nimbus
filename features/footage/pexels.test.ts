import { mkdtemp, readFile, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { http, HttpResponse } from "msw"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import { type AppError, isRetryable } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import { FOOTAGE } from "./config"
import { PEXELS_URL, PexelsLibrary } from "./pexels"

const videosUrl = `${PEXELS_URL}/v1/videos/search`
const photosUrl = `${PEXELS_URL}/v1/search`
const waits: number[] = []
const library = () =>
  new PexelsLibrary("secret-key", PEXELS_URL, (ms) => {
    waits.push(ms)
    return Promise.resolve()
  })

const file = (width: number, link: string, file_type = "video/mp4") => ({
  file_type,
  width,
  height: Math.round((width * 9) / 16),
  link,
})
const pexelsVideo = {
  id: 123,
  url: "https://www.pexels.com/video/123/",
  duration: 14,
  user: { name: "Ana", url: "https://www.pexels.com/@ana" },
  video_files: [
    file(1920, "https://videos.pexels.com/1920.mp4"),
    file(1280, "https://videos.pexels.com/1280.mp4"),
    file(640, "https://videos.pexels.com/640.mp4"),
    file(1280, "https://videos.pexels.com/1280.webm", "video/webm"),
  ],
}
const pexelsPhoto = {
  id: 9,
  url: "https://www.pexels.com/photo/9/",
  width: 4000,
  height: 3000,
  photographer: "Bo",
  photographer_url: "https://www.pexels.com/@bo",
  src: {
    large2x: "https://images.pexels.com/9-large2x.jpg",
    small: "https://images.pexels.com/9-small.jpg",
  },
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => {
  server.resetHandlers()
  waits.length = 0
})
afterAll(() => server.close())

async function failure(promise: Promise<unknown>) {
  return (await promise.then(
    () => null,
    (error: unknown) => error
  )) as AppError
}

describe("PexelsLibrary.videos", () => {
  it("searches landscape videos and picks the smallest mp4 at least 1280 wide", async () => {
    server.use(
      http.get(videosUrl, ({ request }) => {
        const url = new URL(request.url)
        expect(request.headers.get("authorization")).toBe("secret-key")
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
          query: "race car",
          orientation: "landscape",
          size: "medium",
          per_page: "10",
        })
        return HttpResponse.json({ videos: [pexelsVideo] })
      })
    )
    expect(await library().videos("race car")).toEqual([
      {
        id: "123",
        pageUrl: "https://www.pexels.com/video/123/",
        durationMs: 14_000,
        fileUrl: "https://videos.pexels.com/1280.mp4",
        width: 1280,
        height: 720,
        author: "Ana",
        authorUrl: "https://www.pexels.com/@ana",
      },
    ])
  })

  it("takes the widest mp4 when none reaches 1280, and skips videos without one", async () => {
    server.use(
      http.get(videosUrl, () =>
        HttpResponse.json({
          videos: [
            {
              ...pexelsVideo,
              video_files: [
                file(640, "https://videos.pexels.com/a.mp4"),
                file(960, "https://videos.pexels.com/b.mp4"),
              ],
            },
            { ...pexelsVideo, id: 2, video_files: [] },
            { id: "broken" },
          ],
        })
      )
    )
    const videos = await library().videos("x")
    expect(videos.map((v) => v.fileUrl)).toEqual([
      "https://videos.pexels.com/b.mp4",
    ])
  })

  it("skips video files and photos hosted off Pexels", async () => {
    server.use(
      http.get(videosUrl, () =>
        HttpResponse.json({
          videos: [
            {
              ...pexelsVideo,
              video_files: [
                file(1280, "https://player.vimeo.com/1280.mp4"),
                file(1920, "http://videos.pexels.com/1920.mp4"),
                file(640, "https://videos.pexels.com/640.mp4"),
              ],
            },
            {
              ...pexelsVideo,
              id: 2,
              video_files: [file(1920, "https://player.vimeo.com/1920.mp4")],
            },
          ],
        })
      ),
      http.get(photosUrl, () =>
        HttpResponse.json({
          photos: [
            {
              ...pexelsPhoto,
              src: {
                ...pexelsPhoto.src,
                large2x: "https://evil.example/9.jpg",
              },
            },
            pexelsPhoto,
          ],
        })
      )
    )
    expect((await library().videos("x")).map((v) => v.fileUrl)).toEqual([
      "https://videos.pexels.com/640.mp4",
    ])
    expect((await library().photos("x")).map((p) => p.fileUrl)).toEqual([
      "https://images.pexels.com/9-large2x.jpg",
    ])
  })

  it("answers a 429 as EXTERNAL after one bounded retry", async () => {
    let calls = 0
    server.use(
      http.get(videosUrl, () => {
        calls++
        return new HttpResponse(null, {
          status: 429,
          headers: { "retry-after": "3600" },
        })
      })
    )
    const error = await failure(library().videos("x"))
    expect(error).toMatchObject({ code: "EXTERNAL" })
    expect(calls).toBe(2)
    expect(waits).toEqual([10_000])
  })

  it("recovers when the retry after a 429 succeeds", async () => {
    let calls = 0
    server.use(
      http.get(videosUrl, () =>
        ++calls === 1
          ? new HttpResponse(null, { status: 429 })
          : HttpResponse.json({ videos: [pexelsVideo] })
      )
    )
    expect(await library().videos("x")).toHaveLength(1)
    expect(waits).toEqual([1_000])
  })

  it("answers a refused key as UNAUTHORIZED without echoing it", async () => {
    server.use(
      http.get(videosUrl, () => new HttpResponse(null, { status: 401 }))
    )
    const error = await failure(library().videos("x"))
    expect(error.code).toBe("UNAUTHORIZED")
    expect(isRetryable(error)).toBe(false)
    expect(JSON.stringify([error.message, error.details])).not.toContain(
      "secret-key"
    )
  })

  it("answers a 5xx and a network error as retryable EXTERNAL", async () => {
    server.use(
      http.get(videosUrl, () => new HttpResponse(null, { status: 503 }))
    )
    const down = await failure(library().videos("x"))
    expect(down).toMatchObject({ code: "EXTERNAL" })
    expect(isRetryable(down)).toBe(true)

    server.use(http.get(videosUrl, () => HttpResponse.error()))
    const offline = await failure(library().videos("x"))
    expect(offline).toMatchObject({ code: "EXTERNAL" })
    expect(isRetryable(offline)).toBe(true)
    expect(JSON.stringify([offline.message, offline.details])).not.toContain(
      "secret-key"
    )
  })

  it("answers a 200 that isn't a search result as EXTERNAL", async () => {
    server.use(http.get(videosUrl, () => HttpResponse.text("<html>")))
    expect(await failure(library().videos("x"))).toMatchObject({
      code: "EXTERNAL",
    })
    server.use(http.get(videosUrl, () => HttpResponse.json({ videos: 3 })))
    expect(await failure(library().videos("x"))).toMatchObject({
      code: "EXTERNAL",
    })
  })

  it("answers an abort as CANCELLED", async () => {
    server.use(http.get(videosUrl, () => HttpResponse.json({ videos: [] })))
    const controller = new AbortController()
    controller.abort()
    expect(
      await failure(library().videos("x", controller.signal))
    ).toMatchObject({ code: "CANCELLED" })
  })
})

describe("PexelsLibrary.photos", () => {
  it("searches landscape photos and takes the large2x file at its size", async () => {
    server.use(
      http.get(photosUrl, ({ request }) => {
        const url = new URL(request.url)
        expect(request.headers.get("authorization")).toBe("secret-key")
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
          query: "city",
          orientation: "landscape",
          per_page: "10",
        })
        return HttpResponse.json({ photos: [pexelsPhoto] })
      })
    )
    expect(await library().photos("city")).toEqual([
      {
        id: "9",
        pageUrl: "https://www.pexels.com/photo/9/",
        fileUrl: "https://images.pexels.com/9-large2x.jpg",
        previewUrl: "https://images.pexels.com/9-small.jpg",
        width: 1733,
        height: 1300,
        author: "Bo",
        authorUrl: "https://www.pexels.com/@bo",
      },
    ])
  })
})

describe("PexelsLibrary.download", () => {
  const fileUrl = "https://videos.pexels.com/1280.mp4"
  const target = async () =>
    path.join(await mkdtemp(path.join(os.tmpdir(), "pexels-")), "clip.mp4")

  it("saves the file without sending the key", async () => {
    server.use(
      http.get(fileUrl, ({ request }) => {
        expect(request.headers.get("authorization")).toBeNull()
        return new HttpResponse("video bytes", {
          headers: { "content-type": "video/mp4" },
        })
      })
    )
    const out = await target()
    await library().download(fileUrl, out, "video")
    expect(await readFile(out, "utf8")).toBe("video bytes")
  })

  it("refuses a file past the size cap and leaves nothing behind", async () => {
    const big = new Uint8Array(FOOTAGE.stockMaxBytes + 1)
    server.use(
      http.get(
        fileUrl,
        () =>
          new HttpResponse(big, { headers: { "content-type": "video/mp4" } })
      )
    )
    const out = await target()
    expect(
      await failure(library().download(fileUrl, out, "video"))
    ).toMatchObject({
      code: "TOO_LARGE",
    })
    await expect(stat(out)).rejects.toThrow()
  })

  it("refuses a link that isn't https", async () => {
    expect(
      await failure(
        library().download("http://videos.pexels.com/a.mp4", "x", "video")
      )
    ).toMatchObject({ code: "EXTERNAL" })
  })

  it("refuses a file whose content type isn't the kind asked for", async () => {
    server.use(
      http.get(
        fileUrl,
        () =>
          new HttpResponse("<html>", {
            headers: { "content-type": "text/html" },
          })
      )
    )
    expect(
      await failure(library().download(fileUrl, await target(), "video"))
    ).toMatchObject({ code: "EXTERNAL" })
    server.use(
      http.get(
        fileUrl,
        () =>
          new HttpResponse("x", { headers: { "content-type": "video/mp4" } })
      )
    )
    expect(
      await failure(library().download(fileUrl, await target(), "image"))
    ).toMatchObject({ code: "EXTERNAL" })
  })

  it("downloads only from Pexels hosts", async () => {
    expect(
      await failure(
        library().download(
          "https://evil.example/a.mp4",
          await target(),
          "video"
        )
      )
    ).toMatchObject({ code: "EXTERNAL", details: { host: "evil.example" } })
    server.use(
      http.get(
        fileUrl,
        () =>
          new HttpResponse(null, {
            status: 302,
            headers: { location: "https://player.vimeo.com/a.mp4" },
          })
      )
    )
    const out = await target()
    expect(
      await failure(library().download(fileUrl, out, "video"))
    ).toMatchObject({
      code: "EXTERNAL",
      details: { provider: "pexels", host: "player.vimeo.com" },
    })
    await expect(stat(out)).rejects.toThrow()
  })

  it("answers a failed download as EXTERNAL", async () => {
    server.use(http.get(fileUrl, () => new HttpResponse(null, { status: 404 })))
    expect(
      await failure(library().download(fileUrl, await target(), "video"))
    ).toMatchObject({ code: "EXTERNAL" })
  })
})
