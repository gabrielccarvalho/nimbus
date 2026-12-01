import "server-only"

import path from "node:path"

import { AppError } from "@/lib/errors"

import { aiRepository } from "../../ai/repository"
import { briefVoice } from "../../ai/schema"
import { aiProjectOrThrow } from "../../ai/service"
import { storeNarration, voiceScript } from "../../ai/voiceover"
import type { JobHandler } from "../../jobs/worker-loop"
import { getVoiceSynth } from "../../voice/synth"
import { STOCK_VOICES } from "../../voice/voices"
import { beginStep, completeStep, throwIfAborted } from "./common"

export const voiceStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "voicing")
  const project = await aiProjectOrThrow(db, id)
  const script = await aiRepository(db).latestScript(id)
  if (!script?.approvedAt) {
    throw new AppError("VALIDATION", "Press Go on the script first")
  }
  const voice = briefVoice(project.brief)
  const voiced = await aiRepository(db).voiceoverFor(id, script.id)
  if (voiced?.voice === voice) {
    logger.info({ scriptId: script.id }, "narration already voiced")
    await completeStep(db, id, "sourcing", "source")
    return
  }
  const synth = getVoiceSynth()
  const pcmFile = path.join(scratch, "narration.pcm")
  const narration = await voiceScript({
    scenes: script.scenes,
    language: project.brief.language,
    voiceId: STOCK_VOICES[voice].elevenLabsId,
    synth,
    pcmFile,
    signal,
    onScene(done, total) {
      reportProgress(5 + (85 * done) / total)
      reportDetail({ kind: "voice", done, total })
    },
  })
  throwIfAborted(signal)
  await storeNarration(db, {
    jobId: job.id,
    project,
    scriptId: script.id,
    voice,
    pcmFile,
    scratch,
    signal,
    narration,
  })
  logger.info(
    {
      scenes: narration.scenes.length,
      characters: narration.characters,
      durationMs: narration.durationMs,
    },
    "script voiced"
  )
}
