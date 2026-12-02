import { describe, expect, it } from "vitest"

import { CLIP_PART_MIN_MS, partsDuration, type ClipPart } from "../clips/parts"
import type { ClipEdit } from "../clips/schema"
import { FILL_LAYOUT } from "../layout/schema"
import type { Word } from "../transcription/schema"
import { shiftClipEdit, shiftShots, spliceTimeline } from "./revoice"

const s = (sceneId: string, startMs: number, endMs: number) => ({
  sceneId,
  startMs,
  endMs,
})
const w = (text: string, startMs: number, endMs: number): Word => ({
  text,
  startMs,
  endMs,
  confidence: 1,
})
const words = [
  w("one", 100, 900),
  w("two", 4_400, 5_000),
  w("three", 8_000, 8_900),
  w("four", 9_400, 10_000),
]
const sceneWords = [w("new", 0, 2_000), w("words", 2_100, 5_900)]

describe("spliceTimeline", () => {
  it("shifts later scenes and words by the new scene's difference", () => {
    const out = spliceTimeline({
      scenes: [s("a", 0, 4_000), s("b", 4_300, 9_000), s("c", 9_300, 12_000)],
      words,
      sceneId: "b",
      sceneMs: 6_000,
      sceneWords,
    })
    expect(out).toMatchObject({
      atMs: 9_000,
      deltaMs: 1_300,
      durationMs: 13_300,
    })
    expect(out.scenes[1]).toEqual({
      sceneId: "b",
      startMs: 4_300,
      endMs: 10_300,
    })
    expect(out.scenes[2]).toEqual({
      sceneId: "c",
      startMs: 10_600,
      endMs: 13_300,
    })
    expect(out.words).toEqual([
      w("one", 100, 900),
      w("new", 4_300, 6_300),
      w("words", 6_400, 10_200),
      w("four", 10_700, 11_300),
    ])
  })

  it("shortens the last scene", () => {
    const out = spliceTimeline({
      scenes: [s("a", 0, 4_000), s("b", 4_300, 9_000)],
      words: words.slice(0, 3),
      sceneId: "b",
      sceneMs: 2_000,
      sceneWords: [w("short", 0, 1_900)],
    })
    expect(out).toMatchObject({
      atMs: 9_000,
      deltaMs: -2_700,
      durationMs: 6_300,
    })
    expect(out.words.at(-1)).toEqual(w("short", 4_300, 6_200))
  })
})

describe("shiftShots", () => {
  it("rescales the scene's shots and moves later ones", () => {
    const shots = [
      { id: "1", startMs: 0, endMs: 4_300 },
      { id: "2", startMs: 4_300, endMs: 6_650 },
      { id: "3", startMs: 6_650, endMs: 9_300 },
      { id: "4", startMs: 9_300, endMs: 12_000 },
    ]
    expect(shiftShots(shots, { startMs: 4_300, endMs: 9_000 }, -2_350)).toEqual(
      [
        { id: "1", startMs: 0, endMs: 4_300 },
        { id: "2", startMs: 4_300, endMs: 5_475 },
        { id: "3", startMs: 5_475, endMs: 6_950 },
        { id: "4", startMs: 6_950, endMs: 9_650 },
      ]
    )
  })
})

const files: Record<string, number> = { a: 10_000, b: 10_000, c: 10_000 }
const durationOf = (id: string) => files[id] ?? 0
const part = (
  shotId: string,
  assetId: string,
  startMs: number,
  endMs: number
): ClipPart => ({ shotId, assetId, startMs, endMs })

function edit(parts: ClipPart[], patch: Partial<ClipEdit> = {}): ClipEdit {
  return {
    title: "GTA 6",
    hook: "",
    startMs: 0,
    endMs: partsDuration(parts),
    parts,
    captionOverrides: { pages: [], added: [], lanes: [] },
    layout: FILL_LAYOUT,
    effects: null,
    audioMix: null,
    textOverlays: [],
    version: 3,
    ...patch,
  }
}

// Scenes end at 4 300, 9 000 and 12 000 on the clip's timeline.
const parts = [
  part("s1", "a", 0, 4_300),
  part("s2", "b", 1_000, 4_300),
  part("s3", "c", 2_000, 3_400),
  part("s4", "a", 5_000, 8_000),
]

describe("shiftClipEdit", () => {
  it("gives the part that ends the scene the difference", () => {
    const out = shiftClipEdit(edit(parts), 9_000, 1_300, durationOf)
    expect(out.parts).toEqual([
      parts[0],
      parts[1],
      part("s3", "c", 2_000, 4_700),
      parts[3],
    ])
    expect(out).toMatchObject({ startMs: 0, endMs: 13_300, version: 3 })
  })

  it("refits parts when a scene gets shorter than its shot's minimum", () => {
    const out = shiftClipEdit(edit(parts), 9_000, -900, durationOf)
    const next = out.parts!
    expect(next.map((p) => p.shotId)).toEqual(["s1", "s2", "s4"])
    expect(next.every((p) => p.endMs - p.startMs >= CLIP_PART_MIN_MS)).toBe(
      true
    )
    expect(partsDuration(next)).toBe(partsDuration(parts) - 900)
    expect(next[1]).toEqual(part("s2", "b", 1_000, 4_800))
  })

  it("takes a long cut from the parts before the one ending the scene", () => {
    const out = shiftClipEdit(edit(parts), 9_000, -4_000, durationOf)
    expect(partsDuration(out.parts!)).toBe(8_000)
    expect(out.parts!.map((p) => p.shotId)).toEqual(["s1", "s4"])
    expect(out.parts![0]).toEqual(part("s1", "a", 0, 5_000))
  })

  it("keeps the parts when they can't be refit", () => {
    const out = shiftClipEdit(edit(parts), 9_000, 1_300, () => 0)
    expect(out.parts).toEqual(parts)
  })

  it("moves captions, text, effects and music after the scene and resets page edits", () => {
    const caption = (startMs: number, endMs: number) => ({
      startMs,
      endMs,
      text: "Hi",
    })
    const overlay = (startMs: number, endMs: number) => ({
      text: "Look",
      position: "top" as const,
      startMs,
      endMs,
      lane: 0,
    })
    const music = (startMs: number, endMs: number) => ({
      trackId: "t1",
      startMs,
      endMs,
      inMs: 0,
      db: -20,
      fadeInMs: 0,
      fadeOutMs: 1_500,
      lane: 0,
    })
    const out = shiftClipEdit(
      edit(parts, {
        captionOverrides: {
          pages: [{ index: 2, text: "Edited" }],
          added: [caption(1_000, 2_000), caption(8_000, 9_500)],
          lanes: [{ baseline: 0.5, captions: [caption(9_000, 9_800)] }],
        },
        textOverlays: [overlay(500, 2_000), overlay(9_200, 11_900)],
        effects: {
          edited: true,
          events: [
            {
              kind: "zoom",
              startMs: 8_500,
              endMs: 9_500,
              scale: 1.2,
              focus: { x: 0.5, y: 0.5 },
            },
            {
              kind: "shake",
              startMs: 11_000,
              endMs: 11_500,
              intensity: "light",
            },
          ],
        },
        audioMix: {
          sourceDb: 0,
          sourceMuted: false,
          duck: true,
          music: [music(0, 12_000)],
        },
      }),
      9_000,
      1_300,
      durationOf
    )
    expect(out.captionOverrides).toEqual({
      pages: [],
      added: [caption(1_000, 2_000), caption(8_000, 10_800)],
      lanes: [{ baseline: 0.5, captions: [caption(10_300, 11_100)] }],
    })
    expect(out.textOverlays).toEqual([
      overlay(500, 2_000),
      overlay(10_500, 13_200),
    ])
    expect(out.effects).toEqual({
      edited: true,
      events: [
        expect.objectContaining({
          kind: "zoom",
          startMs: 8_500,
          endMs: 10_800,
        }),
        expect.objectContaining({
          kind: "shake",
          startMs: 12_300,
          endMs: 12_800,
        }),
      ],
    })
    expect(out.audioMix!.music).toEqual([music(0, 13_300)])
  })

  it("drops what a shorter scene leaves no room for", () => {
    const out = shiftClipEdit(
      edit(parts, {
        captionOverrides: {
          pages: [],
          added: [
            { startMs: 8_000, endMs: 9_200, text: "Gone" },
            { startMs: 11_000, endMs: 12_000, text: "Bye" },
          ],
          lanes: [],
        },
      }),
      9_000,
      -2_000,
      durationOf
    )
    expect(partsDuration(out.parts!)).toBe(10_000)
    expect(out.captionOverrides.added).toEqual([
      { startMs: 9_000, endMs: 10_000, text: "Bye" },
    ])
  })
})
