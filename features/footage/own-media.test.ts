import { describe, expect, it } from "vitest"

import type { Scene } from "../ai/schema"
import type { Segment } from "../transcription/schema"
import { findOwnMoments, searchTokens, type OwnTranscript } from "./own-media"

function scene(id: string, searchTerms: string[]): Scene {
  return { id, narration: "n", visual: "v", searchTerms }
}

function seg(text: string, startMs: number, endMs: number): Segment {
  return { text, startMs, endMs, firstWord: 0, lastWord: 0 }
}

function own(
  projectId: string,
  segments: Segment[],
  durationMs = 600_000
): OwnTranscript {
  return { projectId, name: projectId, durationMs, segments }
}

describe("searchTokens", () => {
  it("lowercases, strips accents and keeps words of 3+ letters or digits", () => {
    expect(searchTokens("A Missão de GTA6, ok? 2 é")).toEqual([
      "missao",
      "gta",
      "6",
      "2",
    ])
  })
})

describe("findOwnMoments", () => {
  it("finds a scene's term in a recording's speech, accent and case blind", () => {
    const moments = findOwnMoments(
      [scene("a", ["Grand Theft Auto"]), scene("b", ["missão"])],
      [
        own("p1", [
          seg("so grand theft auto is back", 60_000, 64_000),
          seg("a MISSAO final", 90_000, 93_000),
        ]),
      ]
    )
    expect(moments).toEqual([
      {
        projectId: "p1",
        startMs: 59_000,
        endMs: 65_000,
        sceneIds: ["a"],
        hits: 1,
      },
      {
        projectId: "p1",
        startMs: 88_500,
        endMs: 94_500,
        sceneIds: ["b"],
        hits: 1,
      },
    ])
  })

  it("needs every token of a term in one segment", () => {
    expect(
      findOwnMoments(
        [scene("a", ["grand theft auto"])],
        [own("p1", [seg("grand theft", 0, 1_000), seg("auto", 1_000, 2_000)])]
      )
    ).toEqual([])
  })

  it("merges overlapping moments in one recording and keeps 3 per scene, most hits first", () => {
    const moments = findOwnMoments(
      [scene("a", ["heist", "bank"]), scene("b", ["vault"])],
      [
        own("p1", [
          seg("the heist", 10_000, 12_000),
          seg("heist at the bank vault", 13_000, 15_000),
          seg("heist again", 30_000, 32_000),
          seg("bank heist", 50_000, 52_000),
          seg("one more heist", 70_000, 72_000),
        ]),
        own("p2", [seg("vault", 10_000, 12_000)]),
      ]
    )
    expect(moments).toEqual([
      {
        projectId: "p1",
        startMs: 8_000,
        endMs: 17_000,
        sceneIds: ["a", "b"],
        hits: 4,
      },
      {
        projectId: "p1",
        startMs: 48_000,
        endMs: 54_000,
        sceneIds: ["a"],
        hits: 2,
      },
      {
        projectId: "p1",
        startMs: 28_000,
        endMs: 34_000,
        sceneIds: ["a"],
        hits: 1,
      },
      {
        projectId: "p2",
        startMs: 8_000,
        endMs: 14_000,
        sceneIds: ["b"],
        hits: 1,
      },
    ])
  })

  it("never makes a moment longer than 20 s or past the recording's ends", () => {
    const moments = findOwnMoments(
      [scene("a", ["heist"])],
      [
        own(
          "p1",
          [
            seg("heist", 0, 1_000),
            seg("heist", 29_500, 30_000),
            seg("heist", 30_000, 70_000),
            seg("heist", 80_000, 82_000),
            seg("heist", 83_000, 99_000),
            seg("heist", 99_000, 100_000),
          ],
          100_000
        ),
      ],
      10
    )
    expect(
      moments.map(({ startMs, endMs, hits }) => [startMs, endMs, hits])
    ).toEqual([
      [83_000, 100_000, 2],
      [0, 6_000, 1],
      [26_750, 32_750, 1],
      [40_000, 60_000, 1],
      [78_000, 84_000, 1],
    ])
  })
})
