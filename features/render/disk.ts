import { FRAMES, type OutputFrame } from "../layout/geometry"

const VERTICAL_BITRATE_BPS = 8_000_000
const pixelsOf = (frame: OutputFrame) => frame.width * frame.height
const AUDIO_BITRATE_BPS = 160_000

export function estimateRenderBytes(
  durationMs: number,
  frame: OutputFrame = FRAMES.vertical
) {
  const video =
    VERTICAL_BITRATE_BPS * (pixelsOf(frame) / pixelsOf(FRAMES.vertical))
  return Math.ceil(((video + AUDIO_BITRATE_BPS) / 8) * (durationMs / 1000))
}
