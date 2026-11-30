import { z } from "zod"

import { LANGUAGE_CODES, type ProjectStatus } from "../projects/schema"

export const AI_LENGTHS = [5, 10, 15] as const

export const aiBriefSchema = z.object({
  topic: z.string().trim().min(2).max(120),
  angle: z
    .string()
    .trim()
    .max(200)
    .transform((angle) => angle || undefined)
    .optional(),
  lengthMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]),
  language: z.enum(LANGUAGE_CODES),
})
export type AiBrief = z.infer<typeof aiBriefSchema>

const SCRIPT_STATUSES: readonly ProjectStatus[] = [
  "scripting",
  "awaiting_script",
  "voicing",
]

export function aiPageFor(
  status: ProjectStatus,
  failedStep: ProjectStatus | null
): "research" | "script" {
  const step =
    status === "failed" || status === "cancelled" ? failedStep : status
  return step && SCRIPT_STATUSES.includes(step) ? "script" : "research"
}

export const outlierSchema = z.object({
  videoId: z.string(),
  title: z.string(),
  description: z.string().max(500),
  channelId: z.string(),
  channelTitle: z.string(),
  views: z.number(),
  publishedAt: z.string(),
  durationMs: z.number(),
  channelMedian: z.number(),
  score: z.number(),
  outlier: z.boolean(),
  opening: z.string().nullable(),
})
export type Outlier = z.infer<typeof outlierSchema>
