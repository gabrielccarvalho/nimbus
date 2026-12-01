import "server-only"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { jobQueue } from "../jobs/queue"
import { DRAFT_EDIT_JOB_TYPES } from "../jobs/schema"
import { projectRepository } from "../projects/repository"

export const DRAFT_BUSY_MESSAGE =
  "Wait for the footage or narration update to finish"

export async function assertDraftIdle(db: Db, projectId: string) {
  if ((await jobQueue(db).countActive(projectId, DRAFT_EDIT_JOB_TYPES)) > 0) {
    throw new AppError("CONFLICT", DRAFT_BUSY_MESSAGE)
  }
}

// The search or narration already counted stays counted.
export async function cancelDraftEdit(db: Db, projectId: string) {
  const cancelled = await withTransaction(db, async (tx) => {
    await projectRepository(tx).lock(projectId)
    return jobQueue(tx).cancelForProject(projectId, DRAFT_EDIT_JOB_TYPES)
  })
  if (cancelled === 0) throw new AppError("CONFLICT", "Nothing is updating")
}
