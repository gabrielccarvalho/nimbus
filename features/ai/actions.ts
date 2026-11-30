"use server"

import { getDb } from "@/lib/db"
import { parseId as parseAnyId, runAction as run } from "@/lib/server-action"

import { forProject, requireActor } from "../accounts/session"
import { createAiProject, researchAgain } from "./service"

const parseId = (input: unknown) => parseAnyId(input, "project id")

export async function createAiProjectAction(input: unknown) {
  return run(
    "createAiProject",
    async () => {
      const { user, workspace } = await requireActor()
      return createAiProject(getDb(), input, {
        workspaceId: workspace.id,
        userId: user.id,
      })
    },
    ["/"]
  )
}

export async function researchAgainAction(projectId: unknown) {
  const id = parseId(projectId)
  return run(
    "researchAgain",
    forProject(id, () => researchAgain(getDb(), id)),
    [`/ai/${id}`]
  )
}
