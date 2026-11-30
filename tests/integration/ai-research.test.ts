import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod, type PlanId } from "@/features/accounts/schema"
import { recordUsage } from "@/features/accounts/usage"
import { researchAgainAction } from "@/features/ai/actions"
import { FakeWriter } from "@/features/ai/fake-writer"
import { aiRepository } from "@/features/ai/repository"
import {
  backToAngles,
  createAiProject,
  researchAgain,
} from "@/features/ai/service"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { cancelProject, retryProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import { YouTubeFake } from "@/features/publishing/youtube-fake"
import type { Db } from "@/lib/db"
import { account, jobs, projects, user, workspaces } from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"
import { AppError } from "@/lib/errors"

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

beforeEach(async () => {
  env = await createTestEnv({
    DOWNLOADER: "fake",
    YOUTUBE_CLIENT: "fake",
    AI_WRITER: "fake",
  })
  db = env.db
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  testViewer.workspaceId = null
  env.cleanup()
})

const brief = { topic: "GTA 6 lore", lengthMinutes: 5, language: "en" }

async function seed({
  plan = "free",
  channel = true,
}: { plan?: PlanId; channel?: boolean } = {}) {
  const userId = crypto.randomUUID()
  await db
    .insert(user)
    .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
  const workspace = await accountRepository(db).createPersonalWorkspace({
    id: userId,
    name: "Ada",
    email: `${userId}@example.com`,
  })
  await db
    .update(workspaces)
    .set({ plan })
    .where(eq(workspaces.id, workspace.id))
  if (channel) {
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
  }
  return { workspaceId: workspace.id, userId }
}

async function claudeRunsThisMonth(db: Db, workspaceId: string) {
  const { start, end } = usagePeriod()
  const totals = await accountRepository(db).usageTotals(
    workspaceId,
    start,
    end
  )
  return totals.claudeRuns
}

describe("AI video research", () => {
  it("researches a topic into three angles citing outliers", async () => {
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    const project = await projectRepository(db).getOrThrow(projectId)
    const research = await aiRepository(db).getResearch(projectId)
    expect(project.status).toBe("awaiting_angle")
    expect(project.importedBy).toBe(ctx.userId)
    expect(research!.queries).toEqual([
      "GTA 6 lore",
      "GTA 6 lore explained",
      "GTA 6 lore theory",
    ])
    expect(research!.angles).toHaveLength(3)
    expect(research!.outliers[0]!.opening).toMatch(/^Fake opening/)
    const ids = new Set(research!.outliers.map((o) => o.videoId))
    expect(
      research!.angles.every((a) => a.evidence.every((id) => ids.has(id)))
    ).toBe(true)
    expect(await claudeRunsThisMonth(db, ctx.workspaceId)).toBe(1)
  })

  it("bills the first run, not the next two, then the fourth", async () => {
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    const runs = [await claudeRunsThisMonth(db, ctx.workspaceId)]
    for (let i = 0; i < 3; i++) {
      await researchAgain(db, projectId)
      await runJobs(db, ["research"])
      runs.push(await claudeRunsThisMonth(db, ctx.workspaceId))
    }
    expect(runs).toEqual([1, 1, 1, 2])
    expect((await aiRepository(db).getResearch(projectId))!.runs).toBe(4)
  })

  it("asks for a channel before researching", async () => {
    const ctx = await seed({ channel: false })
    await expect(createAiProject(db, brief, ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message:
        "Connect a YouTube channel in Settings › Connected channels to research a topic",
    })
  })

  it("refuses a 10-minute video on Free", async () => {
    const ctx = await seed()
    await expect(
      createAiProject(db, { ...brief, lengthMinutes: 10 }, ctx)
    ).rejects.toThrow("Your plan's AI videos are up to 5 minutes")
  })

  it("refuses a workspace that doesn't exist", async () => {
    const ctx = await seed()
    await expect(
      createAiProject(db, brief, { ...ctx, workspaceId: crypto.randomUUID() })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Workspace not found",
    })
  })

  it("fails with a clear message when there are no long videos", async () => {
    const ctx = await seed()
    const { projectId } = await createAiProject(
      db,
      { ...brief, topic: "shorts-only topic" },
      ctx
    )
    await runJobs(db, ["research"])
    const project = await projectRepository(db).getOrThrow(projectId)
    expect(project).toMatchObject({
      status: "failed",
      failedStep: "researching",
      error:
        "YouTube has no long videos on this topic yet. Try a broader topic.",
    })
    expect(await claudeRunsThisMonth(db, ctx.workspaceId)).toBe(0)
    await expect(backToAngles(db, projectId)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
  })

  it("drops angles whose evidence wasn't found", async () => {
    vi.spyOn(FakeWriter.prototype, "angles").mockImplementation(
      async ({ outliers }) =>
        ["nope", outliers[0]!.videoId, outliers[1]!.videoId].map((id) => ({
          title: `Angle on ${id}`,
          hook: "A hook",
          structure: ["One", "Two", "Three"],
          why: "Because",
          evidence: [id],
        }))
    )
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    const research = await aiRepository(db).getResearch(projectId)
    expect(research!.angles.map((a) => a.title)).not.toContain("Angle on nope")
    expect(research!.angles).toHaveLength(2)
  })

  it("answers NOT_FOUND for another workspace's project", async () => {
    const mine = await seed()
    const other = await seed()
    const { projectId } = await createAiProject(db, brief, other)
    await runJobs(db, ["research"])
    testViewer.workspaceId = mine.workspaceId
    expect(await researchAgainAction(projectId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
  })

  it("answers NOT_FOUND for a recording's project", async () => {
    const ctx = await seed()
    const stream = await projectRepository(db).create({
      workspaceId: ctx.workspaceId,
      name: "Stream",
      settings: defaultProjectSettings,
    })
    await expect(researchAgain(db, stream.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "AI video not found",
    })
  })

  async function expectQuotaFailure(projectId: string) {
    const [job] = await db
      .select()
      .from(jobs)
      .where(eq(jobs.projectId, projectId))
    expect(job).toMatchObject({ status: "failed", attempts: 1 })
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "researching",
      error:
        "Today's YouTube quota is used up. Research again after the reset.",
    })
    expect(await aiRepository(db).getResearch(projectId)).toBeUndefined()
  }

  it("fails at once when today's YouTube quota runs out mid-research", async () => {
    vi.stubEnv("YOUTUBE_DAILY_QUOTA", "1")
    resetEnvCache()
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    await expectQuotaFailure(projectId)
  })

  it("fails at once when YouTube reports its quota exceeded", async () => {
    vi.spyOn(YouTubeFake.prototype, "channelsById").mockRejectedValue(
      new AppError("EXTERNAL", "YouTube API quota exceeded", {
        cause: "quota",
      })
    )
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    await expectQuotaFailure(projectId)
  })

  it("checks the Claude allowance before retrying a billed research", async () => {
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await db
      .update(projects)
      .set({ status: "failed", failedStep: "researching" })
      .where(eq(projects.id, projectId))
    for (let i = 0; i < 10; i++) {
      await recordUsage(
        db,
        { id: null, workspaceId: ctx.workspaceId },
        "claude_run",
        1
      )
    }
    await expect(retryProject(db, projectId)).rejects.toThrow(
      "You've used your plan's 10 Claude picks for this month"
    )
  })

  it("returns to the angles when research again is cancelled", async () => {
    const ctx = await seed()
    const { projectId } = await createAiProject(db, brief, ctx)
    await runJobs(db, ["research"])
    await researchAgain(db, projectId)
    await cancelProject(db, projectId)
    const project = await projectRepository(db).getOrThrow(projectId)
    expect(project.status).toBe("awaiting_angle")
  })
})
