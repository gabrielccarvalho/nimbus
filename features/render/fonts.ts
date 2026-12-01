import { existsSync } from "node:fs"
import path from "node:path"

import {
  CAPTION_FONT_IDS,
  CAPTION_FONTS,
  scriptFontFor,
  type CaptionFontId,
} from "../captions/styles"

export const SCRIPT_FONT_MISSING_MESSAGE =
  "This video needs the Japanese, Korean or Chinese caption font. Run pnpm fonts:cjk on the server."

export const CAPTION_FONTS_DIR = path.resolve(process.cwd(), "assets/fonts")

export const ICON_FONT_PATH = path.resolve(
  process.cwd(),
  "assets/icons/Phosphor-Bold.ttf"
)

export const captionFontPath = (id: CaptionFontId) =>
  path.join(CAPTION_FONTS_DIR, CAPTION_FONTS[id].file)

export const installedCaptionFonts = (): CaptionFontId[] =>
  CAPTION_FONT_IDS.filter((id) => existsSync(captionFontPath(id)))

export function scriptFontPath(language: string | null | undefined) {
  const font = scriptFontFor(language)
  return font ? path.join(CAPTION_FONTS_DIR, font.file) : null
}

export function scriptFontInstalled(language: string | null | undefined) {
  const file = scriptFontPath(language)
  return file !== null && existsSync(file)
}
