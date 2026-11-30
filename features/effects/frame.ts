import {
  coverCrop,
  FRAMES,
  planLayout,
  toPixels,
  type OutputFrame,
} from "../layout/geometry"
import { usesWebcam, type LayoutInput } from "../layout/schema"
import type { Effect } from "./schema"

type ShakeIntensity = Extract<Effect, { kind: "shake" }>["intensity"]

const ZOOM_EASE_MS = 150

export const SHAKE_SCALE = { light: 1.06, strong: 1.12 } satisfies Record<
  ShakeIntensity,
  number
>

const SHAKE_AMPLITUDE = { light: 0.03, strong: 0.06 } satisfies Record<
  ShakeIntensity,
  number
>
// Stays below Nyquist for a ~30 fps render.
const SHAKE_HZ = 12
const SHAKE_RADIANS_PER_MS = (2 * Math.PI * SHAKE_HZ) / 1000

export type FloatRect = { x: number; y: number; w: number; h: number }
export type FrameRegion = { crop: FloatRect; dest: FloatRect; blur?: true }
export type Frame = { regions: FrameRegion[] }

type Planned = FrameRegion & { zoomable: boolean }

const fullOutput = (frame: OutputFrame) => ({
  x: 0,
  y: 0,
  w: frame.width,
  h: frame.height,
})

const clamp = (n: number, min: number, max: number) =>
  Math.min(Math.max(n, min), max)

export function activeEffect<K extends Effect["kind"]>(
  events: readonly Effect[],
  kind: K,
  tMs: number
) {
  let found: Extract<Effect, { kind: K }> | undefined
  for (const event of events) {
    if (event.kind !== kind || event.startMs > tMs || tMs >= event.endMs)
      continue
    if (!found || (event.lane ?? 0) < (found.lane ?? 0))
      found = event as Extract<Effect, { kind: K }>
  }
  return found
}

function baseRegions(
  layout: LayoutInput,
  source: { width: number; height: number },
  frame: OutputFrame = FRAMES.vertical
): Planned[] {
  const plan = planLayout(layout, source.width, source.height, frame)
  if (plan.mode === "no-cam-fill") {
    return [{ crop: plan.crop, dest: fullOutput(frame), zoomable: true }]
  }
  if (plan.mode === "no-cam-blur-fill") {
    const { w, h } = plan.foreground
    return [
      {
        crop: plan.background,
        dest: fullOutput(frame),
        blur: true,
        zoomable: false,
      },
      {
        crop: { x: 0, y: 0, w: source.width, h: source.height },
        dest: {
          x: Math.floor((frame.width - w) / 2),
          y: Math.floor((frame.height - h) / 2),
          w,
          h,
        },
        zoomable: true,
      },
    ]
  }
  const [top, bottom] = plan.regions
  return [
    {
      crop: top.crop,
      dest: { x: 0, y: 0, w: frame.width, h: top.outHeight },
      zoomable: top.content === "gameplay",
    },
    {
      crop: bottom.crop,
      dest: { x: 0, y: top.outHeight, w: frame.width, h: bottom.outHeight },
      zoomable: bottom.content === "gameplay",
    },
  ]
}

export function zoomRegion(
  layout: LayoutInput,
  source: { width: number; height: number },
  frame: OutputFrame = FRAMES.vertical
): FloatRect {
  const crop = baseRegions(layout, source, frame).find(
    (region) => region.zoomable
  )?.crop
  if (!crop) return { x: 0, y: 0, w: 1, h: 1 }
  return {
    x: crop.x / source.width,
    y: crop.y / source.height,
    w: crop.w / source.width,
    h: crop.h / source.height,
  }
}

function zoomScale(
  zoom: Extract<Effect, { kind: "zoom" }>,
  tMs: number
): number {
  const ramp = Math.min(
    1,
    (tMs - zoom.startMs) / ZOOM_EASE_MS,
    (zoom.endMs - tMs) / ZOOM_EASE_MS
  )
  return 1 + (zoom.scale - 1) * ramp
}

function zoomCrop(
  crop: FloatRect,
  scale: number,
  focus: { x: number; y: number }
): FloatRect {
  const w = crop.w / scale
  const h = crop.h / scale
  return {
    x: clamp(crop.x + focus.x * crop.w - w / 2, crop.x, crop.x + crop.w - w),
    y: clamp(crop.y + focus.y * crop.h - h / 2, crop.y, crop.y + crop.h - h),
    w,
    h,
  }
}

function shakeCrop(
  crop: FloatRect,
  shake: Extract<Effect, { kind: "shake" }>,
  tMs: number
): FloatRect {
  const progress = (tMs - shake.startMs) / (shake.endMs - shake.startMs)
  const amplitude = SHAKE_AMPLITUDE[shake.intensity] * (1 - progress)
  const angle = tMs * SHAKE_RADIANS_PER_MS
  const w = crop.w / SHAKE_SCALE[shake.intensity]
  const h = crop.h / SHAKE_SCALE[shake.intensity]
  const x = crop.x + (crop.w - w) / 2 + amplitude * w * Math.sin(angle)
  const y = crop.y + (crop.h - h) / 2 + amplitude * h * Math.cos(angle + 0.7)
  return {
    x: clamp(x, crop.x, crop.x + crop.w - w),
    y: clamp(y, crop.y, crop.y + crop.h - h),
    w,
    h,
  }
}

function focusRegion(
  layout: LayoutInput,
  source: { width: number; height: number },
  events: readonly Effect[],
  tMs: number,
  frame: OutputFrame
): Planned | undefined {
  const focus = activeEffect(events, "focus", tMs)
  if (!focus || !usesWebcam(layout.mode) || !layout.webcamRect) return
  const game = focus.target === "game"
  return {
    crop: coverCrop(
      toPixels(
        game ? layout.gameplayRect : layout.webcamRect,
        source.width,
        source.height
      ),
      frame.width / frame.height,
      game ? layout.gameplayFocusX : undefined
    ),
    dest: fullOutput(frame),
    zoomable: game,
  }
}

export function frameAt(
  layout: LayoutInput,
  source: { width: number; height: number },
  events: readonly Effect[],
  tMs: number,
  frame: OutputFrame = FRAMES.vertical
): Frame {
  const shake = activeEffect(events, "shake", tMs)
  const zoom = activeEffect(events, "zoom", tMs)
  const focus = focusRegion(layout, source, events, tMs, frame)
  return {
    regions: (focus ? [focus] : baseRegions(layout, source, frame)).map(
      ({ zoomable, ...region }) => {
        const zoomed =
          zoom && zoomable
            ? zoomCrop(region.crop, zoomScale(zoom, tMs), zoom.focus)
            : region.crop
        return {
          ...region,
          crop: shake ? shakeCrop(zoomed, shake, tMs) : zoomed,
        }
      }
    ),
  }
}

export function zoomFocusAt(
  layout: LayoutInput,
  source: { width: number; height: number },
  events: readonly Effect[],
  tMs: number,
  point: { x: number; y: number },
  frame: OutputFrame = FRAMES.vertical
): { x: number; y: number } {
  const focus = focusRegion(layout, source, events, tMs, frame)
  const planned = focus?.zoomable ? [focus] : baseRegions(layout, source, frame)
  const index = planned.findIndex((region) => region.zoomable)
  const gameplay = planned[index]
  if (!gameplay) return { x: 0.5, y: 0.5 }
  const { crop, dest } =
    focus && !focus.zoomable
      ? gameplay
      : frameAt(layout, source, events, tMs, frame).regions[index]!
  const sourceX = crop.x + ((point.x - dest.x) / dest.w) * crop.w
  const sourceY = crop.y + ((point.y - dest.y) / dest.h) * crop.h
  return {
    x: clamp((sourceX - gameplay.crop.x) / gameplay.crop.w, 0, 1),
    y: clamp((sourceY - gameplay.crop.y) / gameplay.crop.h, 0, 1),
  }
}
