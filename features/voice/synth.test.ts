import { afterEach, describe, expect, it, vi } from "vitest"

import { resetEnvCache } from "@/lib/env"

import { ElevenLabsSynth } from "./elevenlabs"
import { FakeVoiceSynth } from "./fake"
import { getVoiceSynth, voiceSynthAvailable } from "./synth"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvCache()
})

function stub(synth: string, key: string) {
  vi.stubEnv("VOICE_SYNTH", synth)
  vi.stubEnv("ELEVENLABS_API_KEY", key)
  resetEnvCache()
}

describe("getVoiceSynth", () => {
  it("uses the fake when VOICE_SYNTH=fake", () => {
    stub("fake", "")
    expect(getVoiceSynth()).toBeInstanceOf(FakeVoiceSynth)
    expect(voiceSynthAvailable()).toBe(true)
  })

  it("needs a key for ElevenLabs", () => {
    stub("elevenlabs", "")
    expect(() => getVoiceSynth()).toThrow(
      expect.objectContaining({
        code: "DEPENDENCY_MISSING",
        message: "Voicing isn't available on this server yet",
      })
    )
    expect(voiceSynthAvailable()).toBe(false)
  })

  it("uses ElevenLabs when a key is set", () => {
    stub("elevenlabs", "xi-test")
    expect(getVoiceSynth()).toBeInstanceOf(ElevenLabsSynth)
    expect(voiceSynthAvailable()).toBe(true)
  })
})
