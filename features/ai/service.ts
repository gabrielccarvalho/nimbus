import "server-only"

import { newId, withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { assertAiLength } from "../accounts/limits"
import { accountRepository } from "../accounts/repository"
import { CLAUDE_KEY_MISSING_MESSAGE, planFor } from "../accounts/schema"
import { assertClaudeRun } from "../accounts/usage"
import { jobQueue } from "../jobs/queue"
import { isRunning } from "../pipeline/state-machine"
import { projectRepository, type Project } from "../projects/repository"
import { projectSettingsFromApp } from "../projects/upload"
import { publishingRepository } from "../publishing/repository"
import { assertAiVideoAllowance, researchBilled } from "./metering"
import { aiRepository } from "./repository"
import { aiBriefSchema, type AiBrief } from "./schema"
import { aiWriterAvailable } from "./writer"

export type AiProject = Project & { kind: "ai"; brief: AiBrief }

export const RESEARCH_CHANNEL_MESSAGE =
  "Connect a YouTube channel in Settings › Connected channels to research a topic"

export async function aiProjectOrThrow(
  db: Db,
  projectId: string
): Promise<AiProject> {
  const project = await projectRepository(db).get(projectId)
  if (project?.kind !== "ai" || !project.brief) {
    throw new AppError("NOT_FOUND", "AI video not found")
  }
  return { ...project, kind: "ai", brief: project.brief }
}

async function assertCanResearch(db: Db, workspaceId: string | null) {
  const channel = workspaceId
    ? await publishingRepository(db).getChannel(workspaceId)
    : undefined
  if (!channel) throw new AppError("UNAUTHORIZED", RESEARCH_CHANNEL_MESSAGE)
  if (!aiWriterAvailable()) {
    throw new AppError("DEPENDENCY_MISSING", CLAUDE_KEY_MISSING_MESSAGE)
  }
}

export async function assertResearchAllowed(db: Db, project: AiProject) {
  await assertCanResearch(db, project.workspaceId)
  const research = await aiRepository(db).getResearch(project.id)
  if (researchBilled(research?.runs ?? 0)) {
    await assertClaudeRun(db, project.workspaceId)
  }
}

export async function createAiProject(
  db: Db,
  input: unknown,
  ctx: { workspaceId: string; userId: string }
): Promise<{ projectId: string }> {
  const parsed = aiBriefSchema.safeParse(input)
  if (!parsed.success) throw new AppError("VALIDATION", "Invalid brief")
  const brief = parsed.data
  const workspace = await accountRepository(db).getWorkspace(ctx.workspaceId)
  if (!workspace) throw new AppError("NOT_FOUND", "Workspace not found")
  await assertCanResearch(db, ctx.workspaceId)
  assertAiLength(planFor(workspace.plan), brief.lengthMinutes)
  await assertAiVideoAllowance(db, ctx.workspaceId)
  await assertClaudeRun(db, ctx.workspaceId)
  const projectId = newId()
  const settings = await projectSettingsFromApp(
    { language: brief.language },
    ctx.workspaceId
  )
  await withTransaction(db, async (tx) => {
    await projectRepository(tx).create({
      id: projectId,
      workspaceId: ctx.workspaceId,
      name: (brief.angle ?? brief.topic).slice(0, 120),
      settings,
      importedBy: ctx.userId,
      kind: "ai",
      brief,
    })
    await jobQueue(tx).enqueue({ type: "research", projectId })
  })
  return { projectId }
}

export async function researchAgain(db: Db, projectId: string) {
  const project = await aiProjectOrThrow(db, projectId)
  if (isRunning(project.status)) {
    throw new AppError("CONFLICT", "Wait for the current step to finish")
  }
  await assertResearchAllowed(db, project)
  await withTransaction(db, async (tx) => {
    await projectRepository(tx).transition(projectId, "researching")
    await jobQueue(tx).enqueue({ type: "research", projectId })
  })
}
