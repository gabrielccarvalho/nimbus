import "server-only"

import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import { newId } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage, storageKeys } from "@/lib/storage"

import { produceFile } from "../pipeline/steps/common"
import { parseStagedProbe } from "../pipeline/steps/probe-parse"
import type { AudioTrack } from "../projects/schema"
import { runFfmpeg, runFfprobe } from "../render/ffmpeg-runner"
import {
  captionFontPath,
  ICON_FONT_PATH,
  SCRIPT_FONT_MISSING_MESSAGE,
  scriptFontInstalled,
  scriptFontPath,
} from "../render/fonts"
import { cardFontSet, type CardLayout } from "./cards"
import {
  cardArgs,
  cardTexts,
  cutArgs,
  fitTitleCard,
  heldStillArgs,
  kenBurnsArgs,
  titleCardArgs,
} from "./media-args"
import { type FootageOrigin, storableOrigin } from "./schema"
import { photoSheetArgs } from "./sheets"

export type StagedAsset = {
  id: string
  kind: "footage" | "still"
  storageKey: string
  mime: "video/mp4" | "image/jpeg"
  bytes: number
  durationMs: number | null
  width: number
  height: number
  fps: number | null
  codec: string | null
  audioTracks: AudioTrack[]
  origin: FootageOrigin
}

const TITLE_CARD_ORIGIN: FootageOrigin = {
  tier: 5,
  licence: "title_card",
  sourceUrl: null,
  title: null,
  channel: null,
  channelUrl: null,
  sourceStartMs: null,
}

async function stage({
  projectId,
  kind,
  origin: provided,
  scratch,
  signal,
  args,
}: {
  projectId: string
  kind: StagedAsset["kind"]
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
  args: (output: string) => string[]
}): Promise<StagedAsset> {
  const id = newId()
  const storageKey =
    kind === "footage"
      ? storageKeys.media(projectId, `footage-${id}.mp4`)
      : storageKeys.media(projectId, `still-${id}.jpg`)
  let probe: ReturnType<typeof parseStagedProbe> | undefined
  await produceFile(scratch, storageKey, async (file) => {
    await runFfmpeg(args(file), { signal })
    probe = parseStagedProbe(await runFfprobe(file, signal))
  })
  const { durationMs, width, height, fps, codec, audioTracks } = probe!
  const storage = getStorage()
  const stored = await storage.stat(storageKey)
  if (!stored) {
    await storage.remove(storageKey)
    throw new AppError("NOT_FOUND", "Stored file not found", {
      details: { key: storageKey },
    })
  }
  const { bytes } = stored
  const origin = storableOrigin(provided)
  return kind === "footage"
    ? {
        id,
        kind,
        storageKey,
        mime: "video/mp4",
        bytes,
        durationMs,
        width,
        height,
        fps,
        codec,
        audioTracks,
        origin,
      }
    : {
        id,
        kind,
        storageKey,
        mime: "image/jpeg",
        bytes,
        durationMs: null,
        width,
        height,
        fps: null,
        codec,
        audioTracks: [],
        origin,
      }
}

async function withScratchFile<T>(
  scratch: string,
  name: string,
  data: Buffer | string,
  run: (file: string) => Promise<T>
) {
  const file = path.join(scratch, `${randomUUID()}-${name}`)
  try {
    await writeFile(file, data)
    return await run(file)
  } finally {
    await rm(file, { force: true })
  }
}

export function stageFootage({
  projectId,
  input,
  startMs,
  endMs,
  origin,
  scratch,
  signal,
}: {
  projectId: string
  input: string
  startMs: number
  endMs: number
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
}) {
  return stage({
    projectId,
    kind: "footage",
    origin,
    scratch,
    signal,
    args: (output) => cutArgs({ input, startMs, endMs, output }),
  })
}

export function stageKenBurns({
  projectId,
  image,
  durationMs,
  seed,
  origin,
  scratch,
  signal,
}: {
  projectId: string
  image: Buffer | string
  durationMs: number
  seed: number
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
}) {
  const fromInput = (input: string) =>
    stage({
      projectId,
      kind: "footage",
      origin,
      scratch,
      signal,
      args: (output) => kenBurnsArgs({ input, durationMs, seed, output }),
    })
  return typeof image === "string"
    ? fromInput(image)
    : withScratchFile(scratch, "photo", image, fromInput)
}

export function stageHeldStill({
  projectId,
  image,
  durationMs,
  origin,
  scratch,
  signal,
}: {
  projectId: string
  image: string
  durationMs: number
  origin: FootageOrigin
  scratch: string
  signal: AbortSignal
}) {
  return stage({
    projectId,
    kind: "footage",
    origin,
    scratch,
    signal,
    args: (output) => heldStillArgs({ input: image, durationMs, output }),
  })
}

function cardFaces(language: string) {
  const set = cardFontSet(language)
  if (set === "latin") {
    return {
      set,
      display: captionFontPath("oxanium"),
      body: captionFontPath("nunito"),
    }
  }
  const script = scriptFontPath(language)
  if (!script || !scriptFontInstalled(language)) {
    throw new AppError("DEPENDENCY_MISSING", SCRIPT_FONT_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  return { set, display: script, body: script }
}

export async function stageTitleCard({
  projectId,
  text,
  language,
  scratch,
  signal,
}: {
  projectId: string
  text: string
  language: string
  scratch: string
  signal: AbortSignal
}) {
  const { set, body } = cardFaces(language)
  const { lines, size } = fitTitleCard(text, set)
  return withScratchFile(scratch, "card.txt", lines.join("\n"), (textFile) =>
    stage({
      projectId,
      kind: "still",
      origin: TITLE_CARD_ORIGIN,
      scratch,
      signal,
      args: (output) => titleCardArgs({ textFile, font: body, size, output }),
    })
  )
}

export async function stageCard({
  projectId,
  layout,
  language,
  scratch,
  signal,
}: {
  projectId: string
  layout: CardLayout
  language: string
  scratch: string
  signal: AbortSignal
}) {
  const { set, display, body } = cardFaces(language)
  const fitted = cardTexts(layout, set)
  if (!fitted) throw new Error(`Card text doesn't fit: ${layout.kind}`)
  const dir = await mkdtemp(path.join(scratch, "card-"))
  try {
    const entries = Object.entries(fitted)
    const texts = Object.fromEntries(
      entries.map(([key, { size }], i) => [
        key,
        { file: path.join(dir, `${i}.txt`), size },
      ])
    )
    await Promise.all(
      entries.map(([key, { text }]) => writeFile(texts[key]!.file, text))
    )
    return await stage({
      projectId,
      kind: "still",
      origin: { ...TITLE_CARD_ORIGIN, licence: "designed_card", card: layout },
      scratch,
      signal,
      args: (output) =>
        cardArgs({
          layout,
          texts,
          fonts: { display, body, icons: ICON_FONT_PATH },
          output,
        }),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function photoSheet({
  tiles,
  scratch,
  signal,
}: {
  tiles: readonly (string | null)[]
  scratch: string
  signal: AbortSignal
}): Promise<Buffer> {
  const output = path.join(scratch, `${randomUUID()}-sheet.jpg`)
  try {
    await runFfmpeg(photoSheetArgs({ tiles, output }), { signal })
    return await readFile(output)
  } finally {
    await rm(output, { force: true })
  }
}

export async function removeStaged(assets: readonly StagedAsset[]) {
  const storage = getStorage()
  await Promise.all(
    assets.map((asset) =>
      storage.remove(asset.storageKey).catch((error: unknown) =>
        logger.warn(
          {
            key: asset.storageKey,
            message: error instanceof Error ? error.message : String(error),
          },
          "couldn't remove a staged footage file"
        )
      )
    )
  )
}
