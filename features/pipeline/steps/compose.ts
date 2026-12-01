import "server-only"

import { composeDraft } from "../../ai/compose"
import { aiProjectOrThrow } from "../../ai/service"
import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep } from "./common"

export const composeStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "composing")
  const project = await aiProjectOrThrow(db, id)
  const composed = await composeDraft(db, {
    jobId: job.id,
    project,
    scratch,
    signal,
    report(detail, progress) {
      reportProgress(progress)
      reportDetail(detail)
    },
  })
  logger.info(composed, "draft composed")
}
