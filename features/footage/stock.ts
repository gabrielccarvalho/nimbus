import "server-only"

import { getEnv } from "@/lib/env"

import { FakeStockLibrary } from "./fake-stock"
import { PexelsLibrary } from "./pexels"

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
  width: number
  height: number
  author: string
  authorUrl: string
}

export interface StockLibrary {
  readonly id: "pexels" | "fake"
  videos(query: string, signal?: AbortSignal): Promise<StockVideo[]>
  photos(query: string, signal?: AbortSignal): Promise<StockPhoto[]>
  download(
    fileUrl: string,
    file: string,
    kind: "video" | "image",
    signal?: AbortSignal
  ): Promise<void>
}

export function getStockLibrary(): StockLibrary | null {
  const env = getEnv()
  if (env.STOCK_FOOTAGE === "fake") {
    return new FakeStockLibrary(env.FAKE_DOWNLOAD_FILE)
  }
  return env.PEXELS_API_KEY ? new PexelsLibrary(env.PEXELS_API_KEY) : null
}
