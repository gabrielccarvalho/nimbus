import { describe, expect, it } from "vitest"

import { LANGUAGE_CODES } from "../projects/schema"
import {
  STOCK_VOICES,
  VOICE_KEYS,
  defaultVoice,
  voiceKeySchema,
  voicesFor,
} from "./voices"

describe("stock voices", () => {
  it("defaults every language to a voice it lists", () => {
    for (const language of LANGUAGE_CODES) {
      expect(voicesFor(language)).toContain(defaultVoice(language))
    }
    expect(defaultVoice("pt")).toBe("george")
  })

  it("lists voices in key order with distinct ElevenLabs ids", () => {
    expect(voicesFor("ja")).toEqual([...VOICE_KEYS])
    const ids = VOICE_KEYS.map((key) => STOCK_VOICES[key].elevenLabsId)
    expect(new Set(ids).size).toBe(VOICE_KEYS.length)
  })

  it("uses ElevenLabs' premade narrators", () => {
    expect(
      Object.fromEntries(
        VOICE_KEYS.map((key) => [key, STOCK_VOICES[key].elevenLabsId])
      )
    ).toEqual({
      george: "JBFqnCBsd6RMkjVDRZzb",
      brian: "nPczCjzI2devNBz1zQrb",
      daniel: "onwK4e9ZLuTAKqWW03F9",
      alice: "Xb7hH8MSUJpSbSDYk0k2",
      matilda: "XrExE9yKIg1WjnnlVkGX",
      sarah: "EXAVITQu4vr4xnSDxMaL",
    })
  })

  it("rejects an unknown voice key", () => {
    expect(voiceKeySchema.safeParse("roger").success).toBe(false)
    expect(voiceKeySchema.safeParse("sarah").success).toBe(true)
  })
})
