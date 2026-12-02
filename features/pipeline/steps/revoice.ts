import "server-only"

import { writeFile } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"

import { narrationFor } from "../../ai/narration"
import { spliceTimeline } from "../../ai/revoice"
import { saveRevoiced } from "../../ai/revoice-service"
import { aiProjectOrThrow, NARRATION_MISSING_MESSAGE } from "../../ai/service"
import { decodeNarration, encodeNarration } from "../../ai/voiceover"
import { jobPayloadSchemas } from "../../jobs/schema"
import type { JobHandler } from "../../jobs/worker-loop"
import { getVoiceSynth } from "../../voice/synth"
import {
  evenAlignment,
  pcmBytesAt,
  pcmMs,
  usableAlignment,
  wordsFromAlignment,
} from "../../voice/timeline"
import { STOCK_VOICES } from "../../voice/voices"
import { throwIfAborted } from "./common"

export const revoiceStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  logger,
}) => {
  if (!job.projectId) throw new AppError("VALIDATION", "Job has no project")
  const { sceneId, narration } = jobPayloadSchemas.revoice.parse(job.payload)
  const project = await aiProjectOrThrow(db, job.projectId)
  const current = await narrationFor(db, project.id)
  if (!current) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  const { script, voiceover, asset, words } = current
  const index = script.scenes.findIndex((scene) => scene.id === sceneId)
  const voiced = voiceover.scenes.find((scene) => scene.sceneId === sceneId)
  if (index < 0 || !voiced) {
    throw new AppError("NOT_FOUND", "Scene not found", { retryable: false })
  }
  const { language } = project.brief

  if (script.scenes[index]!.narration === narration) {
    logger.info({ sceneId }, "scene already re-voiced")
    return
  }

  const before = await decodeNarration({
    storageKey: asset.storageKey,
    durationMs: voiceover.durationMs,
    scratch,
    signal,
  }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") {
      throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
        cause: error,
        retryable: false,
      })
    }
    throw error
  })
  reportProgress(30)
  const clip = await getVoiceSynth().synthesize({
    text: narration,
    voiceId: STOCK_VOICES[voiceover.voice].elevenLabsId,
    language,
    previousText: script.scenes[index - 1]?.narration,
    nextText: script.scenes[index + 1]?.narration,
    signal,
  })
  reportProgress(60)

  const sceneMs = pcmMs(clip.pcm.length)
  const spliced = spliceTimeline({
    scenes: voiceover.scenes,
    words,
    sceneId,
    sceneMs,
    sceneWords: wordsFromAlignment(
      usableAlignment(clip.alignment, sceneMs) ??
        evenAlignment(narration, sceneMs),
      0,
      sceneMs,
      language
    ),
  })
  const pcmFile = path.join(scratch, "revoiced.pcm")
  await writeFile(
    pcmFile,
    Buffer.concat([
      before.subarray(0, pcmBytesAt(voiced.startMs)),
      clip.pcm,
      before.subarray(pcmBytesAt(voiced.endMs)),
    ])
  )
  throwIfAborted(signal)
  const file = await encodeNarration({
    projectId: project.id,
    pcmFile,
    durationMs: spliced.durationMs,
    scratch,
    signal,
  })
  reportProgress(90)
  await saveRevoiced(db, {
    jobId: job.id,
    project,
    voiceover,
    sceneId,
    narration,
    spliced,
    file,
  })
  logger.info(
    { sceneId, deltaMs: spliced.deltaMs, durationMs: spliced.durationMs },
    "scene re-voiced"
  )
}
