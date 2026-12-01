import "server-only"

import Anthropic from "@anthropic-ai/sdk"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

import { createClient, requestJson } from "../highlights/anthropic"
import type { JudgeMatch, PhotoChoice, ShotJudge } from "./judge"
import {
  JUDGE_SYSTEM_PROMPT,
  judgePrompt,
  judgeResponseSchema,
  PHOTO_JUDGE_SYSTEM_PROMPT,
  photoJudgePrompt,
  photoJudgeResponseSchema,
} from "./prompt"
import { framesToRange } from "./sheets"

const MAX_RETRIES = 1
const CANCELLED_MESSAGE = "Footage judging was cancelled"

const jpeg = (image: Buffer) => ({
  type: "image" as const,
  source: {
    type: "base64" as const,
    media_type: "image/jpeg" as const,
    data: image.toString("base64"),
  },
})

function cancelled(signal: AbortSignal | undefined) {
  return (error: unknown): never => {
    if (error instanceof Anthropic.APIUserAbortError || signal?.aborted) {
      throw new AppError("CANCELLED", CANCELLED_MESSAGE, { cause: error })
    }
    throw error
  }
}

export class AnthropicShotJudge implements ShotJudge {
  readonly id = "anthropic"

  constructor(
    private readonly client = createClient(undefined, MAX_RETRIES),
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
        jpeg(sheet.image),
        { type: "text", text: judgePrompt({ title, scenes }) },
      ],
      schema: judgeResponseSchema,
      retryHint:
        "Reply again with only the JSON, at most one match per sceneId from the list.",
      signal,
      subject: { one: "footage", task: "judge footage" },
    }).catch(cancelled(signal))
    const known = new Set(scenes.map((scene) => scene.sceneId))
    const best = new Map<string, JudgeMatch>()
    for (const match of matches) {
      if (!known.has(match.sceneId)) continue
      const range = framesToRange(
        sheet.frames,
        match.firstFrame,
        match.lastFrame,
        sheet
      )
      if (!range) continue
      if (match.score > (best.get(match.sceneId)?.score ?? -1)) {
        best.set(match.sceneId, {
          sceneId: match.sceneId,
          ...range,
          score: match.score,
        })
      }
    }
    return [...best.values()]
  }

  async choosePhotos(
    { sheet, scenes }: Parameters<ShotJudge["choosePhotos"]>[0],
    signal?: AbortSignal
  ) {
    const { choices } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "medium",
      maxTokens: 2_000,
      system: PHOTO_JUDGE_SYSTEM_PROMPT,
      content: [jpeg(sheet), { type: "text", text: photoJudgePrompt(scenes) }],
      schema: photoJudgeResponseSchema,
      retryHint:
        "Reply again with only the JSON, at most one tile per sceneId from its own list.",
      signal,
      subject: { one: "photo", task: "judge photos" },
    }).catch(cancelled(signal))
    const tiles = new Map(
      scenes.map((scene) => [scene.sceneId, new Set(scene.tiles)])
    )
    const best = new Map<string, PhotoChoice>()
    for (const choice of choices) {
      if (!tiles.get(choice.sceneId)?.has(choice.tile)) continue
      if (choice.score > (best.get(choice.sceneId)?.score ?? -1)) {
        best.set(choice.sceneId, choice)
      }
    }
    return [...best.values()]
  }
}
