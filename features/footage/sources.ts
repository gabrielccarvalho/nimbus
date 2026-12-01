import { AppError } from "@/lib/errors"

import type { Scene } from "../ai/schema"
import type { AiProject } from "../ai/service"
import type { Budget } from "./budget"
import type { ShotJudge } from "./judge"
import type { StagedAsset } from "./media"
import type { Match } from "./plan"

export type MatchInput = {
  project: AiProject
  scenes: readonly Scene[]
  scratch: string
  signal: AbortSignal
  judge: ShotJudge | null
  vision: Budget
  onProgress: (done: number, total: number) => void
}

export type FetchedWindow = { asset: StagedAsset; offsetMs: number }

export interface FootageSource {
  readonly id: "own" | "youtube" | "stock"
  matches(input: MatchInput): Promise<{ matches: Match[]; skipped: boolean }>
  /** Resolves null when the candidate can't be staged; the caller drops it and tries the next. */
  fetch(input: {
    match: Match
    windows: readonly { startMs: number; endMs: number }[]
    projectId: string
    scratch: string
    signal: AbortSignal
  }): Promise<FetchedWindow[] | null>
}

export const firstTerms = (searchTerms: readonly string[]) =>
  searchTerms
    .slice(0, 2)
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean)

// A provider's fault drops what it touched; a cancel or a bug stops the run.
export function providerProblem(error: unknown): error is AppError {
  return error instanceof AppError && error.code !== "CANCELLED"
}
