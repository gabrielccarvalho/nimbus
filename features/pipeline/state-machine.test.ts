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
  cancelTarget,
  canTransition,
  isRunning,
  jobTypeForStep,
  PIPELINE_STEPS,
  retryTarget,
  RUNNING_STATUSES,
  statusForJobType,
  stepStates,
} from "./state-machine"

const forward: Array<[ProjectStatus, ProjectStatus]> = [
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
  ["researching", "awaiting_angle"],
  ["awaiting_angle", "scripting"],
  ["awaiting_angle", "researching"],
  ["scripting", "awaiting_script"],
  ["scripting", "awaiting_angle"],
  ["awaiting_script", "voicing"],
  ["awaiting_script", "awaiting_angle"],
  ...RUNNING_STATUSES.flatMap((s): Array<[ProjectStatus, ProjectStatus]> => [
    [s, "failed"],
    [s, "cancelled"],
  ]),
]

const legal: Record<ProjectKind, Array<[ProjectStatus, ProjectStatus]>> = {
  stream: [
    ...forward,
    ...RERUN_FROM.flatMap((s): Array<[ProjectStatus, ProjectStatus]> => [
      [s, "transcribing"],
      [s, "selecting"],
    ]),
  ],
  ai: [...forward, ["failed", "researching"], ["cancelled", "researching"]],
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

  it("only lets running states fail or be cancelled", () => {
    for (const kind of projectKinds) {
      for (const status of projectStatuses) {
        const targets = allowedTransitions(status, kind)
        expect(targets.includes("failed")).toBe(isRunning(status))
        expect(targets.includes("cancelled")).toBe(isRunning(status))
      }
    }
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
    expect(allowedTransitions("failed", "ai")).toEqual(["researching"])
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
    expect(cancelTarget("ai", "voicing", { hasAngles: true })).toBe("cancelled")
    expect(cancelTarget("stream", "rendering", { hasAngles: false })).toBe(
      "ready_for_review"
    )
    expect(cancelTarget("stream", "selecting", { hasAngles: false })).toBe(
      "cancelled"
    )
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
      ])
      expect(stepStates("awaiting_script", null, AI_PIPELINE_STEPS)).toEqual([
        "complete",
        "complete",
        "complete",
        "current",
        "upcoming",
      ])
      expect(stepStates("failed", "scripting", AI_PIPELINE_STEPS)[2]).toBe(
        "failed"
      )
    })
  })
})
