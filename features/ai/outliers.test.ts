import { describe, expect, it } from "vitest"

import type { PublicVideo } from "../publishing/youtube"
import { channelMedian, scoreOutliers } from "./outliers"

const now = new Date("2026-11-30T00:00:00Z")
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000)
const uploads = Array.from({ length: 15 }, (_, i) => ({
  views: 10_000,
  publishedAt: daysAgo(30 + i),
}))
const video = (over: Partial<PublicVideo>): PublicVideo => ({
  videoId: "v",
  channelId: "A",
  channelTitle: "A",
  title: "t",
  description: "",
  publishedAt: daysAgo(60),
  durationMs: 600_000,
  views: 50_000,
  ...over,
})

describe("outliers", () => {
  it("medians a channel's recent uploads, age-corrected", () => {
    expect(channelMedian(uploads, now)).toBe(10_000)
    expect(channelMedian(uploads.slice(0, 2), now)).toBeNull()
  })

  it("scores views over the channel's median", () => {
    const [top] = scoreOutliers([video({})], new Map([["A", 10_000]]), now)
    expect(top).toMatchObject({ score: 5, outlier: true, opening: null })
  })

  it("lifts a 3-day-old video by its age", () => {
    const [young] = scoreOutliers(
      [video({ publishedAt: daysAgo(3), views: 5_000 })],
      new Map([["A", 10_000]]),
      now
    )
    expect(young!.score).toBeCloseTo(1.24, 2)
    expect(young!.outlier).toBe(false)
  })

  it("leaves out Shorts, day-old videos and channels without a median", () => {
    expect(
      scoreOutliers(
        [
          video({ durationMs: 90_000 }),
          video({ durationMs: null }),
          video({ publishedAt: daysAgo(0.5) }),
          video({ channelId: "B" }),
        ],
        new Map([
          ["A", 10_000],
          ["B", null],
        ]),
        now
      )
    ).toEqual([])
  })

  it("keeps the 10 best", () => {
    const videos = Array.from({ length: 14 }, (_, i) =>
      video({ videoId: `v${i}`, views: 20_000 + i * 10_000 })
    )
    const result = scoreOutliers(videos, new Map([["A", 10_000]]), now)
    expect(result).toHaveLength(10)
    expect(result[0]!.views).toBe(150_000)
  })
})
