import "server-only"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import {
  assetRepository,
  projectRepository,
  type Asset,
} from "../projects/repository"
import { FOOTAGE } from "./config"
import { sourceShareMs } from "./plan"
import { footageRepository } from "./repository"
import { shotsEditable } from "./schema"

// Stills aren't limited by share. Footage saved before origins kept their
// source key counts by its link, or a recording's by its name.
function sourceOf(asset: Asset | undefined) {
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
    const source = sourceOf(assets.get(picked.assetId))
    if (source) {
      const shots = await footage.shotsFor(projectId, shot.scriptId)
      const totalMs = Math.max(...shots.map((other) => other.endMs))
      const usedMs = shots
        .filter(
          (other) =>
            other.id !== shot.id &&
            sourceOf(assets.get(other.chosen.assetId)) === source
        )
        .reduce((sum, other) => sum + other.endMs - other.startMs, 0)
      if (usedMs + shot.endMs - shot.startMs > sourceShareMs(totalMs)) {
        throw new AppError(
          "CONFLICT",
          `At most ${Math.round(FOOTAGE.sourceMaxShare * 100)}% of the video can come from one source`
        )
      }
    }

    await footage.swap(
      shot.id,
      picked,
      shot.alternatives.map((alt) => (alt === picked ? shot.chosen : alt))
    )
  })
}
