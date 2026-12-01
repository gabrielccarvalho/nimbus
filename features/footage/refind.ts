import "server-only"

import { isDeepStrictEqual } from "node:util"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import { assertDraftIdle } from "../ai/draft-lock"
import { clipParts, storedParts, type ClipPart } from "../clips/parts"
import { clipRepository } from "../clips/repository"
import { jobQueue } from "../jobs/queue"
import type { JobPayload } from "../jobs/schema"
import {
  assetRepository,
  projectRepository,
  type Asset,
} from "../projects/repository"
import { FOOTAGE } from "./config"
import { removeStaged, type StagedAsset } from "./media"
import { newSourceShareProblem } from "./plan"
import { footageRepository, type AiShot } from "./repository"
import type { ShotPick } from "./schema"
import { footageSource } from "./service"
import type { Sourced } from "./sourcing"
import { swapShot } from "./timeline"

export type RefindRequest = JobPayload<"refind_footage">

export const SEARCH_CAP_MESSAGE = "You've searched 30 times for this video."

const REVIEWABLE = new Set(["ready_for_review", "done"])

export async function requestRefind(
  db: Db,
  projectId: string,
  request: RefindRequest
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const projects = projectRepository(tx)
    const project = await projects.lock(projectId)
    if (project.kind !== "ai") {
      throw new AppError("NOT_FOUND", "AI video not found")
    }
    if (!REVIEWABLE.has(project.status)) {
      throw new AppError(
        "CONFLICT",
        "Footage can change while the draft waits for review"
      )
    }
    await assertDraftIdle(tx, projectId)
    const queue = jobQueue(tx)
    if ((await queue.countActive(projectId, ["render_clip"])) > 0) {
      throw new AppError("CONFLICT", "Wait for the render to finish")
    }
    if (project.aiSearches >= FOOTAGE.searchesPerVideo) {
      throw new AppError("CONFLICT", SEARCH_CAP_MESSAGE)
    }
    const footage = footageRepository(tx)
    if (
      request.mode === "youtube" &&
      (await footage.waitingForYouTube(projectId)).length === 0
    ) {
      throw new AppError("CONFLICT", "No shot is waiting for YouTube footage")
    }
    if (
      request.mode === "search" &&
      !(await footage.getShot(projectId, request.shotId))
    ) {
      throw new AppError("NOT_FOUND", "Shot not found")
    }
    await projects.countSearch(projectId)
    await queue.enqueue({
      type: "refind_footage",
      projectId,
      payload: request,
    })
  })
}

const fromYouTube = (asset: StagedAsset | undefined) =>
  asset?.origin.tier === 2 || asset?.origin.tier === 3

const withoutRepeats = (picks: readonly ShotPick[]) =>
  picks.filter(
    (pick, i) =>
      picks.findIndex((other) => other.assetId === pick.assetId) === i
  )

export async function saveRefound(
  db: Db,
  {
    jobId,
    projectId,
    request,
    targets,
    sourced,
  }: {
    jobId: string
    projectId: string
    request: RefindRequest
    targets: readonly AiShot[]
    sourced: Sourced
  }
): Promise<boolean> {
  const staged = new Map(sourced.assets.map((asset) => [asset.id, asset]))
  const kept = new Set<string>()
  const found = (shot: AiShot) =>
    sourced.shots.find(
      (each) => each.sceneId === shot.sceneId && each.slot === shot.slot
    )

  let changed = false
  let replaced: string[]
  try {
    replaced = await withTransaction(db, async (tx) => {
      if (!(await jobQueue(tx).lockRunning(jobId))) {
        throw new AppError("CANCELLED", "Job was cancelled")
      }
      const assets = assetRepository(tx)
      const existing = new Map<string, Asset | StagedAsset>(
        (await assets.listForProject(projectId)).map((asset) => [
          asset.id,
          asset,
        ])
      )
      for (const asset of staged.values()) existing.set(asset.id, asset)
      const footage = footageRepository(tx)
      const clips = clipRepository(tx)
      const draft = (await clips.listForProject(projectId)).find(
        (clip) => clip.format === "horizontal"
      )
      // Shot edits save under the clip's lock, so the shots read after it are current.
      const clip = draft && (await clips.lock(draft.id))

      if (request.mode === "search") {
        const shot = await footage.getShot(projectId, request.shotId)
        const next = shot && found(shot)
        if (shot && next) {
          const alternatives = withoutRepeats(
            [next.chosen, ...next.alternatives].filter(
              (pick) => pick.assetId !== shot.chosen.assetId
            )
          ).slice(0, FOOTAGE.alternatives + 1)
          for (const pick of alternatives) kept.add(pick.assetId)
          changed =
            alternatives.length > 0 &&
            !isDeepStrictEqual(alternatives, shot.alternatives)
          if (changed) await footage.refound(shot.id, { alternatives })
        }
      } else {
        const sourcedIds = new Set(targets.map((shot) => shot.id))
        const waiting = (await footage.waitingForYouTube(projectId)).filter(
          (shot) => sourcedIds.has(shot.id)
        )
        const before = clip ? [...clipParts(clip)] : []
        let parts: ClipPart[] = before
        const totalMs = Math.max(
          ...(await footage.shotsFor(projectId, targets[0]!.scriptId)).map(
            (shot) => shot.endMs
          )
        )
        const durationOf = (assetId: string) =>
          existing.get(assetId)?.durationMs ?? 0
        for (const shot of waiting) {
          const pick = found(shot)?.chosen
          const next =
            pick &&
            fromYouTube(staged.get(pick.assetId)) &&
            swapShot(parts, shot.id, pick, durationOf)
          if (
            !pick ||
            !next ||
            newSourceShareProblem(
              before,
              next,
              (assetId) => footageSource(existing.get(assetId)),
              totalMs
            )
          ) {
            await footage.refound(shot.id, { youtubePending: false })
            continue
          }
          parts = next
          changed = true
          kept.add(pick.assetId)
          await footage.refound(shot.id, {
            chosen: pick,
            alternatives: withoutRepeats([shot.chosen, ...shot.alternatives]),
            youtubePending: false,
          })
        }
        if (clip && parts !== before) {
          await clips.update(clip.id, {
            ...storedParts(parts),
            status: clip.status === "rendered" ? "approved" : clip.status,
            version: clip.version + 1,
          })
        }
      }

      for (const id of kept) {
        await assets.create({ ...staged.get(id)!, projectId })
      }
      const inUse = await footage.assetIdsInUse(projectId)
      for (const clip of await clipRepository(tx).listForProject(projectId)) {
        for (const part of clipParts(clip)) {
          if (part.assetId) inUse.add(part.assetId)
        }
      }
      const stale = (await assets.listForProject(projectId)).filter(
        (asset) =>
          (asset.kind === "footage" || asset.kind === "still") &&
          !inUse.has(asset.id)
      )
      for (const asset of stale) await assets.delete(asset.id)
      return stale.map((asset) => asset.storageKey)
    })
  } catch (error) {
    await removeStaged(sourced.assets)
    throw error
  }

  await removeStaged(sourced.assets.filter((asset) => !kept.has(asset.id)))
  const storage = getStorage()
  await Promise.all(
    replaced.map((key) =>
      storage.remove(key).catch((error: unknown) =>
        logger.warn(
          {
            projectId,
            key,
            message: error instanceof Error ? error.message : String(error),
          },
          "couldn't remove replaced footage"
        )
      )
    )
  )
  return changed
}
