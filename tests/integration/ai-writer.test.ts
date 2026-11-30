import Anthropic from "@anthropic-ai/sdk"
import { http, HttpResponse } from "msw"
import { describe, expect, it } from "vitest"

import { AnthropicWriter } from "@/features/ai/anthropic"
import { FakeWriter } from "@/features/ai/fake-writer"
import type { AiBrief, Angle, Outlier } from "@/features/ai/schema"
import { scriptMs } from "@/features/ai/script"

import { server } from "../utils/msw"

const BASE = "http://anthropic.test"
const writer = () =>
  new AnthropicWriter(
    new Anthropic({ apiKey: "test-key", baseURL: BASE, maxRetries: 0 }),
    "claude-opus-5-5"
  )

const message = (text: string) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  stop_details: null,
  usage: { input_tokens: 10, output_tokens: 10 },
})

const streamed = (text: string) => {
  const { content, stop_reason, ...start } = message(text)
  const events = [
    {
      type: "message_start",
      message: { ...start, content: [], stop_reason: null },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: content[0]!.text },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason, stop_sequence: null },
      usage: { output_tokens: 10 },
    },
    { type: "message_stop" },
  ]
  return new HttpResponse(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } }
  )
}

const brief: AiBrief = { topic: "GTA 6", lengthMinutes: 10, language: "en" }
const outlier: Outlier = {
  videoId: "abc123DEF45",
  title: "GTA 6 ending, explained",
  description: "",
  channelId: "UC1",
  channelTitle: "Lore Channel",
  views: 500_000,
  publishedAt: "2026-10-01T00:00:00.000Z",
  durationMs: 720_000,
  channelMedian: 100_000,
  score: 5,
  outlier: true,
  opening: null,
}
const angle: Angle = {
  title: "The ending nobody saw coming",
  hook: "Open on the final shot",
  structure: ["The twist", "The clues", "What it means"],
  why: "Outliers explain endings",
  evidence: ["abc123DEF45"],
}
const scene = (words: number) => ({
  narration: Array.from({ length: words }, () => "word").join(" "),
  visual: "Gameplay of GTA 6",
  searchTerms: ["GTA 6"],
})
const angleJson = (evidence: string[]) =>
  JSON.stringify({
    angles: [1, 2, 3].map((n) => ({ ...angle, title: `Angle ${n}`, evidence })),
  })

describe("AnthropicWriter", () => {
  it("asks for search phrases at medium effort", async () => {
    const bodies: Record<string, unknown>[] = []
    server.use(
      http.post(`${BASE}/v1/messages`, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          message(
            JSON.stringify({ queries: ["gta 6 explained", "gta 6 ending"] })
          )
        )
      })
    )
    await expect(writer().queries(brief)).resolves.toEqual([
      "gta 6 explained",
      "gta 6 ending",
    ])
    expect(bodies[0]).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "medium", format: { type: "json_schema" } },
    })
    expect(bodies[0]).not.toHaveProperty("stream")
  })

  it("says what Claude declined to do", async () => {
    server.use(
      http.post(`${BASE}/v1/messages`, () =>
        HttpResponse.json({ ...message(""), stop_reason: "refusal" })
      )
    )
    await expect(writer().queries(brief)).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "Claude declined to pick search queries",
    })
    await expect(
      writer().angles({ brief, outliers: [outlier] })
    ).rejects.toMatchObject({ message: "Claude declined to suggest angles" })
  })

  it("returns three angles at high effort", async () => {
    const bodies: Record<string, unknown>[] = []
    server.use(
      http.post(`${BASE}/v1/messages`, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(message(angleJson(["abc123DEF45"])))
      })
    )
    const angles = await writer().angles({ brief, outliers: [outlier] })
    expect(angles.map((a) => a.title)).toEqual([
      "Angle 1",
      "Angle 2",
      "Angle 3",
    ])
    expect(bodies[0]).toMatchObject({ output_config: { effort: "high" } })
    expect(JSON.stringify(bodies[0]!.messages)).toContain("abc123DEF45")
  })

  it("leaves a video that wasn't in the list for research to drop, without asking again", async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/v1/messages`, () => {
        calls++
        return HttpResponse.json(
          message(angleJson(["made-up-id", "abc123DEF45"]))
        )
      })
    )
    const angles = await writer().angles({ brief, outliers: [outlier] })
    expect(calls).toBe(1)
    expect(angles[0]!.evidence).toEqual(["made-up-id", "abc123DEF45"])
  })

  it("throws EXTERNAL after two unparseable angle replies", async () => {
    server.use(
      http.post(`${BASE}/v1/messages`, () =>
        HttpResponse.json(message("not json"))
      )
    )
    await expect(
      writer().angles({ brief, outliers: [outlier] })
    ).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "Claude returned invalid angle JSON twice",
    })
  })

  it("asks once more when the script misses the length by more than 25%", async () => {
    const texts: string[] = []
    const onTarget = Array.from({ length: 125 }, () => scene(12))
    server.use(
      http.post(`${BASE}/v1/messages`, async ({ request }) => {
        texts.push(JSON.stringify(await request.json()))
        return streamed(
          JSON.stringify({
            scenes: texts.length === 1 ? [scene(12), scene(12)] : onTarget,
          })
        )
      })
    )
    let responses = 0
    const scenes = await writer().script({
      brief,
      angle,
      outliers: [outlier],
      onResponse: () => responses++,
    })
    expect(texts).toHaveLength(2)
    expect(responses).toBe(2)
    expect(scenes).toHaveLength(125)
    expect(JSON.parse(texts[0]!)).toMatchObject({
      stream: true,
      max_tokens: 64_000,
      output_config: { effort: "high" },
    })
    expect(texts[0]).not.toContain("Rewrite it to the target length")
    expect(texts[1]).toContain(
      "That script runs about 0.2 min; the target is 10 min. Rewrite it to the target length."
    )
  })

  it("keeps a script within 25% of the target", async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/v1/messages`, () => {
        calls++
        return streamed(
          JSON.stringify({
            scenes: Array.from({ length: 100 }, () => scene(12)),
          })
        )
      })
    )
    await writer().script({ brief, angle, outliers: [outlier] })
    expect(calls).toBe(1)
  })
})

describe("FakeWriter", () => {
  const fake = new FakeWriter()

  it("searches for the topic", async () => {
    await expect(fake.queries(brief)).resolves.toEqual([
      "GTA 6 explained",
      "GTA 6 theory",
    ])
  })

  it("draws three angles from the outliers", async () => {
    const angles = await fake.angles({ brief, outliers: [outlier] })
    expect(angles).toHaveLength(3)
    expect(angles.every((a) => a.evidence[0] === "abc123DEF45")).toBe(true)
  })

  it("writes a script of the target length", async () => {
    const scenes = await fake.script({ brief, angle, outliers: [outlier] })
    expect(scenes).toHaveLength(125)
    expect(scenes[0]).toEqual({
      narration: expect.stringMatching(/^Scene 1 narration/),
      visual: "Gameplay of GTA 6",
      searchTerms: ["GTA 6"],
    })
    expect(scenes[0]!.narration.split(" ")).toHaveLength(12)
    expect(
      scriptMs(
        scenes.map((s, i) => ({ ...s, id: String(i) })),
        "en"
      )
    ).toBe(600_000)
  })
})
