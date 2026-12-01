import "server-only"

import Anthropic from "@anthropic-ai/sdk"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

import { createClient, requestJson } from "../highlights/anthropic"
import type { CardDesigner } from "./card-designer"
import { cardLayoutSchema, type CardLayout } from "./cards"
import { CARD_SYSTEM_PROMPT, cardPrompt, cardResponseSchema } from "./prompt"

const MAX_RETRIES = 1

export class AnthropicCardDesigner implements CardDesigner {
  readonly id = "anthropic"

  constructor(
    private readonly client = createClient(undefined, MAX_RETRIES),
    private readonly model = getEnv().ANTHROPIC_MODEL
  ) {}

  async design(
    input: Parameters<CardDesigner["design"]>[0],
    signal?: AbortSignal
  ) {
    const { cards } = await requestJson({
      client: this.client,
      model: this.model,
      effort: "medium",
      maxTokens: 4_000,
      system: CARD_SYSTEM_PROMPT,
      content: [{ type: "text", text: cardPrompt(input) }],
      schema: cardResponseSchema,
      retryHint:
        "Reply again with only the JSON, one layout per sceneId from the list.",
      signal,
      subject: { one: "card", task: "design cards" },
    }).catch((error: unknown) => {
      if (error instanceof Anthropic.APIUserAbortError || signal?.aborted) {
        throw new AppError("CANCELLED", "Card design was cancelled", {
          cause: error,
        })
      }
      throw error
    })
    const known = new Set(input.scenes.map((scene) => scene.sceneId))
    const layouts = new Map<string, CardLayout>()
    for (const card of cards) {
      if (!known.has(card.sceneId) || layouts.has(card.sceneId)) continue
      const layout = cardLayoutSchema.safeParse(card.layout)
      if (layout.success) layouts.set(card.sceneId, layout.data)
    }
    return layouts
  }
}
