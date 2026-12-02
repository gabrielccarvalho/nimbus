import { overlaysInClip } from "../captions/overlay"
import { captionsInClip } from "../captions/pages"
import {
  CLIP_PART_MIN_MS,
  clipParts,
  partsDuration,
  partStarts,
  storedParts,
  type ClipPart,
} from "../clips/parts"
import type { ClipEdit } from "../clips/schema"
import { normalizeEffects } from "../effects/schema"
import { fitTimeline, type ShotTarget } from "../footage/timeline"
import { narrationMusic } from "../music/narration"
import {
  MAX_MUSIC_CLIPS,
  MIN_MUSIC_MS,
  musicInClip,
  type MusicClip,
} from "../music/schema"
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

// Inside the re-voiced scene times keep their share of it; after it they move
// with it.
function sceneMover(scene: Span, deltaMs: number) {
  const ratio = (length(scene) + deltaMs) / length(scene)
  return (ms: number) =>
    ms >= scene.endMs
      ? ms + deltaMs
      : ms <= scene.startMs
        ? ms
        : Math.round(scene.startMs + (ms - scene.startMs) * ratio)
}

export function shiftShots<T extends Span>(
  shots: readonly T[],
  scene: Span,
  deltaMs: number
): T[] {
  return moveItems(shots, sceneMover(scene, deltaMs))
}

function moveItems<T extends Span>(
  items: readonly T[],
  move: (ms: number) => number
): T[] {
  return items.flatMap((item) => {
    const startMs = move(item.startMs)
    const endMs = move(item.endMs)
    return endMs > startMs ? [{ ...item, startMs, endMs }] : []
  })
}

const MUSIC_FIELDS = Object.keys({
  trackId: true,
  startMs: true,
  endMs: true,
  inMs: true,
  db: true,
  fadeInMs: true,
  fadeOutMs: true,
  lane: true,
} satisfies Record<keyof MusicClip, true>) as (keyof MusicClip)[]

const sameMusic = (a: readonly MusicClip[], b: readonly MusicClip[]) =>
  a.length === b.length &&
  a.every((clip, i) =>
    MUSIC_FIELDS.every((field) => clip[field] === b[i]![field])
  )

// Compose's untouched bed is laid again for the new length. Otherwise each
// lane's back-to-back copies stay back to back, a copy never runs past its
// track, and music that reached the clip's end still does, its fade-out last.
function moveMusic(
  music: readonly MusicClip[],
  move: (ms: number) => number,
  lengths: { fromMs: number; toMs: number },
  trackMs: (trackId: string) => number | undefined
): MusicClip[] {
  const first = music[0]
  const firstMs = first && trackMs(first.trackId)
  if (first && firstMs !== undefined) {
    const track = { id: first.trackId, durationMs: firstMs }
    if (sameMusic(music, narrationMusic(track, lengths.fromMs).music)) {
      return narrationMusic(track, lengths.toMs).music
    }
  }
  const room = (clip: MusicClip) =>
    (trackMs(clip.trackId) ?? Infinity) - clip.inMs
  const moved: MusicClip[] = []
  for (const lane of new Set(music.map((clip) => clip.lane))) {
    const clips = music
      .filter((clip) => clip.lane === lane)
      .toSorted((a, b) => a.startMs - b.startMs)
    let previous: { from: MusicClip; to: MusicClip } | undefined
    for (const clip of clips) {
      const startMs =
        previous && previous.from.endMs === clip.startMs
          ? previous.to.endMs
          : move(clip.startMs)
      const endMs =
        startMs + Math.min(room(clip), move(clip.endMs) - move(clip.startMs))
      if (endMs - startMs < MIN_MUSIC_MS) {
        previous = undefined
        continue
      }
      const next = { ...clip, startMs, endMs }
      moved.push(next)
      previous = { from: clip, to: next }
    }
    if (!previous || previous.from.endMs < lengths.fromMs) continue
    const tail = moved.pop()!
    const copyMs = trackMs(tail.trackId) ?? Infinity
    const copies = [
      {
        ...tail,
        endMs: Math.min(lengths.toMs, tail.startMs + room(tail)),
      },
    ]
    for (
      let end = copies[0]!.endMs;
      lengths.toMs - end >= MIN_MUSIC_MS &&
      copyMs >= MIN_MUSIC_MS &&
      moved.length + copies.length < MAX_MUSIC_CLIPS;
      end = copies.at(-1)!.endMs
    ) {
      copies.push({
        ...tail,
        startMs: end,
        endMs: Math.min(lengths.toMs, end + copyMs),
        inMs: 0,
        fadeInMs: 0,
      })
    }
    moved.push(
      ...copies.map((clip, i) =>
        i < copies.length - 1 ? { ...clip, fadeOutMs: 0 } : clip
      )
    )
  }
  return moved.toSorted((a, b) => a.startMs - b.startMs)
}

// The part that ends the scene takes the difference; a cut longer than it
// comes out of the parts before it. A part left under CLIP_PART_MIN_MS gives
// its time to the one before it (or, first, to the one after). A scene that
// ends past the clip leaves the parts alone.
function shiftedTargets(
  parts: readonly ClipPart[],
  atMs: number,
  deltaMs: number
): ShotTarget[] | null {
  if (parts.some((part) => !part.shotId || !part.assetId)) return null
  const starts = partStarts(parts)
  const lengths = parts.map(length)
  const at = parts.findIndex(
    (part, i) => starts[i]! < atMs && atMs <= starts[i]! + length(part)
  )
  if (at >= 0) lengths[at]! += deltaMs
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

// Null when the parts can't be refit to the new length.
export function shiftClipEdit(
  edit: ClipEdit,
  scene: Span,
  deltaMs: number,
  durationOf: (assetId: string) => number,
  trackMs: (trackId: string) => number | undefined = () => undefined
): ClipEdit | null {
  const before = clipParts(edit)
  const targets = shiftedTargets(before, scene.endMs, deltaMs)
  const parts = targets && fitTimeline(targets, durationOf)
  if (!parts) return null
  const stored = storedParts(parts)
  const fromMs = partsDuration(before)
  const toMs = stored.endMs - stored.startMs
  const move = sceneMover(scene, deltaMs)
  const { captionOverrides, effects, audioMix } = edit
  return {
    ...edit,
    ...stored,
    captionOverrides: {
      ...captionOverrides,
      pages: [],
      added: captionsInClip(moveItems(captionOverrides.added, move), toMs),
      lanes: captionOverrides.lanes.map((lane) => ({
        ...lane,
        captions: captionsInClip(moveItems(lane.captions, move), toMs),
      })),
    },
    textOverlays: overlaysInClip(moveItems(edit.textOverlays, move), toMs),
    effects: effects && {
      ...effects,
      events: normalizeEffects(moveItems(effects.events, move), {
        startMs: 0,
        endMs: toMs,
      }),
    },
    audioMix: musicInClip(
      audioMix && {
        ...audioMix,
        music: moveMusic(audioMix.music, move, { fromMs, toMs }, trackMs),
      },
      toMs
    ),
  }
}
