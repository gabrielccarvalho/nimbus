import "server-only"

import { withTransaction } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { aiRepository } from "../../ai/repository"
import { aiProjectOrThrow } from "../../ai/service"
import { getAiWriter } from "../../ai/writer"
import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep, completeStep, throwIfAborted } from "./common"

const RESPONSE_PROGRESS = 20

export const writeScriptStep: JobHandler = async ({
  job,
  db,
  signal,
  reportProgress,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "scripting")
  const { brief } = await aiProjectOrThrow(db, id)
  const research = await aiRepository(db).getResearch(id)
  const angleIndex = research?.chosenAngle ?? null
  const angle = angleIndex === null ? undefined : research?.angles[angleIndex]
  if (!research || angleIndex === null || !angle) {
    throw new AppError("VALIDATION", "Pick an angle first")
  }
  reportProgress(5)
  let responses = 0
  const scenes = await getAiWriter().script(
    {
      brief,
      angle,
      outliers: research.outliers.filter((outlier) =>
        angle.evidence.includes(outlier.videoId)
      ),
      onResponse() {
        responses++
        reportProgress(Math.min(90, 5 + responses * RESPONSE_PROGRESS))
      },
    },
    signal
  )
  throwIfAborted(signal)
  await withTransaction(db, async (tx) => {
    await aiRepository(tx).addScript(id, {
      angleIndex,
      origin: "claude",
      scenes: scenes.map((scene) => ({ ...scene, id: crypto.randomUUID() })),
    })
    await completeStep(tx, id, "awaiting_script")
  })
  logger.info({ scenes: scenes.length, responses }, "script written")
}
