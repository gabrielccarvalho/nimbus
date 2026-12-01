import { readFile } from "node:fs/promises"
import path from "node:path"

import {
  captionStyleOverridesSchema,
  SCRIPT_FONTS,
} from "@/features/captions/styles"
import { CAPTION_FONTS_DIR, captionFontPath } from "@/features/render/fonts"
import { AppError } from "@/lib/errors"
import { errorResponse } from "@/lib/http/responses"

function fontFile(slug: string) {
  const caption = captionStyleOverridesSchema.shape.font.safeParse(slug)
  if (caption.success) return captionFontPath(caption.data)
  const script = Object.values(SCRIPT_FONTS).find((font) => font.slug === slug)
  return script ? path.join(CAPTION_FONTS_DIR, script.file) : null
}

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/fonts/[font]">
) {
  try {
    const file = fontFile((await ctx.params).font)
    if (!file) throw new AppError("NOT_FOUND", "Font not found")
    const data = await readFile(file).catch(() => {
      throw new AppError("NOT_FOUND", "Font not installed")
    })
    return new Response(data, {
      headers: {
        "Content-Type": file.endsWith(".otf") ? "font/otf" : "font/ttf",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    return errorResponse(error, { route: "fonts" })
  }
}
