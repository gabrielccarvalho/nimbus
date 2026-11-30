import {
  AI_MAX_SEARCH_TERMS,
  AI_NARRATION_MAX,
  AI_VISUAL_MAX,
  type Scene,
} from "./schema"
import type { LANGUAGE_CODES } from "../projects/schema"

type Language = (typeof LANGUAGE_CODES)[number]
type SpeechUnit = "word" | "char"

export const SPEECH_RATES: Record<
  Language,
  { unit: SpeechUnit; perMinute: number }
> = {
  en: { unit: "word", perMinute: 150 },
  pt: { unit: "word", perMinute: 140 },
  es: { unit: "word", perMinute: 155 },
  fr: { unit: "word", perMinute: 145 },
  de: { unit: "word", perMinute: 125 },
  it: { unit: "word", perMinute: 145 },
  ru: { unit: "word", perMinute: 120 },
  ko: { unit: "word", perMinute: 115 },
  ja: { unit: "char", perMinute: 350 },
  zh: { unit: "char", perMinute: 260 },
}

const ON_TARGET_BAND = 0.1
const GO_MAX_MINUTES = 20
const GO_PLAN_SLACK = 1.1

export function speechUnits(text: string, language: Language): number {
  if (SPEECH_RATES[language].unit === "char") {
    return text.replace(/\s/g, "").length
  }
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

export function narrationMs(text: string, language: Language): number {
  return Math.round(
    (speechUnits(text, language) / SPEECH_RATES[language].perMinute) * 60_000
  )
}

export function scriptMs(scenes: Scene[], language: Language): number {
  return scenes.reduce(
    (total, scene) => total + narrationMs(scene.narration, language),
    0
  )
}

export function targetUnits(
  lengthMinutes: number,
  language: Language
): { unit: SpeechUnit; count: number } {
  const { unit, perMinute } = SPEECH_RATES[language]
  return { unit, count: lengthMinutes * perMinute }
}

export function lengthVerdict(
  estimateMs: number,
  targetMs: number
): "on_target" | "over" | "under" {
  if (estimateMs > targetMs * (1 + ON_TARGET_BAND)) return "over"
  if (estimateMs < targetMs * (1 - ON_TARGET_BAND)) return "under"
  return "on_target"
}

export function splitScene(
  scenes: Scene[],
  index: number,
  at: number,
  makeId: () => string = () => crypto.randomUUID()
): Scene[] {
  const scene = scenes[index]
  if (!scene) return scenes
  const text = scene.narration
  let caret = Math.min(Math.max(at, 0), text.length)
  if (/[\uDC00-\uDFFF]/.test(text.charAt(caret)) && caret > 0) caret--
  const first = text.slice(0, caret).trim()
  const second = text.slice(caret).trim()
  if (!first || !second) return scenes
  const tail: Scene = { ...scene, id: makeId(), narration: second }
  delete tail.onScreenText
  return [
    ...scenes.slice(0, index),
    { ...scene, narration: first },
    tail,
    ...scenes.slice(index + 1),
  ]
}

export function mergeScenes(scenes: Scene[], index: number): Scene[] {
  const first = scenes[index]
  const second = scenes[index + 1]
  if (!first || !second) return scenes
  const merged: Scene = {
    ...first,
    narration: `${first.narration} ${second.narration}`.trim(),
    visual: `${first.visual} ${second.visual}`.trim(),
    searchTerms: [
      ...new Set([...first.searchTerms, ...second.searchTerms]),
    ].slice(0, AI_MAX_SEARCH_TERMS),
  }
  const onScreenText = first.onScreenText || second.onScreenText
  if (onScreenText) merged.onScreenText = onScreenText
  return [...scenes.slice(0, index), merged, ...scenes.slice(index + 2)]
}

export function mergeTooLong(
  scenes: Scene[],
  index: number
): "narration" | "visual" | null {
  const [merged] = mergeScenes(scenes.slice(index, index + 2), 0)
  if (!merged || !scenes[index + 1]) return null
  if (merged.narration.length > AI_NARRATION_MAX) return "narration"
  if (merged.visual.length > AI_VISUAL_MAX) return "visual"
  return null
}

export function moveScene(scenes: Scene[], from: number, to: number): Scene[] {
  if (!scenes[from] || to < 0 || to >= scenes.length || from === to) {
    return scenes
  }
  const next = [...scenes]
  const [scene] = next.splice(from, 1)
  if (scene) next.splice(to, 0, scene)
  return next
}

export function removeScene(scenes: Scene[], index: number): Scene[] {
  if (scenes.length <= 1 || !scenes[index]) return scenes
  return scenes.filter((_, i) => i !== index)
}

export function goMaxMinutes(planMaxMinutes: number | null): number {
  if (!planMaxMinutes) return GO_MAX_MINUTES
  return Math.min(
    GO_MAX_MINUTES,
    Number((planMaxMinutes * GO_PLAN_SLACK).toFixed(1))
  )
}

export function scriptProblem(
  scenes: Scene[],
  language: Language,
  limits: { maxMinutes: number }
): string | null {
  if (scenes.some((scene) => !scene.narration.trim())) {
    return "Every scene needs narration"
  }
  const minutes = scriptMs(scenes, language) / 60_000
  if (minutes < 1 || minutes > limits.maxMinutes) {
    return `The script runs about ${Number(minutes.toFixed(1))} min. Keep it between 1 and ${Number(limits.maxMinutes.toFixed(1))} minutes.`
  }
  return null
}
