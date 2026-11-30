import "server-only"

import { AppError } from "@/lib/errors"

import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep } from "./common"

export const voiceStep: JobHandler = async ({ job, db }) => {
  await beginStep(db, job.projectId, "voicing")
  throw new AppError(
    "DEPENDENCY_MISSING",
    "Voicing isn't built yet. Your script is saved and this AI video wasn't counted."
  )
}
