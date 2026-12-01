import "server-only"

import { copyFile, writeFile } from "node:fs/promises"

import { AppError } from "@/lib/errors"

import type { StockLibrary, StockPhoto, StockVideo } from "./stock"

const FAKE_VIDEO_MS = 20_000
const NO_STOCK = "nostock"

const PIXEL_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAxAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABQYQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAkAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCbAaJBAAAAAAAAAAAAAAAAAAAAAAf/2Q==",
  "base64"
)

function fakeVideo(n: number): StockVideo {
  return {
    id: `fake-${n}`,
    pageUrl: `https://www.pexels.com/video/fake-${n}/`,
    durationMs: FAKE_VIDEO_MS,
    fileUrl: `https://videos.pexels.com/fake-${n}.mp4`,
    width: 1280,
    height: 720,
    author: "Fake author",
    authorUrl: "https://www.pexels.com/@fake",
  }
}

function fakePhoto(n: number): StockPhoto {
  return {
    id: `fake-photo-${n}`,
    pageUrl: `https://www.pexels.com/photo/fake-photo-${n}/`,
    fileUrl: `https://images.pexels.com/fake-photo-${n}.jpg`,
    width: 1920,
    height: 1080,
    author: "Fake author",
    authorUrl: "https://www.pexels.com/@fake",
  }
}

export class FakeStockLibrary implements StockLibrary {
  readonly id = "fake"

  constructor(private readonly file: string | undefined) {}

  async videos(query: string) {
    return query.includes(NO_STOCK) ? [] : [1, 2, 3, 4].map(fakeVideo)
  }

  async photos(query: string) {
    return query.includes(NO_STOCK) ? [1, 2].map(fakePhoto) : []
  }

  async download(fileUrl: string, file: string) {
    if (fileUrl.endsWith(".jpg")) {
      await writeFile(file, PIXEL_JPEG)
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
