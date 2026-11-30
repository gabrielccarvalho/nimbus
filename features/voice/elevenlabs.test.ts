import { http, HttpResponse } from "msw"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import { type AppError, isRetryable } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import { ELEVENLABS_URL, ElevenLabsSynth } from "./elevenlabs"
import type { VoiceRequest } from "./synth"

const url = `${ELEVENLABS_URL}/v1/text-to-speech/voice-1/with-timestamps`
const request: VoiceRequest = { text: "Hi", voiceId: "voice-1", language: "en" }
const waits: number[] = []
const synth = () =>
  new ElevenLabsSynth("key", "eleven_multilingual_v2", ELEVENLABS_URL, (ms) => {
    waits.push(ms)
    return Promise.resolve()
  })
const voiced = () =>
  HttpResponse.json({ audio_base64: Buffer.alloc(4).toString("base64") })

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => {
  server.resetHandlers()
  waits.length = 0
})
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
    let calls = 0
    server.use(
      http.post(url, () => {
        calls += 1
        return HttpResponse.json(body, { status })
      })
    )
    const error = await synth()
      .synthesize(request)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code,
      details: { status, synth: "elevenlabs" },
    })
    expect(isRetryable(error as AppError)).toBe(retryable)
    expect(calls).toBe(status === 429 ? 4 : 1)
  })

  it("waits out a rate limit before giving up on the scene", async () => {
    let calls = 0
    server.use(
      http.post(url, () =>
        ++calls < 3 ? HttpResponse.json({}, { status: 429 }) : voiced()
      )
    )
    expect((await synth().synthesize(request)).pcm.length).toBe(4)
    expect(calls).toBe(3)
    expect(waits).toEqual([1_000, 2_000])
  })

  it("honours Retry-After", async () => {
    let calls = 0
    server.use(
      http.post(url, () =>
        ++calls < 2
          ? HttpResponse.json(
              {},
              { status: 429, headers: { "retry-after": "7" } }
            )
          : voiced()
      )
    )
    await synth().synthesize(request)
    expect(waits).toEqual([7_000])
  })

  it("stops waiting when the signal aborts", async () => {
    const controller = new AbortController()
    server.use(http.post(url, () => HttpResponse.json({}, { status: 429 })))
    const error = await new ElevenLabsSynth(
      "key",
      "eleven_multilingual_v2",
      ELEVENLABS_URL,
      () => {
        controller.abort()
        return Promise.reject(new Error("aborted"))
      }
    )
      .synthesize({ ...request, signal: controller.signal })
      .catch((e: unknown) => e)
    expect(error).toMatchObject({ code: "CANCELLED" })
  })

  it.each([
    [
      "a body that isn't JSON",
      () => new HttpResponse("<html>", { status: 200 }),
    ],
    ["no audio", () => HttpResponse.json({ alignment: null })],
    [
      "PCM of odd length",
      () =>
        HttpResponse.json({
          audio_base64: Buffer.alloc(3).toString("base64"),
        }),
    ],
  ])("retries %s", async (_, reply) => {
    server.use(http.post(url, reply))
    const error = await synth()
      .synthesize(request)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: "EXTERNAL",
      message: "ElevenLabs didn't answer. Retry in a few minutes.",
      details: { status: 200, synth: "elevenlabs" },
    })
    expect(isRetryable(error as AppError)).toBe(true)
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
