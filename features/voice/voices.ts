import { z } from "zod"

import { LANGUAGE_CODES } from "../projects/schema"

type Language = (typeof LANGUAGE_CODES)[number]

export const VOICE_KEYS = [
  "darian",
  "sawyer",
  "eldrin",
  "elara",
  "alicia",
  "elowen",
] as const

export const voiceKeySchema = z.enum(VOICE_KEYS)
export type VoiceKey = z.infer<typeof voiceKeySchema>

type StockVoice = {
  name: string
  elevenLabsId: string
  languages: readonly Language[]
}

export const STOCK_VOICES: Record<VoiceKey, StockVoice> = {
  darian: {
    name: "Darian",
    elevenLabsId: "gOupLcAkjEnguROwi4oS",
    languages: LANGUAGE_CODES,
  },
  sawyer: {
    name: "Sawyer",
    elevenLabsId: "8dEUmyPMdDdK91vboYih",
    languages: LANGUAGE_CODES,
  },
  eldrin: {
    name: "Eldrin",
    elevenLabsId: "6WwXjDDEMyNmFG95zycZ",
    languages: LANGUAGE_CODES,
  },
  elara: {
    name: "Elara",
    elevenLabsId: "WQP7cQUF5aAS6Axh5yaa",
    languages: LANGUAGE_CODES,
  },
  alicia: {
    name: "Alicia",
    elevenLabsId: "BFd5oBc2DDna33pSi4Gf",
    languages: LANGUAGE_CODES,
  },
  elowen: {
    name: "Elowen",
    elevenLabsId: "dvbL7qkNGZY1IqPGZAjM",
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
