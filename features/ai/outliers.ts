import type { PublicVideo } from "../publishing/youtube"
import type { Outlier } from "./schema"

export const OUTLIER = {
  minAgeDays: 1,
  maxAgeDays: 730,
  matureDays: 30,
  minMaturity: 0.2,
  minLongFormMs: 180_000,
  minChannelUploads: 3,
  recentUploads: 15,
  threshold: 2,
  keep: 10,
} as const

const DAY_MS = 86_400_000

const ageDays = (publishedAt: Date, now: Date) =>
  (now.getTime() - publishedAt.getTime()) / DAY_MS

export function maturity(ageDays: number) {
  const ratio = Math.log1p(ageDays) / Math.log1p(OUTLIER.matureDays)
  return Math.min(1, Math.max(OUTLIER.minMaturity, ratio))
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2
}

export function channelMedian(
  uploads: readonly Pick<PublicVideo, "views" | "publishedAt">[],
  now: Date
) {
  const recent = uploads
    .filter((upload) => ageDays(upload.publishedAt, now) >= OUTLIER.minAgeDays)
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, OUTLIER.recentUploads)
  if (recent.length < OUTLIER.minChannelUploads) return null
  return median(
    recent.map(
      (upload) => upload.views / maturity(ageDays(upload.publishedAt, now))
    )
  )
}

export function scoreOutliers(
  videos: readonly PublicVideo[],
  medians: ReadonlyMap<string, number | null>,
  now: Date
): Outlier[] {
  const scored: Outlier[] = []
  for (const video of videos) {
    const age = ageDays(video.publishedAt, now)
    const median = medians.get(video.channelId)
    if (
      !median ||
      video.durationMs === null ||
      video.durationMs <= OUTLIER.minLongFormMs ||
      age < OUTLIER.minAgeDays ||
      age > OUTLIER.maxAgeDays
    ) {
      continue
    }
    const score = video.views / maturity(age) / median
    scored.push({
      videoId: video.videoId,
      title: video.title,
      description: video.description.slice(0, 500),
      channelId: video.channelId,
      channelTitle: video.channelTitle,
      views: video.views,
      publishedAt: video.publishedAt.toISOString(),
      durationMs: video.durationMs,
      channelMedian: median,
      score,
      outlier: score >= OUTLIER.threshold,
      opening: null,
    })
  }
  return scored
    .sort((a, b) => b.score - a.score || b.views - a.views)
    .slice(0, OUTLIER.keep)
}
