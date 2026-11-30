import { describe, expect, it } from "vitest"

import {
  goMaxMinutes,
  lengthVerdict,
  mergeScenes,
  mergeTooLong,
  moveScene,
  narrationMs,
  removeScene,
  scriptMs,
  scriptProblem,
  speechUnits,
  splitScene,
  targetUnits,
} from "./script"
import type { Scene } from "./schema"

const s = (narration: string, extra: Partial<Scene> = {}): Scene => ({
  id: narration,
  narration,
  visual: "v",
  searchTerms: ["a"],
  ...extra,
})

describe("length estimate", () => {
  it("estimates English at 150 words a minute", () => {
    expect(narrationMs(Array(150).fill("word").join(" "), "en")).toBe(60_000)
  })

  it("counts characters for Japanese", () => {
    expect(narrationMs("あ".repeat(350), "ja")).toBe(60_000)
    expect(speechUnits("あ い", "ja")).toBe(2)
  })

  it("sums the scenes", () => {
    expect(scriptMs([s("a b"), s("c")], "en")).toBe(1_200)
  })

  it("names the target in units", () => {
    expect(targetUnits(10, "en")).toEqual({ unit: "word", count: 1500 })
    expect(targetUnits(5, "ja")).toEqual({ unit: "char", count: 1750 })
  })

  it("calls ±10% on target", () => {
    expect(lengthVerdict(545_000, 600_000)).toBe("on_target")
    expect(lengthVerdict(670_000, 600_000)).toBe("over")
    expect(lengthVerdict(500_000, 600_000)).toBe("under")
  })
})

describe("scene edits", () => {
  it("splits at the caret and keeps the visual on both halves", () => {
    const next = splitScene(
      [s("one two three four", { onScreenText: "T" })],
      0,
      8,
      () => "new"
    )
    expect(next.map((x) => x.narration)).toEqual(["one two", "three four"])
    expect(next[1]).toMatchObject({ id: "new", visual: "v" })
    expect(next[0]?.onScreenText).toBe("T")
    expect(next[1]?.onScreenText).toBeUndefined()
  })

  it("doesn't split at an edge", () => {
    expect(splitScene([s("one two")], 0, 0)).toHaveLength(1)
    expect(splitScene([s("one two")], 0, 7)).toHaveLength(1)
  })

  it("never splits inside a surrogate pair or outside the text", () => {
    const next = splitScene([s("go 🎮 now")], 0, 4, () => "new")
    expect(next.map((x) => x.narration)).toEqual(["go", "🎮 now"])
    expect(splitScene([s("one two")], 0, -3)).toHaveLength(1)
    expect(splitScene([s("one two")], 0, 99)).toHaveLength(1)
  })

  it("merges with the next scene", () => {
    const merged = mergeScenes(
      [
        s("a", { searchTerms: ["x", "y"] }),
        s("b", { searchTerms: ["y", "z"], onScreenText: "T" }),
      ],
      0
    )
    expect(merged).toEqual([
      expect.objectContaining({
        narration: "a b",
        visual: "v v",
        searchTerms: ["x", "y", "z"],
        onScreenText: "T",
      }),
    ])
  })

  it("caps merged search terms at five", () => {
    const merged = mergeScenes(
      [
        s("a", { searchTerms: ["1", "2", "3"] }),
        s("b", { searchTerms: ["4", "5", "6"] }),
      ],
      0
    )
    expect(merged[0]?.searchTerms).toEqual(["1", "2", "3", "4", "5"])
  })

  it("leaves the last scene alone when merging", () => {
    expect(mergeScenes([s("a")], 0)).toHaveLength(1)
  })

  it("says when a merge would be too long", () => {
    const long = "w ".repeat(150).trim()
    expect(mergeTooLong([s(long), s(long)], 0)).toBeNull()
    expect(mergeTooLong([s(long), s(`${long} ${long}`)], 0)).toBe("narration")
    expect(
      mergeTooLong(
        [
          s("a", { visual: "v".repeat(200) }),
          s("b", { visual: "v".repeat(100) }),
        ],
        0
      )
    ).toBe("visual")
    expect(mergeTooLong([s("a")], 0)).toBeNull()
  })

  it("moves a scene", () => {
    expect(
      moveScene([s("a"), s("b"), s("c")], 0, 2).map((x) => x.narration)
    ).toEqual(["b", "c", "a"])
  })

  it("keeps the last scene", () => {
    expect(removeScene([s("a")], 0)).toHaveLength(1)
    expect(removeScene([s("a"), s("b")], 0).map((x) => x.id)).toEqual(["b"])
  })
})

describe("scriptProblem", () => {
  it("names an empty narration and an over-long script", () => {
    expect(scriptProblem([s(" ")], "en", { maxMinutes: 20 })).toBe(
      "Every scene needs narration"
    )
    expect(
      scriptProblem([s(Array(3_300).fill("w").join(" "))], "en", {
        maxMinutes: 20,
      })
    ).toBe("The script runs about 22 min. Keep it between 1 and 20 minutes.")
  })

  it("caps Go at the plan's minutes with some slack, up to 20", () => {
    expect(goMaxMinutes(5)).toBe(5.5)
    expect(goMaxMinutes(null)).toBe(20)
    expect(goMaxMinutes(30)).toBe(20)
  })

  it("accepts a script in range", () => {
    expect(
      scriptProblem([s(Array(300).fill("w").join(" "))], "en", {
        maxMinutes: 20,
      })
    ).toBeNull()
  })
})
