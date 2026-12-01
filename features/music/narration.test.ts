import { describe, expect, it } from "vitest"

import { narrationMusic } from "./narration"
import { audioMixSchema } from "./schema"

describe("narrationMusic", () => {
  it("loops the track under the whole video with fades at the ends", () => {
    const mix = narrationMusic({ id: "t", durationMs: 120_000 }, 300_000)
    expect(mix).toMatchObject({ sourceDb: 0, sourceMuted: true, duck: true })
    expect(mix.music).toEqual([
      {
        trackId: "t",
        startMs: 0,
        endMs: 120_000,
        inMs: 0,
        db: -20,
        fadeInMs: 1_000,
        fadeOutMs: 0,
        lane: 0,
      },
      {
        trackId: "t",
        startMs: 120_000,
        endMs: 240_000,
        inMs: 0,
        db: -20,
        fadeInMs: 0,
        fadeOutMs: 0,
        lane: 0,
      },
      {
        trackId: "t",
        startMs: 240_000,
        endMs: 300_000,
        inMs: 0,
        db: -20,
        fadeInMs: 0,
        fadeOutMs: 3_000,
        lane: 0,
      },
    ])
    expect(audioMixSchema.safeParse(mix).success).toBe(true)
  })

  it("fades one copy in and out when the video is shorter than the track", () => {
    expect(
      narrationMusic({ id: "t", durationMs: 120_000 }, 90_000).music
    ).toEqual([
      {
        trackId: "t",
        startMs: 0,
        endMs: 90_000,
        inMs: 0,
        db: -20,
        fadeInMs: 1_000,
        fadeOutMs: 3_000,
        lane: 0,
      },
    ])
  })

  it("plays no music without a track or with one under 30 s", () => {
    expect(narrationMusic(null, 300_000)).toEqual({
      sourceDb: 0,
      sourceMuted: true,
      duck: true,
      music: [],
    })
    expect(
      narrationMusic({ id: "t", durationMs: 29_999 }, 300_000).music
    ).toEqual([])
  })

  it("stops at 8 copies", () => {
    const { music } = narrationMusic({ id: "t", durationMs: 30_000 }, 600_000)
    expect(music).toHaveLength(8)
    expect(music.at(-1)).toMatchObject({
      startMs: 210_000,
      endMs: 240_000,
      fadeOutMs: 3_000,
    })
  })

  it("ends on the last copy that is long enough to play", () => {
    const { music } = narrationMusic({ id: "t", durationMs: 60_000 }, 120_200)
    expect(music.map((clip) => [clip.endMs, clip.fadeOutMs])).toEqual([
      [60_000, 0],
      [120_000, 3_000],
    ])
  })
})
