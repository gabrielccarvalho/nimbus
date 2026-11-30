import { describe, expect, it } from "vitest"

import { detectOverlayRect, type GrayFrame } from "./border-heuristic"
import { combineDetection, webcamFromFace } from "./detection"
import {
  coverCrop,
  FRAMES,
  fitRectToAspect,
  gameplayBox,
  gameplaySlotAspect,
  planLayout,
  refitGameplay,
  toPixels,
  withDetection,
} from "./geometry"
import {
  FULL_FRAME,
  needsWebcam,
  renderableLayout,
  startingLayout,
} from "./schema"

function frame(
  width: number,
  height: number,
  seed: number,
  box?: [number, number, number, number]
): GrayFrame {
  const data = new Uint8ClampedArray(width * height)
  let s = seed
  for (let i = 0; i < data.length; i++) {
    s = (s * 16807) % 2147483647
    data[i] = 40 + (s % 120)
  }
  if (box) {
    const [bx, by, bw, bh] = box
    for (let y = by; y < by + bh; y++) {
      for (let x = bx; x < bx + bw; x++) {
        const border =
          x === bx || x === bx + bw - 1 || y === by || y === by + bh - 1
        data[y * width + x] = border ? 255 : 0
      }
    }
  }
  return { data, width, height }
}

function outline(
  f: GrayFrame,
  [bx, by, bw, bh]: [number, number, number, number],
  gapEvery: number
) {
  const data = f.data as Uint8ClampedArray
  const set = (x: number, y: number, i: number) => {
    if (i % gapEvery !== 0) data[y * f.width + x] = 255
  }
  for (let x = bx; x < bx + bw; x++) {
    set(x, by, x)
    set(x, by + bh - 1, x)
  }
  for (let y = by; y < by + bh; y++) {
    set(bx, y, y)
    set(bx + bw - 1, y, y)
  }
}

describe("detectOverlayRect", () => {
  it("finds a static bordered box over changing content", () => {
    const frames = [1, 2, 3, 4, 5, 6].map((seed) =>
      frame(160, 90, seed, [118, 63, 34, 20])
    )
    const found = detectOverlayRect(frames)!
    expect(found.score).toBeGreaterThan(0.8)
    expect(found.rect.x).toBeCloseTo(118 / 160, 1)
    expect(found.rect.y).toBeCloseTo(63 / 90, 1)
    expect(found.rect.w).toBeCloseTo(34 / 160, 1)
    expect(found.rect.h).toBeCloseTo(20 / 90, 1)
  })

  it("ignores a larger static outline elsewhere in the frame", () => {
    const frames = [1, 2, 3, 4, 5, 6].map((seed) => {
      const f = frame(160, 120, seed, [6, 88, 40, 26])
      outline(f, [50, 6, 80, 70], 7)
      return f
    })
    const found = detectOverlayRect(frames)!
    expect(found.rect.x).toBeCloseTo(6 / 160, 1)
    expect(found.rect.y).toBeCloseTo(88 / 120, 1)
  })

  it("finds nothing convincing in pure noise", () => {
    const found = detectOverlayRect(
      [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => frame(160, 90, seed))
    )
    expect(found?.score ?? 0).toBeLessThan(0.6)
  })

  it("handles no frames", () => {
    expect(detectOverlayRect([])).toBeNull()
  })
})

describe("combineDetection", () => {
  const border = { rect: { x: 0.78, y: 0.77, w: 0.2, h: 0.2 }, score: 0.92 }
  const face = { x: 0.85, y: 0.8, w: 0.05, h: 0.09 }

  it("trusts a border with a face inside it", () => {
    expect(
      combineDetection({
        border,
        faces: [face],
        frameCount: 8,
        frameAspect: 16 / 9,
      })
    ).toMatchObject({
      mode: "cam-top",
      webcamRect: border.rect,
      confidence: 0.92,
    })
  })

  it("keeps a strong border without a face at lower confidence", () => {
    expect(
      combineDetection({
        border,
        faces: [],
        frameCount: 8,
        frameAspect: 16 / 9,
      })
    ).toMatchObject({
      mode: "cam-top",
      confidence: 0.74,
    })
  })

  it("builds a webcam rect around a steady face when there's no border", () => {
    const result = combineDetection({
      border: null,
      faces: Array(6).fill(face),
      frameCount: 8,
      frameAspect: 16 / 9,
    })
    expect(result.mode).toBe("cam-top")
    expect(result.webcamRect!.x + result.webcamRect!.w).toBeLessThanOrEqual(1)
    expect(result.confidence).toBeCloseTo(0.65)
  })

  it("falls back to blur fill when unsure", () => {
    expect(
      combineDetection({
        border: { ...border, score: 0.4 },
        faces: [face],
        frameCount: 8,
        frameAspect: 16 / 9,
      })
    ).toMatchObject({ mode: "no-cam-blur-fill" })
  })

  it("keeps face-based rects inside the frame", () => {
    const rect = webcamFromFace({ x: 0.97, y: 0.0, w: 0.04, h: 0.06 }, 16 / 9)
    expect(rect.x + rect.w).toBeLessThanOrEqual(1)
    expect(rect.y).toBeGreaterThanOrEqual(0)
  })
})

const base = {
  webcamRect: null,
  gameplayRect: FULL_FRAME,
  gameplayFocusX: 0.5,
}

describe("layout geometry", () => {
  it("covers a 4:3 source to a horizontal frame", () => {
    const fill = { ...base, mode: "no-cam-fill" as const }
    expect(planLayout(fill, 1440, 1080, FRAMES.horizontal)).toMatchObject({
      mode: "no-cam-fill",
      crop: { x: 0, y: 134, w: 1440, h: 810 },
    })
  })

  it("converts to even pixels inside the frame", () => {
    expect(
      toPixels({ x: 0.7833, y: 0.7704, w: 0.2, h: 0.2 }, 1920, 1080)
    ).toEqual({
      x: 1502,
      y: 832,
      w: 384,
      h: 216,
    })
    expect(
      toPixels({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 }, 1921, 1081)
    ).toMatchObject({ w: 192, h: 108 })
  })

  it("cover-crops with a horizontal focus", () => {
    const region = { x: 0, y: 0, w: 2560, h: 1080 }
    expect(coverCrop(region, 1080 / 1248, 0)).toEqual({
      x: 0,
      y: 0,
      w: 934,
      h: 1080,
    })
    expect(coverCrop(region, 1080 / 1248, 1)).toEqual({
      x: 1626,
      y: 0,
      w: 934,
      h: 1080,
    })
    expect(coverCrop({ x: 0, y: 0, w: 384, h: 216 }, 1080 / 960)).toEqual({
      x: 70,
      y: 0,
      w: 242,
      h: 216,
    })
    expect(coverCrop({ x: 10, y: 10, w: 384, h: 216 }, 4)).toEqual({
      x: 10,
      y: 70,
      w: 384,
      h: 96,
    })
  })

  it("plans cam-top, split and blur-fill layouts", () => {
    const camTop = planLayout(
      {
        webcamRect: { x: 0.78, y: 0.77, w: 0.2, h: 0.2 },
        gameplayRect: FULL_FRAME,
        gameplayFocusX: 0.5,
        mode: "cam-top",
      },
      1920,
      1080
    )
    expect(camTop).toMatchObject({
      mode: "cam-top",
      regions: [
        { name: "top", outHeight: 672 },
        { name: "bottom", outHeight: 1248, crop: { y: 0, h: 1080, w: 934 } },
      ],
    })
    expect(
      planLayout(
        {
          webcamRect: null,
          gameplayRect: FULL_FRAME,
          gameplayFocusX: 0.5,
          mode: "cam-top",
        },
        1920,
        1080
      )
    ).toMatchObject({
      mode: "no-cam-blur-fill",
      foreground: { w: 1080, h: 606 },
    })
  })

  it("puts the webcam at the bottom when asked", () => {
    const plan = planLayout(
      {
        webcamRect: { x: 0.78, y: 0.77, w: 0.2, h: 0.2 },
        gameplayRect: FULL_FRAME,
        gameplayFocusX: 0.5,
        mode: "cam-top",
        camPosition: "bottom",
      },
      1920,
      1080
    )
    expect(plan).toMatchObject({
      regions: [
        { name: "top", content: "gameplay", outHeight: 1248 },
        { name: "bottom", content: "webcam", outHeight: 672 },
      ],
    })
  })

  it("fits tall sources inside the frame in blur-fill", () => {
    const blur = { ...base, mode: "no-cam-blur-fill" as const }
    expect(planLayout(blur, 1080, 2400)).toMatchObject({
      foreground: { w: 864, h: 1920 },
    })
    expect(planLayout(blur, 1080, 1920)).toMatchObject({
      foreground: { w: 1080, h: 1920 },
    })
  })

  it("fills the frame with a 9:16 gameplay crop that follows the focus", () => {
    const fill = { ...base, mode: "no-cam-fill" as const }
    expect(planLayout({ ...fill, gameplayFocusX: 0.5 }, 1440, 1080)).toEqual({
      mode: "no-cam-fill",
      crop: { x: 416, y: 0, w: 606, h: 1080 },
    })
    expect(
      planLayout({ ...fill, gameplayFocusX: 0 }, 1440, 1080)
    ).toMatchObject({ crop: { x: 0 } })
    expect(
      planLayout({ ...fill, gameplayFocusX: 1 }, 1440, 1080)
    ).toMatchObject({ crop: { x: 834 } })
  })
})

describe("gameplay box", () => {
  const cam = { x: 0.7, y: 0.7, w: 0.25, h: 0.25 }
  const gameplayRect = { x: 0.05, y: 0.1, w: 0.8, h: 0.7 }
  const W = 2560
  const H = 1080

  it("has a slot aspect per mode", () => {
    expect(gameplaySlotAspect("cam-top")).toBeCloseTo(1080 / 1248)
    expect(gameplaySlotAspect("split-50")).toBeCloseTo(1080 / 960)
    expect(gameplaySlotAspect("no-cam-fill")).toBeCloseTo(1080 / 1920)
    expect(gameplaySlotAspect("no-cam-blur-fill")).toBeNull()
  })

  const planCrop = (
    layout: Parameters<typeof planLayout>[0],
    w: number,
    h: number
  ) => {
    const plan = planLayout(layout, w, h)
    return plan.mode === "no-cam-fill"
      ? plan.crop
      : "regions" in plan
        ? plan.regions.find((r) => r.content === "gameplay")!.crop
        : null
  }

  it("derives the planned gameplay crop for an unfitted rect", () => {
    for (const mode of ["cam-top", "split-50", "no-cam-fill"] as const) {
      const layout = {
        ...base,
        mode,
        webcamRect: cam,
        gameplayRect,
        gameplayFocusX: 0.2,
      }
      const box = gameplayBox(layout, W, H)!
      expect(toPixels(box, W, H)).toEqual(planCrop(layout, W, H))
    }
  })

  it("is a fixed point once the box is committed", () => {
    for (const [w, h] of [
      [1920, 1080],
      [2560, 1080],
      [1280, 720],
      [3840, 1600],
    ] as const) {
      for (const mode of ["cam-top", "split-50", "no-cam-fill"] as const) {
        const layout = {
          ...base,
          mode,
          webcamRect: cam,
          gameplayRect,
          gameplayFocusX: 0.2,
        }
        const first = gameplayBox(layout, w, h)!
        let box = first
        for (let i = 0; i < 40; i++) {
          box = gameplayBox(
            { ...layout, gameplayRect: box, gameplayFocusX: 0.5 },
            w,
            h
          )!
        }
        expect(box).toEqual(first)
      }
    }
  })

  it("is null for blur-fill and for webcam modes without a webcam", () => {
    expect(gameplayBox({ ...base, mode: "no-cam-blur-fill" }, W, H)).toBeNull()
    expect(gameplayBox({ ...base, mode: "cam-top" }, W, H)).toBeNull()
  })

  it("fits a rect to a pixel aspect inside the frame", () => {
    const aspect = 1080 / 1248
    const fitted = fitRectToAspect(
      { x: 0.3, y: 0.2, w: 0.3, h: 0.5 },
      aspect,
      W,
      H
    )
    expect((fitted.w * W) / (fitted.h * H)).toBeCloseTo(aspect)
    expect(fitted.x).toBeGreaterThanOrEqual(0)
    expect(fitted.y).toBeGreaterThanOrEqual(0)
    expect(fitted.x + fitted.w).toBeLessThanOrEqual(1 + 1e-9)
    expect(fitted.y + fitted.h).toBeLessThanOrEqual(1 + 1e-9)
    expect(fitted.w * W * fitted.h * H).toBeCloseTo(0.3 * W * 0.5 * H)
  })

  it("shrinks to fit and clamps against the edges", () => {
    const wide = fitRectToAspect({ x: 0, y: 0, w: 1, h: 1 }, 4, W, H)
    expect((wide.w * W) / (wide.h * H)).toBeCloseTo(4)
    expect(wide.x + wide.w).toBeLessThanOrEqual(1 + 1e-9)
    expect(wide.y + wide.h).toBeLessThanOrEqual(1 + 1e-9)
    const edge = fitRectToAspect({ x: 0.9, y: 0.4, w: 0.1, h: 0.2 }, 1, W, H)
    expect(edge.x + edge.w).toBeLessThanOrEqual(1 + 1e-9)
  })

  it("leaves an untouched layout's crop alone on a mode switch", () => {
    const untouched = {
      ...base,
      mode: "cam-top" as const,
      webcamRect: cam,
    }
    const split = {
      ...untouched,
      mode: "split-50" as const,
      ...refitGameplay(untouched, "split-50", 1920, 1080),
    }
    expect(planCrop(split, 1920, 1080)).toEqual(
      planCrop({ ...untouched, mode: "split-50" }, 1920, 1080)
    )
    const fill = {
      ...untouched,
      mode: "no-cam-fill" as const,
      ...refitGameplay(untouched, "no-cam-fill", 1920, 1080),
    }
    const back = {
      ...fill,
      mode: "cam-top" as const,
      ...refitGameplay(fill, "cam-top", 1920, 1080),
    }
    expect(planCrop(back, 1920, 1080)).toEqual(planCrop(untouched, 1920, 1080))
  })

  it("refits an edited box around its centre inside the frame", () => {
    const layout = {
      ...base,
      mode: "cam-top" as const,
      webcamRect: cam,
      gameplayRect: fitRectToAspect(
        { x: 0.6, y: 0.4, w: 0.3, h: 0.5 },
        1080 / 1248,
        W,
        H
      ),
    }
    const box = gameplayBox(layout, W, H)!
    const refit = refitGameplay(layout, "split-50", W, H)
    const next = refit.gameplayRect
    expect(refit.gameplayFocusX).toBe(0.5)
    expect((next.w * W) / (next.h * H)).toBeCloseTo(1080 / 960)
    expect(next.w * next.h).toBeCloseTo(box.w * box.h)
    expect(next.x + next.w / 2).toBeCloseTo(box.x + box.w / 2)
    expect(next.y + next.h / 2).toBeCloseTo(box.y + box.h / 2)
    expect(next.x).toBeGreaterThanOrEqual(0)
    expect(next.y).toBeGreaterThanOrEqual(0)
    expect(next.x + next.w).toBeLessThanOrEqual(1 + 1e-9)
    expect(next.y + next.h).toBeLessThanOrEqual(1 + 1e-9)
    expect(
      gameplayBox({ ...layout, mode: "split-50", ...refit }, W, H)
    ).toEqual(next)
  })

  it("keeps a full-height box full height", () => {
    const untouched = { ...base, mode: "cam-top" as const, webcamRect: cam }
    const layout = {
      ...untouched,
      gameplayRect: gameplayBox(untouched, W, H)!,
    }
    const { gameplayRect: next } = refitGameplay(layout, "split-50", W, H)
    expect(next.h).toBeCloseTo(1)
    expect((next.w * W) / (next.h * H)).toBeCloseTo(1080 / 960)
  })

  it("leaves the rect alone without a box", () => {
    const blur = { ...base, mode: "no-cam-blur-fill" as const, gameplayRect }
    expect(refitGameplay(blur, "no-cam-fill", W, H)).toEqual({
      gameplayRect,
      gameplayFocusX: 0.5,
    })
    const fill = { ...base, mode: "no-cam-fill" as const, gameplayRect }
    expect(refitGameplay(fill, "no-cam-blur-fill", W, H)).toEqual({
      gameplayRect,
      gameplayFocusX: 0.5,
    })
  })
})

describe("clip layouts", () => {
  const defaults = { mode: "split-50", camPosition: "bottom" } as const

  it("starts a clip from the workspace default, waiting for its webcam", () => {
    const layout = startingLayout(defaults, { landscape: true })
    expect(layout).toEqual({
      webcamRect: null,
      gameplayRect: FULL_FRAME,
      gameplayFocusX: 0.5,
      mode: "split-50",
      camPosition: "bottom",
    })
    expect(needsWebcam(layout)).toBe(true)
  })

  it("starts a portrait recording as a blurred fill", () => {
    const layout = startingLayout(defaults, { landscape: false })
    expect(layout.mode).toBe("no-cam-blur-fill")
    expect(needsWebcam(layout)).toBe(false)
  })

  it("fills with gameplay until the webcam is marked", () => {
    const waiting = startingLayout(defaults, { landscape: true })
    expect(renderableLayout(waiting).mode).toBe("no-cam-fill")
    const marked = {
      ...waiting,
      webcamRect: { x: 0.7, y: 0.7, w: 0.25, h: 0.25 },
    }
    expect(renderableLayout(marked)).toBe(marked)
  })

  const found = {
    webcamRect: { x: 0.7, y: 0.65, w: 0.28, h: 0.3 },
    gameplayRect: { x: 0.2, y: 0, w: 0.6, h: 1 },
    gameplayFocusX: 0.5,
    mode: "cam-top" as const,
    camPosition: "top" as const,
  }

  it("keeps the clip's webcam mode and position when the webcam is found", () => {
    const start = startingLayout(defaults, { landscape: true })
    const next = withDetection(start, found, 1920, 1080)
    expect(next.mode).toBe("split-50")
    expect(next.camPosition).toBe("bottom")
    expect(next.webcamRect).toEqual(found.webcamRect)
    expect(needsWebcam(next)).toBe(false)
  })

  it("falls back to a fit layout when no webcam is found", () => {
    const start = startingLayout(defaults, { landscape: true })
    const next = withDetection(
      start,
      { ...FULL_LAYOUT_NONE, camPosition: "top" },
      1920,
      1080
    )
    expect(next.mode).toBe("no-cam-blur-fill")
    expect(next.camPosition).toBe("bottom")
  })
})

const FULL_LAYOUT_NONE = {
  webcamRect: null,
  gameplayRect: FULL_FRAME,
  gameplayFocusX: 0.5,
  mode: "no-cam-blur-fill" as const,
}
