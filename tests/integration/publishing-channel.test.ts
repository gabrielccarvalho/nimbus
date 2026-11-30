import { eq } from "drizzle-orm"
import { http, HttpResponse } from "msw"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { YOUTUBE_SCOPES } from "@/features/accounts/schema"
import {
  FAKE_SEARCH_CHANNELS,
  FAKE_SEARCH_HITS,
} from "@/features/downloads/fake-search"
import { clipRepository } from "@/features/clips/repository"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { publishingRepository } from "@/features/publishing/repository"
import {
  ensureYouTubeChannel,
  syncYouTubeChannel,
} from "@/features/publishing/service"
import { YouTubeFake } from "@/features/publishing/youtube-fake"
import { YouTubeHttp } from "@/features/publishing/youtube-http"
import { AppError } from "@/lib/errors"
import { account, user, workspaces, youtubeQuotaUsage } from "@/lib/db/schema"

import { server } from "../utils/msw"
import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv
beforeEach(async () => {
  env = await createTestEnv({ YOUTUBE_CLIENT: "fake" })
})
afterEach(() => {
  vi.restoreAllMocks()
  env.cleanup()
})

async function seed(scope: string[], updatedAt = new Date()) {
  const userId = crypto.randomUUID()
  const accountId = crypto.randomUUID()
  const workspaceId = crypto.randomUUID()
  await env.db
    .insert(user)
    .values({ id: userId, name: "A", email: `${userId}@example.com` })
  await env.db.insert(workspaces).values({ id: workspaceId, name: "Studio" })
  await env.db.insert(account).values({
    id: accountId,
    accountId: "g-1",
    providerId: "google",
    userId,
    accessToken: "token",
    refreshToken: "refresh",
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    scope: scope.join(","),
    updatedAt,
  })
  return {
    workspaceId,
    google: { id: accountId, scope: scope.join(","), updatedAt },
  }
}

describe("ensureYouTubeChannel", () => {
  it("creates the channel once and then makes no network call", async () => {
    const myChannel = vi.spyOn(YouTubeFake.prototype, "myChannel")
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES)

    const created = await ensureYouTubeChannel(env.db, workspaceId, google)
    expect(created).toMatchObject({ channelId: "UC-fake", status: "ok" })
    const again = await ensureYouTubeChannel(env.db, workspaceId, google)
    expect(again?.id).toBe(created?.id)
    expect(myChannel).toHaveBeenCalledOnce()
  })

  it("creates nothing when only the original scopes were granted", async () => {
    const myChannel = vi.spyOn(YouTubeFake.prototype, "myChannel")
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES.slice(0, 2))

    expect(await ensureYouTubeChannel(env.db, workspaceId, google)).toBe(
      undefined
    )
    expect(await publishingRepository(env.db).getChannel(workspaceId)).toBe(
      undefined
    )
    expect(myChannel).not.toHaveBeenCalled()
  })

  it("skips creation when the daily quota is spent", async () => {
    const env2 = await createTestEnv({
      YOUTUBE_CLIENT: "fake",
      YOUTUBE_DAILY_QUOTA: "1",
    })
    try {
      const { workspaceId, google } = await seed(YOUTUBE_SCOPES)
      await publishingRepository(env2.db).spendQuota({
        day: new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Los_Angeles",
        }).format(new Date()),
        workspaceId: null,
        kind: "list",
        units: 1,
        budget: 10,
      })
      expect(await ensureYouTubeChannel(env2.db, workspaceId, google)).toBe(
        undefined
      )
    } finally {
      env2.cleanup()
    }
  })

  it("clears needs_reconnect once the account was refreshed after the row", async () => {
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES)
    const repo = publishingRepository(env.db)
    const channel = await repo.upsertChannel({
      workspaceId,
      accountId: google.id,
      channelId: "UC1",
      title: "Mine",
      status: "needs_reconnect",
    })
    const reauthorized = {
      ...google,
      updatedAt: new Date(channel.updatedAt.getTime() + 1000),
    }

    const result = await ensureYouTubeChannel(env.db, workspaceId, reauthorized)
    expect(result?.status).toBe("ok")
    expect((await repo.getChannel(workspaceId))?.status).toBe("ok")
  })

  it("keeps needs_reconnect while the account is older than the row", async () => {
    const { workspaceId, google } = await seed(
      YOUTUBE_SCOPES,
      new Date(Date.now() - 60_000)
    )
    const repo = publishingRepository(env.db)
    await repo.upsertChannel({
      workspaceId,
      accountId: google.id,
      channelId: "UC1",
      title: "Mine",
      status: "needs_reconnect",
    })
    const result = await ensureYouTubeChannel(env.db, workspaceId, google)
    expect(result?.status).toBe("needs_reconnect")
  })
})

describe("syncYouTubeChannel", () => {
  it("surfaces a missing channel and does not retry or book quota again", async () => {
    const myChannel = vi
      .spyOn(YouTubeFake.prototype, "myChannel")
      .mockRejectedValue(new AppError("NOT_FOUND", "No YouTube channel"))
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES)

    const first = await syncYouTubeChannel(env.db, workspaceId, google)
    expect(first).toEqual({ channel: undefined, error: "No YouTube channel" })
    const second = await syncYouTubeChannel(env.db, workspaceId, google)
    expect(second.error).toBe("No YouTube channel")
    expect(myChannel).toHaveBeenCalledOnce()
    const usage = await env.db.select().from(youtubeQuotaUsage)
    expect(usage).toHaveLength(1)
  })

  it("retries once the Google account was reauthorized", async () => {
    const myChannel = vi
      .spyOn(YouTubeFake.prototype, "myChannel")
      .mockRejectedValueOnce(new AppError("NOT_FOUND", "No YouTube channel"))
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES)

    await syncYouTubeChannel(env.db, workspaceId, google)
    const result = await syncYouTubeChannel(env.db, workspaceId, {
      ...google,
      updatedAt: new Date(google.updatedAt.getTime() + 1000),
    })
    expect(result.error).toBeNull()
    expect(result.channel?.channelId).toBe("UC-fake")
    expect(myChannel).toHaveBeenCalledTimes(2)
  })
})

describe("unlinking Google", () => {
  it("keeps the channel and its publications, and reconnecting re-attaches it", async () => {
    const { workspaceId, google } = await seed(YOUTUBE_SCOPES)
    const repo = publishingRepository(env.db)
    const channel = (await ensureYouTubeChannel(env.db, workspaceId, google))!
    const project = await projectRepository(env.db).create({
      workspaceId,
      name: "Stream",
      settings: defaultProjectSettings,
    })
    const [clip] = await clipRepository(env.db).replaceCandidates(project.id, [
      { startMs: 0, endMs: 20_000, title: "A", score: 0.5 },
    ])
    const publication = await repo.createPublication({
      clipId: clip!.id,
      channelId: channel.id,
      metadata: {
        title: "Clutch",
        description: "",
        tags: [],
        privacy: "private",
        publishAt: null,
      },
      status: "published",
    })

    await env.db.delete(account).where(eq(account.id, google.id))

    const kept = await repo.getChannel(workspaceId)
    expect(kept).toMatchObject({
      id: channel.id,
      accountId: null,
      status: "needs_reconnect",
    })
    expect(await repo.getPublication(publication.id)).toMatchObject({
      channelId: channel.id,
      status: "published",
    })
    expect(await repo.countPublished(channel.id)).toBe(1)

    const relinked = await seed(YOUTUBE_SCOPES)
    const reattached = await ensureYouTubeChannel(
      env.db,
      workspaceId,
      relinked.google
    )
    expect(reattached).toMatchObject({
      id: channel.id,
      accountId: relinked.google.id,
      status: "ok",
    })
    expect(await repo.getChannel(workspaceId)).toMatchObject({
      accountId: relinked.google.id,
      status: "ok",
    })
  })
})

describe("public stats", () => {
  const API = "https://www.googleapis.com/youtube/v3"

  it("reads public video and channel stats", async () => {
    const asked: URLSearchParams[] = []
    server.use(
      http.get(`${API}/videos`, ({ request }) => {
        asked.push(new URL(request.url).searchParams)
        return HttpResponse.json({
          items: [
            {
              id: "C0ce_TW2iFI",
              snippet: {
                channelId: "UCPSK03NlFkv5bzbwv0pI32Q",
                channelTitle: "MrWasted",
                title: "I Found Every Ending in GTA 6",
                description: "Every ending",
                publishedAt: "2026-10-01T12:00:00Z",
              },
              contentDetails: { duration: "PT9M38S" },
              statistics: { viewCount: "263753" },
            },
            {
              id: "hiddenViews",
              snippet: {
                channelId: "UCx",
                channelTitle: "X",
                title: "T",
                publishedAt: "2026-10-02T12:00:00Z",
              },
            },
          ],
        })
      }),
      http.get(`${API}/channels`, ({ request }) => {
        asked.push(new URL(request.url).searchParams)
        return HttpResponse.json({
          items: [
            {
              id: "UCPSK03NlFkv5bzbwv0pI32Q",
              snippet: { title: "MrWasted" },
              statistics: { subscriberCount: "1500000" },
              contentDetails: {
                relatedPlaylists: { uploads: "UUPSK03NlFkv5bzbwv0pI32Q" },
              },
            },
            {
              id: "UChidden",
              snippet: { title: "Hidden" },
              statistics: { hiddenSubscriberCount: true },
            },
          ],
        })
      })
    )
    const client = new YouTubeHttp()

    expect(
      await client.publicVideos("t", ["C0ce_TW2iFI", "hiddenViews"])
    ).toEqual([
      {
        videoId: "C0ce_TW2iFI",
        channelId: "UCPSK03NlFkv5bzbwv0pI32Q",
        channelTitle: "MrWasted",
        title: "I Found Every Ending in GTA 6",
        description: "Every ending",
        publishedAt: new Date("2026-10-01T12:00:00Z"),
        durationMs: 578_000,
        views: 263_753,
      },
      expect.objectContaining({
        videoId: "hiddenViews",
        description: "",
        durationMs: null,
        views: 0,
      }),
    ])
    expect(
      await client.channelsById("t", ["UCPSK03NlFkv5bzbwv0pI32Q", "UChidden"])
    ).toEqual([
      {
        channelId: "UCPSK03NlFkv5bzbwv0pI32Q",
        title: "MrWasted",
        subscribers: 1_500_000,
        uploadsPlaylistId: "UUPSK03NlFkv5bzbwv0pI32Q",
      },
      {
        channelId: "UChidden",
        title: "Hidden",
        subscribers: null,
        uploadsPlaylistId: null,
      },
    ])
    expect(asked.map((params) => Object.fromEntries(params))).toEqual([
      {
        part: "snippet,statistics,contentDetails",
        id: "C0ce_TW2iFI,hiddenViews",
      },
      {
        part: "snippet,statistics,contentDetails",
        id: "UCPSK03NlFkv5bzbwv0pI32Q,UChidden",
      },
    ])
  })

  it("asks for at most 50 ids and nothing for none", async () => {
    const client = new YouTubeHttp()
    const ids = Array.from({ length: 51 }, (_, i) => `v${i}`)
    await expect(client.publicVideos("t", ids)).rejects.toThrow(/at most 50/)
    await expect(client.channelsById("t", ids)).rejects.toThrow(/at most 50/)
    expect(await client.publicVideos("t", [])).toEqual([])
    expect(await client.channelsById("t", [])).toEqual([])
  })

  it("answers the fake search's videos, channels and uploads", async () => {
    const fake = new YouTubeFake()
    const videos = await fake.publicVideos(
      "t",
      FAKE_SEARCH_HITS.map((hit) => hit.videoId)
    )
    expect(videos).toHaveLength(12)
    expect(videos.filter((video) => video.durationMs === 90_000)).toHaveLength(
      1
    )

    const channels = await fake.channelsById(
      "t",
      FAKE_SEARCH_CHANNELS.map((channel) => channel.channelId)
    )
    expect(channels.map((channel) => channel.uploadsPlaylistId)).toEqual([
      "UU-fake-a",
      "UU-fake-b",
      "UU-fake-c",
      "UU-fake-d",
    ])

    for (const channel of channels) {
      const page = await fake.playlistPage(
        "t",
        channel.uploadsPlaylistId!,
        null
      )
      const uploads = await fake.publicVideos(
        "t",
        page.items.map((item) => item.videoId)
      )
      const views = uploads.map((video) => video.views).sort((a, b) => a - b)
      const median = views[Math.floor(views.length / 2)]!
      expect(views.filter((count) => count > 5 * median)).toHaveLength(1)
      for (const { publishedAt } of page.items) {
        const days = (Date.now() - publishedAt!.getTime()) / 86_400_000
        expect(days).toBeGreaterThanOrEqual(30)
        expect(days).toBeLessThanOrEqual(45.01)
      }
    }
  })
})
