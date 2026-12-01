import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { and, eq, inArray } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { getDownloader } from "@/features/downloads"
import type { Downloader } from "@/features/downloads/downloader"
import {
  FallbackDownloader,
  RELAY_UNAVAILABLE,
  RelayDownloader,
} from "@/features/downloads/relay"
import { YtDlpDownloader } from "@/features/downloads/yt-dlp"
import { parseSearch } from "@/features/downloads/yt-dlp-parse"
import { jobQueue } from "@/features/jobs/queue"
import { relayRepository } from "@/features/relay/repository"
import type { RelayTask, TransferRequest } from "@/features/relay/schema"
import { runFfprobe } from "@/features/render/ffmpeg-runner"
import { relayTasks, user } from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"
import { AppError } from "@/lib/errors"
import type { StorageAdapter } from "@/lib/storage/types"

import { fixtures } from "../../scripts/make-fixtures"
import {
  AUDIO_URL,
  COMBINED,
  CAPTIONS_URL,
  COMBINED_URL,
  SEARCH_JSON,
  SEARCH_URL,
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
    pendingMs?: number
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
      ...(options.pendingMs && { pendingMs: options.pendingMs }),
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

  it("relays a search through the importer's browser", async () => {
    const ids = await setup()
    const extension = fakeExtension(ids.userId)
    const waiting: boolean[] = []
    try {
      const hits = await relay(ids, memoryStorage().storage).search(
        "GTA 6",
        5,
        undefined,
        (value) => waiting.push(value)
      )
      expect(hits).toEqual(parseSearch(SEARCH_JSON))
      expect(extension.seen[0]).toMatchObject({
        kind: "fetch",
        request: { method: "GET", url: SEARCH_URL },
      })
      expect(await readFile(calls, "utf8")).toContain("ytsearch5:GTA 6")
    } finally {
      await extension.stop()
    }
  })

  it("relays a caption download", async () => {
    const ids = await setup()
    const extension = fakeExtension(ids.userId)
    try {
      const text = await relay(ids, memoryStorage().storage).captions(
        "abc",
        "en",
        path.join(env.scratchDir, "captions")
      )
      expect(text).toBe("Relayed opening")
      expect(extension.seen[0]).toMatchObject({
        request: { url: CAPTIONS_URL },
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
      expect(await readdir(path.dirname(file))).toEqual(["source.mp4"])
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

  it("lets slow parts through while parts keep finishing", async () => {
    // 16 KiB parts allow 16 × 16 KiB at 256 KiB/s = 1 s without a finished
    // part; each one here takes 300 ms, six times the 50 ms floor.
    const ids = await setup()
    const { storage, parts } = memoryStorage(16 * 1024)
    const extension = fakeExtension(ids.userId, {
      formats: [COMBINED],
      parts,
      transferDelayMs: 300,
    })
    try {
      const file = await relay(ids, storage, { transferMs: 50 }).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
      })
      expect(await readFile(file)).toEqual(sources.get(COMBINED_URL))
    } finally {
      await extension.stop()
    }
  })

  it("fails once no part has finished for the stall window", async () => {
    const ids = await setup()
    const { storage } = memoryStorage(16 * 1024)
    const extension = fakeExtension(ids.userId, {
      formats: [COMBINED],
      finish: (task) => task.kind === "fetch",
    })
    let claimedAt = 0
    try {
      const download = relay(ids, storage, { transferMs: 50 }).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
      })
      const failed = download.catch((error: unknown) => error)
      while (!extension.seen.some((task) => task.kind === "transfer")) {
        await sleep(5)
      }
      claimedAt = Date.now()
      expect(await failed).toEqual(relayError)
    } finally {
      await extension.stop()
    }
    expect(Date.now() - claimedAt).toBeGreaterThanOrEqual(900)
  })

  it("signs each part only as its task is created, eight at most", async () => {
    const ids = await setup()
    const bytes = sources.get(COMBINED_URL)!.length
    const { storage, parts } = memoryStorage(Math.ceil(bytes / 20))
    const outstanding = async () =>
      (
        await env.db
          .select({ id: relayTasks.id })
          .from(relayTasks)
          .where(
            and(
              eq(relayTasks.jobId, ids.jobId),
              eq(relayTasks.kind, "transfer"),
              inArray(relayTasks.status, ["pending", "claimed"])
            )
          )
      ).length
    const signedWith: number[] = []
    const signedParts: number[][] = []
    const sign = storage.signUploadParts.bind(storage)
    storage.signUploadParts = async (key, upload, numbers) => {
      signedWith.push(await outstanding())
      signedParts.push([...numbers])
      return sign(key, upload, numbers)
    }
    let peak = 0
    let sampling = true
    const sampler = (async () => {
      while (sampling) {
        peak = Math.max(peak, await outstanding())
        await sleep(2)
      }
    })()
    const extension = fakeExtension(ids.userId, {
      formats: [COMBINED],
      parts,
      transferDelayMs: 20,
    })
    try {
      const file = await relay(ids, storage).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
      })
      expect(await readFile(file)).toEqual(sources.get(COMBINED_URL))
    } finally {
      sampling = false
      await sampler
      await extension.stop()
    }
    expect(signedParts).toHaveLength(20)
    expect(signedParts.every((numbers) => numbers.length === 1)).toBe(true)
    expect(Math.max(...signedWith)).toBeLessThan(8)
    expect(peak).toBeLessThanOrEqual(8)
    expect(peak).toBeGreaterThan(1)
  })

  it("keeps a completed stream's cleanup apart from the open upload's", async () => {
    const ids = await setup()
    const { storage, parts, calls } = memoryStorage()
    const held: RelayTask[] = []
    const extension = fakeExtension(ids.userId, {
      parts,
      finish: (task) => {
        const audio =
          task.kind === "transfer" &&
          (task.request as TransferRequest).url === AUDIO_URL
        if (audio) held.push(task)
        return !audio
      },
    })
    try {
      const download = relay(ids, storage).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, "download"),
        maxBytes: 1024 ** 3,
      })
      const failed = download.catch((error: unknown) => error)
      while (!calls.completed.length) await sleep(5)
      for (const task of held) {
        await ids.repo.finish(task.id, ids.userId, { error: "network error" })
      }
      expect(await failed).toEqual(relayError)
    } finally {
      await extension.stop()
    }
    const [video, audio] = calls.targets
    expect(calls.completed).toEqual([video])
    expect(calls.removed).toEqual([video])
    expect(calls.aborted).toEqual([audio])
  })

  it("serves a second import's fetches while the first one transfers", async () => {
    const first = await setup()
    const second = {
      ...first,
      jobId: (
        await jobQueue(env.db).enqueue({ type: "download", projectId: null })
      ).id,
    }
    const { storage, parts } = memoryStorage()
    const extension = fakeExtension(first.userId, {
      formats: [COMBINED],
      transferDelayMs: 100,
      parts,
    })
    const download = (ids: typeof first, index: number) =>
      relay(ids, storage, { pendingMs: 50 }).download({
        url: YOUTUBE,
        dir: path.join(env.scratchDir, `download-${index}`),
        maxBytes: 1024 ** 3,
      })
    try {
      const running = download(first, 0)
      while (!extension.seen.some((task) => task.kind === "transfer")) {
        await sleep(5)
      }
      const files = await Promise.all([running, download(second, 1)])
      expect(files.map((file) => path.basename(file))).toEqual([
        "source.mp4",
        "source.mp4",
      ])
    } finally {
      await extension.stop()
    }
    const jobs = new Set(extension.seen.map((task) => task.jobId))
    expect(jobs).toEqual(new Set([first.jobId, second.jobId]))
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
      search: vi.fn(async () => {
        if (error) throw error
        return []
      }),
      captions: vi.fn(async () => {
        if (error) throw error
        return id
      }),
      listing: vi.fn(async () => {
        if (error) throw error
        return []
      }),
      details: vi.fn(async () => {
        if (error) throw error
        return { videoId: id } as Awaited<ReturnType<Downloader["details"]>>
      }),
      fetchImage: vi.fn(async () => {
        if (error) throw error
        return Buffer.from(id)
      }),
      downloadSection: vi.fn(async () => {
        if (error) throw error
        return { file: `${id}.mp4`, offsetMs: 0 }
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

  it("budgets scratch disk for the downloader it used last", async () => {
    const relayed = relay(await setup(), memoryStorage().storage)
    expect(relayed.scratchBytes(100)).toBe(200)
    const downloader = new FallbackDownloader(stub("direct", botCheck), relayed)
    expect(downloader.scratchBytes(100)).toBe(100)
    vi.spyOn(relayed, "info").mockResolvedValue(
      {} as Awaited<ReturnType<Downloader["info"]>>
    )
    await downloader.info(YOUTUBE)
    expect(downloader.scratchBytes(100)).toBe(200)
  })

  it("sends searches and captions through the same rules", async () => {
    const direct = stub("direct", botCheck)
    const viaRelay = stub("relay")
    const downloader = new FallbackDownloader(direct, viaRelay)
    expect(await downloader.search("GTA 6", 5)).toEqual([])
    expect(await downloader.captions("abc", "en", "/tmp")).toBe("relay")
    expect(direct.search).toHaveBeenCalledOnce()
    expect(direct.captions).not.toHaveBeenCalled()

    const always = stub("direct")
    await new FallbackDownloader(always, viaRelay, "always").search("x", 1)
    expect(always.search).not.toHaveBeenCalled()
  })

  it("sends footage calls through the same rules", async () => {
    const direct = stub("direct", botCheck)
    const viaRelay = stub("relay")
    const downloader = new FallbackDownloader(direct, viaRelay)
    expect(await downloader.listing(SEARCH_URL, 20)).toEqual([])
    expect((await downloader.details("abc")).videoId).toBe("relay")
    expect(
      await downloader.fetchImage("https://i.ytimg.com/sb/abc/M0.jpg")
    ).toEqual(Buffer.from("relay"))
    expect(
      await downloader.downloadSection({
        videoId: "abc",
        startMs: 0,
        endMs: 1000,
        dir: "/tmp",
      })
    ).toEqual({ file: "relay.mp4", offsetMs: 0 })
    expect(direct.listing).toHaveBeenCalledOnce()
    expect(direct.details).not.toHaveBeenCalled()
    expect(direct.fetchImage).not.toHaveBeenCalled()
    expect(direct.downloadSection).not.toHaveBeenCalled()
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

  it("fails a search at once without an importer", async () => {
    const ids = await setup()
    setEnv({ ...s3, YOUTUBE_VIA_EXTENSION: "always" })
    const downloader = getDownloader({ relayUserId: null, jobId: ids.jobId })
    await expect(downloader.search("GTA 6", 5)).rejects.toEqual(relayError)
    await expect(downloader.captions("abc", "en", "/tmp")).rejects.toEqual(
      relayError
    )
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
