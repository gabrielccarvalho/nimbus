import { describe, expect, it } from "vitest"

import { AI_GOES_PER_VIDEO, GO_CAP_MESSAGE } from "./service"

describe("the Go cap", () => {
  it("names the cap it enforces", () => {
    expect(GO_CAP_MESSAGE).toContain(`Go ${AI_GOES_PER_VIDEO} times`)
  })
})
