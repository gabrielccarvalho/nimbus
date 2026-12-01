import "server-only"

import type { z } from "zod"

import { newId, withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { assertAiLength } from "../accounts/limits"
import { accountRepository } from "../accounts/repository"
import { CLAUDE_KEY_MISSING_MESSAGE, planFor } from "../accounts/schema"
import { assertClaudeRun } from "../accounts/usage"
import { jobQueue } from "../jobs/queue"
import {
  assertTransition,
  backToAnglesAllowed,
  backToScriptAllowed,
  isRunning,
} from "../pipeline/state-machine"
import { projectRepository, type Project } from "../projects/repository"
import { projectSettingsFromApp } from "../projects/upload"
import { publishingRepository } from "../publishing/repository"
import {
  assertAiVideoAllowance,
  chargeAiVideo,
  researchBilled,
} from "./metering"
import { VOICE_MISSING_MESSAGE, voiceSynthAvailable } from "../voice/synth"
import { voiceKeySchema, voicesFor } from "../voice/voices"
import { aiRepository, type AiScript } from "./repository"
import {
  aiBriefSchema,
  scenesSchema,
  type AiBrief,
  type AiDraftStep,
  type Scene,
} from "./schema"
import { goMaxMinutes, scriptProblem } from "./script"
import { aiWriterAvailable } from "./writer"

export type AiProject = Project & { kind: "ai"; brief: AiBrief }

export const SCRIPT_WRITES_PER_VIDEO = 5
export const AI_GOES_PER_VIDEO = 3
export const GO_CAP_MESSAGE =
  "You've pressed Go 3 times on this video. Start a new video to make another."
export const NARRATION_MISSING_MESSAGE =
  "The narration is missing for this script"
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
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const { status } = await projects.lock(projectId)
    if (isRunning(status)) {
      throw new AppError("CONFLICT", "Wait for the current step to finish")
    }
    await assertResearchAllowed(tx, project)
    await projects.transition(projectId, "researching")
    await jobQueue(tx).enqueue({ type: "research", projectId })
  })
}

export async function chooseAngle(db: Db, projectId: string, index: number) {
  await aiProjectOrThrow(db, projectId)
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const project = await projects.lock(projectId)
    assertTransition(project.status, "scripting", "ai")
    const ai = aiRepository(tx)
    const research = await ai.getResearch(projectId)
    if (!Number.isInteger(index) || !research?.angles[index]) {
      throw new AppError("VALIDATION", "Pick an angle first")
    }
    if (
      (await ai.countScripts(projectId, "claude")) >= SCRIPT_WRITES_PER_VIDEO
    ) {
      throw new AppError(
        "CONFLICT",
        `You've written ${SCRIPT_WRITES_PER_VIDEO} scripts for this video. Edit this one or start a new video.`
      )
    }
    await ai.chooseAngle(projectId, index)
    await projects.transition(projectId, "scripting")
    await jobQueue(tx).enqueue({ type: "write_script", projectId })
  })
}

export async function backToAngles(db: Db, projectId: string) {
  await aiProjectOrThrow(db, projectId)
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const { status } = await projects.lock(projectId)
    const research = await aiRepository(tx).getResearch(projectId)
    const hasAngles = (research?.angles.length ?? 0) > 0
    // scripting → awaiting_angle is the cancel's move, which also stops the job.
    if (!backToAnglesAllowed(status, { hasAngles })) {
      throw new AppError(
        "INVALID_TRANSITION",
        `Can't move a project from ${status} to awaiting_angle`,
        { details: { from: status, to: "awaiting_angle" } }
      )
    }
    await projects.transition(projectId, "awaiting_angle")
  })
}

export async function backToScript(db: Db, projectId: string) {
  await aiProjectOrThrow(db, projectId)
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const { status, failedStep } = await projects.lock(projectId)
    if (!backToScriptAllowed(status, failedStep)) {
      throw new AppError(
        "INVALID_TRANSITION",
        `Can't move a project from ${status} to awaiting_script`,
        { details: { from: status, to: "awaiting_script" } }
      )
    }
    await projects.transition(projectId, "awaiting_script")
  })
}

function sceneProblem(scene: number, issue: z.ZodError["issues"][number]) {
  const [, field, term] = issue.path
  if (issue.code === "too_big") {
    if (field === "narration") {
      return `Scene ${scene}'s narration is over ${issue.maximum} characters. Split the scene.`
    }
    if (field === "visual") {
      return `Scene ${scene}'s visual is over ${issue.maximum} characters. Shorten it.`
    }
    if (field === "onScreenText") {
      return `Scene ${scene}'s on-screen text is over ${issue.maximum} characters. Shorten it.`
    }
    if (field === "searchTerms" && term === undefined) {
      return `Scene ${scene} has more than ${issue.maximum} search terms`
    }
    if (field === "searchTerms") {
      return `Scene ${scene} has a search term over ${issue.maximum} characters`
    }
  }
  if (issue.code === "too_small") {
    if (field === "visual") return `Scene ${scene} needs a visual`
    if (field === "searchTerms") return `Scene ${scene} needs a search term`
  }
  return `Scene ${scene} isn't valid`
}

function scenesProblem(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return "Invalid script"
  const [index] = issue.path
  if (typeof index === "number") return sceneProblem(index + 1, issue)
  if (issue.code === "too_big" && issue.path.length === 0) {
    return `A script can have at most ${issue.maximum} scenes`
  }
  return "Invalid script"
}

const STALE_SCRIPT_MESSAGE =
  "This script changed since you opened it. Reload to see the latest."

function assertLatest(latest: AiScript | undefined, version: number) {
  if (!latest) throw new AppError("NOT_FOUND", "Script not found")
  if (latest.version !== version) {
    throw new AppError("CONFLICT", STALE_SCRIPT_MESSAGE)
  }
  return latest
}

function lockedScriptMessage({ status, failedStep }: Project) {
  if (status === "voicing" || failedStep === "voicing") {
    return "This script was sent to voicing and can't change now"
  }
  if (
    status === "sourcing" ||
    failedStep === "sourcing" ||
    status === "composing" ||
    failedStep === "composing"
  ) {
    return "This script was voiced and can't change now"
  }
  if (status === "scripting") {
    return "Claude is writing a new script. Wait for it to finish."
  }
  if (status === "awaiting_angle" || status === "researching") {
    return "This video is back at the angles. Pick one to write a script."
  }
  return "This script can't change now"
}

export async function saveScript(
  db: Db,
  projectId: string,
  scenes: unknown,
  baseVersion: number
): Promise<{ version: number; savedAt: string }> {
  await aiProjectOrThrow(db, projectId)
  const parsed = scenesSchema.safeParse(scenes)
  if (!parsed.success) {
    throw new AppError("VALIDATION", scenesProblem(parsed.error))
  }
  const script = await withTransaction(db, async (tx) => {
    const project = await projectRepository(tx).lock(projectId)
    if (project.status !== "awaiting_script") {
      throw new AppError("CONFLICT", lockedScriptMessage(project))
    }
    const ai = aiRepository(tx)
    assertLatest(await ai.latestScript(projectId), baseVersion)
    return ai.saveEdit(projectId, parsed.data)
  })
  return { version: script.version, savedAt: script.updatedAt.toISOString() }
}

export async function setVoice(
  db: Db,
  projectId: string,
  voice: unknown
): Promise<void> {
  const { brief } = await aiProjectOrThrow(db, projectId)
  const parsed = voiceKeySchema.safeParse(voice)
  if (!parsed.success || !voicesFor(brief.language).includes(parsed.data)) {
    throw new AppError("VALIDATION", "Pick one of the listed voices")
  }
  await withTransaction(db, async (tx) => {
    const project = await projectRepository(tx).lock(projectId)
    const open =
      project.status === "awaiting_script" ||
      (project.status === "failed" && project.failedStep === "voicing")
    if (!open) {
      throw new AppError(
        "CONFLICT",
        "The voice can only change before Go or after voicing fails"
      )
    }
    await projectRepository(tx).updateBrief(projectId, {
      ...brief,
      voice: parsed.data,
    })
  })
}

function assertCanVoice() {
  if (!voiceSynthAvailable()) {
    throw new AppError("DEPENDENCY_MISSING", VOICE_MISSING_MESSAGE)
  }
}

export async function assertGoes(
  tx: Db,
  project: Project,
  brief: AiBrief,
  scenes: Scene[]
): Promise<void> {
  const workspace = project.workspaceId
    ? await accountRepository(tx).getWorkspace(project.workspaceId)
    : undefined
  const problem = scriptProblem(scenes, brief.language, {
    maxMinutes: goMaxMinutes(
      workspace ? planFor(workspace.plan).aiVideoMaxMinutes : null
    ),
  })
  if (problem) throw new AppError("VALIDATION", problem)
}

export async function chargeRetry(
  tx: Db,
  project: Project,
  step: AiDraftStep
): Promise<void> {
  if (step === "voicing") assertCanVoice()
  const ai = aiRepository(tx)
  const script = await ai.latestScript(project.id)
  if (!script) throw new AppError("NOT_FOUND", "Script not found")
  if (!script.approvedAt) {
    throw new AppError("VALIDATION", "Press Go on the script first")
  }
  if (step !== "voicing" && !(await ai.voiceoverFor(project.id, script.id))) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE)
  }
  const { brief } = await aiProjectOrThrow(tx, project.id)
  await assertGoes(tx, project, brief, script.scenes)
  await chargeAiVideo(tx, project, script.id)
}

export async function startAiVideo(
  db: Db,
  projectId: string,
  version: number
): Promise<void> {
  const { brief } = await aiProjectOrThrow(db, projectId)
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const project = await projects.lock(projectId)
    assertTransition(project.status, "voicing", "ai")
    assertCanVoice()
    const ai = aiRepository(tx)
    const latest = assertLatest(await ai.latestScript(projectId), version)
    await assertGoes(tx, project, brief, latest.scenes)
    if (project.aiGoes >= AI_GOES_PER_VIDEO) {
      throw new AppError("CONFLICT", GO_CAP_MESSAGE)
    }
    await chargeAiVideo(tx, project, latest.id)
    await projects.countGo(projectId)
    await projects.transition(projectId, "voicing")
    await jobQueue(tx).enqueue({ type: "voice", projectId })
  })
}
