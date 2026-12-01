import { describe, expect, it } from "vitest"

import { AppError } from "@/lib/errors"

import { jobTypes } from "../jobs/schema"
import {
  projectKinds,
  projectStatuses,
  type ProjectKind,
  type ProjectStatus,
} from "../projects/schema"
import {
  AI_PIPELINE_STEPS,
  allowedTransitions,
  RERUN_FROM,
  assertTransition,
  backToAnglesAllowed,
  backToScriptAllowed,
  cancelTarget,
  canTransition,
  isRunning,
  jobTypeForStep,
  KIND_STATUSES,
  PIPELINE_STEPS,
  retryTarget,
  RUNNING_STATUSES,
  statusForJobType,
  stepStates,
} from "./state-machine"

const exits = (
  statuses: readonly ProjectStatus[]
): Array<[ProjectStatus, ProjectStatus]> =>
  RUNNING_STATUSES.filter((s) => statuses.includes(s)).flatMap(
    (s): Array<[ProjectStatus, ProjectStatus]> =>
      s === "voicing" || s === "sourcing" || s === "composing"
        ? [[s, "failed"]]
        : [
            [s, "failed"],
            [s, "cancelled"],
          ]
  )

const streamForward: Array<[ProjectStatus, ProjectStatus]> = [
  ["downloading", "uploaded"],
  ["uploaded", "probing"],
  ["probing", "transcribing"],
  ["transcribing", "analyzing"],
  ["analyzing", "selecting"],
  ["selecting", "ready_for_review"],
  ["ready_for_review", "rendering"],
  ["rendering", "done"],
  ["rendering", "ready_for_review"],
  ["done", "rendering"],
  ["done", "ready_for_review"],
]

const aiForward: Array<[ProjectStatus, ProjectStatus]> = [
  ["researching", "awaiting_angle"],
  ["awaiting_angle", "scripting"],
  ["awaiting_angle", "researching"],
  ["scripting", "awaiting_script"],
  ["scripting", "awaiting_angle"],
  ["awaiting_script", "voicing"],
  ["awaiting_script", "awaiting_angle"],
  ["voicing", "sourcing"],
  ["voicing", "awaiting_script"],
  ["sourcing", "composing"],
  ["sourcing", "awaiting_script"],
  ["composing", "awaiting_script"],
  ["composing", "ready_for_review"],
  ["ready_for_review", "rendering"],
  ["rendering", "done"],
  ["rendering", "ready_for_review"],
  ["done", "rendering"],
  ["done", "ready_for_review"],
  ["failed", "awaiting_angle"],
  ["failed", "awaiting_script"],
]

const legal: Record<ProjectKind, Array<[ProjectStatus, ProjectStatus]>> = {
  stream: [
    ...streamForward,
    ...exits(KIND_STATUSES.stream),
    ...RERUN_FROM.flatMap((s): Array<[ProjectStatus, ProjectStatus]> => [
      [s, "transcribing"],
      [s, "selecting"],
    ]),
  ],
  ai: [
    ...aiForward,
    ...exits(KIND_STATUSES.ai),
    ["failed", "researching"],
    ["cancelled", "researching"],
  ],
}

const key = (from: ProjectStatus, to: ProjectStatus) => `${from}->${to}`

const allPairs = projectStatuses.flatMap((from) =>
  projectStatuses.map((to): [ProjectStatus, ProjectStatus] => [from, to])
)

describe("pipeline state machine", () => {
  describe.each(projectKinds)("%s projects", (kind) => {
    it.each(legal[kind])("allows %s → %s", (from, to) => {
      expect(canTransition(from, to, kind)).toBe(true)
      expect(() => assertTransition(from, to, kind)).not.toThrow()
    })

    const legalKeys = new Set(legal[kind].map(([a, b]) => key(a, b)))
    const illegal = allPairs.filter(([a, b]) => !legalKeys.has(key(a, b)))

    it(`rejects all ${illegal.length} other transitions`, () => {
      for (const [from, to] of illegal) {
        expect(canTransition(from, to, kind), key(from, to)).toBe(false)
        expect(() => assertTransition(from, to, kind)).toThrow(AppError)
      }
    })
  })

  it("throws INVALID_TRANSITION with details", () => {
    try {
      assertTransition("uploaded", "done", "stream")
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(AppError)
      expect((error as AppError).code).toBe("INVALID_TRANSITION")
      expect((error as AppError).details).toEqual({
        from: "uploaded",
        to: "done",
      })
    }
  })

  it("only lets running states fail or be cancelled, and steps after Go cancel to the script", () => {
    for (const kind of projectKinds) {
      for (const status of projectStatuses) {
        const targets = allowedTransitions(status, kind)
        const running =
          isRunning(status) && KIND_STATUSES[kind].includes(status)
        const afterGo =
          status === "voicing" ||
          status === "sourcing" ||
          status === "composing"
        expect(targets.includes("failed")).toBe(running)
        expect(targets.includes("cancelled")).toBe(running && !afterGo)
      }
    }
  })

  it("never moves a recording into an AI status", () => {
    expect(canTransition("researching", "awaiting_angle", "stream")).toBe(false)
    expect(canTransition("researching", "failed", "stream")).toBe(false)
    expect(allowedTransitions("awaiting_script", "stream")).toEqual([])
  })

  it("never moves an AI video into a recording status", () => {
    expect(canTransition("uploaded", "probing", "ai")).toBe(false)
    expect(canTransition("probing", "failed", "ai")).toBe(false)
    expect(allowedTransitions("selecting", "ai")).toEqual([])
  })

  it("lets an AI video go from composing to review, render and done", () => {
    expect(canTransition("composing", "ready_for_review", "ai")).toBe(true)
    expect(canTransition("ready_for_review", "rendering", "ai")).toBe(true)
    expect(canTransition("rendering", "done", "ai")).toBe(true)
    expect(canTransition("done", "rendering", "ai")).toBe(true)
    expect(canTransition("ready_for_review", "researching", "ai")).toBe(false)
    expect(canTransition("ready_for_review", "awaiting_angle", "ai")).toBe(
      false
    )
    expect(canTransition("composing", "cancelled", "ai")).toBe(false)
  })

  it("returns an AI video's cancelled render to review", () => {
    expect(cancelTarget("ai", "rendering", { hasAngles: true })).toBe(
      "ready_for_review"
    )
  })

  it("only re-runs failed and cancelled projects from transcribe or select", () => {
    expect(allowedTransitions("failed", "stream")).toEqual([
      "transcribing",
      "selecting",
    ])
    expect(allowedTransitions("cancelled", "stream")).toEqual([
      "transcribing",
      "selecting",
    ])
  })

  it("never re-runs an AI project into the stream steps", () => {
    expect(canTransition("failed", "transcribing", "ai")).toBe(false)
    expect(canTransition("failed", "researching", "stream")).toBe(false)
    expect(allowedTransitions("failed", "ai")).toEqual([
      "awaiting_angle",
      "awaiting_script",
      "researching",
    ])
    expect(allowedTransitions("cancelled", "ai")).toEqual(["researching"])
  })

  it("cancels an AI step back to the angles when there are some", () => {
    expect(cancelTarget("ai", "researching", { hasAngles: true })).toBe(
      "awaiting_angle"
    )
    expect(cancelTarget("ai", "researching", { hasAngles: false })).toBe(
      "cancelled"
    )
    expect(cancelTarget("ai", "scripting", { hasAngles: true })).toBe(
      "awaiting_angle"
    )
    expect(cancelTarget("stream", "rendering", { hasAngles: false })).toBe(
      "ready_for_review"
    )
    expect(cancelTarget("stream", "selecting", { hasAngles: false })).toBe(
      "cancelled"
    )
  })

  it("goes back to the angles from the script, or from a failure when there are angles", () => {
    expect(backToAnglesAllowed("awaiting_script", { hasAngles: true })).toBe(
      true
    )
    expect(backToAnglesAllowed("failed", { hasAngles: true })).toBe(true)
    expect(backToAnglesAllowed("failed", { hasAngles: false })).toBe(false)
    expect(backToAnglesAllowed("scripting", { hasAngles: true })).toBe(false)
    expect(backToAnglesAllowed("cancelled", { hasAngles: true })).toBe(false)
    expect(backToAnglesAllowed("awaiting_angle", { hasAngles: true })).toBe(
      false
    )
  })

  it("goes back to the script only from a failed compose", () => {
    expect(backToScriptAllowed("failed", "composing")).toBe(true)
    expect(backToScriptAllowed("failed", "sourcing")).toBe(false)
    expect(backToScriptAllowed("failed", "voicing")).toBe(false)
    expect(backToScriptAllowed("cancelled", "composing")).toBe(false)
    expect(backToScriptAllowed("composing", null)).toBe(false)
  })

  describe("retry", () => {
    it.each(RUNNING_STATUSES)("returns to the failed step %s", (step) => {
      expect(retryTarget("failed", step)).toBe(step)
    })

    it("rejects retry from non-failed states", () => {
      expect(() => retryTarget("done", "probing")).toThrow(AppError)
    })

    it("rejects retry without a known running step", () => {
      expect(() => retryTarget("failed", null)).toThrow(AppError)
      expect(() => retryTarget("failed", "done")).toThrow(AppError)
    })
  })

  it("maps job types and steps both ways", () => {
    for (const type of jobTypes) {
      const status = statusForJobType(type)
      if (status && status !== "rendering") {
        expect(jobTypeForStep(status)).toBe(type)
      }
    }
    expect(statusForJobType("sweep")).toBeNull()
    expect(jobTypeForStep("rendering")).toBeNull()
  })

  it("maps every AI running status to its job", () => {
    expect(jobTypeForStep("researching")).toBe("research")
    expect(jobTypeForStep("scripting")).toBe("write_script")
    expect(jobTypeForStep("voicing")).toBe("voice")
    expect(statusForJobType("write_script")).toBe("scripting")
  })

  it("maps sourcing to the source job", () => {
    expect(jobTypeForStep("sourcing")).toBe("source")
    expect(statusForJobType("source")).toBe("sourcing")
  })

  it("maps composing to the compose job", () => {
    expect(jobTypeForStep("composing")).toBe("compose")
    expect(statusForJobType("compose")).toBe("composing")
    expect(cancelTarget("ai", "composing", { hasAngles: true })).toBe(
      "awaiting_script"
    )
  })

  it("cancels an AI video after Go back to its script", () => {
    for (const step of ["voicing", "sourcing", "composing"] as const) {
      expect(cancelTarget("ai", step, { hasAngles: true })).toBe(
        "awaiting_script"
      )
      expect(canTransition(step, "awaiting_script", "ai")).toBe(true)
      expect(canTransition(step, "cancelled", "ai")).toBe(false)
    }
  })

  describe("stepStates", () => {
    it("marks earlier steps complete and the current one current", () => {
      const states = stepStates("analyzing")
      const index = PIPELINE_STEPS.findIndex((s) => s.id === "analyze")
      expect(states.slice(0, index).every((s) => s === "complete")).toBe(true)
      expect(states[index]).toBe("current")
      expect(states.slice(index + 1).every((s) => s === "upcoming")).toBe(true)
    })

    it("marks the failed step", () => {
      const states = stepStates("failed", "transcribing")
      expect(
        states[PIPELINE_STEPS.findIndex((s) => s.id === "transcribe")]
      ).toBe("failed")
    })

    it("marks a cancelled project's step as current", () => {
      const states = stepStates("cancelled", "selecting")
      expect(states[PIPELINE_STEPS.findIndex((s) => s.id === "select")]).toBe(
        "current"
      )
    })

    it("marks everything complete when done", () => {
      expect(stepStates("done").every((s) => s === "complete")).toBe(true)
    })

    it("handles failure with unknown step", () => {
      expect(stepStates("failed", null).every((s) => s === "upcoming")).toBe(
        true
      )
    })

    it("walks the AI steps", () => {
      expect(AI_PIPELINE_STEPS.map((s) => s.id)).toEqual([
        "research",
        "angle",
        "script",
        "review",
        "voice",
        "footage",
        "compose",
        "draft",
      ])
      expect(stepStates("awaiting_script", null, AI_PIPELINE_STEPS)).toEqual([
        "complete",
        "complete",
        "complete",
        "current",
        "upcoming",
        "upcoming",
        "upcoming",
        "upcoming",
      ])
      expect(stepStates("rendering", null, AI_PIPELINE_STEPS).at(-1)).toBe(
        "current"
      )
      expect(stepStates("failed", "scripting", AI_PIPELINE_STEPS)[2]).toBe(
        "failed"
      )
    })
  })
})
