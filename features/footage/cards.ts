import { z } from "zod"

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
// assets/fonts/Phosphor-Bold.ttf.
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

// Oxanium has Latin only, so cards are designed for Latin-script briefs.
export const CARD_LANGUAGES: readonly string[] = [
  "en",
  "pt",
  "es",
  "fr",
  "de",
  "it",
]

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

const CARD_SCRIPT =
  /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u
const PICTOGRAPH = /\p{Extended_Pictographic}/u

const layoutTexts = (layout: CardLayout) => {
  switch (layout.kind) {
    case "number":
      return [layout.value, layout.label]
    case "quote":
      return [layout.text, layout.source]
    case "icon":
      return [layout.title, layout.subtitle]
    case "comparison":
      return [
        layout.title,
        layout.left.label,
        layout.left.value,
        layout.right.label,
        layout.right.value,
      ]
  }
}

export const cardFontsRender = (layout: CardLayout) =>
  layoutTexts(layout).every(
    (value) => !value || (CARD_SCRIPT.test(value) && !PICTOGRAPH.test(value))
  )
