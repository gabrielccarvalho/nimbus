"use server"

import { getDb } from "@/lib/db"
import { parseId as parseAnyId, runAction as run } from "@/lib/server-action"

import { forProject, requireActor } from "../accounts/session"
import {
  backToAngles,
  chooseAngle,
  createAiProject,
  researchAgain,
  saveScript,
  startAiVideo,
} from "./service"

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

export async function chooseAngleAction(projectId: unknown, index: unknown) {
  const id = parseId(projectId)
  return run(
    "chooseAngle",
    forProject(id, () =>
      chooseAngle(getDb(), id, typeof index === "number" ? index : NaN)
    ),
    [`/ai/${id}`]
  )
}

export async function backToAnglesAction(projectId: unknown) {
  const id = parseId(projectId)
  return run(
    "backToAngles",
    forProject(id, () => backToAngles(getDb(), id)),
    [`/ai/${id}`]
  )
}

export async function saveScriptAction(projectId: unknown, scenes: unknown) {
  const id = parseId(projectId)
  return run(
    "saveScript",
    forProject(id, () => saveScript(getDb(), id, scenes)),
    []
  )
}

export async function startAiVideoAction(projectId: unknown) {
  const id = parseId(projectId)
  return run(
    "startAiVideo",
    forProject(id, () => startAiVideo(getDb(), id)),
    [`/ai/${id}`]
  )
}
