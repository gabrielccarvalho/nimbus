import { COMPOSE } from "../ai/compose-config"
import type { VoicedScene } from "../ai/schema"
import { partSourceAt, type ClipPart } from "../clips/parts"
import type { Word } from "../transcription/schema"
import { NO_SIGNALS, planEffects } from "./planner"
import type { Beat, ClipEffects } from "./schema"

export function narrationBeats(input: {
  scenes: readonly VoicedScene[]
  onScreen: ReadonlySet<string>
  words: readonly Word[]
  parts: readonly ClipPart[]
  still: (assetId: string) => boolean
}): Beat[] {
  const beats: Beat[] = []
  let lastSpacedMs = -Infinity
  for (const scene of input.scenes) {
    const ms =
      input.words.find(
        (word) => word.startMs >= scene.startMs && word.startMs < scene.endMs
      )?.startMs ?? scene.startMs
    const { assetId } = partSourceAt(input.parts, ms)
    if (assetId !== undefined && input.still(assetId)) continue
    const onScreen = input.onScreen.has(scene.sceneId)
    if (!onScreen && ms - lastSpacedMs < COMPOSE.beatGapMs) continue
    beats.push({ ms, kind: "weird" })
    if (!onScreen) lastSpacedMs = ms
  }
  return beats
}

export function narrationEffects(
  beats: readonly Beat[],
  durationMs: number
): ClipEffects {
  const events = planEffects({
    startMs: 0,
    endMs: durationMs,
    hasWebcam: false,
    signals: NO_SIGNALS,
    beats,
    zoomScale: COMPOSE.zoomScale,
  })
  return { events: events.slice(0, COMPOSE.maxEffects), edited: false }
}
