import { readFileSync } from "node:fs"
import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { http, HttpResponse } from "msw"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import type { AppError } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import { COMMONS_API, commonsUserAgent, WikimediaCommons } from "./commons"

// Captured from the live API on 2026-12-01 ("lighthouse"), cut to six pages.
const searchFixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "__fixtures__", "commons-search.json"),
    "utf8"
  )
) as { query: { pages: unknown[] } }

const waits: number[] = []
const library = (agent = commonsUserAgent()) =>
  new WikimediaCommons(agent, COMMONS_API, (ms) => {
    waits.push(ms)
    return Promise.resolve()
  })

const maxlag = () =>
  HttpResponse.json(
    {
      error: {
        code: "maxlag",
        info: "Waiting for 10.192.32.17: 0.075362 seconds lagged.",
      },
    },
    { headers: { "retry-after": "5" } }
  )

const thumb = (name: string, width: number) =>
  `https://thumb.wikimedia.org/wikipedia/commons/thumb/2/25/${name}/${width}px-${name}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail`

async function failure(promise: Promise<unknown>) {
  return (await promise.then(
    () => null,
    (error: unknown) => error
  )) as AppError
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => {
  server.resetHandlers()
  waits.length = 0
})
afterAll(() => server.close())

describe("WikimediaCommons.search", () => {
  it("searches the File namespace and keeps usable files in search order", async () => {
    const params: Record<string, string>[] = []
    server.use(
      http.get(COMMONS_API, ({ request }) => {
        params.push(Object.fromEntries(new URL(request.url).searchParams))
        return HttpResponse.json({
          ...searchFixture,
          query: { pages: [...searchFixture.query.pages].reverse() },
        })
      })
    )
    const files = await library().search("lighthouse")
    expect(params).toEqual([
      {
        action: "query",
        format: "json",
        formatversion: "2",
        maxlag: "5",
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: "lighthouse filetype:bitmap",
        gsrlimit: "20",
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: "320",
        iiextmetadatafilter:
          "LicenseShortName|License|LicenseUrl|Artist|Restrictions|NonFree",
        iiextmetadatalanguage: "en",
      },
    ])
    expect(files.map((file) => file.pageId)).toEqual([42048641, 103258877])
    expect(files[0]).toEqual({
      pageId: 42048641,
      title:
        "File:Port and lighthouse overnight storm with lightning in Port-la-Nouvelle.jpg",
      pageUrl:
        "https://commons.wikimedia.org/wiki/File:Port_and_lighthouse_overnight_storm_with_lightning_in_Port-la-Nouvelle.jpg",
      previewUrl:
        "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c2/Port_and_lighthouse_overnight_storm_with_lightning_in_Port-la-Nouvelle.jpg/330px-Port_and_lighthouse_overnight_storm_with_lightning_in_Port-la-Nouvelle.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
      licence: {
        name: "CC BY 2.0",
        url: "https://creativecommons.org/licenses/by/2.0",
      },
      artist: {
        name: "Maxime Raynal from France",
        url: "https://www.flickr.com/people/108892623@N02",
      },
    })
    expect(files[1]!.artist).toEqual({
      name: "Ted.ns",
      url: "https://commons.wikimedia.org/w/index.php?title=User:Ted.ns&action=edit&redlink=1",
    })
  })

  it("drops a file whose preview or page sits off Wikimedia's hosts", async () => {
    const usable = (
      searchFixture.query.pages as {
        pageid: number
        imageinfo: Record<string, unknown>[]
      }[]
    ).find((p) => p.pageid === 103258877)!
    const info = usable.imageinfo[0]!
    server.use(
      http.get(COMMONS_API, () =>
        HttpResponse.json({
          query: {
            pages: [
              {
                ...usable,
                pageid: 1,
                imageinfo: [
                  { ...info, thumburl: "https://evil.example/a.jpg" },
                ],
              },
              {
                ...usable,
                pageid: 2,
                imageinfo: [
                  { ...info, descriptionurl: "http://commons.wikimedia.org/x" },
                ],
              },
              { pageid: 3, title: "File:Broken.jpg" },
            ],
          },
        })
      )
    )
    expect(await library().search("lighthouse")).toEqual([])
  })

  it("answers nothing when the search finds nothing", async () => {
    server.use(
      http.get(COMMONS_API, () => HttpResponse.json({ batchcomplete: true }))
    )
    expect(await library().search("qwxz")).toEqual([])
  })

  it("sends the bot User-Agent with the operator's contact and never anything else", async () => {
    const agents: (string | null)[] = []
    server.use(
      http.get(COMMONS_API, ({ request }) => {
        agents.push(request.headers.get("user-agent"))
        expect(request.headers.get("cookie")).toBeNull()
        expect(request.headers.get("authorization")).toBeNull()
        return HttpResponse.json({ batchcomplete: true })
      })
    )
    await library().search("a")
    await library(commonsUserAgent("https://nimbus.example/contact")).search(
      "a"
    )
    expect(agents).toEqual([
      "NimbusFootageBot/1.0 bot",
      "NimbusFootageBot/1.0 (+https://nimbus.example/contact) bot",
    ])
  })

  it("treats a maxlag error as Commons being away", async () => {
    let calls = 0
    server.use(
      http.get(COMMONS_API, () => {
        calls++
        return maxlag()
      })
    )
    const error = await failure(library().search("lighthouse"))
    expect(error).toMatchObject({
      code: "EXTERNAL",
      message:
        "Wikimedia Commons didn't answer. Its images are skipped for now.",
    })
    expect(calls).toBe(2)
    expect(waits).toEqual([5_000])
  })

  it("waits as long as Retry-After asks once, then searches again", async () => {
    let calls = 0
    server.use(
      http.get(COMMONS_API, () => {
        calls++
        return calls === 1
          ? new HttpResponse(null, {
              status: 429,
              headers: { "retry-after": "60" },
            })
          : HttpResponse.json({ batchcomplete: true })
      })
    )
    expect(await library().search("lighthouse")).toEqual([])
    expect(waits).toEqual([10_000])
  })

  it.each([
    ["a server error", () => new HttpResponse(null, { status: 503 })],
    [
      "an API error",
      () => HttpResponse.json({ error: { code: "badvalue", info: "x" } }),
    ],
    ["a body that isn't JSON", () => new HttpResponse("<html>")],
    ["a network failure", () => HttpResponse.error()],
  ])("reports %s as Commons being away", async (_, answer) => {
    server.use(http.get(COMMONS_API, answer))
    expect(await failure(library().search("lighthouse"))).toMatchObject({
      code: "EXTERNAL",
      message:
        "Wikimedia Commons didn't answer. Its images are skipped for now.",
    })
  })

  it("stops when cancelled", async () => {
    server.use(
      http.get(COMMONS_API, () => HttpResponse.json({ batchcomplete: true }))
    )
    const controller = new AbortController()
    controller.abort()
    expect(
      await failure(library().search("lighthouse", controller.signal))
    ).toMatchObject({ code: "CANCELLED" })
  })
})

describe("WikimediaCommons.fileUrl", () => {
  it("asks for a 1920 px link and accepts the original when it is narrower", async () => {
    const params: Record<string, string>[] = []
    const answers = [
      thumb("Lighthouse.jpg", 1920),
      "https://upload.wikimedia.org/wikipedia/commons/2/25/Small.jpg",
    ]
    server.use(
      http.get(COMMONS_API, ({ request }) => {
        params.push(Object.fromEntries(new URL(request.url).searchParams))
        return HttpResponse.json({
          batchcomplete: true,
          query: {
            pages: [
              {
                pageid: 103258877,
                title: "File:Lighthouse.jpg",
                imageinfo: [{ thumburl: answers[params.length - 1] }],
              },
            ],
          },
        })
      })
    )
    expect(await library().fileUrl("File:Lighthouse.jpg")).toBe(answers[0])
    expect(await library().fileUrl("File:Small.jpg")).toBe(answers[1])
    expect(params[0]).toEqual({
      action: "query",
      format: "json",
      formatversion: "2",
      maxlag: "5",
      titles: "File:Lighthouse.jpg",
      prop: "imageinfo",
      iiprop: "url",
      iiurlwidth: "1920",
    })
  })

  it("can't download a file that's gone", async () => {
    server.use(
      http.get(COMMONS_API, () =>
        HttpResponse.json({
          query: { pages: [{ title: "File:Gone.jpg", missing: true }] },
        })
      )
    )
    expect(await failure(library().fileUrl("File:Gone.jpg"))).toMatchObject({
      code: "EXTERNAL",
      retryable: false,
    })
  })
})

describe("WikimediaCommons.download", () => {
  it("downloads an image from Wikimedia's hosts with the bot User-Agent", async () => {
    const link = thumb("Lighthouse.jpg", 1920)
    let agent: string | null = null
    server.use(
      http.get(link.split("?")[0]!, ({ request }) => {
        agent = request.headers.get("user-agent")
        return new HttpResponse("jpeg", {
          headers: { "content-type": "image/jpeg" },
        })
      })
    )
    const dir = await mkdtemp(path.join(os.tmpdir(), "nimbus-commons-"))
    const file = path.join(dir, "image.jpg")
    await library().download(link, file)
    expect(await readFile(file, "utf8")).toBe("jpeg")
    expect(agent).toBe("NimbusFootageBot/1.0 bot")
  })

  it("won't open a file link on another host", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nimbus-commons-"))
    expect(
      await failure(
        library().download(
          "https://evil.example/a.jpg",
          path.join(dir, "image.jpg")
        )
      )
    ).toMatchObject({
      code: "EXTERNAL",
      message: "This file link points somewhere we won't open",
    })
  })
})
