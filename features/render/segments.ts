import type { ClipPart } from "../clips/parts"
import { coverCrop, toPixels, type OutputFrame } from "../layout/geometry"
import { FULL_FRAME } from "../layout/schema"
import { seconds, videoEncoderArgs, type Encoder } from "./filtergraph"

export const SEGMENT_FPS = 30

const SEGMENT_CRF = 18
const STEREO_48K = "aformat=sample_rates=48000:channel_layouts=stereo"

// Every part becomes a segment of the same size, rate and audio layout, so
// the concat demuxer can join files that started out different.
export function segmentArgs({
  input,
  part,
  source,
  frame,
  encoder,
  output,
}: {
  input: string
  part: ClipPart
  source: { width: number; height: number; hasAudio: boolean }
  frame: OutputFrame
  encoder: Encoder
  output: string
}) {
  const length = seconds(part.endMs - part.startMs)
  const crop = coverCrop(
    toPixels(FULL_FRAME, source.width, source.height),
    frame.width / frame.height
  )
  const video = [
    `[0:v]crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`,
    `scale=${frame.width}:${frame.height}`,
    "setpts=PTS-STARTPTS",
    `fps=${SEGMENT_FPS}`,
    "setsar=1",
    "format=yuv420p[v]",
  ].join(",")
  const audio = source.hasAudio
    ? `[0:a]${STEREO_48K},apad,atrim=end=${length}[a]`
    : `[1:a]atrim=end=${length}[a]`
  return [
    "-ss",
    seconds(part.startMs),
    "-t",
    length,
    "-i",
    input,
    ...(source.hasAudio
      ? []
      : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
    "-filter_complex",
    `${video};${audio}`,
    "-map",
    "[v]",
    "-map",
    "[a]",
    ...videoEncoderArgs(encoder, SEGMENT_CRF),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    output,
  ]
}

// Without a duration the demuxer places each file by its container length,
// which runs a frame past a part that isn't whole frames, and every part
// after it drifts later.
export function concatList(
  segments: readonly { file: string; durationMs: number }[]
) {
  return segments
    .map(
      ({ file, durationMs }) =>
        `file '${file.replace(/'/g, "'\\''")}'\nduration ${seconds(durationMs)}\n`
    )
    .join("")
}
