import { describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { Scene } from "../ai/schema"
import { FOOTAGE } from "./config"
import { photosSource } from "./photos-source"
import type { StockLibrary, StockPhoto } from "./stock"

const signal = new AbortController().signal

const scene = (id: string, searchTerms: string[]): Scene => ({
  id,
  narration: "n",
  visual: "v",
  searchTerms,
})

const photo = (id: string, width = 1280, height = 853): StockPhoto => ({
  id,
  pageUrl: `https://pixabay.com/photos/${id}/`,
  fileUrl: `https://pixabay.com/get/${id}_1280.jpg`,
  previewUrl: `https://cdn.pixabay.com/photo/${id}_150.jpg`,
  width,
  height,
  author: "Josch13",
  authorUrl: "https://pixabay.com/users/Josch13-48777/",
})

function library(
  photos: (query: string) => Promise<StockPhoto[]> = async () => [photo("1")]
): StockLibrary {
  return {
    id: "pixabay",
    licence: "pixabay",
    videos: vi.fn(async () => []),
    photos: vi.fn(photos),
    download: vi.fn(async () => {}),
  }
}

describe("photosSource", () => {
  it("credits each photo to its page and author under the library's licence", async () => {
    const [candidate] = await photosSource(library()).candidates(
      scene("a", ["harbour"]),
      signal
    )
    expect(candidate).toEqual({
      key: "pixabay-photo:1",
      previewUrl: "https://cdn.pixabay.com/photo/1_150.jpg",
      origin: {
        tier: 5,
        licence: "pixabay",
        sourceUrl: "https://pixabay.com/photos/1/",
        title: null,
        channel: "Josch13",
        channelUrl: "https://pixabay.com/users/Josch13-48777/",
        sourceStartMs: null,
        sourceKey: "pixabay-photo:1",
      },
    })
  })

  it("tries the second term only when the first finds nothing, and searches a term once a run", async () => {
    const stock = library(async (query) =>
      query === "nothing" ? [] : [photo("1")]
    )
    const source = photosSource(stock)
    await source.candidates(
      scene("a", ["Nothing ", "harbour", "third"]),
      signal
    )
    await source.candidates(scene("b", ["harbour"]), signal)
    expect(vi.mocked(stock.photos).mock.calls.map(([query]) => query)).toEqual([
      "nothing",
      "harbour",
    ])
  })

  it("stops at the search budget", async () => {
    const stock = library()
    const source = photosSource(stock)
    for (let i = 0; i < FOOTAGE.photoSearches + 3; i++) {
      await source.candidates(scene(`s${i}`, [`term ${i}`]), signal)
    }
    expect(stock.photos).toHaveBeenCalledTimes(FOOTAGE.photoSearches)
  })

  it("offers at most six photos, landscape first, none too small for a clean 16:9 crop", async () => {
    const keys = async (found: StockPhoto[]) =>
      (
        await photosSource(library(async () => found)).candidates(
          scene("a", ["harbour"]),
          signal
        )
      ).map((candidate) => candidate.key.replace("pixabay-photo:", ""))

    expect(
      await keys([
        photo("square", 1280, 1280),
        photo("portrait", 853, 1280),
        photo("narrow", 1200, 675),
        photo("wide"),
        photo("rounded", 1280, 719),
      ])
    ).toEqual(["wide", "rounded", "square"])
    expect(
      await keys(Array.from({ length: 9 }, (_, i) => photo(`${i}`)))
    ).toHaveLength(FOOTAGE.stillCandidates)
  })

  it("throws a failed search", async () => {
    const source = photosSource(
      library(async () => {
        throw new AppError("UNAUTHORIZED", "Pixabay refused the server's key")
      })
    )
    await expect(
      source.candidates(scene("a", ["harbour"]), signal)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("downloads the large image and the preview as images", async () => {
    const stock = library()
    const source = photosSource(stock)
    const [candidate] = await source.candidates(scene("a", ["x"]), signal)
    await source.download(candidate!, "/tmp/full", signal)
    await source.downloadPreview(candidate!, "/tmp/preview", signal)
    expect(vi.mocked(stock.download).mock.calls).toEqual([
      ["https://pixabay.com/get/1_1280.jpg", "/tmp/full", "image", signal],
      [
        "https://cdn.pixabay.com/photo/1_150.jpg",
        "/tmp/preview",
        "image",
        signal,
      ],
    ])
  })
})
