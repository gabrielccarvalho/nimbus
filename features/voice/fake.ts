import { narrationMs } from "../ai/script"
import type { VoiceClip, VoiceRequest, VoiceSynth } from "./synth"
import { evenAlignment, VOICE_SAMPLE_RATE } from "./timeline"

const MIN_MS = 500
const TONE_HZ = 220
const AMPLITUDE = Math.round(32_767 * 0.05)

export class FakeVoiceSynth implements VoiceSynth {
  readonly id = "fake"

  async synthesize({ text, language }: VoiceRequest): Promise<VoiceClip> {
    const durationMs = Math.max(MIN_MS, narrationMs(text, language))
    const samples = Math.round((durationMs * VOICE_SAMPLE_RATE) / 1000)
    const pcm = Buffer.alloc(samples * 2)
    for (let i = 0; i < samples; i++) {
      pcm.writeInt16LE(
        Math.round(
          AMPLITUDE * Math.sin((2 * Math.PI * TONE_HZ * i) / VOICE_SAMPLE_RATE)
        ),
        i * 2
      )
    }
    return { pcm, alignment: evenAlignment(text, durationMs) }
  }
}
