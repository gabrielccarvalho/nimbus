import "server-only"

import { sql } from "drizzle-orm"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { aiVideosError } from "../accounts/limits"
import { accountRepository } from "../accounts/repository"
import { planFor, usagePeriod } from "../accounts/schema"
import { recordUsage } from "../accounts/usage"
import { projectRepository, type Project } from "../projects/repository"
import { aiRepository } from "./repository"

export const FREE_RESEARCH_RERUNS = 2

export function researchBilled(runsBefore: number) {
  return runsBefore === 0 || runsBefore > FREE_RESEARCH_RERUNS
}

async function aiVideoState(db: Db, workspaceId: string, now: Date) {
  const accounts = accountRepository(db)
  const workspace = await accounts.getWorkspace(workspaceId)
  if (!workspace) return null
  const plan = planFor(workspace.plan)
  const { start, end } = usagePeriod(now)
  const totals = await accounts.usageTotals(workspaceId, start, end)
  return { plan, used: totals.aiVideos }
}

export async function aiVideosLeft(
  db: Db,
  workspaceId: string,
  now = new Date()
) {
  const state = await aiVideoState(db, workspaceId, now)
  if (!state || state.plan.aiVideos === null) return null
  return Math.max(0, state.plan.aiVideos - state.used)
}

export async function assertAiVideoAllowance(db: Db, workspaceId: string) {
  const state = await aiVideoState(db, workspaceId, new Date())
  if (!state) return
  const error = aiVideosError(state.plan, state.used)
  if (error) throw error
}

export async function chargeAiVideo(
  tx: Db,
  project: Project,
  scriptId: string
) {
  const ai = aiRepository(tx)
  if (project.workspaceId) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`ai-video:${project.workspaceId}`}))`
    )
  }
  const script = await ai.getScript(project.id, scriptId)
  if (!script) throw new AppError("NOT_FOUND", "Script not found")
  const held = await ai.chargedScript(project.id)
  if (held?.id === scriptId) return
  if (held) {
    await ai.moveCharge(held.id, scriptId)
    return
  }
  if (project.workspaceId) {
    await assertAiVideoAllowance(tx, project.workspaceId)
  }
  const eventId = await recordUsage(tx, project, "ai_video", 1)
  await ai.approve(scriptId, eventId ?? null)
}

export async function refundAiVideo(db: Db, projectId: string) {
  const project = await projectRepository(db).getOrThrow(projectId)
  await withTransaction(db, async (tx) => {
    const ai = aiRepository(tx)
    const script = await ai.chargedScript(projectId)
    if (!script?.usageEventId) return
    if (project.workspaceId) {
      await accountRepository(tx).deleteUsage({
        workspaceId: project.workspaceId,
        id: script.usageEventId,
      })
    }
    await ai.clearCharge(script.id)
  })
}
