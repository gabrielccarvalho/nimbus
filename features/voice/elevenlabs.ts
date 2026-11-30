import "server-only"

import { AppError } from "@/lib/errors"

import type { VoiceRequest, VoiceSynth } from "./synth"
import { type CharAlignment, VOICE_SAMPLE_RATE } from "./timeline"

export const ELEVENLABS_URL = "https://api.elevenlabs.io"

type Alignment = {
  characters: string[]
  character_start_times_seconds: number[]
  character_end_times_seconds: number[]
}

type WithTimestamps = {
  audio_base64: string
  alignment?: Alignment | null
  normalized_alignment?: Alignment | null
}

const UNAVAILABLE_MESSAGE = "ElevenLabs didn't answer. Retry in a few minutes."

async function failure(response: Response) {
  const body = (await response.json().catch(() => ({}))) as {
    detail?: { status?: string }
  }
  const details = { status: response.status, synth: "elevenlabs" }
  if (response.status === 401 && body.detail?.status === "quota_exceeded") {
    return new AppError(
      "EXTERNAL",
      "Nimbus is out of voice credits for now. Your script is saved and this AI video wasn't counted.",
      { details, retryable: false }
    )
  }
  if (response.status === 401 || response.status === 403) {
    return new AppError(
      "UNAUTHORIZED",
      "ElevenLabs refused the server's key. Your script is saved and this AI video wasn't counted.",
      { details }
    )
  }
  if (response.status === 404) {
    return new AppError(
      "DEPENDENCY_MISSING",
      "This voice isn't available anymore. Pick another one and retry.",
      { details }
    )
  }
  if (response.status === 429 || response.status >= 500) {
    return new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, { details })
  }
  return new AppError("VALIDATION", "ElevenLabs couldn't voice this text", {
    details,
  })
}

function toMs(alignment: Alignment): CharAlignment {
  const ms = (seconds: number) => Math.round(seconds * 1000)
  return {
    characters: alignment.characters,
    startsMs: alignment.character_start_times_seconds.map(ms),
    endsMs: alignment.character_end_times_seconds.map(ms),
  }
}

export class ElevenLabsSynth implements VoiceSynth {
  readonly id = "elevenlabs"

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly url = ELEVENLABS_URL
  ) {}

  async synthesize({
    text,
    voiceId,
    previousText,
    nextText,
    signal,
  }: VoiceRequest) {
    const endpoint = new URL(
      `/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
      this.url
    )
    endpoint.searchParams.set("output_format", `pcm_${VOICE_SAMPLE_RATE}`)
    let response: Response
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          text,
          model_id: this.model,
          previous_text: previousText,
          next_text: nextText,
        }),
        signal,
      })
    } catch (cause) {
      if (signal?.aborted) {
        throw new AppError("CANCELLED", "Voicing was cancelled")
      }
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        cause,
        details: { synth: "elevenlabs" },
      })
    }
    if (!response.ok) throw await failure(response)
    const result = (await response.json()) as WithTimestamps
    const alignment = result.alignment ?? result.normalized_alignment
    return {
      pcm: Buffer.from(result.audio_base64, "base64"),
      alignment: alignment ? toMs(alignment) : null,
    }
  }
}
