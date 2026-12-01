import { z } from "zod"

import { SCRIPT_FONTS } from "../captions/styles"
import { CARD_FONT_METRICS } from "./card-glyphs"

export const CARD_ICONS = [
  "trophy",
  "chart-line-up",
  "clock",
  "calendar",
  "game-controller",
  "users",
  "currency-dollar",
  "warning",
  "lightning",
  "map-pin",
  "star",
  "question",
  "sword",
  "globe",
] as const
export type CardIcon = (typeof CARD_ICONS)[number]

// From src/bold/style.css of @phosphor-icons/web 2.1.2, the version of
// assets/icons/Phosphor-Bold.ttf.
export const CARD_ICON_CODEPOINTS: Record<CardIcon, string> = {
  trophy: "\ue67e",
  "chart-line-up": "\ue156",
  clock: "\ue19a",
  calendar: "\ue108",
  "game-controller": "\ue26e",
  users: "\ue4d6",
  "currency-dollar": "\ue550",
  warning: "\ue4e0",
  lightning: "\ue2de",
  "map-pin": "\ue316",
  star: "\ue46a",
  question: "\ue3e8",
  sword: "\ue5ba",
  globe: "\ue288",
}

// Oxanium has no Cyrillic and Russian has no script font of its own.
export const CARD_LANGUAGES: readonly string[] = [
  "en",
  "pt",
  "es",
  "fr",
  "de",
  "it",
  "ja",
  "ko",
  "zh",
]

export type CardFontSet = "latin" | keyof typeof SCRIPT_FONTS

export function cardFontSet(language: string): CardFontSet {
  const prefix = language.split(/[-_]/)[0]!.toLowerCase()
  return Object.hasOwn(SCRIPT_FONTS, prefix)
    ? (prefix as keyof typeof SCRIPT_FONTS)
    : "latin"
}

// The first code point card-glyphs.ts measures by its set's `wide` advance.
export const CARD_WIDE_FROM = 0x2e80

export const cardText = (value: string) =>
  value
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (/\s/u.test(char) ? " " : ""))
    .replace(/\s+/gu, " ")
    .trim()

const text = (min: number, max: number) =>
  z.string().transform(cardText).pipe(z.string().min(min).max(max))

const optionalText = (max: number) =>
  z
    .string()
    .transform(cardText)
    .pipe(z.string().max(max))
    .transform((value) => value || null)
    .nullable()

const side = z.object({ label: text(1, 24), value: text(1, 12) })

export const cardLayoutSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("number"),
    value: text(1, 10),
    label: text(1, 60),
  }),
  z.object({
    kind: z.literal("quote"),
    text: text(1, 140),
    source: optionalText(40),
  }),
  z.object({
    kind: z.literal("icon"),
    icon: z.enum(CARD_ICONS),
    title: text(1, 48),
    subtitle: optionalText(80),
  }),
  z.object({
    kind: z.literal("comparison"),
    title: optionalText(48),
    left: side,
    right: side,
  }),
])
export type CardLayout = z.infer<typeof cardLayoutSchema>

export function cardFields(layout: CardLayout): Record<string, string | null> {
  switch (layout.kind) {
    case "number":
      return { value: layout.value, label: layout.label }
    case "quote":
      return { text: layout.text, source: layout.source }
    case "icon":
      return {
        icon: CARD_ICON_CODEPOINTS[layout.icon],
        title: layout.title,
        subtitle: layout.subtitle,
      }
    case "comparison":
      return {
        title: layout.title,
        "left.label": layout.left.label,
        "left.value": layout.left.value,
        "right.label": layout.right.label,
        "right.value": layout.right.value,
      }
  }
}

export function inRanges(
  ranges: readonly (readonly [number, number])[],
  code: number
) {
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end] = ranges[mid]!
    if (code < start) high = mid - 1
    else if (code > end) low = mid + 1
    else return true
  }
  return false
}

export const cardDraws = (set: CardFontSet, code: number) =>
  inRanges(CARD_FONT_METRICS[set].ranges, code)

export const cardFontsRender = (
  layout: CardLayout,
  set: CardFontSet = "latin"
) =>
  Object.entries(cardFields(layout)).every(
    ([key, value]) =>
      key === "icon" ||
      !value ||
      [...value].every((char) => cardDraws(set, char.codePointAt(0)!))
  )
