import "server-only"

import type { Db } from "@/lib/db"
import { getEnv } from "@/lib/env"

import { FakeStockLibrary } from "./fake-stock"
import { PexelsLibrary } from "./pexels"
import { PixabayLibrary } from "./pixabay"
import { providerCache } from "./provider-cache"

export type StockVideo = {
  id: string
  pageUrl: string
  durationMs: number
  fileUrl: string
  width: number
  height: number
  author: string
  authorUrl: string
}

export type StockPhoto = {
  id: string
  pageUrl: string
  fileUrl: string
  previewUrl: string
  // fileUrl's size, estimated from the provider's documented resize rule.
  width: number
  height: number
  author: string
  authorUrl: string
}

export interface StockLibrary {
  readonly id: "pexels" | "pixabay" | "fake"
  readonly licence: "pexels" | "pixabay"
  videos(query: string, signal?: AbortSignal): Promise<StockVideo[]>
  photos(query: string, signal?: AbortSignal): Promise<StockPhoto[]>
  download(
    fileUrl: string,
    file: string,
    kind: "video" | "image",
    signal?: AbortSignal
  ): Promise<void>
}

export function getStockLibrary(db: Db): StockLibrary | null {
  const env = getEnv()
  switch (env.STOCK_FOOTAGE) {
    case "fake":
      return new FakeStockLibrary(env.FAKE_DOWNLOAD_FILE)
    case "pixabay":
      return env.PIXABAY_API_KEY
        ? new PixabayLibrary(env.PIXABAY_API_KEY, providerCache(db))
        : null
    case "pexels":
      return env.PEXELS_API_KEY ? new PexelsLibrary(env.PEXELS_API_KEY) : null
  }
}
