"use server"

import { getDb } from "@/lib/db"
import { parseId, runAction as run } from "@/lib/server-action"

import { forProject } from "../accounts/session"
import { requestRefind } from "./refind"
import { chooseShot } from "./service"

export async function chooseShotAction(
  projectId: unknown,
  shotId: unknown,
  assetId: unknown
) {
  const id = parseId(projectId, "project id")
  const shot = parseId(shotId, "shot id")
  const asset = parseId(assetId, "asset id")
  return run(
    "chooseShot",
    forProject(id, () => chooseShot(getDb(), id, shot, asset)),
    [`/ai/${id}/script`]
  )
}

export async function fetchYouTubeMatchesAction(projectId: unknown) {
  const id = parseId(projectId, "project id")
  return run(
    "fetchYouTubeMatches",
    forProject(id, () => requestRefind(getDb(), id, { mode: "youtube" })),
    [`/projects/${id}/clips`]
  )
}

export async function searchShotAgainAction(
  projectId: unknown,
  shotId: unknown
) {
  const id = parseId(projectId, "project id")
  const shot = parseId(shotId, "shot id")
  return run(
    "searchShotAgain",
    forProject(id, () =>
      requestRefind(getDb(), id, { mode: "search", shotId: shot })
    ),
    [`/projects/${id}/clips`]
  )
}
