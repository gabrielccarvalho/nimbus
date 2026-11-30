import { describe, expect, it } from "vitest"

import { FakeVoiceSynth } from "./fake"
import { pcmMs, usableAlignment } from "./timeline"

const words = (count: number) =>
  Array.from({ length: count }, (_, i) => `word${i}`).join(" ")

describe("FakeVoiceSynth", () => {
  it("makes audio as long as the estimate, with even timings", async () => {
    const clip = await new FakeVoiceSynth().synthesize({
      text: words(15),
      voiceId: "x",
      language: "en",
    })
    expect(pcmMs(clip.pcm.length)).toBe(6_000)
    expect(clip.alignment?.endsMs.at(-1)).toBe(6_000)
    expect(usableAlignment(clip.alignment, 6_000)).not.toBeNull()
  })

  it("lasts at least half a second and is audible", async () => {
    const clip = await new FakeVoiceSynth().synthesize({
      text: "Hi",
      voiceId: "x",
      language: "en",
    })
    expect(pcmMs(clip.pcm.length)).toBe(500)
    const samples = Array.from({ length: clip.pcm.length / 2 }, (_, i) =>
      clip.pcm.readInt16LE(i * 2)
    )
    expect(Math.max(...samples)).toBe(Math.round(32_767 * 0.05))
  })

  it("is deterministic", async () => {
    const make = () =>
      new FakeVoiceSynth().synthesize({
        text: words(4),
        voiceId: "x",
        language: "en",
      })
    expect((await make()).pcm.equals((await make()).pcm)).toBe(true)
  })
})
