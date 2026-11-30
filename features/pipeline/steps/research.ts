import "server-only"

import { withTransaction } from "@/lib/db"

import { recordUsage } from "../../accounts/usage"
import { researchBilled } from "../../ai/metering"
import { aiRepository } from "../../ai/repository"
import { runResearch } from "../../ai/research"
import { aiProjectOrThrow } from "../../ai/service"
import { getAiWriter } from "../../ai/writer"
import { getDownloader } from "../../downloads"
import type { JobHandler } from "../../jobs/worker-loop"
import { getYouTubeClient } from "../../publishing/youtube"
import { relayRepository } from "../../relay/repository"
import { beginStep, completeStep, throwIfAborted } from "./common"

export const researchStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "researching")
  const project = await aiProjectOrThrow(db, id)
  await relayRepository(db).deleteForJob(job.id)
  const result = await runResearch({
    db,
    project,
    downloader: getDownloader({
      relayUserId: project.importedBy,
      jobId: job.id,
      logger,
    }),
    youtube: getYouTubeClient(),
    writer: getAiWriter(),
    scratch,
    signal,
    report(detail, progress) {
      reportDetail(detail)
      reportProgress(progress)
    },
  })
  throwIfAborted(signal)
  await withTransaction(db, async (tx) => {
    // The run count comes from the same atomic upsert that saves the run, so a
    // retried or overlapping job can't bill on a stale count.
    const { runs } = await aiRepository(tx).saveResearch(project.id, result)
    if (researchBilled(runs - 1)) {
      await recordUsage(tx, project, "claude_run", 1)
    }
    await completeStep(tx, project.id, "awaiting_angle")
  })
  logger.info(
    {
      queries: result.queries.length,
      outliers: result.outliers.length,
      angles: result.angles.length,
    },
    "researched"
  )
}
