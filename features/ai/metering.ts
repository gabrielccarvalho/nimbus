import "server-only"

import type { Db } from "@/lib/db"

import { aiVideosError } from "../accounts/limits"
import { accountRepository } from "../accounts/repository"
import { planFor, usagePeriod } from "../accounts/schema"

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
