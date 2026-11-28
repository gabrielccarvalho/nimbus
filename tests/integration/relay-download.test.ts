import { readFile } from "node:fs/promises"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { getDownloader } from "@/features/downloads"
import type { Downloader } from "@/features/downloads/downloader"
import {
  FallbackDownloader,
  RELAY_UNAVAILABLE,
  RelayDownloader,
} from "@/features/downloads/relay"
import { YtDlpDownloader } from "@/features/downloads/yt-dlp"
import { jobQueue } from "@/features/jobs/queue"
import { relayRepository } from "@/features/relay/repository"
import type { TransferRequest } from "@/features/relay/schema"
import { runFfprobe } from "@/features/render/ffmpeg-runner"
import { user } from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"
import { AppError } from "@/lib/errors"
import type { StorageAdapter } from "@/lib/storage/types"

import { fixtures } from "../../scripts/make-fixtures"
import {
  AUDIO_URL,
  COMBINED,
  COMBINED_URL,
  VIDEO_URL,
  YOUTUBE,
  fakeExtension as startExtension,
  memoryStorage,
  writeYtDlpStub,
} from "../utils/relay-fakes"
import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv
let script: string
let calls: string
let sources: Map<string, Buffer>

beforeEach(async () => {
  env = await createTestEnv()
  script = path.join(env.scratchDir, "yt-dlp")
  calls = path.join(env.scratchDir, "calls.txt")
  await writeYtDlpStub(script)
  vi.stubEnv("CALLS", calls)
  sources = new Map([
    [VIDEO_URL, await readFile(fixtures.noAudio)],
    [AUDIO_URL, await readFile(fixtures.tone)],
    [COMBINED_URL, await readFile(fixtures.noAudio)],
  ])
})

afterEach(() => {
  vi.unstubAllEnvs()
  env.cleanup()
})

async function setup() {
  const id = crypto.randomUUID()
  await env.db
    .insert(user)
    .values({ id, name: "Ada", email: `${id}@example.com` })
  const job = await jobQueue(env.db).enqueue({
    type: "download",
    projectId: null,
  })
  return { userId: id, jobId: job.id, repo: relayRepository(env.db) }
}

const fakeExtension = (
  userId: string,
  options?: Parameters<typeof startExtension>[3]
) => startExtension(env.db, sources, userId, options)

function relay(
  ids: { userId: string; jobId: string },
  storage: StorageAdapter,
  options: {
    firstPickupMs?: number
    fetchMs?: number
    transferMs?: number
  } = {}
) {
  return new RelayDownloader({
    db: env.db,
    userId: ids.userId,
    jobId: ids.jobId,
    ytDlp: { binary: script, ffmpeg: "ffmpeg" },
    storage,
    firstPickupMs: options.firstPickupMs,
    timing: {
      pollMs: 10,
      ...(options.fetchMs && { fetchMs: options.fetchMs }),
      ...(options.transferMs && { transferMs: options.transferMs }),
    },
  })
}

const relayError = expect.objectContaining({
  code: "DEPENDENCY_MISSING",
  message: RELAY_UNAVAILABLE,
})

describe("RelayDownloader", () => {
  it("relays info through the extension", async () => {
    const ids = await setup()
    const extension = fakeExtension(ids.userId)
    try {
      const info = await relay(ids, memoryStorage().storage).info(YOUTUBE)
      expect(info.title).toBe("Relayed")
      expect(extension.seen[0]).toMatchObject({
        kind: "fetch",
        jobId: ids.jobId,
        request: { method: "GET", url: YOUTUBE },
      })
    } finally {
      await extension.stop()
    }
  })

  it("transfers both streams and merges them", async () => {
    const ids = await setup()
    const { storage, parts, calls } = memoryStorage()
    const extension = fakeExtension(ids.userId, { parts })
    const progress: number[] = []
    const waiting: boolean[] = []
    try {
      const file = await relay(ids, storage).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
        onProgress: ({ percent }) => progress.push(percent),
        onWaiting: (value) => waiting.push(value),
      })
      expect(path.basename(file)).toBe("source.mp4")
      const { streams } = JSON.parse(await runFfprobe(file)) as {
        streams: { codec_type: string }[]
      }
      expect(streams.map((s) => s.codec_type).sort()).toEqual([
        "audio",
        "video",
      ])
      expect(calls.completed).toHaveLength(2)
      expect(calls.removed.sort()).toEqual([...calls.completed].sort())
      expect(calls.aborted).toEqual([])
      expect(calls.partBytes).toEqual([16 * 1024 ** 2, 16 * 1024 ** 2])
      expect(progress.at(-1)).toBe(100)
      expect(waiting).toEqual([true, false])
      const transfers = extension.seen.filter((t) => t.kind === "transfer")
      expect(transfers.length).toBeGreaterThan(2)
      for (const task of transfers) {
        expect((task.request as TransferRequest).parts).toHaveLength(1)
      }
    } finally {
      await extension.stop()
    }
  })

  it("transfers a combined format without merging", async () => {
    const ids = await setup()
    const { storage, parts, calls } = memoryStorage()
    const extension = fakeExtension(ids.userId, {
      formats: [COMBINED],
      parts,
    })
    try {
      const file = await relay(ids, storage).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
      })
      expect(path.basename(file)).toBe("source.mp4")
      expect(await readFile(file)).toEqual(sources.get(COMBINED_URL))
      expect(calls.completed).toHaveLength(1)
    } finally {
      await extension.stop()
    }
  })

  it("fails with RELAY_UNAVAILABLE when nobody claims a task", async () => {
    const ids = await setup()
    await expect(
      relay(ids, memoryStorage().storage, { firstPickupMs: 50 }).info(YOUTUBE)
    ).rejects.toEqual(relayError)
    expect(await ids.repo.claim(ids.userId, 10)).toEqual([])
  })

  it("fails when a claimed task is never finished", async () => {
    const ids = await setup()
    const extension = fakeExtension(ids.userId, { finish: () => false })
    try {
      await expect(
        relay(ids, memoryStorage().storage, { fetchMs: 50 }).info(YOUTUBE)
      ).rejects.toEqual(relayError)
    } finally {
      await extension.stop()
    }
    const [task] = extension.seen
    expect(await ids.repo.get(task!.id)).toMatchObject({ status: "failed" })
  })

  it("refuses formats over maxBytes before creating transfer tasks", async () => {
    const ids = await setup()
    const { storage, calls } = memoryStorage()
    const extension = fakeExtension(ids.userId)
    try {
      await expect(
        relay(ids, storage).download({
          url: YOUTUBE,
          dir: path.join(env.scratchDir, "download"),
          maxBytes: 1000,
        })
      ).rejects.toMatchObject({ code: "TOO_LARGE" })
    } finally {
      await extension.stop()
    }
    expect(await ids.repo.claim(ids.userId, 10)).toEqual([])
    expect(extension.seen.every((t) => t.kind === "fetch")).toBe(true)
    expect(calls.targets).toEqual([])
  })

  it("gives a claimed part as long as its size needs at 256 KiB/s", async () => {
    // 64 KiB parts get 250 ms, five times the 50 ms floor.
    const download = async (transferDelayMs: number) => {
      const ids = await setup()
      const { storage, parts } = memoryStorage(64 * 1024)
      const extension = fakeExtension(ids.userId, { parts, transferDelayMs })
      try {
        return await relay(ids, storage, { transferMs: 50 }).download({
          url: YOUTUBE,
          dir: path.join(env.scratchDir, `download-${transferDelayMs}`),
          maxBytes: 1024 ** 3,
        })
      } finally {
        await extension.stop()
      }
    }

    expect(path.basename(await download(150))).toBe("source.mp4")
    await expect(download(600)).rejects.toEqual(relayError)
  })

  it("aborts open uploads when a transfer task fails", async () => {
    const ids = await setup()
    const { storage, calls } = memoryStorage()
    const extension = fakeExtension(ids.userId, { transfer: "fail" })
    try {
      await expect(
        relay(ids, storage).download({
          url: YOUTUBE,
          dir: path.join(env.scratchDir, "download"),
          maxBytes: 1024 ** 3,
        })
      ).rejects.toEqual(relayError)
    } finally {
      await extension.stop()
    }
    expect(calls.aborted.sort()).toEqual([...calls.targets].sort())
    expect(calls.aborted).toHaveLength(2)
    expect(calls.completed).toEqual([])
    expect(await ids.repo.claim(ids.userId, 10)).toEqual([])
  })
})

describe("FallbackDownloader", () => {
  function stub(id: string, error?: AppError) {
    return {
      id,
      info: vi.fn(async () => {
        if (error) throw error
        return { title: id } as Awaited<ReturnType<Downloader["info"]>>
      }),
      download: vi.fn(async () => {
        if (error) throw error
        return `${id}.mp4`
      }),
    }
  }

  const botCheck = new AppError("DEPENDENCY_MISSING", "not a bot", {
    details: { botCheck: true },
  })

  it("retries through relay only on the bot check", async () => {
    const direct = stub("direct", botCheck)
    const viaRelay = stub("relay")
    const downloader = new FallbackDownloader(direct, viaRelay)
    expect((await downloader.info(YOUTUBE)).title).toBe("relay")
    expect(
      await downloader.download({ url: YOUTUBE, dir: "/tmp", maxBytes: 1 })
    ).toBe("relay.mp4")
    expect(direct.download).not.toHaveBeenCalled()

    const missing = new FallbackDownloader(
      stub("direct", new AppError("NOT_FOUND", "gone")),
      viaRelay
    )
    await expect(missing.info(YOUTUBE)).rejects.toThrow("gone")
    expect(viaRelay.info).toHaveBeenCalledTimes(1)
  })

  it("never relays other sites", async () => {
    const direct = stub("direct", botCheck)
    const viaRelay = stub("relay")
    await expect(
      new FallbackDownloader(direct, viaRelay, "always").info(
        "https://www.twitch.tv/videos/1"
      )
    ).rejects.toBe(botCheck)
    expect(viaRelay.info).not.toHaveBeenCalled()
  })
})

describe("getDownloader", () => {
  function setEnv(values: Record<string, string>) {
    Object.assign(process.env, {
      DOWNLOADER: "yt-dlp",
      YTDLP_PATH: script,
      ...values,
    })
    resetEnvCache()
  }

  const s3 = {
    STORAGE_BACKEND: "s3",
    S3_ENDPOINT: "http://127.0.0.1:1",
    S3_BUCKET: "nimbus",
    S3_ACCESS_KEY_ID: "key",
    S3_SECRET_ACCESS_KEY: "secret",
  }

  it("fails at once without an importer", async () => {
    const ids = await setup()
    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "always" })
    const started = Date.now()
    await expect(
      getDownloader({ relayUserId: null, jobId: ids.jobId }).info(YOUTUBE)
    ).rejects.toEqual(relayError)
    expect(Date.now() - started).toBeLessThan(1000)

    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "fallback" })
    await expect(
      getDownloader({ relayUserId: null, jobId: ids.jobId }).info(
        "https://www.youtube.com/watch?v=blocked"
      )
    ).rejects.toEqual(relayError)
  })

  it("words the bot check for where the request ran", async () => {
    const blocked = "https://www.youtube.com/watch?v=blocked"
    const botCheck = async (values: Record<string, string>) => {
      setEnv(values)
      const error = await getDownloader()
        .info(blocked)
        .catch((e) => e)
      return (error as AppError).message
    }
    for (const mode of ["fallback", "always"]) {
      expect(await botCheck({ ...s3, YOUTUBE_VIA_EXTENSION: mode })).toMatch(
        /Install the Nimbus extension/
      )
    }
    expect(await botCheck({ ...s3, YOUTUBE_VIA_EXTENSION: "never" })).toMatch(
      /YTDLP_COOKIES_FROM_BROWSER/
    )
    expect(
      await botCheck({
        STORAGE_BACKEND: "local",
        YOUTUBE_VIA_EXTENSION: "always",
      })
    ).toMatch(/YTDLP_COOKIES_FROM_BROWSER/)

    const ids = await setup()
    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "fallback" })
    await expect(
      getDownloader({ relayUserId: ids.userId, jobId: ids.jobId }).info(
        "https://www.youtube.com/watch?v=relay-blocked"
      )
    ).rejects.toMatchObject({
      message:
        "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then import the link again.",
    })
  })

  it("returns the direct downloader for Twitch and with local storage", async () => {
    const ids = await setup()
    const options = { relayUserId: ids.userId, jobId: ids.jobId }
    setEnv({ STORAGE_BACKEND: "local", YOUTUBE_VIA_EXTENSION: "always" })
    expect(getDownloader(options)).toBeInstanceOf(YtDlpDownloader)

    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "never" })
    expect(getDownloader(options)).toBeInstanceOf(YtDlpDownloader)

    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "always" })
    const info = await getDownloader(options).info(
      "https://www.twitch.tv/videos/1"
    )
    expect(info.title).toBe("Direct")
    expect(await readFile(calls, "utf8")).not.toContain("--proxy")
  })
})
