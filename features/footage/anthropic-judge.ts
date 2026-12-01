import "server-only"

import { getEnv } from "@/lib/env"

import { createClient, requestJson } from "../highlights/anthropic"
import type { JudgeMatch, ShotJudge } from "./judge"
import { JUDGE_SYSTEM_PROMPT, judgePrompt, judgeResponseSchema } from "./prompt"
import { framesToRange } from "./sheets"

export class AnthropicShotJudge implements ShotJudge {
  readonly id = "anthropic"

  constructor(
    private readonly client = createClient(),
    private readonly model = getEnv().ANTHROPIC_MODEL
  ) {}

  async judge(
    { title, sheet, scenes }: Parameters<ShotJudge["judge"]>[0],
    signal?: AbortSignal
  ) {
    const { matches } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "medium",
      maxTokens: 2_000,
      system: JUDGE_SYSTEM_PROMPT,
      content: [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/jpeg",
            data: sheet.image.toString("base64"),
          },
        },
        { type: "text", text: judgePrompt({ title, scenes }) },
      ],
      schema: judgeResponseSchema,
      retryHint:
        "Reply again with only the JSON, at most one match per sceneId from the list.",
      signal,
      subject: { one: "footage", task: "judge footage" },
    })
    const known = new Set(scenes.map((scene) => scene.sceneId))
    return matches.flatMap((match): JudgeMatch[] => {
      if (!known.has(match.sceneId)) return []
      const range = framesToRange(
        sheet.frames,
        match.firstFrame,
        match.lastFrame
      )
      return range
        ? [{ sceneId: match.sceneId, ...range, score: match.score }]
        : []
    })
  }
}
