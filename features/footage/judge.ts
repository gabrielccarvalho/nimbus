import "server-only"

import { getEnv } from "@/lib/env"

import { AnthropicShotJudge } from "./anthropic-judge"
import { FakeShotJudge } from "./fake-judge"

export type ContactSheet = {
  image: Buffer
  frames: number[]
  startMs: number
  endMs: number
}
export type JudgeScene = { sceneId: string; visual: string; narration: string }
export type JudgeMatch = {
  sceneId: string
  startMs: number
  endMs: number
  score: number
}

export type PhotoChoice = { sceneId: string; tile: number; score: number }

export interface ShotJudge {
  readonly id: "anthropic" | "fake"
  judge(
    input: {
      title: string
      sheet: ContactSheet
      scenes: readonly JudgeScene[]
    },
    signal?: AbortSignal
  ): Promise<JudgeMatch[]>
  choosePhotos(
    input: {
      sheet: Buffer
      scenes: readonly (JudgeScene & { tiles: readonly number[] })[]
    },
    signal?: AbortSignal
  ): Promise<PhotoChoice[]>
}

export function getShotJudge(): ShotJudge | null {
  const env = getEnv()
  if (env.SHOT_JUDGE === "fake") return new FakeShotJudge()
  return env.ANTHROPIC_API_KEY ? new AnthropicShotJudge() : null
}
