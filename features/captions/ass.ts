import {
  OVERLAY_MARGIN_X,
  OVERLAY_TOP_Y,
  overlayFontSize,
  type TextOverlay,
} from "./overlay"
import { FRAMES } from "../layout/geometry"
import type { CaptionLane, CaptionPage } from "./pages"
import {
  assColor,
  captionFace,
  scriptFontFor,
  type CaptionStyle,
} from "./styles"

export function assTime(ms: number) {
  const cs = Math.max(0, Math.round(ms / 10))
  const h = Math.floor(cs / 360_000)
  const m = Math.floor((cs % 360_000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${h}:${pad(m)}:${pad(s)}.${pad(c)}`
}

export function escapeAssText(text: string) {
  return text
    .replace(/\\/g, "＼")
    .replace(/\{/g, "｛")
    .replace(/\}/g, "｝")
    .replace(/\r?\n/g, " ")
}

function pageText(
  page: CaptionPage,
  style: CaptionStyle,
  active: number
): string {
  const highlight = `{\\c${assColor(style.highlightColor)}}`
  const reset = `{\\c${assColor(style.text)}}`
  const lines: string[] = []
  let index = 0
  for (const count of page.lines) {
    const words: string[] = []
    for (let i = 0; i < count; i++, index++) {
      const raw = page.words[index]!.text
      const text = escapeAssText(style.uppercase ? raw.toUpperCase() : raw)
      words.push(
        style.highlight && index === active
          ? `${highlight}${text}${reset}`
          : text
      )
    }
    lines.push(words.join(" "))
  }
  return lines.join("\\N")
}

export type AssOverlay = Pick<
  TextOverlay,
  "text" | "position" | "startMs" | "endMs"
>

export function buildAss({
  lanes,
  style,
  overlays = [],
  width = FRAMES.vertical.width,
  height = FRAMES.vertical.height,
  language,
}: {
  lanes: readonly CaptionLane[]
  style: CaptionStyle
  overlays?: readonly AssOverlay[]
  width?: number
  height?: number
  language?: string | null
}) {
  const { fontFamily } = captionFace(style, language)
  // Requests the bold weight so a host's regular cut of the same family can't win.
  const bold = scriptFontFor(language) ? -1 : 0
  const borderStyle = style.box ? 3 : 1
  const outlineColor = style.box
    ? assColor(style.outlineColor, 0.75)
    : assColor(style.outlineColor)
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${fontFamily},${style.fontSize},${assColor(style.text)},${assColor(style.highlightColor)},${outlineColor},${assColor(style.outlineColor, 0.6)},${bold},0,0,0,100,100,0,0,${borderStyle},${style.outline},${style.shadow},2,60,60,0,1`,
    ...(overlays.length > 0
      ? [
          `Style: Title,${fontFamily},${overlayFontSize(style)},${assColor("background")},${assColor("background")},${assColor("foreground")},${assColor("foreground", 0.6)},-1,0,0,0,100,100,0,0,1,8,0,8,${OVERLAY_MARGIN_X},${OVERLAY_MARGIN_X},${OVERLAY_TOP_Y},1`,
        ]
      : []),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ]
  const events: string[] = []
  lanes.forEach(({ baseline, pages }, lane) => {
    events.push(
      ...laneEvents(
        pages,
        style,
        lane,
        `{\\an2\\pos(${Math.round(width / 2)},${Math.round(baseline * height)})}`
      )
    )
  })
  overlays.forEach((overlay) => {
    const tags = overlay.position === "center" ? "{\\an5\\q0}" : "{\\q0}"
    events.push(
      `Dialogue: ${Math.max(1, lanes.length)},${assTime(overlay.startMs)},${assTime(overlay.endMs)},Title,,0,0,0,,${tags}${escapeAssText(overlay.text)}`
    )
  })
  return `${[...header, ...events].join("\n")}\n`
}

function laneEvents(
  pages: readonly CaptionPage[],
  style: CaptionStyle,
  layer: number,
  position: string
) {
  const events: string[] = []
  for (const page of pages) {
    const cuts = [page.startMs]
    if (style.highlight) {
      for (const word of page.words) {
        if (word.startMs > cuts.at(-1)! && word.startMs < page.endMs)
          cuts.push(word.startMs)
      }
    }
    cuts.push(page.endMs)
    for (let i = 0; i < cuts.length - 1; i++) {
      const start = cuts[i]!
      const end = cuts[i + 1]!
      if (assTime(end) === assTime(start)) continue
      let active = -1
      page.words.forEach((word, w) => {
        if (word.startMs <= start) active = w
      })
      events.push(
        `Dialogue: ${layer},${assTime(start)},${assTime(end)},Caption,,0,0,0,,${position}${pageText(page, style, active)}`
      )
    }
  }
  return events
}
