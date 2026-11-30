import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  aiVideosLeft,
  assertAiVideoAllowance,
  chargeAiVideo,
  refundAiVideo,
} from "@/features/ai/metering"
import { aiRepository } from "@/features/ai/repository"
import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod, type PlanId } from "@/features/accounts/schema"
import { recordUsage } from "@/features/accounts/usage"
import { projectRepository } from "@/features/projects/repository"
import {
  defaultProjectSettings,
  type ProjectStatus,
} from "@/features/projects/schema"
import { withTransaction } from "@/lib/db"
import { user, workspaces } from "@/lib/db/schema"

import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => env.cleanup())

async function workspaceOn(plan: PlanId) {
  const id = crypto.randomUUID()
  await env.db
    .insert(user)
    .values({ id, name: "Ada", email: `${id}@example.com` })
  const workspace = await accountRepository(env.db).createPersonalWorkspace({
    id,
    name: "Ada",
    email: `${id}@example.com`,
  })
  await env.db
    .update(workspaces)
    .set({ plan })
    .where(eq(workspaces.id, workspace.id))
  return workspace.id
}

describe("AI video allowance", () => {
  it("refuses the second AI video on Free", async () => {
    const workspaceId = await workspaceOn("free")
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(1)
    await assertAiVideoAllowance(env.db, workspaceId)
    await recordUsage(env.db, { id: null, workspaceId }, "ai_video", 1)
    await expect(assertAiVideoAllowance(env.db, workspaceId)).rejects.toThrow(
      "You've used your plan's 1 AI videos for this month"
    )
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(0)
  })

  it("never limits Admin", async () => {
    const workspaceId = await workspaceOn("admin")
    for (let i = 0; i < 30; i++) {
      await recordUsage(env.db, { id: null, workspaceId }, "ai_video", 1)
    }
    expect(await aiVideosLeft(env.db, workspaceId)).toBeNull()
    await expect(
      assertAiVideoAllowance(env.db, workspaceId)
    ).resolves.toBeUndefined()
  })

  it("gives the AI video back by deleting the charging event", async () => {
    const workspaceId = await workspaceOn("free")
    const id = await recordUsage(
      env.db,
      { id: null, workspaceId },
      "ai_video",
      1
    )
    expect(id).toBeDefined()
    await accountRepository(env.db).deleteUsage({ workspaceId, id: id! })
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(1)
  })

  it("leaves another workspace's AI video alone", async () => {
    const mine = await workspaceOn("free")
    const other = await workspaceOn("free")
    const id = await recordUsage(
      env.db,
      { id: null, workspaceId: other },
      "ai_video",
      1
    )
    await accountRepository(env.db).deleteUsage({
      workspaceId: mine,
      id: id!,
    })
    expect(await aiVideosLeft(env.db, other)).toBe(0)
  })

  it("never deletes a usage event that isn't an AI video", async () => {
    const workspaceId = await workspaceOn("free")
    const id = await recordUsage(
      env.db,
      { id: null, workspaceId },
      "claude_run",
      1
    )
    await accountRepository(env.db).deleteUsage({ workspaceId, id: id! })
    const { start, end } = usagePeriod()
    const totals = await accountRepository(env.db).usageTotals(
      workspaceId,
      start,
      end
    )
    expect(totals.claudeRuns).toBe(1)
  })
})

async function seedAwaitingScript(plan: PlanId = "free") {
  const workspaceId = await workspaceOn(plan)
  const projects = projectRepository(env.db)
  const created = await projects.create({
    workspaceId,
    name: "GTA 6",
    settings: defaultProjectSettings,
    kind: "ai",
    brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
  })
  const steps: ProjectStatus[] = [
    "awaiting_angle",
    "scripting",
    "awaiting_script",
  ]
  for (const status of steps) {
    await projects.transition(created.id, status)
  }
  const script = await aiRepository(env.db).addScript(created.id, {
    angleIndex: 0,
    origin: "claude",
    scenes: [
      {
        id: "s1",
        narration: "The trailer broke every record.",
        visual: "Trailer view counter",
        searchTerms: ["gta 6 trailer"],
      },
    ],
  })
  const project = await projects.getOrThrow(created.id)
  return { project, scriptId: script.id, workspaceId }
}

describe("charging an AI video", () => {
  afterEach(() => vi.useRealTimers())

  it("records one AI video and stamps the script with it", async () => {
    const { project, scriptId, workspaceId } = await seedAwaitingScript()
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    const charged = await aiRepository(env.db).chargedScript(project.id)
    expect(charged).toMatchObject({
      id: scriptId,
      approvedAt: expect.any(Date),
      usageEventId: expect.any(String),
    })
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(0)
  })

  it("re-checks the allowance when it charges", async () => {
    const { project, scriptId, workspaceId } = await seedAwaitingScript()
    await recordUsage(env.db, { id: null, workspaceId }, "ai_video", 1)
    await expect(
      withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    ).rejects.toThrow("You've used your plan's 1 AI videos for this month")
    expect(await aiRepository(env.db).chargedScript(project.id)).toBeUndefined()
  })

  it("answers NOT_FOUND for another project's script", async () => {
    const mine = await seedAwaitingScript()
    const other = await seedAwaitingScript()
    await expect(
      withTransaction(env.db, (tx) =>
        chargeAiVideo(tx, mine.project, other.scriptId)
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(await aiVideosLeft(env.db, mine.workspaceId)).toBe(1)
  })

  it("gives a failed run's AI video back in the month it was charged", async () => {
    const { project, scriptId, workspaceId } = await seedAwaitingScript()
    vi.setSystemTime(new Date("2026-11-30T23:59:00Z"))
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    vi.setSystemTime(new Date("2026-12-01T00:01:00Z"))
    await refundAiVideo(env.db, project.id)
    await refundAiVideo(env.db, project.id)
    const totals = (from: string, to: string) =>
      accountRepository(env.db).usageTotals(
        workspaceId,
        new Date(from),
        new Date(to)
      )
    expect((await totals("2026-11-01", "2026-12-01")).aiVideos).toBe(0)
    expect((await totals("2026-12-01", "2027-01-01")).aiVideos).toBe(0)
    expect(await aiRepository(env.db).chargedScript(project.id)).toBeUndefined()
  })

  it("Go on a script that is still counted resumes without a second charge", async () => {
    const { project, scriptId, workspaceId } =
      await seedAwaitingScript("creator")
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(3)
  })

  it("moves a kept charge to the next script, and gives it back once", async () => {
    const { project, scriptId, workspaceId } =
      await seedAwaitingScript("creator")
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, scriptId))
    const second = await aiRepository(env.db).addScript(project.id, {
      angleIndex: 1,
      origin: "claude",
      scenes: [
        {
          id: "s1",
          narration: "A second take.",
          visual: "Trailer view counter",
          searchTerms: ["gta 6 trailer"],
        },
      ],
    })
    await withTransaction(env.db, (tx) => chargeAiVideo(tx, project, second.id))
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(3)
    const ai = aiRepository(env.db)
    expect((await ai.getScript(project.id, scriptId))!.usageEventId).toBeNull()
    expect((await ai.chargedScript(project.id))!.id).toBe(second.id)
    await refundAiVideo(env.db, project.id)
    await refundAiVideo(env.db, project.id)
    expect(await aiVideosLeft(env.db, workspaceId)).toBe(4)
    expect(await aiRepository(env.db).chargedScript(project.id)).toBeUndefined()
  })
})
