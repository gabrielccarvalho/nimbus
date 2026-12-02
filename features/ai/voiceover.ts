import "server-only"

import { randomUUID } from "node:crypto"
import { open, readFile, rm } from "node:fs/promises"
import path from "node:path"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage, storageKeys } from "@/lib/storage"

import { jobQueue } from "../jobs/queue"
import { completeStep, produceFile } from "../pipeline/steps/common"
import { assetRepository } from "../projects/repository"
import { runFfmpeg } from "../render/ffmpeg-runner"
import { buildSegments } from "../transcription/normalize"
import { transcriptRepository } from "../transcription/repository"
import type { Word } from "../transcription/schema"
import type { VoiceClip, VoiceSynth } from "../voice/synth"
import {
  type CharAlignment,
  evenAlignment,
  layoutScenes,
  narrationCharacters,
  SCENE_PAUSE_MS,
  silence,
  usableAlignment,
  VOICE_SAMPLE_RATE,
  wordsFromAlignment,
} from "../voice/timeline"
import type { VoiceKey } from "../voice/voices"
import { aiRepository } from "./repository"
import type { AiBrief, Scene, VoicedScene } from "./schema"
import type { AiProject } from "./service"

export const VOICE_CONCURRENCY = 3

type Language = AiBrief["language"]

function sceneError(error: unknown, index: number) {
  if (error instanceof AppError && error.code === "VALIDATION") {
    return new AppError(
      "VALIDATION",
      `ElevenLabs couldn't voice scene ${index + 1}`,
      { cause: error, details: error.details }
    )
  }
  return error
}

export async function voiceScript({
  scenes,
  language,
  voiceId,
  synth,
  pcmFile,
  signal,
  onScene,
}: {
  scenes: Scene[]
  language: Language
  voiceId: string
  synth: VoiceSynth
  pcmFile: string
  signal: AbortSignal
  onScene: (done: number, total: number) => void
}): Promise<{
  durationMs: number
  words: Word[]
  scenes: VoicedScene[]
  characters: number
}> {
  const stop = new AbortController()
  const requestSignal = AbortSignal.any([signal, stop.signal])
  const inFlight = new Map<number, Promise<VoiceClip>>()
  const request = (index: number) => {
    const clip = synth
      .synthesize({
        text: scenes[index]!.narration,
        voiceId,
        language,
        previousText: scenes[index - 1]?.narration,
        nextText: scenes[index + 1]?.narration,
        signal: requestSignal,
      })
      .catch((error: unknown) => {
        throw sceneError(error, index)
      })
    // Settled later, in scene order; a rejection that lands first must not
    // count as unhandled.
    clip.catch(() => {})
    inFlight.set(index, clip)
  }

  const voiced: Array<{ bytes: number; alignment: CharAlignment | null }> = []
  const file = await open(pcmFile, "w")
  try {
    let next = 0
    for (let index = 0; index < scenes.length; index++) {
      while (next < scenes.length && next < index + VOICE_CONCURRENCY) {
        request(next++)
      }
      const clip = await inFlight.get(index)!
      inFlight.delete(index)
      if (index > 0) await file.writeFile(silence(SCENE_PAUSE_MS))
      await file.writeFile(clip.pcm)
      voiced.push({ bytes: clip.pcm.length, alignment: clip.alignment })
      onScene(index + 1, scenes.length)
    }
  } catch (error) {
    stop.abort()
    await Promise.allSettled(inFlight.values())
    throw error
  } finally {
    await file.close()
  }

  const ranges = layoutScenes(voiced.map((clip) => clip.bytes))
  return {
    durationMs: ranges.at(-1)?.endMs ?? 0,
    words: voiced.flatMap(({ alignment }, index) => {
      const { startMs, endMs } = ranges[index]!
      const ms = endMs - startMs
      return wordsFromAlignment(
        usableAlignment(alignment, ms) ??
          evenAlignment(scenes[index]!.narration, ms),
        startMs,
        ms,
        language
      )
    }),
    scenes: scenes.map((scene, index) => ({
      sceneId: scene.id,
      ...ranges[index]!,
    })),
    characters: scenes.reduce(
      (total, scene) => total + narrationCharacters(scene.narration),
      0
    ),
  }
}

const PCM_FORMAT = ["-f", "s16le", "-ar", String(VOICE_SAMPLE_RATE), "-ac", "1"]

export async function encodeNarration({
  projectId,
  pcmFile,
  durationMs,
  scratch,
  signal,
}: {
  projectId: string
  pcmFile: string
  durationMs: number
  scratch: string
  signal: AbortSignal
}): Promise<{ key: string; bytes: number }> {
  const key = storageKeys.voiceover(projectId, Date.now())
  await produceFile(scratch, key, (file) =>
    runFfmpeg(
      [
        ...PCM_FORMAT,
        "-i",
        pcmFile,
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        file,
      ],
      { signal, expectedDurationMs: durationMs }
    )
  )
  return { key, bytes: (await getStorage().stat(key))?.bytes ?? 0 }
}

// AAC's priming is trimmed on decode, so the PCM is as long as what was encoded.
export async function decodeNarration({
  storageKey,
  durationMs,
  scratch,
  signal,
}: {
  storageKey: string
  durationMs: number
  scratch: string
  signal: AbortSignal
}): Promise<Buffer> {
  const input = await getStorage().localCopy(storageKey, scratch, signal)
  const output = path.join(scratch, `${randomUUID()}-narration.pcm`)
  try {
    await runFfmpeg(["-i", input, ...PCM_FORMAT, output], {
      signal,
      expectedDurationMs: durationMs,
    })
    return await readFile(output)
  } finally {
    await rm(output, { force: true })
  }
}

export async function storeNarration(
  db: Db,
  {
    jobId,
    project,
    scriptId,
    voice,
    pcmFile,
    scratch,
    signal,
    narration,
  }: {
    jobId: string
    project: AiProject
    scriptId: string
    voice: VoiceKey
    pcmFile: string
    scratch: string
    signal: AbortSignal
    narration: Awaited<ReturnType<typeof voiceScript>>
  }
): Promise<void> {
  const storage = getStorage()
  const { key, bytes } = await encodeNarration({
    projectId: project.id,
    pcmFile,
    durationMs: narration.durationMs,
    scratch,
    signal,
  })

  let previousKey: string | undefined
  try {
    previousKey = await withTransaction(db, async (tx) => {
      if (!(await jobQueue(tx).lockRunning(jobId))) {
        throw new AppError("CANCELLED", "Job was cancelled")
      }
      const assets = assetRepository(tx)
      const asset = await assets.create({
        projectId: project.id,
        kind: "voiceover",
        storageKey: key,
        mime: "audio/mp4",
        bytes,
        durationMs: narration.durationMs,
      })
      const { previousAssetId } = await aiRepository(tx).saveVoiceover({
        projectId: project.id,
        scriptId,
        assetId: asset.id,
        voice,
        durationMs: narration.durationMs,
        characters: narration.characters,
        scenes: narration.scenes,
      })
      const previous = previousAssetId
        ? await assets.get(previousAssetId)
        : undefined
      if (previous) await assets.delete(previous.id)
      await transcriptRepository(tx).save(project.id, {
        language: project.brief.language,
        languageSource: "setting",
        words: narration.words,
        segments: buildSegments(narration.words),
        partial: null,
      })
      await completeStep(tx, project.id, "sourcing", "source")
      return previous?.storageKey
    })
  } catch (error) {
    await storage.remove(key)
    throw error
  }

  if (previousKey) {
    await storage.remove(previousKey).catch((error: unknown) =>
      logger.warn(
        {
          projectId: project.id,
          key: previousKey,
          message: error instanceof Error ? error.message : String(error),
        },
        "couldn't remove the previous voiceover"
      )
    )
  }
}
