import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { aiVideosLeft, assertAiVideoAllowance } from "@/features/ai/metering"
import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod, type PlanId } from "@/features/accounts/schema"
import { recordUsage } from "@/features/accounts/usage"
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
