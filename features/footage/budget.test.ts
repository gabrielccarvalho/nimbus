import { describe, expect, it } from "vitest"

import { createBudget } from "./budget"

describe("createBudget", () => {
  it("stops at its limit", () => {
    const budget = createBudget(2)
    expect([budget.take(), budget.take(), budget.take()]).toEqual([
      true,
      true,
      false,
    ])
    expect(budget.used).toBe(2)
    expect(budget.left).toBe(0)
  })

  it("counts what is left", () => {
    const budget = createBudget(40)
    budget.take()
    expect(budget.used).toBe(1)
    expect(budget.left).toBe(39)
  })
})
