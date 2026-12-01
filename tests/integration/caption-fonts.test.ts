import { spawnSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { GET } from "@/app/api/fonts/[font]/route"
import { buildAss } from "@/features/captions/ass"
import { buildCaptionPages } from "@/features/captions/pages"
import { resolveCaptionStyle, SCRIPT_FONTS } from "@/features/captions/styles"
import { CAPTION_FONTS_DIR, scriptFontInstalled } from "@/features/render/fonts"
import { getEnv } from "@/lib/env"

const LANGUAGES = ["ja", "ko", "zh"] as const
const installed = LANGUAGES.every(scriptFontInstalled)
const SAMPLES = { ja: "日本語の字幕", ko: "한국어 자막", zh: "中文字幕" }

const fetchFont = (font: string) =>
  GET(new Request(`http://localhost/api/fonts/${font}`), {
    params: Promise.resolve({ font }),
  })

describe("GET /api/fonts/[font]", () => {
  it.skipIf(!installed)("serves the pinned CJK files", async () => {
    for (const font of Object.values(SCRIPT_FONTS)) {
      const response = await fetchFont(font.slug)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("font/otf")
      expect((await response.arrayBuffer()).byteLength).toBe(font.bytes)
    }
  })

  it("serves nothing outside its list", async () => {
    for (const font of [
      "NotoSansJP-Bold.otf",
      "../../package.json",
      "..%2F..%2Fpackage.json",
      "noto",
    ]) {
      expect((await fetchFont(font)).status).toBe(404)
    }
  })
})

describe("libass", () => {
  it.skipIf(!installed)(
    "finds each CJK font in the fonts directory by the family the ASS names",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "nimbus-ass-"))
      try {
        for (const language of LANGUAGES) {
          const pages = buildCaptionPages(
            [{ text: SAMPLES[language], startMs: 0, endMs: 900 }],
            1000
          )
          await writeFile(
            path.join(dir, `${language}.ass`),
            buildAss({
              lanes: [{ baseline: 0.8, pages }],
              style: resolveCaptionStyle({ presetId: "punch" }),
              language,
            })
          )
          const { stderr } = spawnSync(
            getEnv().FFMPEG_PATH,
            [
              "-hide_banner",
              "-v",
              "debug",
              "-f",
              "lavfi",
              "-i",
              "color=c=gray:s=1080x1920:d=1",
              "-vf",
              `subtitles=${language}.ass:fontsdir=${CAPTION_FONTS_DIR}`,
              "-frames:v",
              "1",
              "-f",
              "null",
              "-",
            ],
            { cwd: dir }
          )
          const font = SCRIPT_FONTS[language]
          expect(stderr.toString()).toContain(
            `fontselect: (${font.fontFamily}, 700, 0) -> ${font.file.replace(".otf", "")}, 0,`
          )
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})
