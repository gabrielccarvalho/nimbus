import { describe, expect, it } from "vitest"

import {
  aiBriefSchema,
  aiPageFor,
  briefLanguage,
  briefVoice,
  type AiBrief,
} from "./schema"

describe("aiPageFor", () => {
  it("opens the page a status belongs to", () => {
    expect(aiPageFor("researching", null)).toBe("research")
    expect(aiPageFor("awaiting_angle", null)).toBe("research")
    expect(aiPageFor("scripting", null)).toBe("script")
    expect(aiPageFor("awaiting_script", null)).toBe("script")
    expect(aiPageFor("voicing", null)).toBe("script")
    expect(aiPageFor("failed", "researching")).toBe("research")
    expect(aiPageFor("failed", "voicing")).toBe("script")
    expect(aiPageFor("sourcing", null)).toBe("script")
    expect(aiPageFor("failed", "sourcing")).toBe("script")
    expect(aiPageFor("composing", null)).toBe("script")
    expect(aiPageFor("failed", "composing")).toBe("script")
    expect(aiPageFor("cancelled", null)).toBe("research")
  })

  it("sends a composed AI video to its draft", () => {
    expect(aiPageFor("ready_for_review", null)).toBe("draft")
    expect(aiPageFor("rendering", null)).toBe("draft")
    expect(aiPageFor("done", null)).toBe("draft")
    expect(aiPageFor("failed", "composing")).toBe("script")
  })
})

describe("aiBriefSchema", () => {
  it("drops an empty angle and rejects a 20-minute length", () => {
    expect(
      aiBriefSchema.parse({
        topic: "GTA 6",
        angle: " ",
        lengthMinutes: 10,
        language: "pt",
      }).angle
    ).toBeUndefined()
    expect(
      aiBriefSchema.safeParse({
        topic: "GTA 6",
        lengthMinutes: 20,
        language: "en",
      }).success
    ).toBe(false)
  })

  it("keeps a trimmed angle and refuses an unknown language", () => {
    expect(
      aiBriefSchema.parse({
        topic: "GTA 6",
        angle: " the map ",
        lengthMinutes: 5,
        language: "en",
      }).angle
    ).toBe("the map")
    expect(
      aiBriefSchema.safeParse({
        topic: "GTA 6",
        lengthMinutes: 5,
        language: "auto",
      }).success
    ).toBe(false)
  })
})

describe("briefLanguage", () => {
  it("uses the workspace language, or the interface's when it's auto", () => {
    expect(briefLanguage("es", "pt-BR")).toBe("es")
    expect(briefLanguage("auto", "en-US")).toBe("en")
    expect(briefLanguage("auto", "pt-BR")).toBe("pt")
  })
})

describe("briefVoice", () => {
  const brief = { topic: "GTA 6", lengthMinutes: 5, language: "en" } as const

  it("falls back to the language's default for a brief saved without one", () => {
    expect(aiBriefSchema.parse(brief).voice).toBeUndefined()
    expect(briefVoice(brief)).toBe("george")
  })

  it("keeps the picked voice and refuses an unknown one", () => {
    expect(briefVoice({ ...brief, voice: "alice" })).toBe("alice")
    expect(aiBriefSchema.safeParse({ ...brief, voice: "rachel" }).success).toBe(
      false
    )
  })

  it("reads a voice retired from the set as the language's default", () => {
    const retired = { ...brief, voice: "elowen" }
    expect(aiBriefSchema.parse(retired).voice).toBeUndefined()
    expect(briefVoice(retired as unknown as AiBrief)).toBe("george")
  })
})
