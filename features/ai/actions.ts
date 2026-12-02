"use server"

import { z } from "zod"

import { getDb } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { parseId as parseAnyId, runAction as run } from "@/lib/server-action"

import { forProject, requireActor } from "../accounts/session"
import { cancelDraftEdit } from "./draft-lock"
import { requestRevoice } from "./revoice-service"
import {
  backToAngles,
  backToScript,
  chooseAngle,
  createAiProject,
  researchAgain,
  saveScript,
  setVoice,
  startAiVideo,
} from "./service"

const parseId = (input: unknown) => parseAnyId(input, "project id")

const versionSchema = z.number().int().positive()

function parseVersion(input: unknown) {
  const parsed = versionSchema.safeParse(input)
  if (!parsed.success) {
    throw new AppError("VALIDATION", "Invalid script version")
  }
  return parsed.data
}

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

export async function cancelDraftEditAction(projectId: unknown) {
  const id = parseId(projectId)
  return run(
    "cancelDraftEdit",
    forProject(id, () => cancelDraftEdit(getDb(), id)),
    [`/projects/${id}/clips`]
  )
}

export async function revoiceSceneAction(
  projectId: unknown,
  sceneId: unknown,
  narration: unknown
) {
  const id = parseId(projectId)
  const scene = parseAnyId(sceneId, "scene id")
  return run(
    "revoiceScene",
    forProject(id, () => requestRevoice(getDb(), id, scene, narration)),
    [`/projects/${id}/clips`]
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

export async function backToScriptAction(projectId: unknown) {
  const id = parseId(projectId)
  return run(
    "backToScript",
    forProject(id, () => backToScript(getDb(), id)),
    [`/ai/${id}`]
  )
}

export async function saveScriptAction(
  projectId: unknown,
  scenes: unknown,
  baseVersion: unknown
) {
  const id = parseId(projectId)
  return run(
    "saveScript",
    forProject(id, () =>
      saveScript(getDb(), id, scenes, parseVersion(baseVersion))
    ),
    []
  )
}

export async function startAiVideoAction(projectId: unknown, version: unknown) {
  const id = parseId(projectId)
  return run(
    "startAiVideo",
    forProject(id, () => startAiVideo(getDb(), id, parseVersion(version))),
    [`/ai/${id}`]
  )
}

export async function setVoiceAction(projectId: unknown, voice: unknown) {
  const id = parseId(projectId)
  return run(
    "setVoice",
    forProject(id, () => setVoice(getDb(), id, voice)),
    [`/ai/${id}`]
  )
}
