import { describe, expect, it } from "vitest"

import { clipFormatSchema, clipPartsSchema } from "./schema"

describe("clip parts schema", () => {
  it("keeps the file a part comes from", () => {
    const parts = [{ assetId: "a", startMs: 0, endMs: 2_000 }]
    expect(clipPartsSchema.parse(parts)).toEqual(parts)
  })

  it("keeps the shot a part belongs to", () => {
    const parts = [{ shotId: "s1", assetId: "a", startMs: 0, endMs: 2_000 }]
    expect(clipPartsSchema.parse(parts)).toEqual(parts)
    for (const shotId of ["", "x".repeat(65)]) {
      expect(clipPartsSchema.safeParse([{ ...parts[0], shotId }]).success).toBe(
        false
      )
    }
  })

  it("rejects an empty file id", () => {
    expect(
      clipPartsSchema.safeParse([{ assetId: "", startMs: 0, endMs: 2_000 }])
        .success
    ).toBe(false)
  })

  it("allows up to 300 parts", () => {
    const part = { startMs: 0, endMs: 2_000 }
    expect(clipPartsSchema.safeParse(Array(300).fill(part)).success).toBe(true)
    expect(clipPartsSchema.safeParse(Array(301).fill(part)).success).toBe(false)
  })

  it("knows the two formats", () => {
    expect(clipFormatSchema.options).toEqual(["vertical", "horizontal"])
  })
})
