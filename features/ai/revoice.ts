import { overlaysInClip } from "../captions/overlay"
import { captionsInClip } from "../captions/pages"
import {
  CLIP_PART_MIN_MS,
  clipParts,
  partStarts,
  storedParts,
  type ClipPart,
} from "../clips/parts"
import type { ClipEdit } from "../clips/schema"
import { normalizeEffects } from "../effects/schema"
import { fitTimeline, type ShotTarget } from "../footage/timeline"
import { musicInClip } from "../music/schema"
import type { Word } from "../transcription/schema"
import type { VoicedScene } from "./schema"

type Span = { startMs: number; endMs: number }

const length = (span: Span) => span.endMs - span.startMs

export function spliceTimeline({
  scenes,
  words,
  sceneId,
  sceneMs,
  sceneWords,
}: {
  scenes: readonly VoicedScene[]
  words: readonly Word[]
  sceneId: string
  sceneMs: number
  sceneWords: readonly Word[]
}): {
  scenes: VoicedScene[]
  words: Word[]
  atMs: number
  deltaMs: number
  durationMs: number
} {
  const scene = scenes.find((each) => each.sceneId === sceneId)
  if (!scene) throw new Error(`Scene ${sceneId} isn't voiced`)
  const atMs = scene.endMs
  const deltaMs = sceneMs - length(scene)
  const shift = <T extends Span>(span: T): T => ({
    ...span,
    startMs: span.startMs + deltaMs,
    endMs: span.endMs + deltaMs,
  })
  const next = scenes.map((each) =>
    each.sceneId === sceneId
      ? { ...each, endMs: each.startMs + sceneMs }
      : each.startMs >= atMs
        ? shift(each)
        : { ...each }
  )
  return {
    scenes: next,
    words: [
      ...words.filter((word) => word.startMs < scene.startMs),
      ...sceneWords.map((word) => ({
        ...word,
        startMs: word.startMs + scene.startMs,
        endMs: word.endMs + scene.startMs,
      })),
      ...words.filter((word) => word.startMs >= atMs).map(shift),
    ],
    atMs,
    deltaMs,
    durationMs: next.at(-1)?.endMs ?? 0,
  }
}

// The re-voiced scene's shots keep their share of it; later shots move with it.
export function shiftShots<T extends Span>(
  shots: readonly T[],
  scene: Span,
  deltaMs: number
): T[] {
  const ratio = (length(scene) + deltaMs) / length(scene)
  const move = (ms: number) =>
    ms >= scene.endMs
      ? ms + deltaMs
      : ms <= scene.startMs
        ? ms
        : Math.round(scene.startMs + (ms - scene.startMs) * ratio)
  return shots.map((shot) => ({
    ...shot,
    startMs: move(shot.startMs),
    endMs: move(shot.endMs),
  }))
}

function shiftItems<T extends Span>(
  items: readonly T[],
  atMs: number,
  deltaMs: number
): T[] {
  return items.flatMap((item) => {
    if (item.startMs >= atMs) {
      return [
        {
          ...item,
          startMs: item.startMs + deltaMs,
          endMs: item.endMs + deltaMs,
        },
      ]
    }
    if (item.endMs <= atMs) return [item]
    const endMs = item.endMs + deltaMs
    return endMs > item.startMs ? [{ ...item, endMs }] : []
  })
}

// The part that ends the scene takes the difference; a cut longer than it
// comes out of the parts before it. A part left under CLIP_PART_MIN_MS gives
// its time to the one before it (or, first, to the one after).
function shiftedTargets(
  parts: readonly ClipPart[],
  atMs: number,
  deltaMs: number
): ShotTarget[] | null {
  if (parts.some((part) => !part.shotId || !part.assetId)) return null
  const starts = partStarts(parts)
  const lengths = parts.map(length)
  const found = parts.findIndex(
    (part, i) => starts[i]! < atMs && atMs <= starts[i]! + length(part)
  )
  const at = found < 0 ? parts.length - 1 : found
  lengths[at]! += deltaMs
  for (let i = at; i > 0 && lengths[i]! < 0; i--) {
    lengths[i - 1]! += lengths[i]!
    lengths[i] = 0
  }
  const targets: ShotTarget[] = []
  let leadMs = 0
  parts.forEach((part, i) => {
    const targetMs = leadMs + Math.max(0, lengths[i]!)
    const previous = targets.at(-1)
    if (targetMs < CLIP_PART_MIN_MS && previous) previous.targetMs += targetMs
    else if (targetMs < CLIP_PART_MIN_MS && i < parts.length - 1)
      leadMs = targetMs
    else {
      targets.push({
        shotId: part.shotId!,
        pick: {
          assetId: part.assetId!,
          startMs: part.startMs,
          endMs: part.endMs,
        },
        targetMs,
      })
      leadMs = 0
    }
  })
  return targets
}

export function shiftClipEdit(
  edit: ClipEdit,
  atMs: number,
  deltaMs: number,
  durationOf: (assetId: string) => number
): ClipEdit {
  const before = clipParts(edit)
  const targets = shiftedTargets(before, atMs, deltaMs)
  const parts = (targets && fitTimeline(targets, durationOf)) ?? [...before]
  const stored = storedParts(parts)
  const range = { startMs: 0, endMs: stored.endMs - stored.startMs }
  const { captionOverrides, effects, audioMix } = edit
  return {
    ...edit,
    ...stored,
    captionOverrides: {
      ...captionOverrides,
      pages: [],
      added: captionsInClip(
        shiftItems(captionOverrides.added, atMs, deltaMs),
        range.endMs
      ),
      lanes: captionOverrides.lanes.map((lane) => ({
        ...lane,
        captions: captionsInClip(
          shiftItems(lane.captions, atMs, deltaMs),
          range.endMs
        ),
      })),
    },
    textOverlays: overlaysInClip(
      shiftItems(edit.textOverlays, atMs, deltaMs),
      range.endMs
    ),
    effects: effects && {
      ...effects,
      events: normalizeEffects(
        shiftItems(effects.events, atMs, deltaMs),
        range
      ),
    },
    audioMix: musicInClip(
      audioMix && {
        ...audioMix,
        music: shiftItems(audioMix.music, atMs, deltaMs),
      },
      range.endMs
    ),
  }
}
