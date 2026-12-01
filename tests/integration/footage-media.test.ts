import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import {
  CARD_ICON_CODEPOINTS,
  CARD_ICONS,
  type CardLayout,
} from "@/features/footage/cards"
import type { FootageOrigin } from "@/features/footage/schema"
import {
  cardArgs,
  cardTexts,
  fitTitleCard,
} from "@/features/footage/media-args"
import {
  removeStaged,
  stageCard,
  stageFootage,
  stageKenBurns,
  stageTitleCard,
} from "@/features/footage/media"
import { photoSheetArgs } from "@/features/footage/sheets"
import { FRAMES } from "@/features/layout/geometry"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import {
  captionFontPath,
  ICON_FONT_PATH,
  scriptFontInstalled,
} from "@/features/render/fonts"
import { segmentArgs } from "@/features/render/segments"
import { runFfmpeg, runFfprobe } from "@/features/render/ffmpeg-runner"
import { getEnv } from "@/lib/env"
import { getStorage } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"
import { createTestEnv, type TestEnv } from "../utils/test-env"

const fonts = vi.hoisted(() => ({ installed: vi.fn() }))
vi.mock("@/features/render/fonts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/render/fonts")>()
  fonts.installed.mockImplementation(actual.scriptFontInstalled)
  return { ...actual, scriptFontInstalled: fonts.installed }
})

let env: TestEnv
let scratch: string
const projectId = "project-footage"
const signal = new AbortController().signal
const origin: FootageOrigin = {
  tier: 1,
  licence: "own",
  sourceUrl: null,
  title: "My stream",
  channel: null,
  channelUrl: null,
  sourceStartMs: 1_000,
}
const part = { startMs: 0, endMs: 2_000 }
const frame = FRAMES.horizontal
const encoder = "libx264" as const

beforeEach(async () => {
  env = await createTestEnv()
  scratch = env.scratchDir
})
afterEach(() => env.cleanup())

it("records the audio of a recording and its absence in a silent file", async () => {
  const withAudio = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 1_000,
    endMs: 4_000,
    origin,
    scratch,
    signal,
  })
  const silent = await stageFootage({
    projectId,
    input: fixtures.noAudio,
    startMs: 0,
    endMs: 2_000,
    origin,
    scratch,
    signal,
  })
  expect(withAudio.audioTracks).toHaveLength(1)
  expect(silent.audioTracks).toEqual([])
  expect(withAudio.durationMs).toBeGreaterThan(2_950)
  expect(withAudio.durationMs).toBeLessThan(3_050)
  expect(withAudio.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/footage-[\w-]+\.mp4$/
  )
  expect(withAudio).toMatchObject({
    kind: "footage",
    mime: "video/mp4",
    width: 1920,
    height: 1080,
    fps: 30,
    codec: "h264",
    origin,
  })
  expect(withAudio.bytes).toBeGreaterThan(0)
  expect(await getStorage().stat(withAudio.storageKey)).toMatchObject({
    bytes: withAudio.bytes,
  })
  // the render takes the anullsrc path for the silent one
  expect(
    segmentArgs({
      input: "x",
      part,
      source: {
        width: silent.width,
        height: silent.height,
        hasAudio: silent.audioTracks.length > 0,
      },
      frame,
      encoder,
      output: "y",
    }).join(" ")
  ).toContain("anullsrc")
})

it("saves an origin whose provider text carries NUL and lone surrogates", async () => {
  const project = await projectRepository(env.db).create({
    name: "Stream",
    settings: defaultProjectSettings,
  })
  const asset = await stageFootage({
    projectId: project.id,
    input: fixtures.wide,
    startMs: 0,
    endMs: 1_000,
    origin: {
      ...origin,
      title: "Bad\u0000 title\ud800",
      channel: "Jo\udc00ão",
      licenceName: "CC0\u0000",
    },
    scratch,
    signal,
  })
  const { id } = await assetRepository(env.db).create({
    ...asset,
    projectId: project.id,
  })
  expect((await assetRepository(env.db).get(id))?.origin).toMatchObject({
    title: "Bad title",
    channel: "João",
    licenceName: "CC0",
  })
})

it("makes a 1920×1080 title card", async () => {
  const card = await stageTitleCard({
    projectId,
    text: "Scene one",
    language: "en",
    scratch,
    signal,
  })
  expect(card).toMatchObject({
    kind: "still",
    mime: "image/jpeg",
    width: 1920,
    height: 1080,
    durationMs: null,
    fps: null,
    audioTracks: [],
  })
  expect(card.origin).toMatchObject({ tier: 5, licence: "title_card" })
  expect(card.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/still-[\w-]+\.jpg$/
  )
})

it("leaves nothing behind when ffmpeg can't read the input", async () => {
  await expect(
    stageFootage({
      projectId,
      input: fixtures.notVideo,
      startMs: 0,
      endMs: 1_000,
      origin,
      scratch,
      signal,
    })
  ).rejects.toThrow()
  expect(await getStorage().list(`projects/${projectId}/media/`)).toEqual([])
})

it("removes an upload the storage can't find again", async () => {
  const storage = getStorage()
  vi.spyOn(storage, "stat").mockResolvedValueOnce(null)
  await expect(
    stageTitleCard({
      projectId,
      text: "Scene one",
      language: "en",
      scratch,
      signal,
    })
  ).rejects.toThrow("Stored file not found")
  expect(await storage.list(`projects/${projectId}/media/`)).toEqual([])
})

function makeImage(name: string, size: string, lavfi = `testsrc2=s=${size}`) {
  const file = path.join(scratch, name)
  execFileSync(getEnv().FFMPEG_PATH, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    lavfi,
    "-frames:v",
    "1",
    file,
  ])
  return file
}

function framePixels(
  file: string,
  frame: number,
  crop: string,
  format: "gray" | "rgb24"
) {
  return execFileSync(getEnv().FFMPEG_PATH, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    file,
    "-vf",
    `select=eq(n\\,${frame}),crop=${crop}`,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    format,
    "pipe:1",
  ])
}

const mean = (bytes: Buffer) =>
  bytes.reduce((sum, byte) => sum + byte, 0) / bytes.length

it("stages a 1280×853 photo as a 7.5 s 1920×1080 clip without audio", async () => {
  const photo: FootageOrigin = {
    tier: 5,
    licence: "pixabay",
    sourceUrl: "https://pixabay.com/photos/harbour-1/",
    title: "Harbour",
    channel: "someone",
    channelUrl: null,
    sourceStartMs: null,
  }
  const clip = await stageKenBurns({
    projectId,
    image: await readFile(makeImage("photo.jpg", "1280x853")),
    durationMs: 7_500,
    seed: 1,
    origin: photo,
    scratch,
    signal,
  })
  expect(clip).toMatchObject({
    kind: "footage",
    mime: "video/mp4",
    width: 1920,
    height: 1080,
    fps: 30,
    codec: "h264",
    audioTracks: [],
    origin: photo,
  })
  expect(Math.abs(clip.durationMs! - 7_500)).toBeLessThanOrEqual(34)
  expect(clip.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/footage-[\w-]+\.mp4$/
  )

  await removeStaged([
    clip,
    { ...clip, storageKey: "projects/x/media/gone.mp4" },
  ])
  expect(await getStorage().stat(clip.storageKey)).toBeNull()
})

it("fills the frame with a portrait photo, edge to edge from first to last frame", async () => {
  const clip = await stageKenBurns({
    projectId,
    image: makeImage("portrait.jpg", "640x960", "color=c=0xc0c0c0:s=640x960"),
    durationMs: 1_000,
    seed: 3,
    origin,
    scratch,
    signal,
  })
  expect(clip).toMatchObject({ width: 1920, height: 1080, durationMs: 1_000 })
  const file = path.join(env.dataDir, clip.storageKey)
  for (const frame of [0, 29]) {
    for (const rows of ["iw:4:0:0", "iw:4:0:ih-4", "4:ih:0:0", "4:ih:iw-4:0"]) {
      expect(mean(framePixels(file, frame, rows, "gray"))).toBeGreaterThan(150)
    }
  }
})

it("turns a photo upright by its EXIF orientation", async () => {
  const jpeg = await readFile(
    makeImage(
      "sideways.jpg",
      "640x360",
      "color=c=red:s=640x360,drawbox=y=180:w=640:h=180:c=blue:t=fill"
    )
  )
  // APP1 with one IFD entry: Orientation (0x0112) = 6, shot rotated 90° clockwise.
  const exif = Buffer.from(
    "FFE100224578696600004D4D002A00000008000101120003000000010006000000000000",
    "hex"
  )
  const rotated = path.join(scratch, "rotated")
  await writeFile(
    rotated,
    Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
  )
  const clip = await stageKenBurns({
    projectId,
    image: rotated,
    durationMs: 1_000,
    seed: 0,
    origin,
    scratch,
    signal,
  })
  const file = path.join(env.dataDir, clip.storageKey)
  const [left, right] = ["2:2:192:540", "2:2:1728:540"].map((at) => [
    ...framePixels(file, 0, at, "rgb24"),
  ])
  expect(left![2]).toBeGreaterThan(left![0]! + 100)
  expect(right![0]).toBeGreaterThan(right![2]! + 100)
})

it("lays photos of any shape out on one 6-across sheet", async () => {
  const output = path.join(scratch, "sheet.jpg")
  await runFfmpeg(
    photoSheetArgs({
      tiles: [
        makeImage("wide.jpg", "1280x720"),
        null,
        makeImage("tall.jpg", "600x900"),
        makeImage("square.jpg", "300x300"),
        null,
        null,
        makeImage("small.jpg", "160x90"),
      ],
      output,
    }),
    { signal }
  )
  const probe = JSON.parse(await runFfprobe(output, signal)) as {
    streams: { width: number; height: number }[]
  }
  expect(probe.streams[0]).toMatchObject({ width: 1272, height: 240 })
})

const layouts: CardLayout[] = [
  { kind: "number", value: "42%", label: "of players finished the story" },
  {
    kind: "quote",
    text: "We wanted the biggest world we have ever made, and we think it shows on every street",
    source: "Rockstar Games",
  },
  {
    kind: "icon",
    icon: "game-controller",
    title: "Coming to consoles first",
    subtitle: "PC players wait a year",
  },
  {
    kind: "comparison",
    title: "Budget",
    left: { label: "GTA 5", value: "$265M" },
    right: { label: "GTA 6", value: "$2B" },
  },
]

const cardFonts = {
  display: captionFontPath("oxanium"),
  body: captionFontPath("nunito"),
  icons: ICON_FONT_PATH,
}

async function drawCard(layout: CardLayout, texts: Record<string, string>) {
  const files: Record<string, { file: string; size: number }> = {}
  for (const [key, text] of Object.entries(texts)) {
    const file = path.join(scratch, `${key}.txt`)
    await writeFile(file, text)
    files[key] = { file, size: cardTexts(layout)![key]!.size }
  }
  const output = path.join(
    scratch,
    `${createHash("md5").update(JSON.stringify(texts)).digest("hex")}.jpg`
  )
  await runFfmpeg(
    cardArgs({ layout, texts: files, fonts: cardFonts, output }),
    {
      signal,
    }
  )
  return output
}

const md5 = async (file: string) =>
  createHash("md5")
    .update(await readFile(file))
    .digest("hex")

it("renders each layout to a 1920×1080 jpeg", async () => {
  for (const layout of layouts) {
    const card = await stageCard({
      projectId,
      layout,
      language: "en",
      scratch,
      signal,
    })
    expect(card).toMatchObject({
      kind: "still",
      mime: "image/jpeg",
      width: 1920,
      height: 1080,
      durationMs: null,
      audioTracks: [],
      origin: {
        tier: 5,
        licence: "designed_card",
        sourceUrl: null,
        title: null,
        channel: null,
        channelUrl: null,
        sourceStartMs: null,
        card: layout,
      },
    })
    const file = path.join(env.dataDir, card.storageKey)
    expect(mean(framePixels(file, 0, "1920:540:0:0", "gray"))).toBeGreaterThan(
      mean(framePixels(file, 0, "1920:4:0:0", "gray")) + 2
    )
  }
  expect(await getStorage().list(`projects/${projectId}/media/`)).toHaveLength(
    layouts.length
  )
  expect(
    (await readdir(scratch)).filter((name) => name.endsWith(".txt"))
  ).toEqual([])
})

it("draws a different glyph for every icon", async () => {
  const layout: CardLayout = {
    kind: "icon",
    icon: "star",
    title: "Same title",
    subtitle: null,
  }
  const contrast = (file: string) => {
    const icon = framePixels(file, 0, "400:300:760:120", "gray")
    return (
      icon.reduce((a, b) => Math.max(a, b)) -
      icon.reduce((a, b) => Math.min(a, b))
    )
  }
  const sums = new Set<string>()
  for (const icon of CARD_ICONS) {
    const file = await drawCard(layout, {
      icon: CARD_ICON_CODEPOINTS[icon],
      title: "Same title",
    })
    expect(contrast(file)).toBeGreaterThan(100)
    sums.add(await md5(file))
  }
  expect(sums.size).toBe(CARD_ICONS.length)

  const unmapped = await drawCard(layout, {
    icon: "\ue001",
    title: "Same title",
  })
  expect(contrast(unmapped)).toBeLessThan(10)
})

it("keeps the widest all-caps text of every layout inside its box", async () => {
  const words = (length: number) =>
    "WE MADE THE BIGGEST WORLD WE HAVE EVER MADE ".repeat(4).slice(0, length)
  const wide = (length: number) =>
    "MWMWMWMW ".repeat(20).slice(0, length).trim()
  const side = { label: wide(24), value: "W".repeat(12) }
  const layouts: [CardLayout, string[]][] = [
    [{ kind: "quote", text: words(140).trim(), source: wide(40) }, []],
    [{ kind: "quote", text: wide(140), source: null }, []],
    [{ kind: "number", value: "W".repeat(10), label: wide(60) }, []],
    [{ kind: "icon", icon: "star", title: wide(48), subtitle: wide(80) }, []],
    [
      { kind: "comparison", title: wide(48), left: side, right: side },
      ["40:700:940:380"],
    ],
  ]
  for (const [layout, gaps] of layouts) {
    const card = await stageCard({
      projectId,
      layout,
      language: "en",
      scratch,
      signal,
    })
    const file = path.join(env.dataDir, card.storageKey)
    for (const crop of ["40:1080:0:0", "40:1080:1880:0", ...gaps]) {
      const strip = framePixels(file, 0, crop, "gray")
      expect(Math.max(...strip) - Math.min(...strip)).toBeLessThan(10)
    }
  }
})

it("renders a quote holding %, :, \\ and ' literally", async () => {
  const layout: CardLayout = {
    kind: "quote",
    text: "%{eif:1+1:d}",
    source: null,
  }
  const literal = await drawCard(layout, { text: "%{eif:1+1:d}" })
  const expanded = await drawCard(layout, { text: "2" })
  expect(await md5(literal)).not.toBe(await md5(expanded))

  const card = await stageCard({
    projectId,
    layout: { kind: "quote", text: "100% a:b\\c 'x' %{n}", source: "a;b,c" },
    language: "en",
    scratch,
    signal,
  })
  expect(card).toMatchObject({ width: 1920, height: 1080 })
})

const blankEdges = (file: string, gaps: readonly string[] = []) => {
  for (const crop of ["40:1080:0:0", "40:1080:1880:0", ...gaps]) {
    const strip = framePixels(file, 0, crop, "gray")
    expect(Math.max(...strip) - Math.min(...strip)).toBeLessThan(10)
  }
}

const drawnMiddle = (file: string) => {
  const middle = framePixels(file, 0, "1600:200:160:440", "gray")
  expect(
    middle.reduce((a, b) => Math.max(a, b)) -
      middle.reduce((a, b) => Math.min(a, b))
  ).toBeGreaterThan(100)
}

it("keeps long all-caps narration inside a title card", async () => {
  const text = "WWWWWWWWWW ".repeat(30).trim()
  const card = await stageTitleCard({
    projectId,
    text,
    language: "en",
    scratch,
    signal,
  })
  const file = path.join(env.dataDir, card.storageKey)
  blankEdges(file)
  drawnMiddle(file)
})

const SCRIPTS = [
  {
    language: "ja",
    char: "結",
    text: "東京ゲームショウで新作が発表されました。",
  },
  {
    language: "ko",
    char: "뷁",
    text: "올해 가장 기대되는 게임이 공개됐습니다. ",
  },
  {
    language: "zh",
    char: "龘",
    text: "东京电玩展上公布了新作，玩家都很期待。",
  },
] as const

for (const { language, char, text } of SCRIPTS) {
  it.skipIf(!scriptFontInstalled(language))(
    `keeps the widest ${language} cards and title cards inside the frame`,
    async () => {
      const wide = (length: number) => char.repeat(length)
      const side = { label: wide(24), value: wide(12) }
      const layouts: [CardLayout, string[]][] = [
        [{ kind: "quote", text: wide(140), source: wide(40) }, []],
        [{ kind: "number", value: wide(9), label: wide(60) }, []],
        [
          { kind: "icon", icon: "star", title: wide(48), subtitle: wide(80) },
          [],
        ],
        [
          { kind: "comparison", title: wide(48), left: side, right: side },
          ["40:700:940:380"],
        ],
      ]
      for (const [layout, gaps] of layouts) {
        expect(cardTexts(layout, language)).not.toBeNull()
        const card = await stageCard({
          projectId,
          layout,
          language,
          scratch,
          signal,
        })
        const file = path.join(env.dataDir, card.storageKey)
        blankEdges(file, gaps)
        drawnMiddle(file)
      }

      const narration = text.repeat(12)
      expect(fitTitleCard(narration, language).size).toBe(43)
      const title = await stageTitleCard({
        projectId,
        text: narration,
        language,
        scratch,
        signal,
      })
      const file = path.join(env.dataDir, title.storageKey)
      blankEdges(file)
      drawnMiddle(file)
    }
  )
}

it.skipIf(!scriptFontInstalled("ja"))(
  "draws a Japanese title card in Nunito Sans when the Japanese font is missing",
  async () => {
    const draw = async () => {
      const card = await stageTitleCard({
        projectId,
        text: "東京ゲームショウ",
        language: "ja",
        scratch,
        signal,
      })
      return md5(path.join(env.dataDir, card.storageKey))
    }
    const withFont = await draw()
    fonts.installed.mockReturnValueOnce(false)
    const without = await draw()
    expect(without).not.toBe(withFont)
    fonts.installed.mockReturnValueOnce(false)
    await expect(
      stageCard({
        projectId,
        layout: { kind: "quote", text: "東京", source: null },
        language: "ja",
        scratch,
        signal,
      })
    ).rejects.toThrow("Card text doesn't fit")
  }
)
