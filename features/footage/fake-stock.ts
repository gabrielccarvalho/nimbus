import "server-only"

import { copyFile, writeFile } from "node:fs/promises"

import { AppError } from "@/lib/errors"

import { fakeJpeg } from "./fake-jpeg"
import type { StockLibrary, StockPhoto, StockVideo } from "./stock"

const FAKE_VIDEO_MS = 20_000
const NO_STOCK = "nostock"
const NO_PHOTO = "nophoto"

function fakeVideo(n: number): StockVideo {
  return {
    id: `fake-${n}`,
    pageUrl: `https://pixabay.com/videos/id-fake-${n}/`,
    durationMs: FAKE_VIDEO_MS,
    fileUrl: `https://cdn.pixabay.com/video/fake-${n}.mp4`,
    width: 1280,
    height: 720,
    author: "Fake author",
    authorUrl: "https://pixabay.com/users/fake-1/",
  }
}

function fakePhoto(n: number): StockPhoto {
  return {
    id: `fake-photo-${n}`,
    pageUrl: `https://pixabay.com/photos/fake-photo-${n}/`,
    fileUrl: `https://pixabay.com/get/fake-photo-${n}.jpg`,
    previewUrl: `https://cdn.pixabay.com/photo/fake-photo-${n}_150.jpg`,
    width: 1920,
    height: 1080,
    author: "Fake author",
    authorUrl: "https://pixabay.com/users/fake-1/",
  }
}

export class FakeStockLibrary implements StockLibrary {
  readonly id = "fake"
  readonly licence = "pixabay"

  constructor(private readonly file: string | undefined) {}

  async videos(query: string) {
    return query.includes(NO_STOCK) ? [] : [1, 2, 3, 4].map(fakeVideo)
  }

  async photos(query: string) {
    return query.includes(NO_PHOTO) ? [] : [1, 2].map(fakePhoto)
  }

  async download(fileUrl: string, file: string) {
    if (fileUrl.endsWith(".jpg")) {
      await writeFile(file, await fakeJpeg(1280, 720))
      return
    }
    if (!this.file) {
      throw new AppError(
        "DEPENDENCY_MISSING",
        "Set FAKE_DOWNLOAD_FILE to use the fake stock library"
      )
    }
    await copyFile(this.file, file)
  }
}
