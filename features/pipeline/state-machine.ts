import { AppError } from "@/lib/errors"

import {
  projectStatuses,
  type ProjectKind,
  type ProjectStatus,
} from "../projects/schema"
import type { JobType } from "../jobs/schema"

export const RUNNING_STATUSES = [
  "downloading",
  "probing",
  "transcribing",
  "analyzing",
  "selecting",
  "rendering",
  "researching",
  "scripting",
  "voicing",
  "sourcing",
  "composing",
] as const satisfies readonly ProjectStatus[]

export type RunningStatus = (typeof RUNNING_STATUSES)[number]

const forward: Record<ProjectStatus, readonly ProjectStatus[]> = {
  downloading: ["uploaded"],
  uploaded: ["probing"],
  probing: ["transcribing"],
  transcribing: ["analyzing"],
  analyzing: ["selecting"],
  selecting: ["ready_for_review"],
  ready_for_review: ["rendering"],
  rendering: ["done", "ready_for_review"],
  done: ["rendering", "ready_for_review"],
  failed: ["awaiting_angle", "awaiting_script"],
  cancelled: [],
  researching: ["awaiting_angle"],
  awaiting_angle: ["scripting", "researching"],
  scripting: ["awaiting_script", "awaiting_angle"],
  awaiting_script: ["voicing", "awaiting_angle"],
  voicing: ["sourcing", "awaiting_script"],
  sourcing: ["composing", "awaiting_script"],
  composing: ["awaiting_script", "ready_for_review"],
}

const BACK_TO_SCRIPT: readonly ProjectStatus[] = [
  "voicing",
  "sourcing",
  "composing",
]

export function isRunning(status: ProjectStatus): status is RunningStatus {
  return (RUNNING_STATUSES as readonly ProjectStatus[]).includes(status)
}

export const RERUN_FROM: readonly ProjectStatus[] = [
  "ready_for_review",
  "done",
  "failed",
  "cancelled",
]

const RERUN: Record<
  ProjectKind,
  { from: readonly ProjectStatus[]; to: readonly ProjectStatus[] }
> = {
  stream: { from: RERUN_FROM, to: ["transcribing", "selecting"] },
  ai: { from: ["failed", "cancelled"], to: ["researching"] },
}

export const KIND_STATUSES: Record<ProjectKind, readonly ProjectStatus[]> = {
  stream: [
    "downloading",
    "uploaded",
    "probing",
    "transcribing",
    "analyzing",
    "selecting",
    "ready_for_review",
    "rendering",
    "done",
    "failed",
    "cancelled",
  ],
  ai: [
    "researching",
    "awaiting_angle",
    "scripting",
    "awaiting_script",
    "voicing",
    "sourcing",
    "composing",
    "ready_for_review",
    "rendering",
    "done",
    "failed",
    "cancelled",
  ],
}

export function allowedTransitions(
  from: ProjectStatus,
  kind: ProjectKind
): ProjectStatus[] {
  const own = KIND_STATUSES[kind]
  if (!own.includes(from)) return []
  const targets = [...forward[from]]
  if (isRunning(from)) targets.push("failed")
  if (isRunning(from) && !BACK_TO_SCRIPT.includes(from)) {
    targets.push("cancelled")
  }
  if (RERUN[kind].from.includes(from)) targets.push(...RERUN[kind].to)
  return targets.filter((to) => own.includes(to))
}

export function canTransition(
  from: ProjectStatus,
  to: ProjectStatus,
  kind: ProjectKind
) {
  return allowedTransitions(from, kind).includes(to)
}

export function assertTransition(
  from: ProjectStatus,
  to: ProjectStatus,
  kind: ProjectKind
) {
  if (!canTransition(from, to, kind)) {
    throw new AppError(
      "INVALID_TRANSITION",
      `Can't move a project from ${from} to ${to}`,
      { details: { from, to } }
    )
  }
}

export function cancelTarget(
  kind: ProjectKind,
  status: RunningStatus,
  { hasAngles }: { hasAngles: boolean }
): ProjectStatus {
  if (status === "rendering") return "ready_for_review"
  if (kind === "stream") return "cancelled"
  if (status === "scripting") return "awaiting_angle"
  if (status === "researching" && hasAngles) return "awaiting_angle"
  if (BACK_TO_SCRIPT.includes(status)) return "awaiting_script"
  return "cancelled"
}

export function backToAnglesAllowed(
  status: ProjectStatus,
  { hasAngles }: { hasAngles: boolean }
) {
  return status === "awaiting_script" || (status === "failed" && hasAngles)
}

export function backToScriptAllowed(
  status: ProjectStatus,
  failedStep: ProjectStatus | null
) {
  return status === "failed" && failedStep === "composing"
}

export function retryTarget(
  status: ProjectStatus,
  failedStep: ProjectStatus | null
): RunningStatus {
  if (status !== "failed") {
    throw new AppError(
      "INVALID_TRANSITION",
      `Only failed projects can be retried (status is ${status})`
    )
  }
  if (!failedStep || !isRunning(failedStep)) {
    throw new AppError("INVALID_TRANSITION", "The failed step is unknown")
  }
  return failedStep
}

const statusForJob: Record<JobType, RunningStatus | null> = {
  download: "downloading",
  probe: "probing",
  transcribe: "transcribing",
  analyze: "analyzing",
  select: "selecting",
  render_clip: "rendering",
  render_edit: "rendering",
  research: "researching",
  write_script: "scripting",
  voice: "voicing",
  source: "sourcing",
  compose: "composing",
  refind_footage: null,
  revoice: null,
  sweep: null,
  publish_clip: null,
  sync_stats: null,
  analyze_performance: null,
  sync_uploads: null,
  sync_channel: null,
  sync_stats_batch: null,
  probe_music: null,
}

export function statusForJobType(type: JobType): RunningStatus | null {
  return statusForJob[type]
}

const jobForStatus: Record<RunningStatus, JobType | null> = {
  downloading: "download",
  probing: "probe",
  transcribing: "transcribe",
  analyzing: "analyze",
  selecting: "select",
  rendering: null,
  researching: "research",
  scripting: "write_script",
  voicing: "voice",
  sourcing: "source",
  composing: "compose",
}

export function jobTypeForStep(status: RunningStatus): JobType | null {
  return jobForStatus[status]
}

export type PipelineStep = {
  id: string
  label: string
  statuses: readonly ProjectStatus[]
}

export const PIPELINE_STEPS: readonly PipelineStep[] = [
  { id: "upload", label: "Upload", statuses: ["downloading", "uploaded"] },
  { id: "probe", label: "Read the video", statuses: ["probing"] },
  { id: "transcribe", label: "Transcribe", statuses: ["transcribing"] },
  { id: "analyze", label: "Analyze audio", statuses: ["analyzing"] },
  { id: "select", label: "Find highlights", statuses: ["selecting"] },
  { id: "review", label: "Review clips", statuses: ["ready_for_review"] },
  { id: "render", label: "Render", statuses: ["rendering", "done"] },
]

export const AI_PIPELINE_STEPS = [
  { id: "research", label: "Research", statuses: ["researching"] },
  { id: "angle", label: "Pick an angle", statuses: ["awaiting_angle"] },
  { id: "script", label: "Write the script", statuses: ["scripting"] },
  { id: "review", label: "Review the script", statuses: ["awaiting_script"] },
  { id: "voice", label: "Voice", statuses: ["voicing"] },
  { id: "footage", label: "Find footage", statuses: ["sourcing"] },
  { id: "compose", label: "Assemble the video", statuses: ["composing"] },
  {
    id: "draft",
    label: "Review the draft",
    statuses: ["ready_for_review", "rendering", "done"],
  },
] as const satisfies readonly PipelineStep[]

export type AiPipelineStep = (typeof AI_PIPELINE_STEPS)[number]

export type StepState = "complete" | "current" | "upcoming" | "failed"

export function stepStates(
  status: ProjectStatus,
  failedStep: ProjectStatus | null = null,
  steps: readonly PipelineStep[] = PIPELINE_STEPS
): StepState[] {
  const effective =
    status === "failed" || status === "cancelled" ? failedStep : status
  const currentIndex = effective
    ? steps.findIndex((step) => step.statuses.includes(effective))
    : -1
  return steps.map((_, index) => {
    if (status === "done") return "complete"
    if (index < currentIndex) return "complete"
    if (index === currentIndex)
      return status === "failed" ? "failed" : "current"
    return "upcoming"
  })
}

export { projectStatuses }
