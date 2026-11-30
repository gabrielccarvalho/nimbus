import "server-only"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

import { createClient, requestJson } from "../highlights/anthropic"
import {
  ANGLES_SYSTEM_PROMPT,
  anglesResponseSchema,
  buildAnglesPrompt,
  buildQueriesPrompt,
  buildScriptPrompt,
  QUERIES_SYSTEM_PROMPT,
  SCRIPT_SYSTEM_PROMPT,
  queriesResponseSchema,
  scriptResponseSchema,
} from "./prompt"
import type { AiBrief, Angle, Outlier } from "./schema"
import { narrationMs } from "./script"
import type { AiWriter } from "./writer"

const LENGTH_TOLERANCE = 0.25
const SCRIPT_MAX_TOKENS = 64_000

const minutes = (ms: number) => Number((ms / 60_000).toFixed(1))

export class AnthropicWriter implements AiWriter {
  readonly id = "anthropic"

  constructor(
    private readonly client = createClient(),
    private readonly model = getEnv().ANTHROPIC_MODEL
  ) {}

  async queries(brief: AiBrief, signal?: AbortSignal) {
    const { queries } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "medium",
      system: QUERIES_SYSTEM_PROMPT,
      content: buildQueriesPrompt(brief),
      schema: queriesResponseSchema,
      retryHint: "Reply again with only the JSON, 2 or 3 search phrases.",
      signal,
      subject: { one: "query", many: "queries" },
    })
    return queries
  }

  async angles(
    { brief, outliers }: { brief: AiBrief; outliers: Outlier[] },
    signal?: AbortSignal
  ) {
    if (outliers.length === 0) {
      throw new AppError("VALIDATION", "No videos to draw angles from")
    }
    const ids = new Set(outliers.map((outlier) => outlier.videoId))
    const { angles } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "high",
      system: ANGLES_SYSTEM_PROMPT,
      content: buildAnglesPrompt({ brief, outliers }),
      schema: anglesResponseSchema.extend({
        angles: anglesResponseSchema.shape.angles.refine((angles) =>
          angles.every((angle) => angle.evidence.every((id) => ids.has(id)))
        ),
      }),
      retryHint:
        "Reply again with only the JSON: exactly 3 angles, citing only videoIds from the list.",
      signal,
      subject: { one: "angle", many: "angles" },
    })
    return angles
  }

  async script(
    input: { brief: AiBrief; angle: Angle; outliers: Outlier[]; hint?: string },
    signal?: AbortSignal
  ) {
    const first = await this.write(input, signal)
    const { lengthMinutes, language } = input.brief
    const targetMs = lengthMinutes * 60_000
    const estimateMs = first.reduce(
      (total, scene) => total + narrationMs(scene.narration, language),
      0
    )
    if (Math.abs(estimateMs - targetMs) <= targetMs * LENGTH_TOLERANCE) {
      return first
    }
    const lengthHint = `That script runs about ${minutes(estimateMs)} min; the target is ${lengthMinutes} min. Rewrite it to the target length.`
    return this.write(
      {
        ...input,
        hint: input.hint ? `${input.hint}\n\n${lengthHint}` : lengthHint,
      },
      signal
    )
  }

  private async write(
    input: { brief: AiBrief; angle: Angle; outliers: Outlier[]; hint?: string },
    signal: AbortSignal | undefined
  ) {
    const { scenes } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "high",
      system: SCRIPT_SYSTEM_PROMPT,
      content: buildScriptPrompt(input),
      schema: scriptResponseSchema,
      retryHint: "Reply again with only the JSON, the scenes in order.",
      signal,
      subject: { one: "script", many: "scripts" },
      maxTokens: SCRIPT_MAX_TOKENS,
    })
    return scenes
  }
}
