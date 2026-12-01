import { describe, expect, it } from "vitest"

import {
  downsampleMax,
  estimateRemainingMs,
  stepDetailSchema,
  textTail,
} from "./detail"

describe("step details", () => {
  it("keeps the end of the transcript on a word boundary", () => {
    expect(textTail("short")).toBe("short")
    expect(textTail("one two three four", 9)).toBe("four")
  })

  it("downsamples by keeping each bucket's peak", () => {
    expect(downsampleMax([1, 5, 2, 2, 9, 3], 3)).toEqual([5, 2, 9])
    expect(downsampleMax([1, 2], 5)).toEqual([1, 2])
  })

  it("estimates the time left only once there's enough to go on", () => {
    expect(estimateRemainingMs(10_000, 25)).toBe(30_000)
    expect(estimateRemainingMs(10_000, 1)).toBeNull()
    expect(estimateRemainingMs(500, 50)).toBeNull()
    expect(estimateRemainingMs(10_000, 100)).toBeNull()
  })

  it("reads the sourcing phase and its count", () => {
    const detail = { kind: "source", phase: "stock", done: 3, total: 12 }
    expect(stepDetailSchema.parse(detail)).toEqual(detail)
    expect(
      stepDetailSchema.safeParse({ ...detail, phase: "composing" }).success
    ).toBe(false)
  })

  it("reads tier 5's phases and a stored detail from before them", () => {
    for (const phase of ["photos", "commons", "cards", "stills"]) {
      expect(
        stepDetailSchema.safeParse({ kind: "source", phase, done: 1, total: 2 })
          .success
      ).toBe(true)
    }
  })

  it("reads the compose phase and its count", () => {
    const detail = { kind: "compose", phase: "stills", done: 2, total: 5 }
    expect(stepDetailSchema.parse(detail)).toEqual(detail)
    expect(
      stepDetailSchema.safeParse({ ...detail, phase: "assembling" }).success
    ).toBe(true)
    expect(
      stepDetailSchema.safeParse({ ...detail, phase: "saving" }).success
    ).toBe(false)
  })

  it("rejects details from another shape", () => {
    expect(stepDetailSchema.safeParse({ kind: "download" }).success).toBe(false)
  })
})
