import "server-only"

import { isDeepStrictEqual } from "node:util"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import type { ClipPart } from "../clips/parts"
import {
  assetRepository,
  projectRepository,
  type Asset,
} from "../projects/repository"
import { FOOTAGE } from "./config"
import { SOURCE_SHARE_MESSAGE, sourceShareMs } from "./plan"
import { footageRepository } from "./repository"
import { shotsEditable, type ShotPick } from "./schema"

// Stills aren't limited by share. Footage saved before origins kept their
// source key counts by its link, or a recording's by its name.
export function footageSource(asset: Asset | undefined) {
  if (asset?.kind !== "footage" || !asset.origin) return null
  const { origin } = asset
  return (
    origin.sourceKey ??
    origin.sourceUrl ??
    `${origin.licence}:${origin.title ?? asset.id}`
  )
}

export async function chooseShot(
  db: Db,
  projectId: string,
  shotId: string,
  assetId: string
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const project = await projectRepository(tx).lock(projectId)
    const footage = footageRepository(tx)
    const shot = await footage.getShot(projectId, shotId)
    if (!shot) throw new AppError("NOT_FOUND", "Shot not found")
    if (!shotsEditable(project)) {
      throw new AppError("CONFLICT", "Footage can only change once it's found")
    }
    const picked = shot.alternatives.find((alt) => alt.assetId === assetId)
    if (!picked) {
      throw new AppError("VALIDATION", "Pick one of this shot's alternatives")
    }

    const assets = new Map(
      (await assetRepository(tx).listForProject(projectId)).map((asset) => [
        asset.id,
        asset,
      ])
    )
    const source = footageSource(assets.get(picked.assetId))
    if (source) {
      const shots = await footage.shotsFor(projectId, shot.scriptId)
      const totalMs = Math.max(...shots.map((other) => other.endMs))
      const usedMs = shots
        .filter(
          (other) =>
            other.id !== shot.id &&
            footageSource(assets.get(other.chosen.assetId)) === source
        )
        .reduce((sum, other) => sum + other.endMs - other.startMs, 0)
      if (usedMs + shot.endMs - shot.startMs > sourceShareMs(totalMs)) {
        throw new AppError("CONFLICT", SOURCE_SHARE_MESSAGE)
      }
    }

    await footage.swap(
      shot.id,
      picked,
      shot.alternatives.map((alt) => (alt === picked ? shot.chosen : alt))
    )
  })
}

export async function syncShotEdits(
  tx: Db,
  projectId: string,
  before: readonly ClipPart[],
  after: readonly ClipPart[]
): Promise<void> {
  const ids = [...new Set(after.flatMap((part) => part.shotId ?? []))]
  const footage = footageRepository(tx)
  const shots = await footage.shotsIn(projectId, ids)
  if (shots.length !== ids.length) {
    throw new AppError("NOT_FOUND", "Shot not found")
  }
  for (const shot of shots) {
    const old = before.filter((part) => part.shotId === shot.id)
    const next = after.filter((part) => part.shotId === shot.id)
    const picked = next.find(
      (part) =>
        part.assetId !== shot.chosen.assetId &&
        !old.some((other) => other.assetId === part.assetId)
    )
    if (!picked?.assetId) {
      if (!isDeepStrictEqual(old, next)) await footage.markEdited(shot.id)
      continue
    }
    const pick: ShotPick = {
      assetId: picked.assetId,
      startMs: picked.startMs,
      endMs: picked.endMs,
    }
    const listed = shot.alternatives.some((alt) => alt.assetId === pick.assetId)
    const kept = listed
      ? shot.alternatives.map((alt) =>
          alt.assetId === pick.assetId ? shot.chosen : alt
        )
      : [shot.chosen, ...shot.alternatives]
    const alternatives = kept
      .filter(
        (alt, i) =>
          alt.assetId !== pick.assetId &&
          kept.findIndex((other) => other.assetId === alt.assetId) === i
      )
      .slice(0, FOOTAGE.alternatives + 1)
    await footage.swap(shot.id, pick, alternatives)
  }
}
