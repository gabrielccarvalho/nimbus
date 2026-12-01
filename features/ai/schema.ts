import { z } from "zod"

import type { Locale } from "@/lib/i18n/config"

import { CLIP_MAX_PARTS_HORIZONTAL } from "../clips/parts"
import { LANGUAGE_CODES, type ProjectStatus } from "../projects/schema"
import {
  defaultVoice,
  RETIRED_VOICE_KEYS,
  voiceKeySchema,
  type VoiceKey,
} from "../voice/voices"

export const AI_LENGTHS = [5, 10, 15] as const
export const AI_MAX_SCENES = CLIP_MAX_PARTS_HORIZONTAL
export const AI_MAX_SEARCH_TERMS = 5
export const AI_NARRATION_MAX = 600
export const AI_VISUAL_MAX = 300
export const AI_ON_SCREEN_TEXT_MAX = 80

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
  voice: z
    .union([
      voiceKeySchema,
      z.enum(RETIRED_VOICE_KEYS).transform(() => undefined),
    ])
    .optional(),
})
export type AiBrief = z.infer<typeof aiBriefSchema>
export type AiLanguage = AiBrief["language"]

export function briefVoice(brief: AiBrief): VoiceKey {
  const voice = voiceKeySchema.safeParse(brief.voice)
  return voice.success ? voice.data : defaultVoice(brief.language)
}

export function briefLanguage(setting: string, locale: Locale) {
  return setting === "auto" ? locale.slice(0, 2) : setting
}

const SCRIPT_STATUSES: readonly ProjectStatus[] = [
  "scripting",
  "awaiting_script",
  "voicing",
  "sourcing",
  "composing",
]

export const AI_DRAFT_STEPS = [
  "voicing",
  "sourcing",
  "composing",
] as const satisfies readonly ProjectStatus[]

export type AiDraftStep = (typeof AI_DRAFT_STEPS)[number]

const DRAFT_STATUSES: readonly ProjectStatus[] = [
  "ready_for_review",
  "rendering",
  "done",
]

export function aiPageFor(
  status: ProjectStatus,
  failedStep: ProjectStatus | null
): "research" | "script" | "draft" {
  const step =
    status === "failed" || status === "cancelled" ? failedStep : status
  if (step && DRAFT_STATUSES.includes(step)) return "draft"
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

export const sceneSchema = z.object({
  id: z.string().min(1).max(64),
  narration: z.string().trim().max(AI_NARRATION_MAX),
  visual: z.string().trim().min(1).max(AI_VISUAL_MAX),
  searchTerms: z
    .array(z.string().trim().min(1).max(60))
    .min(1)
    .max(AI_MAX_SEARCH_TERMS),
  onScreenText: z.string().trim().max(AI_ON_SCREEN_TEXT_MAX).optional(),
})
export type Scene = z.infer<typeof sceneSchema>

export const scenesSchema = z.array(sceneSchema).min(1).max(AI_MAX_SCENES)

export type ScriptOrigin = "claude" | "edit"

export const voicedSceneSchema = z.object({
  sceneId: z.string(),
  startMs: z.number().int(),
  endMs: z.number().int(),
})
export type VoicedScene = z.infer<typeof voicedSceneSchema>

export const angleSchema = z.object({
  title: z.string().min(1).max(100),
  hook: z.string().min(1).max(200),
  structure: z.array(z.string().min(1).max(160)).min(3).max(8),
  why: z.string().min(1).max(300),
  evidence: z.array(z.string()).min(1).max(5),
})
export type Angle = z.infer<typeof angleSchema>
