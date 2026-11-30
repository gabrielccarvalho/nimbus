import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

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

const RATE_LIMIT_WAITS_MS = [1_000, 2_000, 4_000]
const MAX_RETRY_AFTER_MS = 30_000

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>

const defaultWait: Wait = (ms, signal) => sleep(ms, undefined, { signal })

function retryAfterMs(response: Response, fallback: number) {
  const header = response.headers.get("retry-after")
  if (!header) return fallback
  const seconds = Number(header)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(header) - Date.now()
  return Number.isNaN(ms)
    ? fallback
    : Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS)
}

async function read(response: Response) {
  const result = (await response
    .json()
    .catch(() => null)) as WithTimestamps | null
  const pcm =
    typeof result?.audio_base64 === "string"
      ? Buffer.from(result.audio_base64, "base64")
      : null
  if (!result || !pcm || pcm.length % 2 !== 0) {
    throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
      details: { status: response.status, synth: "elevenlabs" },
    })
  }
  return { result, pcm }
}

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
    private readonly url = ELEVENLABS_URL,
    private readonly wait: Wait = defaultWait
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
    const body = JSON.stringify({
      text,
      model_id: this.model,
      previous_text: previousText,
      next_text: nextText,
    })
    let response = await this.send(endpoint, body, signal)
    for (const fallback of RATE_LIMIT_WAITS_MS) {
      if (response.status !== 429) break
      await response.body?.cancel()
      try {
        await this.wait(retryAfterMs(response, fallback), signal)
      } catch (cause) {
        if (signal?.aborted) {
          throw new AppError("CANCELLED", "Voicing was cancelled")
        }
        throw cause
      }
      response = await this.send(endpoint, body, signal)
    }
    if (!response.ok) throw await failure(response)
    const { result, pcm } = await read(response)
    const alignment = result.alignment ?? result.normalized_alignment
    return {
      pcm,
      alignment: alignment ? toMs(alignment) : null,
    }
  }

  private async send(endpoint: URL, body: string, signal?: AbortSignal) {
    try {
      return await fetch(endpoint, {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey,
          "content-type": "application/json",
        },
        body,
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
  }
}
