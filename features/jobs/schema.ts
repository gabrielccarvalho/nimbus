import { z } from "zod"

import { sceneSchema } from "../ai/schema"

export const jobTypes = [
  "download",
  "probe",
  "transcribe",
  "analyze",
  "select",
  "render_clip",
  "render_edit",
  "research",
  "write_script",
  "voice",
  "source",
  "compose",
  "refind_footage",
  "revoice",
  "sweep",
  "publish_clip",
  "sync_stats",
  "analyze_performance",
  "sync_uploads",
  "sync_channel",
  "sync_stats_batch",
  "probe_music",
] as const
export const jobTypeSchema = z.enum(jobTypes)
export type JobType = z.infer<typeof jobTypeSchema>

export const STATS_BATCH_SIZE = 50

export const jobStatuses = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const
export const jobStatusSchema = z.enum(jobStatuses)
export type JobStatus = z.infer<typeof jobStatusSchema>

export const jobPayloadSchemas = {
  download: z.object({}),
  probe: z.object({}),
  transcribe: z.object({}),
  analyze: z.object({}),
  select: z.object({}),
  render_clip: z.object({ clipId: z.string().min(1) }),
  render_edit: z.object({}),
  research: z.object({}),
  write_script: z.object({}),
  voice: z.object({}),
  source: z.object({}),
  compose: z.object({}),
  refind_footage: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("youtube") }),
    z.object({ mode: z.literal("search"), shotId: z.string().min(1) }),
  ]),
  revoice: z.object({
    sceneId: z.string().min(1).max(64),
    narration: sceneSchema.shape.narration.min(1),
  }),
  sweep: z.object({}),
  publish_clip: z.object({ publicationId: z.string().min(1) }),
  sync_stats: z.object({ publicationId: z.string().min(1) }),
  analyze_performance: z.object({ channelId: z.string().min(1) }),
  sync_uploads: z.object({
    channelId: z.string().min(1),
    pageToken: z.string().min(1).optional(),
    passStartedAt: z.iso.datetime().optional(),
    full: z.literal(true).optional(),
  }),
  sync_channel: z.object({ channelId: z.string().min(1) }),
  sync_stats_batch: z.object({
    channelId: z.string().min(1),
    publicationIds: z.array(z.string().min(1)).min(1).max(STATS_BATCH_SIZE),
  }),
  probe_music: z.object({ trackId: z.string().min(1) }),
} satisfies Record<JobType, z.ZodType>

export type JobPayload<T extends JobType> = z.infer<
  (typeof jobPayloadSchemas)[T]
>

// A source run's paid budgets live in memory, so an automatic retry would spend
// them again; its provider faults are already absorbed tier by tier.
export const SINGLE_ATTEMPT_JOB_TYPES: ReadonlySet<JobType> = new Set([
  "source",
  "refind_footage",
])

// Jobs whose downloads may go through the browser relay; their tasks go when they end.
export const RELAY_JOB_TYPES: ReadonlySet<JobType> = new Set([
  "download",
  "research",
  "source",
  "refind_footage",
])

export const RENDER_JOB_TYPES: ReadonlySet<JobType> = new Set([
  "render_clip",
  "render_edit",
])

// Jobs that change an AI draft in the editor; only one runs at a time.
export const DRAFT_EDIT_JOB_TYPES = [
  "refind_footage",
  "revoice",
] as const satisfies readonly JobType[]
export type DraftEditJobType = (typeof DRAFT_EDIT_JOB_TYPES)[number]

export const isDraftEditJob = (type: JobType): type is DraftEditJobType =>
  (DRAFT_EDIT_JOB_TYPES as readonly JobType[]).includes(type)
