"use server"

import { getDb } from "@/lib/db"
import { parseId, runAction as run } from "@/lib/server-action"

import { forProject } from "../accounts/session"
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
