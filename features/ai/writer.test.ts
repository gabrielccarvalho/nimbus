import { afterEach, describe, expect, it, vi } from "vitest"

import { resetEnvCache } from "@/lib/env"

import { AnthropicWriter } from "./anthropic"
import { FakeWriter } from "./fake-writer"
import { aiWriterAvailable, getAiWriter } from "./writer"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvCache()
})

function stub(writer: string, key: string) {
  vi.stubEnv("AI_WRITER", writer)
  vi.stubEnv("ANTHROPIC_API_KEY", key)
  resetEnvCache()
}

describe("getAiWriter", () => {
  it("uses the fake when AI_WRITER=fake", () => {
    stub("fake", "")
    expect(getAiWriter()).toBeInstanceOf(FakeWriter)
    expect(aiWriterAvailable()).toBe(true)
  })

  it("needs a key for Claude", () => {
    stub("anthropic", "")
    expect(() => getAiWriter()).toThrow(
      expect.objectContaining({
        code: "DEPENDENCY_MISSING",
        message: "Claude isn't set up on this server.",
      })
    )
    expect(aiWriterAvailable()).toBe(false)
  })

  it("uses Claude when a key is set", () => {
    stub("anthropic", "sk-test")
    expect(getAiWriter()).toBeInstanceOf(AnthropicWriter)
    expect(aiWriterAvailable()).toBe(true)
  })
})
