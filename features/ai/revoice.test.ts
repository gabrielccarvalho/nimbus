import { describe, expect, it } from "vitest"

import { CLIP_PART_MIN_MS, partsDuration, type ClipPart } from "../clips/parts"
import type { ClipEdit } from "../clips/schema"
import { FILL_LAYOUT } from "../layout/schema"
import { narrationMusic } from "../music/narration"
import type { MusicClip } from "../music/schema"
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
const b = { startMs: 4_300, endMs: 9_000 }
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

describe("shiftClipEdit", () => {
  it("gives the part that ends the scene the difference", () => {
    const out = shiftClipEdit(edit(parts), b, 1_300, durationOf)!
    expect(out.parts).toEqual([
      parts[0],
      parts[1],
      part("s3", "c", 2_000, 4_700),
      parts[3],
    ])
    expect(out).toMatchObject({ startMs: 0, endMs: 13_300, version: 3 })
  })

  it("refits parts when a scene gets shorter than its shot's minimum", () => {
    const out = shiftClipEdit(edit(parts), b, -900, durationOf)!
    const next = out.parts!
    expect(next.map((p) => p.shotId)).toEqual(["s1", "s2", "s4"])
    expect(next.every((p) => p.endMs - p.startMs >= CLIP_PART_MIN_MS)).toBe(
      true
    )
    expect(partsDuration(next)).toBe(partsDuration(parts) - 900)
    expect(next[1]).toEqual(part("s2", "b", 1_000, 4_800))
  })

  it("takes a long cut from the parts before the one ending the scene", () => {
    const out = shiftClipEdit(edit(parts), b, -4_000, durationOf)!
    expect(partsDuration(out.parts!)).toBe(8_000)
    expect(out.parts!.map((p) => p.shotId)).toEqual(["s1", "s4"])
    expect(out.parts![0]).toEqual(part("s1", "a", 0, 5_000))
  })

  it("leaves the parts alone when the scene ends past the clip", () => {
    const out = shiftClipEdit(
      edit(parts),
      { startMs: 10_000, endMs: 14_000 },
      1_000,
      durationOf
    )!
    expect(out.parts).toEqual(parts)
  })

  it("refuses parts that can't be refit", () => {
    expect(shiftClipEdit(edit(parts), b, 1_300, () => 0)).toBeNull()
  })

  it("moves captions, text and effects with the scene and resets page edits", () => {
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
      }),
      { startMs: 4_000, endMs: 9_000 },
      1_000,
      durationOf
    )!
    expect(out.captionOverrides).toEqual({
      pages: [],
      added: [caption(1_000, 2_000), caption(8_800, 10_500)],
      lanes: [{ baseline: 0.5, captions: [caption(10_000, 10_800)] }],
    })
    expect(out.textOverlays).toEqual([
      overlay(500, 2_000),
      overlay(10_200, 12_900),
    ])
    expect(out.effects).toEqual({
      edited: true,
      events: [
        expect.objectContaining({
          kind: "zoom",
          startMs: 9_400,
          endMs: 10_500,
        }),
        expect.objectContaining({
          kind: "shake",
          startMs: 12_000,
          endMs: 12_500,
        }),
      ],
    })
  })

  it("keeps what sits inside a shorter scene inside it", () => {
    const out = shiftClipEdit(
      edit(parts, {
        captionOverrides: {
          pages: [],
          added: [caption(6_000, 8_000), caption(11_000, 12_000)],
          lanes: [],
        },
        textOverlays: [overlay(8_000, 9_500)],
      }),
      b,
      -2_350,
      durationOf
    )!
    expect(partsDuration(out.parts!)).toBe(9_650)
    expect(out.captionOverrides.added).toEqual([
      caption(5_150, 6_150),
      caption(8_650, 9_650),
    ])
    expect(out.textOverlays).toEqual([overlay(6_150, 7_150)])
  })
})

describe("shiftClipEdit's music", () => {
  const track = { id: "t1", durationMs: 30_000 }
  const trackMs = (id: string) => (id === "t1" ? 30_000 : undefined)
  const long = (id: string) => (id === "long" ? 60_000 : 0)
  // Scenes end at 20 000, 40 000 and 45 000.
  const three = [
    part("s1", "long", 0, 20_000),
    part("s2", "long", 20_000, 40_000),
    part("s3", "long", 40_000, 45_000),
  ]
  const middle = { startMs: 20_000, endMs: 40_000 }
  const mixOf = (music: MusicClip[]) => ({
    sourceDb: 0,
    sourceMuted: true,
    duck: true,
    music,
  })
  const shift = (
    music: MusicClip[],
    deltaMs: number,
    at = { parts: three, scene: middle }
  ) =>
    shiftClipEdit(
      edit(at.parts, { audioMix: mixOf(music) }),
      at.scene,
      deltaMs,
      long,
      trackMs
    )!.audioMix!.music

  it("lays compose's bed again for the new length", () => {
    const bed = narrationMusic(track, 45_000).music
    expect(bed).toHaveLength(2)
    expect(shift(bed, 5_000)).toEqual(narrationMusic(track, 50_000).music)
    expect(shift(bed, -5_000)).toEqual(narrationMusic(track, 40_000).music)
  })

  it("knows the bed whatever order its fields come back in", () => {
    const reordered = narrationMusic(track, 45_000).music.map(
      ({ db, inMs, lane, endMs, startMs, trackId, fadeInMs, fadeOutMs }) => ({
        db,
        inMs,
        lane,
        endMs,
        startMs,
        trackId,
        fadeInMs,
        fadeOutMs,
      })
    )
    expect(shift(reordered, -5_000)).toEqual(
      narrationMusic(track, 40_000).music
    )
  })

  it("adds no empty copies of a track with no length", () => {
    const [first] = narrationMusic(track, 45_000).music
    const out = shiftClipEdit(
      edit(three, { audioMix: mixOf([{ ...first!, db: -10 }]) }),
      middle,
      5_000,
      long,
      () => 0
    )!
    expect(out.audioMix!.music).toEqual([])
  })

  it("keeps edited copies back to back and within their track", () => {
    const [first, second] = narrationMusic(track, 45_000).music
    const edited = [{ ...first!, db: -10 }, second!]
    expect(shift(edited, 5_000)).toEqual([
      { ...first!, db: -10 },
      { ...second!, startMs: 30_000, endMs: 50_000 },
    ])
    expect(shift(edited, -5_000)).toEqual([
      { ...first!, db: -10, endMs: 27_500 },
      { ...second!, startMs: 27_500, endMs: 40_000 },
    ])
  })

  it("adds a copy when the music must reach a longer end", () => {
    const [only] = narrationMusic(track, 30_000).music
    const edited = { ...only!, db: -10 }
    expect(
      shift([edited], 10_000, {
        parts: [
          part("s1", "long", 0, 10_000),
          part("s2", "long", 10_000, 30_000),
        ],
        scene: { startMs: 10_000, endMs: 30_000 },
      })
    ).toEqual([
      { ...edited, fadeOutMs: 0 },
      {
        ...edited,
        startMs: 30_000,
        endMs: 40_000,
        fadeInMs: 0,
        fadeOutMs: only!.fadeOutMs,
      },
    ])
  })
})
