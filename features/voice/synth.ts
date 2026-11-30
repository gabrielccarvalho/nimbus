import "server-only"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

import type { LANGUAGE_CODES } from "../projects/schema"
import { ElevenLabsSynth } from "./elevenlabs"
import { FakeVoiceSynth } from "./fake"
import type { CharAlignment } from "./timeline"

type Language = (typeof LANGUAGE_CODES)[number]

export type VoiceRequest = {
  text: string
  voiceId: string
  language: Language
  previousText?: string
  nextText?: string
  signal?: AbortSignal
}

export type VoiceClip = { pcm: Buffer; alignment: CharAlignment | null }

export interface VoiceSynth {
  readonly id: "elevenlabs" | "fake"
  synthesize(request: VoiceRequest): Promise<VoiceClip>
}

export const VOICE_MISSING_MESSAGE =
  "Voicing isn't available on this server yet"

export function voiceSynthAvailable() {
  const env = getEnv()
  return env.VOICE_SYNTH === "fake" || Boolean(env.ELEVENLABS_API_KEY)
}

export function getVoiceSynth(): VoiceSynth {
  const env = getEnv()
  if (env.VOICE_SYNTH === "fake") return new FakeVoiceSynth()
  if (!env.ELEVENLABS_API_KEY) {
    throw new AppError("DEPENDENCY_MISSING", VOICE_MISSING_MESSAGE)
  }
  return new ElevenLabsSynth(env.ELEVENLABS_API_KEY, env.ELEVENLABS_MODEL)
}
