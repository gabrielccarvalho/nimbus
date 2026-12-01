import "server-only"

import { getEnv } from "@/lib/env"

import { FakeImageGenerator } from "./fake-images"
import { OpenAiImages } from "./openai-images"

export interface ImageGenerator {
  readonly id: "openai" | "fake"
  generate(prompt: string, signal?: AbortSignal): Promise<Buffer>
}

export function getImageGenerator(): ImageGenerator | null {
  const env = getEnv()
  if (env.IMAGE_GENERATOR === "fake") return new FakeImageGenerator()
  return env.OPENAI_API_KEY
    ? new OpenAiImages(env.OPENAI_API_KEY, env.OPENAI_IMAGE_MODEL)
    : null
}
