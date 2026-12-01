import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { http, HttpResponse } from "msw"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { AppError } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import type { Scene } from "../ai/schema"
import {
  COMMONS_API,
  type CommonsFile,
  type CommonsLibrary,
  commonsUserAgent,
  WikimediaCommons,
} from "./commons"
import { commonsSource } from "./commons-source"
import { FOOTAGE } from "./config"

const signal = new AbortController().signal

const scene = (id: string, searchTerms: string[]): Scene => ({
  id,
  narration: "n",
  visual: "v",
  searchTerms,
})

const commonsFile = (pageId: number): CommonsFile => ({
  pageId,
  title: `File:Lighthouse ${pageId}.jpg`,
  pageUrl: `https://commons.wikimedia.org/wiki/File:Lighthouse_${pageId}.jpg`,
  previewUrl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Lighthouse_${pageId}.jpg/330px-Lighthouse_${pageId}.jpg`,
  licence: {
    name: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0",
  },
  artist: {
    name: "Ted.ns",
    url: "https://commons.wikimedia.org/wiki/User:Ted.ns",
  },
})

function library(
  search: (term: string) => Promise<CommonsFile[]> = async () => [
    commonsFile(7),
  ]
): CommonsLibrary {
  return {
    search: vi.fn(search),
    fileUrl: vi.fn(
      async (title: string) =>
        `https://upload.wikimedia.org/wikipedia/commons/a/ab/${title.slice(5)}`
    ),
    download: vi.fn(async () => {}),
  }
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe("commonsSource", () => {
  it("records author, licence and page on the origin", async () => {
    const [candidate] = await commonsSource(library()).candidates(
      scene("a", ["lighthouse"]),
      signal
    )
    expect(candidate).toEqual({
      key: "commons:7",
      previewUrl:
        "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Lighthouse_7.jpg/330px-Lighthouse_7.jpg",
      origin: {
        tier: 5,
        licence: "commons",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Lighthouse_7.jpg",
        title: "Lighthouse 7.jpg",
        channel: "Ted.ns",
        channelUrl: "https://commons.wikimedia.org/wiki/User:Ted.ns",
        sourceStartMs: null,
        sourceKey: "commons:7",
        licenceName: "CC BY 4.0",
        licenceUrl: "https://creativecommons.org/licenses/by/4.0",
      },
    })
  })

  it("leaves out a missing licence link and an empty author", async () => {
    const [candidate] = await commonsSource(
      library(async () => [
        {
          ...commonsFile(8),
          licence: { name: "Public domain", url: null },
          artist: { name: "", url: null },
        },
      ])
    ).candidates(scene("a", ["lighthouse"]), signal)
    expect(candidate!.origin).not.toHaveProperty("licenceUrl")
    expect(candidate!.origin).toMatchObject({
      licenceName: "Public domain",
      channel: null,
      channelUrl: null,
    })
  })

  it("tries the second term only when the first finds nothing, and searches a term once a run", async () => {
    const commons = library(async (term) =>
      term === "nothing" ? [] : [commonsFile(1)]
    )
    const source = commonsSource(commons)
    await source.candidates(
      scene("a", ["Nothing ", "lighthouse", "third"]),
      signal
    )
    await source.candidates(scene("b", ["lighthouse"]), signal)
    expect(vi.mocked(commons.search).mock.calls.map(([term]) => term)).toEqual([
      "nothing",
      "lighthouse",
    ])
  })

  it("stops at the search budget and offers at most six files", async () => {
    const commons = library(async () =>
      Array.from({ length: 9 }, (_, i) => commonsFile(i + 1))
    )
    const source = commonsSource(commons)
    expect(await source.candidates(scene("a", ["term"]), signal)).toHaveLength(
      FOOTAGE.stillCandidates
    )
    for (let i = 0; i < FOOTAGE.commonsSearches + 3; i++) {
      await source.candidates(scene(`s${i}`, [`term ${i}`]), signal)
    }
    expect(commons.search).toHaveBeenCalledTimes(FOOTAGE.commonsSearches)
  })

  it("throws a failed search", async () => {
    const source = commonsSource(
      library(async () => {
        throw new AppError("EXTERNAL", "Wikimedia Commons didn't answer")
      })
    )
    await expect(
      source.candidates(scene("a", ["lighthouse"]), signal)
    ).rejects.toMatchObject({ code: "EXTERNAL" })
  })

  it("downloads the 1920 px file and the preview", async () => {
    const commons = library()
    const source = commonsSource(commons)
    const [candidate] = await source.candidates(scene("a", ["x"]), signal)
    await source.download(candidate!, "/tmp/full", signal)
    await source.downloadPreview(candidate!, "/tmp/preview", signal)
    expect(vi.mocked(commons.fileUrl).mock.calls).toEqual([
      ["File:Lighthouse 7.jpg", signal],
    ])
    expect(vi.mocked(commons.download).mock.calls).toEqual([
      [
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/Lighthouse 7.jpg",
        "/tmp/full",
        signal,
      ],
      [candidate!.previewUrl, "/tmp/preview", signal],
    ])
  })

  it("downloads only from Wikimedia's upload and thumb hosts", async () => {
    const fetched: string[] = []
    const answer = (thumburl: string) =>
      HttpResponse.json({
        query: { pages: [{ pageid: 7, imageinfo: [{ thumburl }] }] },
      })
    const links = [
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Lighthouse_7.jpg",
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Lighthouse_7.jpg/1920px-Lighthouse_7.jpg",
      "https://evil.example/Lighthouse_7.jpg",
      "https://upload.wikimedia.org:8443/Lighthouse_7.jpg",
      "http://upload.wikimedia.org/Lighthouse_7.jpg",
    ]
    let asked = 0
    server.use(
      http.get(COMMONS_API, () => answer(links[asked++]!)),
      ...["upload.wikimedia.org", "thumb.wikimedia.org", "evil.example"].map(
        (host) =>
          http.get(`https://${host}/*`, ({ request }) => {
            fetched.push(new URL(request.url).host)
            return new HttpResponse("jpeg", {
              headers: { "content-type": "image/jpeg" },
            })
          })
      )
    )
    const commons = new WikimediaCommons(commonsUserAgent())
    vi.spyOn(commons, "search").mockResolvedValue([commonsFile(7)])
    const source = commonsSource(commons)
    const [candidate] = await source.candidates(scene("a", ["x"]), signal)
    const dir = await mkdtemp(path.join(os.tmpdir(), "nimbus-commons-"))
    const outcomes: string[] = []
    for (const [n] of links.entries()) {
      outcomes.push(
        await source
          .download(candidate!, path.join(dir, `${n}.jpg`), signal)
          .then(
            () => "ok",
            (error: AppError) => error.message
          )
      )
    }
    expect(outcomes).toEqual([
      "ok",
      "ok",
      ...Array(3).fill("This file link points somewhere we won't open"),
    ])
    expect(fetched).toEqual(["upload.wikimedia.org", "thumb.wikimedia.org"])
  })
})
