import type { LANGUAGE_CODES } from "../projects/schema"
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

export function pcmBytesAt(ms: number, sampleRate = VOICE_SAMPLE_RATE): number {
  return Math.round((ms * sampleRate) / 1000) * 2
}

export function narrationCharacters(text: string): number {
  return [...text].length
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

type Language = (typeof LANGUAGE_CODES)[number]

const UNSPACED_LANGUAGES: readonly Language[] = ["ja", "zh"]

function splitRange(
  characters: string[],
  from: number,
  to: number,
  language: Language
): Array<[number, number]> {
  const text = characters.slice(from, to).join("")
  const owner: number[] = []
  characters.slice(from, to).forEach((character, offset) => {
    for (let unit = 0; unit < character.length; unit++)
      owner.push(from + offset)
  })
  const ranges: Array<[number, number]> = []
  let leading = false
  for (const part of new Intl.Segmenter(language, {
    granularity: "word",
  }).segment(text)) {
    const first = owner[part.index] ?? from
    const last = (owner[part.index + part.segment.length - 1] ?? first) + 1
    const previous = ranges.at(-1)
    if (previous && (!part.isWordLike || leading)) {
      previous[1] = last
      leading = false
    } else {
      ranges.push([first, last])
      leading = !part.isWordLike
    }
  }
  return ranges
}

export function wordsFromAlignment(
  alignment: CharAlignment,
  offsetMs: number,
  durationMs: number,
  language: Language
): Word[] {
  const clamp = (ms: number) =>
    Math.round(Math.min(Math.max(ms, 0), durationMs))
  const shift = Math.round(offsetMs)
  const { characters } = alignment
  const tokens: Array<[number, number]> = []
  let from = -1
  characters.forEach((character, index) => {
    if (/^\s*$/.test(character)) {
      if (from >= 0) tokens.push([from, index])
      from = -1
    } else if (from < 0) from = index
  })
  if (from >= 0) tokens.push([from, characters.length])

  const ranges = UNSPACED_LANGUAGES.includes(language)
    ? tokens.flatMap(([a, z]) => splitRange(characters, a, z, language))
    : tokens

  return ranges.map(([a, z]) => {
    const startMs = clamp(alignment.startsMs[a] ?? 0)
    const lastEnd = alignment.endsMs[z - 1] ?? alignment.startsMs[z - 1] ?? 0
    return {
      text: characters.slice(a, z).join(""),
      startMs: shift + startMs,
      endMs: shift + Math.max(clamp(lastEnd), startMs),
      confidence: 1,
    }
  })
}

export function layoutScenes(
  clipBytes: readonly number[],
  pauseMs = SCENE_PAUSE_MS
): Array<{ startMs: number; endMs: number }> {
  const pause = silence(pauseMs).length
  let cursor = 0
  return clipBytes.map((bytes, index) => {
    if (index > 0) cursor += pause
    const startMs = pcmMs(cursor)
    cursor += bytes
    return { startMs, endMs: pcmMs(cursor) }
  })
}
