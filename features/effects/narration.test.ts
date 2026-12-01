import { describe, expect, it } from "vitest"

import type { VoicedScene } from "../ai/schema"
import type { ClipPart } from "../clips/parts"
import type { Word } from "../transcription/schema"
import { narrationBeats, narrationEffects } from "./narration"
import type { Beat } from "./schema"

const starts = [0, 4_000, 9_000, 16_000, 31_000]
const scenes: VoicedScene[] = starts.map((startMs, i) => ({
  sceneId: `s${i + 1}`,
  startMs,
  endMs: starts[i + 1] ?? 40_000,
}))
const words: Word[] = starts.map((startMs) => ({
  text: "word",
  startMs: startMs + 200,
  endMs: startMs + 600,
  confidence: 1,
}))
const parts: ClipPart[] = [
  { startMs: 0, endMs: 16_000, assetId: "a", shotId: "x" },
  { startMs: 0, endMs: 5_000, assetId: "photo", shotId: "y" },
  { startMs: 0, endMs: 19_000, assetId: "b", shotId: "z" },
]

function beats(overrides: Partial<Parameters<typeof narrationBeats>[0]> = {}) {
  return narrationBeats({
    scenes,
    onScreen: new Set(),
    words,
    parts,
    still: () => false,
    ...overrides,
  }).map((beat) => beat.ms)
}

const beatsEvery = (stepMs: number, count: number): Beat[] =>
  Array.from({ length: count }, (_, i) => ({ ms: i * stepMs, kind: "weird" }))

describe("narrationBeats", () => {
  it("puts a zoom at a scene's first word at most every 15 s", () => {
    expect(beats()).toEqual([200, 16_200, 31_200])
  })

  it("adds scenes with on-screen text between them, 3 s apart", () => {
    expect(beats({ onScreen: new Set(["s2"]) })).toEqual([
      200, 4_200, 16_200, 31_200,
    ])
  })

  it("never zooms on a photo or a card", () => {
    expect(beats({ still: (assetId) => assetId === "photo" })).toEqual([
      200, 31_200,
    ])
  })

  it("anchors on the scene's start when no word starts inside it", () => {
    expect(beats({ words: [] })).toEqual([0, 16_000, 31_000])
  })

  it("plans weird beats without a focus point", () => {
    const [beat] = narrationBeats({
      scenes,
      onScreen: new Set(),
      words,
      parts,
      still: () => false,
    })
    expect(beat).toEqual({ ms: 200, kind: "weird" })
  })
})

describe("narrationEffects", () => {
  it("plans 1.15 zooms and at most 60 events", () => {
    const effects = narrationEffects(beatsEvery(5_000, 400), 2_000_000)
    expect(effects.edited).toBe(false)
    expect(effects.events).toHaveLength(60)
    expect(
      effects.events.every((e) => e.kind === "zoom" && e.scale === 1.15)
    ).toBe(true)
  })

  it("centres the zoom on the beat", () => {
    expect(
      narrationEffects([{ ms: 16_200, kind: "weird" }], 40_000).events
    ).toEqual([
      {
        kind: "zoom",
        startMs: 15_450,
        endMs: 16_950,
        scale: 1.15,
        focus: { x: 0.5, y: 0.5 },
        lane: 0,
      },
    ])
  })
})
