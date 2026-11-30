import { http, HttpResponse } from "msw"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import { type AppError, isRetryable } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import { ELEVENLABS_URL, ElevenLabsSynth } from "./elevenlabs"
import type { VoiceRequest } from "./synth"

const url = `${ELEVENLABS_URL}/v1/text-to-speech/voice-1/with-timestamps`
const request: VoiceRequest = { text: "Hi", voiceId: "voice-1", language: "en" }
const synth = () => new ElevenLabsSynth("key", "eleven_multilingual_v2")

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe("ElevenLabsSynth", () => {
  it("sends one scene with its neighbours and reads the PCM and alignment", async () => {
    let seen:
      { query: string | null; key: string | null; body: unknown } | undefined
    server.use(
      http.post(url, async ({ request }) => {
        seen = {
          query: new URL(request.url).searchParams.get("output_format"),
          key: request.headers.get("xi-api-key"),
          body: await request.json(),
        }
        return HttpResponse.json({
          audio_base64: Buffer.alloc(4_800).toString("base64"),
          alignment: {
            characters: ["H", "i"],
            character_start_times_seconds: [0, 0.05],
            character_end_times_seconds: [0.05, 0.1],
          },
        })
      })
    )
    const clip = await synth().synthesize({
      ...request,
      previousText: "Before.",
      nextText: "After.",
    })
    expect(seen).toEqual({
      query: "pcm_24000",
      key: "key",
      body: {
        text: "Hi",
        model_id: "eleven_multilingual_v2",
        previous_text: "Before.",
        next_text: "After.",
      },
    })
    expect(clip.pcm.length).toBe(4_800)
    expect(clip.alignment).toEqual({
      characters: ["H", "i"],
      startsMs: [0, 50],
      endsMs: [50, 100],
    })
  })

  it("falls back to the normalized alignment, then to none", async () => {
    server.use(
      http.post(url, () =>
        HttpResponse.json({
          audio_base64: "",
          alignment: null,
          normalized_alignment: {
            characters: ["H"],
            character_start_times_seconds: [0.0004],
            character_end_times_seconds: [0.0126],
          },
        })
      )
    )
    expect((await synth().synthesize(request)).alignment).toEqual({
      characters: ["H"],
      startsMs: [0],
      endsMs: [13],
    })

    server.use(http.post(url, () => HttpResponse.json({ audio_base64: "" })))
    expect((await synth().synthesize(request)).alignment).toBeNull()
  })

  it.each([
    [429, {}, "EXTERNAL", true],
    [503, {}, "EXTERNAL", true],
    [401, { detail: { status: "quota_exceeded" } }, "EXTERNAL", false],
    [401, { detail: { status: "invalid_api_key" } }, "UNAUTHORIZED", false],
    [403, {}, "UNAUTHORIZED", false],
    [404, {}, "DEPENDENCY_MISSING", false],
    [422, { detail: [] }, "VALIDATION", false],
  ])("maps %i to %s", async (status, body, code, retryable) => {
    server.use(http.post(url, () => HttpResponse.json(body, { status })))
    const error = await synth()
      .synthesize(request)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code,
      details: { status, synth: "elevenlabs" },
    })
    expect(isRetryable(error as AppError)).toBe(retryable)
  })

  it("retries when ElevenLabs can't be reached", async () => {
    server.use(http.post(url, () => HttpResponse.error()))
    const error = await synth()
      .synthesize(request)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: "EXTERNAL",
      message: "ElevenLabs didn't answer. Retry in a few minutes.",
    })
    expect(isRetryable(error as AppError)).toBe(true)
  })

  it("answers CANCELLED when the signal aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    const error = await synth()
      .synthesize({ ...request, signal: controller.signal })
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: "CANCELLED",
      message: "Voicing was cancelled",
    })
  })
})
