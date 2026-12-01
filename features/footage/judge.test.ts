import { afterEach, describe, expect, it, vi } from "vitest"

import { resetEnvCache } from "@/lib/env"

import { AnthropicShotJudge } from "./anthropic-judge"
import { FakeShotJudge } from "./fake-judge"
import { getShotJudge } from "./judge"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvCache()
})

function stub(judge: string, key: string) {
  vi.stubEnv("SHOT_JUDGE", judge)
  vi.stubEnv("ANTHROPIC_API_KEY", key)
  resetEnvCache()
}

describe("getShotJudge", () => {
  it("uses the fake when SHOT_JUDGE=fake", () => {
    stub("fake", "")
    expect(getShotJudge()).toBeInstanceOf(FakeShotJudge)
  })

  it("has no judge without a Claude key", () => {
    stub("anthropic", "")
    expect(getShotJudge()).toBeNull()
  })

  it("uses Claude when a key is set", () => {
    stub("anthropic", "sk-test")
    expect(getShotJudge()).toBeInstanceOf(AnthropicShotJudge)
  })
})

describe("FakeShotJudge", () => {
  const sheet = {
    image: Buffer.from("jpg"),
    frames: Array.from({ length: 12 }, (_, i) => i * 1_000),
    startMs: 0,
    endMs: 12_000,
  }
  const scenes = [
    { sceneId: "a", visual: "v", narration: "n" },
    { sceneId: "b", visual: "v", narration: "n" },
  ]

  it("matches the first six frames to every scene", async () => {
    expect(
      await new FakeShotJudge().judge({ title: "t", sheet, scenes })
    ).toEqual([
      { sceneId: "a", startMs: 0, endMs: 6_000, score: 0.7 },
      { sceneId: "b", startMs: 0, endMs: 6_000, score: 0.7 },
    ])
  })

  it("matches nothing for a nomatch title", async () => {
    expect(
      await new FakeShotJudge().judge({
        title: "a nomatch video",
        sheet,
        scenes,
      })
    ).toEqual([])
  })
})

describe("FakeShotJudge.choosePhotos", () => {
  it("picks each scene's first two tiles unless its visual says noimage", async () => {
    expect(
      await new FakeShotJudge().choosePhotos({
        sheet: Buffer.from("jpg"),
        scenes: [
          { sceneId: "a", visual: "v", narration: "n", tiles: [3, 4] },
          {
            sceneId: "b",
            visual: "a noimage topic",
            narration: "n",
            tiles: [6],
          },
          { sceneId: "c", visual: "v", narration: "n", tiles: [] },
        ],
      })
    ).toEqual([
      { sceneId: "a", tile: 3, score: 0.7 },
      { sceneId: "a", tile: 4, score: 0.65 },
    ])
  })
})
