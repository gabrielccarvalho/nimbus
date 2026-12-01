import { z } from "zod"

import type { Project } from "../projects/repository"
import { cardLayoutSchema } from "./cards"

export const FOOTAGE_TIERS = [1, 2, 3, 4, 5] as const
export type FootageTier = (typeof FOOTAGE_TIERS)[number]

export const footageLicences = [
  "own",
  "cc_by",
  "official",
  "pexels",
  "pixabay",
  "commons",
  "generated",
  "designed_card",
  "title_card",
] as const
export type FootageLicence = (typeof footageLicences)[number]

export const footageOriginSchema = z.object({
  tier: z.literal(FOOTAGE_TIERS),
  licence: z.enum(footageLicences),
  sourceUrl: z.url().nullable(),
  title: z.string().max(300).nullable(),
  channel: z.string().max(200).nullable(),
  channelUrl: z.url().nullable(),
  // Where the asset starts in its source, for credits and for trimming later.
  sourceStartMs: z.number().int().nonnegative().nullable(),
  // The plan's source key, so a source's share holds across its links' variants.
  sourceKey: z.string().min(1).max(200).optional(),
  prompt: z.string().max(1000).optional(),
  licenceName: z.string().max(100).optional(),
  licenceUrl: z.url().optional(),
  card: cardLayoutSchema.optional(),
})
export type FootageOrigin = z.infer<typeof footageOriginSchema>

// Postgres jsonb refuses NUL and lone surrogates, which provider text can carry.
export function storableText(text: string, max: number) {
  const capped = text
    .replace(/[\p{Cc}\p{Cs}]/gu, (char) => (/\s/.test(char) ? " " : ""))
    .slice(0, max)
  return /[\ud800-\udbff]$/.test(capped) ? capped.slice(0, -1) : capped
}

const ORIGIN_TEXTS = [
  "title",
  "channel",
  "sourceKey",
  "prompt",
  "licenceName",
] as const

export function storableOrigin(origin: FootageOrigin): FootageOrigin {
  const stored = { ...origin }
  for (const key of ORIGIN_TEXTS) {
    const text = origin[key]
    if (typeof text !== "string") continue
    const max = footageOriginSchema.shape[key].unwrap().maxLength
    stored[key] = storableText(text, max ?? text.length)
  }
  return stored
}

export const shotPickSchema = z.object({
  assetId: z.string().min(1),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
})
export type ShotPick = z.infer<typeof shotPickSchema>

export function shotsEditable(project: Pick<Project, "status" | "failedStep">) {
  return project.status === "failed" && project.failedStep === "composing"
}
