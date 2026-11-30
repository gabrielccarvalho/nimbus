import type { Word } from "../transcription/schema"

export const VOICE_SAMPLE_RATE = 24_000
export const SCENE_PAUSE_MS = 300
const ALIGNMENT_SLACK_MS = 50

export type CharAlignment = {
  characters: string[]
  startsMs: number[]
  endsMs: number[]
}

export function pcmMs(bytes: number, sampleRate = VOICE_SAMPLE_RATE): number {
  return Math.round((bytes / 2 / sampleRate) * 1000)
}

export function silence(ms: number, sampleRate = VOICE_SAMPLE_RATE): Buffer {
  return Buffer.alloc(Math.round((ms * sampleRate) / 1000) * 2)
}

export function evenAlignment(text: string, durationMs: number): CharAlignment {
  const characters = [...text]
  const count = characters.length
  const edge = (index: number) => Math.round((index * durationMs) / count)
  return {
    characters,
    startsMs: characters.map((_, index) => edge(index)),
    endsMs: characters.map((_, index) => edge(index + 1)),
  }
}

export function usableAlignment(
  alignment: CharAlignment | null,
  durationMs: number
): CharAlignment | null {
  if (!alignment) return null
  const { characters, startsMs, endsMs } = alignment
  const count = characters.length
  if (count === 0 || startsMs.length !== count || endsMs.length !== count) {
    return null
  }
  const limit = durationMs + ALIGNMENT_SLACK_MS
  for (let i = 0; i < count; i++) {
    const start = startsMs[i] ?? NaN
    const end = endsMs[i] ?? NaN
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    if (end < start || end > limit) return null
    if (i > 0 && start < (startsMs[i - 1] ?? NaN)) return null
  }
  return alignment
}

export function wordsFromAlignment(
  alignment: CharAlignment,
  offsetMs: number,
  durationMs: number
): Word[] {
  const clamp = (ms: number) =>
    Math.round(Math.min(Math.max(ms, 0), durationMs))
  const words: Word[] = []
  let text = ""
  let startMs = 0
  let endMs = 0
  const flush = () => {
    if (!text) return
    words.push({
      text,
      startMs: offsetMs + startMs,
      endMs: offsetMs + Math.max(endMs, startMs),
      confidence: 1,
    })
    text = ""
  }
  alignment.characters.forEach((character, index) => {
    const start = alignment.startsMs[index] ?? 0
    const end = alignment.endsMs[index] ?? start
    if (/^\s*$/.test(character)) {
      flush()
      return
    }
    if (!text) startMs = clamp(start)
    text += character
    endMs = clamp(end)
  })
  flush()
  return words
}

export function layoutScenes(
  durationsMs: readonly number[],
  pauseMs = SCENE_PAUSE_MS
): Array<{ startMs: number; endMs: number }> {
  let cursor = 0
  return durationsMs.map((duration, index) => {
    const startMs = index === 0 ? 0 : cursor + pauseMs
    cursor = startMs + duration
    return { startMs, endMs: cursor }
  })
}
