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
import { jobs, relayTasks, user } from "@/lib/db/schema"
import { logger } from "@/lib/logger"

import { fixtures } from "../../scripts/make-fixtures"
import { runJobs } from "../utils/pipeline"
import {
  AUDIO_URL,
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
