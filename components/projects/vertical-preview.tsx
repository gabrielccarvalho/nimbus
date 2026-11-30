"use client"

import * as React from "react"

import { useVideoPlayer } from "@/components/ui/video-player"
import { frameAt } from "@/features/effects/frame"
import type { Effect } from "@/features/effects/schema"
import { FRAMES, type OutputFrame } from "@/features/layout/geometry"
import type { LayoutInput } from "@/features/layout/schema"
import { cn } from "@/lib/utils"

const PREVIEW_HEIGHT = 480
const NO_EFFECTS: readonly Effect[] = []

function drawPreview(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  layout: LayoutInput,
  effects: readonly Effect[],
  tMs: number,
  frame: OutputFrame
) {
  const context = canvas.getContext("2d")
  if (!context || !video.videoWidth) return
  const scale = canvas.width / frame.width
  const { regions } = frameAt(
    layout,
    { width: video.videoWidth, height: video.videoHeight },
    effects,
    tMs,
    frame
  )
  context.fillStyle = "#000"
  context.fillRect(0, 0, canvas.width, canvas.height)
  for (const { crop, dest, blur } of regions) {
    context.filter = blur ? "blur(6px) brightness(0.85)" : "none"
    context.drawImage(
      video,
      crop.x,
      crop.y,
      crop.w,
      crop.h,
      dest.x * scale,
      dest.y * scale,
      dest.w * scale,
      dest.h * scale
    )
  }
  context.filter = "none"
}

export function VerticalPreviewCanvas({
  layout,
  effects = NO_EFFECTS,
  frame = FRAMES.vertical,
  className,
  style,
  ...props
}: Omit<React.ComponentProps<"canvas">, "width" | "height"> & {
  layout: LayoutInput
  effects?: readonly Effect[]
  frame?: OutputFrame
}) {
  const { activeVideo, activeIndex, currentMs } = useVideoPlayer()
  const canvasRef = React.useRef<HTMLCanvasElement>(null)

  React.useEffect(() => {
    const video = activeVideo()
    const canvas = canvasRef.current
    if (!video || !canvas) return
    const draw = () =>
      drawPreview(canvas, video, layout, effects, currentMs, frame)
    draw()
    video.addEventListener("loadeddata", draw)
    video.addEventListener("seeked", draw)
    return () => {
      video.removeEventListener("loadeddata", draw)
      video.removeEventListener("seeked", draw)
    }
  }, [activeVideo, activeIndex, layout, effects, currentMs, frame])

  return (
    <canvas
      ref={canvasRef}
      width={Math.round((PREVIEW_HEIGHT * frame.width) / frame.height)}
      height={PREVIEW_HEIGHT}
      className={cn("w-full bg-black", className)}
      style={{ aspectRatio: `${frame.width} / ${frame.height}`, ...style }}
      {...props}
    />
  )
}
