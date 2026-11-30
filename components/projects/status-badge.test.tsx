import { describe, expect, it } from "vitest"

import { projectFilter, projectSignal } from "./status-badge"

describe("projectFilter", () => {
  it("files each project under one home filter", () => {
    expect(
      projectFilter({ status: "selecting", awaitingManualSelection: true })
    ).toBe("needs")
    expect(projectFilter({ status: "selecting" })).toBe("processing")
    expect(projectFilter({ status: "downloading" })).toBe("processing")
    expect(projectFilter({ status: "rendering" })).toBe("processing")
    expect(projectFilter({ status: "ready_for_review" })).toBe("ready")
    expect(projectFilter({ status: "done" })).toBe("done")
    expect(projectFilter({ status: "failed" })).toBe("other")
    expect(projectFilter({ status: "cancelled" })).toBe("other")
    expect(projectFilter({ status: "researching" })).toBe("processing")
    expect(projectFilter({ status: "awaiting_angle" })).toBe("needs")
    expect(projectFilter({ status: "awaiting_script" })).toBe("needs")
  })
})

describe("projectSignal", () => {
  it("asks for a person while an AI video waits", () => {
    expect(projectSignal({ status: "awaiting_angle" })).toEqual({
      tone: "amber",
      label: "Pick an angle",
      detail: "3 angles ready",
      needsYou: true,
    })
    expect(projectSignal({ status: "awaiting_script" }, "pt-BR")).toEqual({
      tone: "amber",
      label: "Revise o roteiro",
      detail: "Edite e gere o vídeo",
      needsYou: true,
    })
    expect(
      projectSignal({ status: "failed", failedStep: "scripting" }).label
    ).toBe("Writing the script failed")
  })
})
