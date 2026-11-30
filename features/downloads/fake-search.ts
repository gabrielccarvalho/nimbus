import type { SearchHit } from "./downloader"

export type FakeChannel = {
  channelId: string
  title: string
  subscribers: number
  uploadsPlaylistId: string
}

export type FakeUpload = SearchHit & {
  views: number
  daysAgo: number
  description: string
}

const CHANNELS = [
  {
    letter: "a",
    title: "Fake Explainers",
    subscribers: 120_000,
    views: 10_000,
  },
  { letter: "b", title: "Fake Lore", subscribers: 800_000, views: 60_000 },
  { letter: "c", title: "Fake Newcomer", subscribers: 9_000, views: 2_000 },
  { letter: "d", title: "Fake Giant", subscribers: 4_000_000, views: 300_000 },
]

// A search whose query names "shorts-only" finds the same videos as Shorts.
export const FAKE_SHORT_SUFFIX = "-short"
export const findsOnlyShorts = (query: string) => query.includes("shorts-only")

const UPLOADS_PER_CHANNEL = 10
const HITS_PER_CHANNEL = 3
const OUTLIER_FACTOR = 20

export const FAKE_SEARCH_CHANNELS: FakeChannel[] = CHANNELS.map(
  ({ letter, title, subscribers }) => ({
    channelId: `UC-fake-${letter}`,
    title,
    subscribers,
    uploadsPlaylistId: `UU-fake-${letter}`,
  })
)

// Uploads are 30 to 45 days old so age barely moves the score. The first
// upload of each channel is its outlier, and b's third is a 90-second Short.
export const FAKE_SEARCH_UPLOADS: FakeUpload[] = CHANNELS.flatMap(
  ({ letter, title, views }) =>
    Array.from({ length: UPLOADS_PER_CHANNEL }, (_, i) => {
      const number = i + 1
      const videoTitle = `${title} video ${number}`
      return {
        videoId: `fake-${letter}-${String(number).padStart(4, "0")}`,
        title: videoTitle,
        channelId: `UC-fake-${letter}`,
        channelTitle: title,
        durationMs:
          letter === "b" && number === 3 ? 90_000 : (8 + number) * 60_000,
        views:
          number === 1
            ? views * OUTLIER_FACTOR
            : views + ((i % 3) * views) / 10,
        daysAgo: 30 + Math.round((i * 15) / (UPLOADS_PER_CHANNEL - 1)),
        description: `What ${videoTitle} covers, in a sentence.`,
      }
    })
)

export const FAKE_SEARCH_HITS: SearchHit[] = FAKE_SEARCH_UPLOADS.filter(
  (upload) => Number(upload.videoId.slice(-4)) <= HITS_PER_CHANNEL
).map(({ videoId, title, channelId, channelTitle, durationMs, views }) => ({
  videoId,
  title,
  channelId,
  channelTitle,
  durationMs,
  views,
}))
