import {
  usesWebcam,
  type LayoutInput,
  type LayoutMode,
  type Rect,
  type WebcamLayoutMode,
} from "./schema"
import type { ClipFormat } from "../clips/schema"

export type OutputFrame = { width: number; height: number }

export const FRAMES: Record<ClipFormat, OutputFrame> = {
  vertical: { width: 1080, height: 1920 },
  horizontal: { width: 1920, height: 1080 },
}

export const OUTPUT_WIDTH = FRAMES.vertical.width
export const OUTPUT_HEIGHT = FRAMES.vertical.height

export const SPLIT_HEIGHTS: Record<WebcamLayoutMode, [number, number]> = {
  "cam-top": [672, 1248],
  "split-50": [960, 960],
}

export function splitHeights(
  mode: WebcamLayoutMode,
  frame: OutputFrame = FRAMES.vertical
): [number, number] {
  const cam = even((SPLIT_HEIGHTS[mode][0] * frame.height) / OUTPUT_HEIGHT)
  return [cam, frame.height - cam]
}

export type PixelRect = { x: number; y: number; w: number; h: number }

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2)
const evenFloor = (n: number) => Math.max(0, Math.floor(n / 2) * 2)

export function toPixels(rect: Rect, width: number, height: number): PixelRect {
  const x = evenFloor(rect.x * width)
  const y = evenFloor(rect.y * height)
  return {
    x,
    y,
    w: Math.min(even(rect.w * width), evenFloor(width - x)),
    h: Math.min(even(rect.h * height), evenFloor(height - y)),
  }
}

export function coverCrop(
  region: PixelRect,
  aspect: number,
  focusX = 0.5
): PixelRect {
  if (region.w / region.h > aspect) {
    const w = Math.min(region.w, even(region.h * aspect))
    const slack = region.w - w
    return {
      x: region.x + evenFloor(slack * focusX),
      y: region.y,
      w,
      h: region.h,
    }
  }
  const h = Math.min(region.h, even(region.w / aspect))
  return {
    x: region.x,
    y: region.y + evenFloor((region.h - h) / 2),
    w: region.w,
    h,
  }
}

export type LayoutRegion = {
  name: "top" | "bottom"
  content: "webcam" | "gameplay"
  crop: PixelRect
  outHeight: number
}

export type LayoutPlan =
  | {
      mode: "no-cam-blur-fill"
      background: PixelRect
      foreground: { w: number; h: number }
    }
  | { mode: "no-cam-fill"; crop: PixelRect }
  | { mode: WebcamLayoutMode; regions: [LayoutRegion, LayoutRegion] }

export function planLayout(
  layout: LayoutInput,
  width: number,
  height: number,
  frame: OutputFrame = FRAMES.vertical
): LayoutPlan {
  const full = { x: 0, y: 0, w: evenFloor(width), h: evenFloor(height) }
  if (layout.mode === "no-cam-fill") {
    return {
      mode: "no-cam-fill",
      crop: coverCrop(
        toPixels(layout.gameplayRect, width, height),
        frame.width / frame.height,
        layout.gameplayFocusX
      ),
    }
  }
  if (!usesWebcam(layout.mode) || !layout.webcamRect) {
    const scale = Math.min(frame.width / width, frame.height / height)
    return {
      mode: "no-cam-blur-fill",
      background: coverCrop(full, frame.width / frame.height),
      foreground: { w: even(width * scale), h: even(height * scale) },
    }
  }
  const [camHeight, gameplayHeight] = splitHeights(layout.mode, frame)
  const cam = {
    content: "webcam" as const,
    crop: coverCrop(
      toPixels(layout.webcamRect, width, height),
      frame.width / camHeight
    ),
    outHeight: camHeight,
  }
  const gameplay = {
    content: "gameplay" as const,
    crop: coverCrop(
      toPixels(layout.gameplayRect, width, height),
      frame.width / gameplayHeight,
      layout.gameplayFocusX
    ),
    outHeight: gameplayHeight,
  }
  return {
    mode: layout.mode,
    regions:
      layout.camPosition === "bottom"
        ? [
            { name: "top", ...gameplay },
            { name: "bottom", ...cam },
          ]
        : [
            { name: "top", ...cam },
            { name: "bottom", ...gameplay },
          ],
  }
}

export function gameplaySlotAspect(mode: LayoutMode): number | null {
  if (mode === "no-cam-blur-fill") return null
  if (mode === "no-cam-fill") return OUTPUT_WIDTH / OUTPUT_HEIGHT
  return OUTPUT_WIDTH / SPLIT_HEIGHTS[mode][1]
}

function fitsAspect(rect: Rect, aspect: number, width: number, height: number) {
  return Math.abs((rect.w * width) / (rect.h * height) / aspect - 1) <= 0.01
}

export function gameplayBox(
  layout: LayoutInput,
  width: number,
  height: number
): Rect | null {
  const plan = planLayout(layout, width, height)
  const crop =
    plan.mode === "no-cam-fill"
      ? plan.crop
      : "regions" in plan
        ? plan.regions.find((r) => r.content === "gameplay")?.crop
        : undefined
  if (!crop) return null
  const aspect = gameplaySlotAspect(layout.mode)!
  const stored = layout.gameplayRect
  if (fitsAspect(stored, aspect, width, height)) return stored
  return {
    x: crop.x / width,
    y: crop.y / height,
    w: crop.w / width,
    h: crop.h / height,
  }
}

export function fitRectToAspect(
  rect: Rect,
  aspect: number,
  width: number,
  height: number
): Rect {
  const area = rect.w * width * rect.h * height
  const pixelW = Math.sqrt(area * aspect)
  const pixelH = pixelW / aspect
  const scale = Math.min(1, width / pixelW, height / pixelH)
  const w = (pixelW * scale) / width
  const h = (pixelH * scale) / height
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
  return {
    x: clamp(rect.x + rect.w / 2 - w / 2, 1 - w),
    y: clamp(rect.y + rect.h / 2 - h / 2, 1 - h),
    w,
    h,
  }
}

export function refitGameplay(
  layout: LayoutInput,
  mode: LayoutMode,
  width: number,
  height: number
): Pick<LayoutInput, "gameplayRect" | "gameplayFocusX"> {
  const unchanged = {
    gameplayRect: layout.gameplayRect,
    gameplayFocusX: layout.gameplayFocusX,
  }
  const oldAspect = gameplaySlotAspect(layout.mode)
  const aspect = gameplaySlotAspect(mode)
  const box = gameplayBox(layout, width, height)
  if (
    !box ||
    !oldAspect ||
    !aspect ||
    !fitsAspect(layout.gameplayRect, oldAspect, width, height)
  ) {
    return unchanged
  }
  const largest = Math.min(width, height * oldAspect)
  const full = box.w * width >= largest * 0.99
  return {
    gameplayRect: fitRectToAspect(
      full
        ? { x: box.x + box.w / 2 - 0.5, y: box.y + box.h / 2 - 0.5, w: 1, h: 1 }
        : box,
      aspect,
      width,
      height
    ),
    gameplayFocusX: 0.5,
  }
}

export function withDetection(
  layout: LayoutInput,
  detection: LayoutInput,
  width: number,
  height: number
): LayoutInput {
  const detected: LayoutInput = {
    webcamRect: detection.webcamRect,
    gameplayRect: detection.gameplayRect,
    gameplayFocusX: detection.gameplayFocusX,
    mode: detection.mode,
    camPosition: layout.camPosition,
  }
  if (!usesWebcam(detected.mode) || !usesWebcam(layout.mode)) return detected
  return {
    ...detected,
    mode: layout.mode,
    ...refitGameplay(detected, layout.mode, width, height),
  }
}
