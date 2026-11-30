import { describe, expect, it } from "vitest"

import { researchBilled } from "./metering"

describe("researchBilled", () => {
  it("bills the first run and every run after two free re-runs", () => {
    expect([0, 1, 2, 3, 4].map(researchBilled)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ])
  })
})
