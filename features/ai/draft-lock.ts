import "server-only"

import type { Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { jobQueue } from "../jobs/queue"
import { DRAFT_EDIT_JOB_TYPES } from "../jobs/schema"

export const DRAFT_BUSY_MESSAGE =
  "Wait for the footage or narration update to finish"

export async function assertDraftIdle(db: Db, projectId: string) {
  if ((await jobQueue(db).countActive(projectId, DRAFT_EDIT_JOB_TYPES)) > 0) {
    throw new AppError("CONFLICT", DRAFT_BUSY_MESSAGE)
  }
}
