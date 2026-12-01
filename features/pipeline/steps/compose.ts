import "server-only"

import { AppError } from "@/lib/errors"

import type { JobHandler } from "../../jobs/worker-loop"
import { beginStep } from "./common"

export const COMPOSING_STUB_MESSAGE =
  "Assembling the video isn't built yet. Your footage is saved and this AI video wasn't counted."

export const composeStep: JobHandler = async ({ job, db }) => {
  await beginStep(db, job.projectId, "composing")
  throw new AppError("DEPENDENCY_MISSING", COMPOSING_STUB_MESSAGE)
}
