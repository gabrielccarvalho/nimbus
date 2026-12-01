import os from "node:os"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { AppError } from "@/lib/errors"

import type { Scene } from "../ai/schema"
import type { AiProject } from "../ai/service"
import { createBudget } from "./budget"
import { FOOTAGE } from "./config"
import type { ImageGenerator } from "./images"
import { imagesSource } from "./images-source"
import type { StagedAsset } from "./media"
import type { MatchInput } from "./sources"

const staged = vi.hoisted(() => ({ still: vi.fn() }))
vi.mock("./media", () => ({ stageStill: staged.still }))

const signal = new AbortController().signal
const scene = (id: string): Scene => ({
  id,
  narration: "n",
  visual: `visual ${id}`,
  searchTerms: [],
})
const input = (scenes: Scene[]): MatchInput => ({
  project: { id: "p1", brief: { topic: "GTA 6" } } as AiProject,
  scenes,
  scratch: os.tmpdir(),
  signal,
  judge: null,
  vision: createBudget(0),
  onProgress: vi.fn(),
})
const generator = (
  generate: ImageGenerator["generate"] = async () => Buffer.from("jpg")
): ImageGenerator => ({ id: "fake", generate: vi.fn(generate) })

async function fetchFor(
  source: ReturnType<typeof imagesSource>,
  matches: Awaited<ReturnType<typeof source.matches>>["matches"],
  index = 0
) {
  return source.fetch({
    match: matches[index]!,
    windows: [{ startMs: 0, endMs: 3000 }],
    projectId: "p1",
    scratch: os.tmpdir(),
    signal,
  })
}

beforeEach(() => {
  staged.still.mockReset()
  staged.still.mockResolvedValue({ id: "a1" } as StagedAsset)
})

describe("imagesSource", () => {
  it("offers one generated still per scene at the match threshold", async () => {
    const { matches } = await imagesSource(generator()).matches(
      input([scene("s1"), scene("s2")])
    )
    expect(matches.map((m) => [m.sceneId, m.tier, m.kind, m.score])).toEqual([
      ["s1", 5, "still", FOOTAGE.matchThreshold],
      ["s2", 5, "still", FOOTAGE.matchThreshold],
    ])
  })

  it("generates from the stored prompt and keeps it in the origin", async () => {
    const gen = generator()
    const source = imagesSource(gen)
    const { matches } = await source.matches(input([scene("s1")]))
    const windows = await fetchFor(source, matches)
    expect(windows).toEqual([{ asset: { id: "a1" }, offsetMs: 0 }])
    const prompt = vi.mocked(gen.generate).mock.calls[0]![0]
    expect(prompt).toContain("visual s1")
    expect(staged.still.mock.calls[0]![0].origin).toMatchObject({
      tier: 5,
      licence: "generated",
      prompt,
    })
  })

  it("falls through on a refusal and keeps generating", async () => {
    const source = imagesSource(
      generator(async (prompt) => {
        if (prompt.includes("s1"))
          throw new AppError("VALIDATION", "The image was refused")
        return Buffer.from("jpg")
      })
    )
    const { matches } = await source.matches(input([scene("s1"), scene("s2")]))
    expect(await fetchFor(source, matches, 0)).toBeNull()
    expect(await fetchFor(source, matches, 1)).not.toBeNull()
  })

  it("stops the tier after an EXTERNAL failure", async () => {
    const gen = generator(async () => {
      throw new AppError("EXTERNAL", "down")
    })
    const source = imagesSource(gen)
    const { matches } = await source.matches(input([scene("s1"), scene("s2")]))
    expect(await fetchFor(source, matches, 0)).toBeNull()
    expect(await fetchFor(source, matches, 1)).toBeNull()
    expect(gen.generate).toHaveBeenCalledTimes(1)
  })

  it("stops generating once the per-video budget is spent, counting only successes", async () => {
    let first = true
    const gen = generator(async () => {
      if (first) {
        first = false
        throw new AppError("VALIDATION", "refused")
      }
      return Buffer.from("jpg")
    })
    const source = imagesSource(gen)
    const scenes = Array.from({ length: FOOTAGE.stills + 2 }, (_, i) =>
      scene(`s${i}`)
    )
    const { matches } = await source.matches(input(scenes))
    const results = []
    for (let i = 0; i < matches.length; i++) {
      results.push(await fetchFor(source, matches, i))
    }
    expect(results.filter(Boolean)).toHaveLength(FOOTAGE.stills)
    expect(results[0]).toBeNull()
    expect(gen.generate).toHaveBeenCalledTimes(FOOTAGE.stills + 1)
  })

  it("lets a cancel and unexpected errors through", async () => {
    const source = imagesSource(
      generator(async () => {
        throw new AppError("CANCELLED", "cancelled")
      })
    )
    const { matches } = await source.matches(input([scene("s1")]))
    await expect(fetchFor(source, matches)).rejects.toMatchObject({
      code: "CANCELLED",
    })
  })
})
