import "server-only"

import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import { FOOTAGE } from "./config"
import type { ImageGenerator } from "./images"
import { type StagedAsset, stageStill } from "./media"
import type { Match } from "./plan"
import { stillPrompt } from "./prompt"
import type { FootageOrigin } from "./schema"
import type { FootageSource } from "./sources"

const ORIGIN: FootageOrigin = {
  tier: 5,
  licence: "generated",
  sourceUrl: null,
  title: null,
  channel: null,
  channelUrl: null,
  sourceStartMs: null,
}

export function imagesSource(generator: ImageGenerator): FootageSource {
  const prompts = new Map<string, string>()
  const assets = new Map<string, Promise<StagedAsset | null>>()
  let generated = 0
  let stopped = false

  async function stage(
    prompt: string,
    projectId: string,
    scratch: string,
    signal: AbortSignal
  ) {
    if (stopped || generated >= FOOTAGE.stills) return null
    try {
      const image = await generator.generate(prompt, signal)
      const staged = await stageStill({
        projectId,
        image,
        origin: { ...ORIGIN, prompt },
        scratch,
        signal,
      })
      generated++
      return staged
    } catch (error) {
      if (!(error instanceof AppError) || error.code === "CANCELLED")
        throw error
      if (error.code === "EXTERNAL" || error.code === "UNAUTHORIZED") {
        if (!stopped) {
          logger.warn(
            { code: error.code, message: error.message, images: generator.id },
            "image generation failed, skipping the rest of tier 5"
          )
        }
        stopped = true
      }
      return null
    }
  }

  return {
    id: "stills",

    async matches({ project, scenes, onProgress }) {
      const matches: Match[] = scenes.map((scene) => {
        const key = `generated:${scene.id}`
        prompts.set(
          key,
          stillPrompt({ topic: project.brief.topic, visual: scene.visual })
        )
        return {
          key,
          sourceKey: key,
          tier: 5,
          kind: "still",
          sceneId: scene.id,
          startMs: 0,
          endMs: FOOTAGE.shotMaxMs,
          score: FOOTAGE.matchThreshold,
          origin: ORIGIN,
        }
      })
      onProgress(scenes.length, scenes.length)
      return { matches, skipped: false }
    },

    async fetch({ match, windows, projectId, scratch, signal }) {
      const prompt = prompts.get(match.sourceKey)
      if (!prompt) return null
      let asset = assets.get(match.sourceKey)
      if (!asset) {
        asset = stage(prompt, projectId, scratch, signal)
        assets.set(match.sourceKey, asset)
        asset.catch(() => assets.delete(match.sourceKey))
      }
      const staged = await asset
      if (!staged) return null
      return windows.map(() => ({ asset: staged, offsetMs: 0 }))
    },
  }
}
