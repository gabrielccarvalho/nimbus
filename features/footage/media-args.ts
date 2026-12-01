import { CAPTION_TOKENS, oklchToRgb } from "../captions/styles"
import { escapeFilterPath, seconds } from "../render/filtergraph"

const CAP_WIDTH = "scale='min(1920,iw)':-2"

const hexColor = (value: string) =>
  oklchToRgb(value)
    .map((n) => n.toString(16).toUpperCase().padStart(2, "0"))
    .join("")

export function cutArgs({
  input,
  startMs,
  endMs,
  output,
}: {
  input: string
  startMs: number
  endMs: number
  output: string
}): string[] {
  return [
    "-ss",
    seconds(startMs),
    "-t",
    seconds(endMs - startMs),
    "-i",
    input,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    `${CAP_WIDTH},fps=30,format=yuv420p`,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    output,
  ]
}

export function stillArgs({
  input,
  output,
}: {
  input: string
  output: string
}): string[] {
  return ["-i", input, "-vf", CAP_WIDTH, "-frames:v", "1", "-q:v", "3", output]
}

export function wrapCardLines(text: string, maxChars = 34, maxLines = 4) {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + 1 + word.length <= maxChars) {
      lines[lines.length - 1] = `${last} ${word}`
    } else {
      lines.push(word)
    }
  }
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  const words = kept[maxLines - 1]!.split(" ")
  while (words.length > 1 && `${words.join(" ")}…`.length > maxChars) {
    words.pop()
  }
  kept[maxLines - 1] = `${words.join(" ")}…`
  return kept
}

// expansion=none: narration may hold a "%", which drawtext would read as a
// placeholder.
export function titleCardArgs({
  textFile,
  font,
  output,
}: {
  textFile: string
  font: string
  output: string
}): string[] {
  const drawtext = [
    `drawtext=fontfile=${escapeFilterPath(font)}`,
    `textfile=${escapeFilterPath(textFile)}`,
    `fontcolor=0x${hexColor(CAPTION_TOKENS.background)}`,
    "fontsize=72",
    "line_spacing=18",
    "x=(w-text_w)/2",
    "y=(h-text_h)/2",
    "expansion=none",
  ].join(":")
  return [
    "-f",
    "lavfi",
    "-i",
    `color=c=0x${hexColor(CAPTION_TOKENS.foreground)}:s=1920x1080:d=1`,
    "-vf",
    drawtext,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    output,
  ]
}
