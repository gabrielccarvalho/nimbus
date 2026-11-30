import "server-only"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

import { CLAUDE_KEY_MISSING_MESSAGE } from "../accounts/schema"
import { AnthropicWriter } from "./anthropic"
import { FakeWriter } from "./fake-writer"
import type { AiBrief, Angle, Outlier, Scene } from "./schema"

export type ScriptInput = {
  brief: AiBrief
  angle: Angle
  outliers: Outlier[]
  hint?: string
  onResponse?: () => void
}

export interface AiWriter {
  readonly id: "anthropic" | "fake"
  queries(brief: AiBrief, signal?: AbortSignal): Promise<string[]>
  angles(
    input: { brief: AiBrief; outliers: Outlier[] },
    signal?: AbortSignal
  ): Promise<Angle[]>
  script(input: ScriptInput, signal?: AbortSignal): Promise<Omit<Scene, "id">[]>
}

export function aiWriterAvailable() {
  const env = getEnv()
  return env.AI_WRITER === "fake" || Boolean(env.ANTHROPIC_API_KEY)
}

export function getAiWriter(): AiWriter {
  const env = getEnv()
  if (env.AI_WRITER === "fake") return new FakeWriter()
  if (!env.ANTHROPIC_API_KEY) {
    throw new AppError("DEPENDENCY_MISSING", CLAUDE_KEY_MISSING_MESSAGE)
  }
  return new AnthropicWriter()
}
