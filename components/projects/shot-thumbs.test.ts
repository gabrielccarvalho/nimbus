import { describe, expect, it } from "vitest"

import { visibleShots } from "./shot-thumbs"

const starts = Array.from({ length: 300 }, (_, i) => i * 1_000)
const lengths = starts.map(() => 1_000)

describe("visibleShots", () => {
  it("keeps only parts inside the view", () => {
    const shown = visibleShots(starts, lengths, {
      startMs: 10_500,
      endMs: 13_000,
    })
    expect([...shown].toSorted((a, b) => a - b)).toEqual([10, 11, 12])
  })

  it("caps the mounted thumbnails", () => {
    expect(
      visibleShots(starts, lengths, { startMs: 0, endMs: 300_000 }).size
    ).toBe(40)
  })

  it("keeps the parts nearest the centre when capped", () => {
    const shown = visibleShots(starts, lengths, {
      startMs: 0,
      endMs: 300_000,
    })
    expect(shown.has(150)).toBe(true)
    expect(shown.has(0)).toBe(false)
  })
})
