import { and, eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod } from "@/features/accounts/schema"
import { aiRepository } from "@/features/ai/repository"
import {
  chooseAngle,
  createAiProject,
  saveScript,
  startAiVideo,
} from "@/features/ai/service"
import { footageRepository } from "@/features/footage/repository"
import type { ShotPick } from "@/features/footage/schema"
import { jobQueue } from "@/features/jobs/queue"
import { projectRepository } from "@/features/projects/repository"
import { retryProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import type { Db } from "@/lib/db"
import { account, jobs, user } from "@/lib/db/schema"

import { runJobs } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"
import { testViewer } from "../utils/viewer"

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock(
  "@/features/accounts/session",
  async () => (await import("../utils/viewer")).sessionMock
)

let env: TestEnv
let db: Db
let workspaceId: string
let projectId: string

const brief = { topic: "GTA 6 lore", lengthMinutes: 5, language: "en" }

async function seed() {
  const userId = crypto.randomUUID()
  await db
    .insert(user)
    .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
  const workspace = await accountRepository(db).createPersonalWorkspace({
    id: userId,
    name: "Ada",
    email: `${userId}@example.com`,
  })
  const accountId = crypto.randomUUID()
  await db.insert(account).values({
    id: accountId,
    accountId: "g-1",
    providerId: "google",
    userId,
    accessToken: "token",
    refreshToken: "refresh",
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
  })
  await publishingRepository(db).upsertChannel({
    workspaceId: workspace.id,
    accountId,
    channelId: "UC-mine",
    title: "My Channel",
  })
  return { workspaceId: workspace.id, userId }
}

beforeEach(async () => {
  env = await createTestEnv({
    DOWNLOADER: "fake",
    YOUTUBE_CLIENT: "fake",
    AI_WRITER: "fake",
  })
  db = env.db
  const ctx = await seed()
  workspaceId = ctx.workspaceId
  ;({ projectId } = await createAiProject(db, brief, ctx))
  await runJobs(db, ["research"])
})
afterEach(() => {
  vi.restoreAllMocks()
  testViewer.workspaceId = null
  env.cleanup()
})

async function aiVideosThisMonth() {
  const { start, end } = usagePeriod()
  const totals = await accountRepository(db).usageTotals(
    workspaceId,
    start,
    end
  )
  return totals.aiVideos
}

const status = async () =>
  (await projectRepository(db).getOrThrow(projectId)).status

async function goAndHoldAt(step: "composing") {
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  const script = (await aiRepository(db).latestScript(projectId))!
  await startAiVideo(db, projectId, script.version)
  await runJobs(db, ["voice"])
  await db.delete(jobs).where(eq(jobs.projectId, projectId))
  await projectRepository(db).transition(projectId, step)
  return script
}

const pick = (assetId: string): ShotPick => ({
  assetId,
  startMs: 0,
  endMs: 3_000,
})

const shot = (sceneId: string, slot: number) => ({
  sceneId,
  slot,
  startMs: slot * 3_000,
  endMs: slot * 3_000 + 3_000,
  chosen: pick("a1"),
  alternatives: [pick("a2")],
  youtubePending: false,
})

describe("AI video composing", () => {
  it("fails composing at once and gives the AI video back", async () => {
    const script = await goAndHoldAt("composing")
    await jobQueue(db).enqueue({ type: "compose", projectId })
    await runJobs(db, ["compose"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "composing",
      error:
        "Assembling the video isn't built yet. Your footage is saved and this AI video wasn't counted.",
    })
    expect(await aiVideosThisMonth()).toBe(0)
    await expect(
      saveScript(db, projectId, script.scenes, script.version)
    ).rejects.toMatchObject({
      message: "This script was voiced and can't change now",
    })
  })

  it("charges again when composing is retried, without voicing or sourcing", async () => {
    await goAndHoldAt("composing")
    await jobQueue(db).enqueue({ type: "compose", projectId })
    await runJobs(db, ["compose"])
    await retryProject(db, projectId)
    expect(await status()).toBe("composing")
    expect(await aiVideosThisMonth()).toBe(1)
    const queued = await db
      .select({ type: jobs.type })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "queued")))
    expect(queued).toEqual([{ type: "compose" }])
  })

  it("replaces a project's shots", async () => {
    const script = await goAndHoldAt("composing")
    const shots = footageRepository(db)
    await shots.replaceShots(projectId, script.id, [
      shot("s1", 0),
      shot("s1", 1),
    ])
    await shots.replaceShots(projectId, script.id, [shot("s2", 0)])
    expect(
      (await shots.shotsFor(projectId, script.id)).map((row) => row.sceneId)
    ).toEqual(["s2"])
  })

  it("swaps a shot's pick and lists the assets in use", async () => {
    const script = await goAndHoldAt("composing")
    const shots = footageRepository(db)
    await shots.replaceShots(projectId, script.id, [shot("s1", 0)])
    const [row] = await shots.shotsFor(projectId, script.id)
    expect(row!.editedAt).toBeNull()
    await shots.swap(row!.id, pick("a2"), [pick("a1")])
    expect(await shots.getShot(projectId, row!.id)).toMatchObject({
      chosen: pick("a2"),
      alternatives: [pick("a1")],
    })
    expect((await shots.getShot(projectId, row!.id))!.editedAt).not.toBeNull()
    expect(await shots.assetIdsInUse(projectId)).toEqual(new Set(["a2", "a1"]))
  })
})
