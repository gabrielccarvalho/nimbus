import { describe, expect, it } from "vitest"

import { footageOriginSchema } from "./schema"

const origin = {
  tier: 2,
  licence: "cc_by",
  sourceUrl: "https://www.youtube.com/watch?v=abc",
  title: "A clip",
  channel: "A channel",
  channelUrl: "https://www.youtube.com/@a",
  sourceStartMs: 1200,
}

describe("footageOriginSchema", () => {
  it("accepts a sourced origin and one without a source", () => {
    expect(footageOriginSchema.safeParse(origin).success).toBe(true)
    expect(
      footageOriginSchema.safeParse({
        tier: 5,
        licence: "generated",
        sourceUrl: null,
        title: null,
        channel: null,
        channelUrl: null,
        sourceStartMs: null,
        prompt: "a harbour at dusk",
      }).success
    ).toBe(true)
  })

  it("refuses an origin with an unknown tier or licence", () => {
    expect(footageOriginSchema.safeParse({ ...origin, tier: 6 }).success).toBe(
      false
    )
    expect(
      footageOriginSchema.safeParse({ ...origin, licence: "fair_use" }).success
    ).toBe(false)
  })
})
