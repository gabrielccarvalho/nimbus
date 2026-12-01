import "server-only"

import { AppError } from "@/lib/errors"

import { aiRepository } from "../../ai/repository"
import { aiProjectOrThrow, NARRATION_MISSING_MESSAGE } from "../../ai/service"
import { getImageGenerator } from "../../footage/images"
import { getShotJudge } from "../../footage/judge"
import { ownMediaSource } from "../../footage/own-source"
import {
  SAVING_PROGRESS,
  saveFootage,
  sourceFootage,
} from "../../footage/sourcing"
import { getStockLibrary } from "../../footage/stock"
import { stockSource } from "../../footage/stock-source"
import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep } from "./common"

export const sourceStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "sourcing")
  const project = await aiProjectOrThrow(db, id)
  const script = await aiRepository(db).latestScript(id)
  if (!script?.approvedAt) {
    throw new AppError("VALIDATION", "Press Go on the script first")
  }
  const voiceover = await aiRepository(db).voiceoverFor(id, script.id)
  if (!voiceover) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  const stock = getStockLibrary()
  const sourced = await sourceFootage({
    project,
    scenes: script.scenes,
    voiceover,
    sources: [ownMediaSource(db), ...(stock ? [stockSource(stock)] : [])],
    images: getImageGenerator(),
    judge: getShotJudge(),
    scratch,
    signal,
    report(detail, progress) {
      reportProgress(progress)
      reportDetail(detail)
    },
  })
  reportProgress(SAVING_PROGRESS)
  reportDetail({ kind: "source", phase: "saving", done: 0, total: 0 })
  await saveFootage(db, {
    jobId: job.id,
    project,
    scriptId: script.id,
    sourced,
  })
  logger.info(
    {
      shots: sourced.shots.length,
      byTier: sourced.byTier,
      stockFiles: sourced.assets.filter((a) => a.origin.licence === "pexels")
        .length,
      stills: sourced.assets.filter((a) => a.origin.licence === "generated")
        .length,
      visionCalls: sourced.visionCalls,
    },
    "footage sourced"
  )
}
