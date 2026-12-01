import { readFile } from "node:fs/promises"
import path from "node:path"

import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { RELAY_UNAVAILABLE, RelayDownloader } from "@/features/downloads/relay"
import { importFromUrl } from "@/features/downloads/service"
import { downloadStep } from "@/features/pipeline/steps/download"
import { jobQueue } from "@/features/jobs/queue"
import { projectRepository } from "@/features/projects/repository"
import { retryProject } from "@/features/projects/service"
import { relayRepository } from "@/features/relay/repository"
import { fakeJpeg } from "@/features/footage/fake-jpeg"
import type { TransferRequest } from "@/features/relay/schema"
import { jobs, relayTasks, user } from "@/lib/db/schema"
import { logger } from "@/lib/logger"

import { fixtures } from "../../scripts/make-fixtures"
import { runJobs } from "../utils/pipeline"
import {
  AUDIO_URL,
  VIDEO,
  VIDEO_URL,
  YOUTUBE,
  fakeExtension,
  memoryStorage,
  writeYtDlpStub,
} from "../utils/relay-fakes"
import { createTestEnv, type TestEnv } from "../utils/test-env"

const getDownloader = vi.hoisted(() => vi.fn())
vi.mock("@/features/downloads", () => ({ getDownloader }))

let env: TestEnv
let script: string
let sources: Map<string, Buffer>
let firstPickupMs: number | undefined
let storage: ReturnType<typeof memoryStorage>

beforeEach(async () => {
  env = await createTestEnv()
  script = path.join(env.scratchDir, "yt-dlp")
  await writeYtDlpStub(script)
  vi.stubEnv("CALLS", path.join(env.scratchDir, "calls.txt"))
  sources = new Map([
    [VIDEO_URL, await readFile(fixtures.noAudio)],
    [AUDIO_URL, await readFile(fixtures.tone)],
  ])
  firstPickupMs = undefined
  storage = memoryStorage()
  getDownloader.mockImplementation(
    (options: { relayUserId: string; jobId: string }) =>
      new RelayDownloader({
        db: env.db,
        userId: options.relayUserId,
        jobId: options.jobId,
        ytDlp: { binary: script, ffmpeg: "ffmpeg" },
        storage: storage.storage,
        firstPickupMs,
        timing: { pollMs: 10 },
      })
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  getDownloader.mockReset()
  env.cleanup()
})

async function importer() {
  const id = crypto.randomUUID()
  await env.db
    .insert(user)
    .values({ id, name: "Ada", email: `${id}@example.com` })
  const { projectId } = await importFromUrl(env.db, YOUTUBE, {}, null, id)
  return { userId: id, projectId }
}

const downloadJob = async (projectId: string) =>
  (await jobQueue(env.db).listForProject(projectId)).find(
    (job) => job.type === "download"
  )!

const tasksFor = (jobId: string) =>
  env.db.select().from(relayTasks).where(eq(relayTasks.jobId, jobId))

describe("download step through the relay", () => {
  it("relays for the importer and saves the source", async () => {
    const { userId, projectId } = await importer()
    const extension = fakeExtension(env.db, sources, userId, {
      parts: storage.parts,
    })
    try {
      await runJobs(env.db, ["download"])
    } finally {
      await extension.stop()
    }
    const job = await downloadJob(projectId)
    expect(getDownloader).toHaveBeenCalledWith({
      relayUserId: userId,
      jobId: job.id,
      logger: expect.anything(),
    })
    expect(extension.seen.length).toBeGreaterThan(0)
    const project = await projectRepository(env.db).getOrThrow(projectId)
    expect(project).toMatchObject({ status: "uploaded", name: "Relayed" })
    expect(project.sourceAssetId).not.toBeNull()
    expect(
      (await jobQueue(env.db).listForProject(projectId))
        .filter((j) => j.status === "queued")
        .map((j) => j.type)
    ).toEqual(["probe"])
  })

  it("deletes the relay rows once the job settles", async () => {
    const { userId, projectId } = await importer()
    const extension = fakeExtension(env.db, sources, userId, {
      parts: storage.parts,
    })
    try {
      await runJobs(env.db, ["download"])
    } finally {
      await extension.stop()
    }
    const job = await downloadJob(projectId)
    expect(job.status).toBe("succeeded")
    expect(extension.seen.length).toBeGreaterThan(0)
    expect(await tasksFor(job.id)).toEqual([])
  })

  it("drops an earlier run's tasks before relaying again", async () => {
    const { userId, projectId } = await importer()
    const job = await downloadJob(projectId)
    const repo = relayRepository(env.db)
    const stale = await repo.create({
      jobId: job.id,
      userId,
      kind: "fetch",
      request: { method: "GET", url: YOUTUBE, headers: {}, body: null },
    })
    const run = downloadStep({
      job,
      db: env.db,
      logger,
      signal: new AbortController().signal,
      scratch: path.join(env.scratchDir, "step"),
      reportProgress: () => {},
      reportDetail: () => {},
    })
    await vi.waitFor(async () => expect(await repo.get(stale.id)).toBeNull())
    const extension = fakeExtension(env.db, sources, userId, {
      parts: storage.parts,
    })
    try {
      await run
    } finally {
      await extension.stop()
    }
    expect(extension.seen.length).toBeGreaterThan(0)
    expect(extension.seen.map((task) => task.id)).not.toContain(stale.id)
  })

  it("drops a download's tasks when its expired lease is recovered", async () => {
    const { userId, projectId } = await importer()
    const job = await downloadJob(projectId)
    await env.db
      .update(jobs)
      .set({ status: "running", leasedUntil: new Date(0) })
      .where(eq(jobs.id, job.id))
    await relayRepository(env.db).create({
      jobId: job.id,
      userId,
      kind: "fetch",
      request: { method: "GET", url: YOUTUBE, headers: {}, body: null },
    })
    expect(await jobQueue(env.db).recoverExpired()).toMatchObject({
      requeued: 1,
    })
    expect(await tasksFor(job.id)).toEqual([])
  })

  it("fails the step with RELAY_UNAVAILABLE and retries through the project", async () => {
    firstPickupMs = 50
    const { projectId } = await importer()
    await runJobs(env.db, ["download"])
    const projects = projectRepository(env.db)
    expect(await projects.getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "downloading",
      error: RELAY_UNAVAILABLE,
    })
    const job = await downloadJob(projectId)
    expect(job.status).toBe("failed")
    expect(await tasksFor(job.id)).toEqual([])

    await retryProject(env.db, projectId)
    expect((await projects.getOrThrow(projectId)).status).toBe("downloading")
    expect(
      (await jobQueue(env.db).listForProject(projectId))
        .filter((j) => j.status === "queued")
        .map((j) => j.type)
    ).toEqual(["download"])
  })

  it("reports the browser wait while reading video info", async () => {
    const { userId, projectId } = await importer()
    const job = await downloadJob(projectId)
    const details: Record<string, unknown>[] = []
    const run = downloadStep({
      job,
      db: env.db,
      logger,
      signal: new AbortController().signal,
      scratch: path.join(env.scratchDir, "step"),
      reportProgress: () => {},
      reportDetail: (detail) => details.push(detail),
    })
    await vi.waitFor(() => expect(details).toHaveLength(1))
    expect(details).toEqual([
      expect.objectContaining({ waitingForBrowser: true }),
    ])
    const extension = fakeExtension(env.db, sources, userId, {
      parts: storage.parts,
    })
    try {
      await run
    } finally {
      await extension.stop()
    }
    expect(details[1]).toMatchObject({ waitingForBrowser: false })
  })
})

describe("YouTube footage through the relay", () => {
  const SHEET = "https://i.ytimg.com/sb/abc/storyboard3_L2/M0.jpg?sigh=x"

  async function footageRelay() {
    const userId = crypto.randomUUID()
    await env.db
      .insert(user)
      .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
    const job = await jobQueue(env.db).enqueue({
      type: "source",
      projectId: null,
    })
    const relay = new RelayDownloader({
      db: env.db,
      userId,
      jobId: job.id,
      ytDlp: { binary: script, ffmpeg: "ffmpeg" },
      storage: storage.storage,
      timing: { pollMs: 10 },
    })
    return { userId, relay, dir: path.join(env.scratchDir, "footage") }
  }

  it("fetches a storyboard sheet through the relay and decodes it", async () => {
    const { userId, relay } = await footageRelay()
    const sheet = await fakeJpeg(160, 90)
    const extension = fakeExtension(env.db, sources, userId, {
      images: new Map([[SHEET, sheet]]),
    })
    try {
      expect(await relay.fetchImage(SHEET)).toEqual(sheet)
      expect(extension.seen).toEqual([
        expect.objectContaining({
          kind: "fetch",
          request: { method: "GET", url: SHEET, headers: {}, body: null },
        }),
      ])
    } finally {
      await extension.stop()
    }
  })

  it("never relays an image off ytimg.com", async () => {
    const { userId, relay } = await footageRelay()
    const extension = fakeExtension(env.db, sources, userId)
    try {
      await expect(
        relay.fetchImage("https://example.com/sb/abc/M0.jpg")
      ).rejects.toThrow("YouTube sent a link we won't open")
      expect(extension.seen).toEqual([])
    } finally {
      await extension.stop()
    }
  })

  it("refuses a relayed answer that isn't an image", async () => {
    const { userId, relay } = await footageRelay()
    const extension = fakeExtension(env.db, sources, userId)
    try {
      await expect(relay.fetchImage(SHEET)).rejects.toThrow(
        "YouTube sent an image we can't use"
      )
    } finally {
      await extension.stop()
    }
  })

  it("downloads a whole video-only file once per job for several sections", async () => {
    const { userId, relay, dir } = await footageRelay()
    const extension = fakeExtension(env.db, sources, userId, {
      formats: [VIDEO],
      parts: storage.parts,
    })
    const transferTasks = () =>
      extension.seen.filter((task) => task.kind === "transfer")
    const fileBytes = sources.get(VIDEO_URL)!.length
    const partsOf = (bytes: number) => Math.ceil(bytes / (64 * 1024))
    try {
      const [a, b] = await Promise.all([
        relay.downloadSection({
          videoId: "abc",
          startMs: 0,
          endMs: 5_000,
          dir,
        }),
        relay.downloadSection({
          videoId: "abc",
          startMs: 30_000,
          endMs: 35_000,
          dir,
        }),
      ])
      expect(a).toEqual({ file: b!.file, offsetMs: 0 })
      expect(a!.file).toBe(path.join(dir, "yt-abc.mp4"))
      expect(await readFile(a!.file)).toEqual(sources.get(VIDEO_URL))
      expect(transferTasks()).toHaveLength(partsOf(fileBytes))
      expect((transferTasks()[0]!.request as TransferRequest).url).toBe(
        VIDEO_URL
      )
      expect(
        await readFile(path.join(env.scratchDir, "calls.txt"), "utf8")
      ).toContain("bv*[height<=720][vcodec^=avc1]/bv*[height<=720]")
      expect(storage.calls.removed).toEqual(storage.calls.completed)
    } finally {
      await extension.stop()
    }
  })

  it("refuses a video over 300 MB before transferring", async () => {
    const { userId, relay, dir } = await footageRelay()
    const extension = fakeExtension(env.db, sources, userId, {
      formats: [{ ...VIDEO, filesize: 300 * 1024 ** 2 + 1 }],
      parts: storage.parts,
    })
    try {
      await expect(
        relay.downloadSection({ videoId: "abc", startMs: 0, endMs: 5_000, dir })
      ).rejects.toMatchObject({
        code: "TOO_LARGE",
        message: "This YouTube video is too large to use",
      })
    } finally {
      await extension.stop()
    }
    expect(extension.seen.every((task) => task.kind === "fetch")).toBe(true)
    expect(storage.calls.targets).toEqual([])
  })
})
