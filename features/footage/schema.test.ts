import { describe, expect, it } from "vitest"

import { footageOriginSchema, storableOrigin } from "./schema"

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

describe("storableOrigin", () => {
  it("drops NUL, controls and lone surrogates from every text", () => {
    const stored = storableOrigin({
      ...footageOriginSchema.parse(origin),
      title: "A\u0000 clip\ud800",
      channel: "Ana\tJo\udc00ão",
      sourceKey: "pixabay:\u001f1",
      licenceName: "CC BY\u0000 4.0 😀",
    })
    expect(stored).toMatchObject({
      title: "A clip",
      channel: "Ana João",
      sourceKey: "pixabay:1",
      licenceName: "CC BY 4.0 😀",
      sourceUrl: origin.sourceUrl,
    })
  })

  it("caps each text to the schema by UTF-16 length without splitting a pair", () => {
    const stored = storableOrigin({
      ...footageOriginSchema.parse(origin),
      title: `x${"😀".repeat(200)}`,
      channel: "y".repeat(500),
      prompt: "z".repeat(2000),
    })
    expect(stored.title).toHaveLength(299)
    expect(stored.title!.isWellFormed()).toBe(true)
    expect(stored.channel).toHaveLength(200)
    expect(stored.prompt).toHaveLength(1000)
    expect(footageOriginSchema.safeParse(stored).success).toBe(true)
  })
})
