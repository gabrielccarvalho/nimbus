import "server-only"

import { AppError } from "@/lib/errors"

import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep } from "./common"

export const SOURCING_STUB_MESSAGE =
  "Finding footage isn't built yet. Your voiceover is saved and this AI video wasn't counted."

export const sourceStep: JobHandler = async ({ job, db }) => {
  await beginStep(db, job.projectId, "sourcing")
  throw new AppError("DEPENDENCY_MISSING", SOURCING_STUB_MESSAGE)
}
