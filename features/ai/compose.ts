import "server-only"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import { partsDuration, storedParts } from "../clips/parts"
import { clipRepository } from "../clips/repository"
import { narrationBeats, narrationEffects } from "../effects/narration"
import {
  removeStaged,
  stageHeldStill,
  type StagedAsset,
} from "../footage/media"
import { footageRepository, type AiShot } from "../footage/repository"
import { fitTimeline, remapPick, shotTargets } from "../footage/timeline"
import { jobQueue } from "../jobs/queue"
import { FILL_LAYOUT } from "../layout/schema"
import { narrationMusic } from "../music/narration"
import { musicRepository } from "../music/repository"
import type { ComposeDetail } from "../pipeline/detail"
import {
  assetRepository,
  projectRepository,
  type Asset,
} from "../projects/repository"
import { getAppSettings } from "../settings/service"
import { COMPOSE } from "./compose-config"
import { narrationFor } from "./narration"
import { aiRepository } from "./repository"
import { NARRATION_MISSING_MESSAGE, type AiProject } from "./service"

export const NO_FOOTAGE_MESSAGE =
  "No footage was found for this script. Go again from the script."

const noFootage = () =>
  new AppError("CONFLICT", NO_FOOTAGE_MESSAGE, { retryable: false })

const STILLS_PROGRESS = { from: 5, to: 85 } as const
const ASSEMBLING_PROGRESS = 90

type Report = (detail: ComposeDetail, progress: number) => void

function stillSpans(shots: readonly AiShot[], assets: Map<string, Asset>) {
  const ends = new Map<string, number>()
  for (const pick of shots.flatMap((shot) => [
    shot.chosen,
    ...shot.alternatives,
  ])) {
    if (assets.get(pick.assetId)?.kind !== "still") continue
    ends.set(pick.assetId, Math.max(ends.get(pick.assetId) ?? 0, pick.endMs))
  }
  return ends
}

async function holdStills(
  stills: Map<string, number>,
  assets: Map<string, Asset>,
  held: StagedAsset[],
  {
    projectId,
    scratch,
    signal,
    report,
  }: { projectId: string; scratch: string; signal: AbortSignal; report: Report }
) {
  const storage = getStorage()
  const map = new Map<string, { assetId: string; shiftMs: number }>()
  const { from, to } = STILLS_PROGRESS
  for (const [assetId, endMs] of stills) {
    report(
      {
        kind: "compose",
        phase: "stills",
        done: map.size,
        total: stills.size,
      },
      from + ((to - from) * map.size) / stills.size
    )
    const still = assets.get(assetId)!
    const staged = await stageHeldStill({
      projectId,
      image: await storage.localCopy(still.storageKey, scratch, signal),
      durationMs: endMs + 2 * COMPOSE.stillHandleMs,
      origin: still.origin!,
      scratch,
      signal,
    })
    held.push(staged)
    map.set(assetId, { assetId: staged.id, shiftMs: COMPOSE.stillHandleMs })
  }
  return map
}

export async function composeDraft(
  db: Db,
  {
    jobId,
    project,
    scratch,
    signal,
    report,
  }: {
    jobId: string
    project: AiProject
    scratch: string
    signal: AbortSignal
    report: Report
  }
): Promise<{ clipId: string; parts: number; held: number; music: boolean }> {
  const narration = await narrationFor(db, project.id)
  if (!narration) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  const { scriptId, voiceover, words } = narration
  const shots = await footageRepository(db).shotsFor(project.id, scriptId)
  if (shots.length === 0) throw noFootage()
  const assets = new Map(
    (await assetRepository(db).listForProject(project.id)).map((asset) => [
      asset.id,
      asset,
    ])
  )
  const stills = stillSpans(shots, assets)

  const held: StagedAsset[] = []
  let saved: {
    clipId: string
    parts: number
    music: boolean
    unused: Asset[]
  }
  try {
    const map = await holdStills(stills, assets, held, {
      projectId: project.id,
      scratch,
      signal,
      report,
    })
    report(
      { kind: "compose", phase: "assembling", done: 0, total: 0 },
      ASSEMBLING_PROGRESS
    )
    const media = new Map(
      [
        ...[...assets.values()].filter((asset) => asset.kind === "footage"),
        ...held,
      ].map((asset) => [
        asset.id,
        { durationMs: asset.durationMs ?? 0, tier: asset.origin?.tier },
      ])
    )
    const parts = fitTimeline(
      shotTargets(
        shots.map((shot) => ({ ...shot, chosen: remapPick(shot.chosen, map) })),
        voiceover.durationMs
      ),
      (assetId) => media.get(assetId)?.durationMs ?? 0
    )
    if (!parts?.length) throw noFootage()

    const lengthMs = partsDuration(parts)
    const script = await aiRepository(db).getScript(project.id, scriptId)
    const effects = narrationEffects(
      narrationBeats({
        scenes: voiceover.scenes,
        onScreen: new Set(
          script?.scenes
            .filter((scene) => scene.onScreenText)
            .map((scene) => scene.id)
        ),
        words,
        parts,
        still: (assetId) => media.get(assetId)?.tier === 5,
      }),
      lengthMs
    )
    const track = project.workspaceId
      ? await musicRepository(db).latestReady(
          project.workspaceId,
          COMPOSE.musicMinTrackMs
        )
      : undefined
    const { captionStyle } = await getAppSettings(db, project.workspaceId)

    saved = await withTransaction(db, async (tx) => {
      if (!(await jobQueue(tx).lockRunning(jobId))) {
        throw new AppError("CANCELLED", "Job was cancelled")
      }
      const assetRows = assetRepository(tx)
      for (const asset of held) {
        await assetRows.create({ ...asset, projectId: project.id })
      }
      const footage = footageRepository(tx)
      await footage.remapPicks(project.id, scriptId, map)
      const inUse = await footage.assetIdsInUse(project.id)
      const unused = [...stills.keys()]
        .filter((id) => !inUse.has(id))
        .map((id) => assets.get(id)!)
      for (const asset of unused) await assetRows.delete(asset.id)
      const music =
        track?.durationMs && (await musicRepository(tx).lock(track.id, "share"))
          ? { id: track.id, durationMs: track.durationMs }
          : null
      const clips = clipRepository(tx)
      await clips.deleteForProject(project.id)
      const [clip] = await clips.addCandidates(project.id, [
        {
          format: "horizontal",
          ...storedParts(parts),
          title: project.name.slice(0, 100),
          hook: "",
          status: "candidate",
          layout: FILL_LAYOUT,
          effects,
          audioMix: narrationMusic(music, lengthMs),
          captionOverrides: {
            pages: [],
            added: [],
            lanes: [],
            style: {
              presetId: captionStyle.presetId,
              overrides: { ...captionStyle.overrides, position: "bottom" },
            },
          },
        },
      ])
      await projectRepository(tx).transition(project.id, "ready_for_review")
      return {
        clipId: clip!.id,
        parts: parts.length,
        music: music !== null,
        unused,
      }
    })
  } catch (error) {
    await removeStaged(held)
    throw error
  }

  const storage = getStorage()
  await Promise.all(
    saved.unused.map((asset) =>
      storage.remove(asset.storageKey).catch((error: unknown) =>
        logger.warn(
          {
            projectId: project.id,
            key: asset.storageKey,
            message: error instanceof Error ? error.message : String(error),
          },
          "couldn't remove a held still's image"
        )
      )
    )
  )
  return {
    clipId: saved.clipId,
    parts: saved.parts,
    held: held.length,
    music: saved.music,
  }
}
