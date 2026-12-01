import { z } from "zod"

import { LANGUAGE_CODES } from "../projects/schema"

type Language = (typeof LANGUAGE_CODES)[number]

export const VOICE_KEYS = [
  "george",
  "brian",
  "daniel",
  "alice",
  "matilda",
  "sarah",
] as const

export const voiceKeySchema = z.enum(VOICE_KEYS)
export type VoiceKey = z.infer<typeof voiceKeySchema>

// Keys of the first voice set (ADR-0104), still stored on older briefs.
export const RETIRED_VOICE_KEYS = [
  "darian",
  "sawyer",
  "eldrin",
  "elara",
  "alicia",
  "elowen",
] as const

type StockVoice = {
  name: string
  elevenLabsId: string
  languages: readonly Language[]
}

export const STOCK_VOICES: Record<VoiceKey, StockVoice> = {
  george: {
    name: "George",
    elevenLabsId: "JBFqnCBsd6RMkjVDRZzb",
    languages: LANGUAGE_CODES,
  },
  brian: {
    name: "Brian",
    elevenLabsId: "nPczCjzI2devNBz1zQrb",
    languages: LANGUAGE_CODES,
  },
  daniel: {
    name: "Daniel",
    elevenLabsId: "onwK4e9ZLuTAKqWW03F9",
    languages: LANGUAGE_CODES,
  },
  alice: {
    name: "Alice",
    elevenLabsId: "Xb7hH8MSUJpSbSDYk0k2",
    languages: LANGUAGE_CODES,
  },
  matilda: {
    name: "Matilda",
    elevenLabsId: "XrExE9yKIg1WjnnlVkGX",
    languages: LANGUAGE_CODES,
  },
  sarah: {
    name: "Sarah",
    elevenLabsId: "EXAVITQu4vr4xnSDxMaL",
    languages: LANGUAGE_CODES,
  },
}

export function voicesFor(language: Language): VoiceKey[] {
  return VOICE_KEYS.filter((key) =>
    STOCK_VOICES[key].languages.includes(language)
  )
}

export function defaultVoice(language: Language): VoiceKey {
  return voicesFor(language)[0] ?? VOICE_KEYS[0]
}
