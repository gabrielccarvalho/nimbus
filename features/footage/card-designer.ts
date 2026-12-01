import "server-only"

import { getEnv } from "@/lib/env"

import type { AiLanguage } from "../ai/schema"
import { AnthropicCardDesigner } from "./anthropic-cards"
import type { CardLayout } from "./cards"
import { FakeCardDesigner } from "./fake-cards"

export type CardScene = {
  sceneId: string
  narration: string
  visual: string
  onScreenText: string | null
}

export interface CardDesigner {
  readonly id: "anthropic" | "fake"
  design(
    input: {
      topic: string
      language: AiLanguage
      scenes: readonly CardScene[]
    },
    signal?: AbortSignal
  ): Promise<Map<string, CardLayout>>
}

export function getCardDesigner(): CardDesigner | null {
  const env = getEnv()
  if (env.CARD_DESIGNER === "fake") return new FakeCardDesigner()
  return env.ANTHROPIC_API_KEY ? new AnthropicCardDesigner() : null
}
