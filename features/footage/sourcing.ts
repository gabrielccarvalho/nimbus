import "server-only"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import type { AiVoiceover } from "../ai/repository"
import type { Scene } from "../ai/schema"
import type { AiProject } from "../ai/service"
import { jobQueue } from "../jobs/queue"
import type { SourcingDetail } from "../pipeline/detail"
import { completeStep, throwIfAborted } from "../pipeline/steps/common"
import { assetRepository } from "../projects/repository"
import { createBudget } from "./budget"
import type { CardDesigner } from "./card-designer"
import {
  CARD_LANGUAGES,
  cardFontSet,
  cardFontsRender,
  type CardLayout,
} from "./cards"
import { FOOTAGE } from "./config"
import type { ShotJudge } from "./judge"
import {
  removeStaged,
  stageCard,
  stageTitleCard,
  type StagedAsset,
} from "./media"
import { cardTexts } from "./media-args"
import {
  assignShots,
  clampPick,
  shotSlots,
  type Assignment,
  type Match,
  type Pick,
} from "./plan"
import { footageRepository, type NewShot } from "./repository"
import type { FootageTier, ShotPick } from "./schema"
import {
  providerProblem,
  type FetchedWindow,
  type FootageSource,
} from "./sources"
import type { StillSource } from "./still-sources"
import { fillStills } from "./stills"
import { pendingSlots } from "./youtube"

export type { SourcingDetail }

export type Sourced = {
  assets: StagedAsset[]
  shots: NewShot[]
  byTier: Record<FootageTier | "card" | "titleCard", number>
  visionCalls: number
  stillVisionCalls: number
  youtubeSkipped: boolean
}

export type SourcingScope = {
  sceneIds: ReadonlySet<string>
  exclude: ReadonlySet<string>
}

const FETCH_ROUNDS = 3

const PROGRESS: Record<
  Exclude<SourcingDetail["phase"], "saving" | "stills">,
  [number, number]
> = {
  own: [5, 30],
  youtube: [30, 60],
  stock: [60, 70],
  photos: [80, 87],
  commons: [87, 92],
  cards: [92, 95],
}
const FETCHING: [number, number] = [70, 80]
export const SAVING_PROGRESS = 95

const between = ([from, to]: [number, number], done: number, total: number) =>
  from + ((to - from) * done) / Math.max(total, 1)

const pickId = (pick: Pick) => `${pick.matchKey}@${pick.startMs}-${pick.endMs}`

export async function sourceFootage(input: {
  project: AiProject
  scenes: readonly Scene[]
  voiceover: AiVoiceover
  sources: readonly FootageSource[]
  stills: readonly StillSource[]
  judge: ShotJudge | null
  cards: CardDesigner | null
  scratch: string
  signal: AbortSignal
  report: (detail: SourcingDetail, progress: number) => void
  scope?: SourcingScope
}): Promise<Sourced> {
  const { project, voiceover, judge, scratch, signal, scope } = input
  const voiced = new Set(voiceover.scenes.map((scene) => scene.sceneId))
  const scenes = input.scenes.filter(
    (scene) => voiced.has(scene.id) && (!scope || scope.sceneIds.has(scene.id))
  )
  const byId = new Map(scenes.map((scene) => [scene.id, scene]))
  const slots = shotSlots(voiceover.scenes, voiceover.durationMs).filter(
    (slot) => byId.has(slot.sceneId)
  )
  const vision = createBudget(FOOTAGE.visionCalls)
  const stillVision = createBudget(FOOTAGE.stillVisionCalls)
  const staged = new Map<string, StagedAsset>()
  let last = 0
  const report = (detail: SourcingDetail, progress: number) => {
    last = Math.max(last, progress)
    input.report(detail, last)
  }

  try {
    const matches: Match[] = []
    const owners = new Map<string, FootageSource>()
    let youtubeSkipped = false
    for (const source of input.sources) {
      const range = PROGRESS[source.id]
      report({ kind: "source", phase: source.id, done: 0, total: 0 }, range[0])
      try {
        const found = await source.matches({
          project,
          scenes,
          scratch,
          signal,
          judge,
          vision,
          onProgress(done, total) {
            report(
              { kind: "source", phase: source.id, done, total },
              between(range, done, total)
            )
          },
        })
        // A skipped source lost its connection, so its matches can't be fetched.
        if (found.skipped) {
          if (source.id === "youtube") youtubeSkipped = true
          continue
        }
        for (const match of found.matches) {
          if (scope?.exclude.has(match.sourceKey)) continue
          if (!owners.has(match.key)) owners.set(match.key, source)
          matches.push(match)
        }
      } catch (error) {
        if (!providerProblem(error)) throw error
        logger.warn(
          { code: error.code, message: error.message, source: source.id },
          "couldn't search a footage source, skipping it"
        )
      }
    }

    const fetched = new Map<string, FetchedWindow | null>()
    let fetchDone = 0
    let fetchTotal = 0
    async function fetchPicks(picks: readonly Pick[]) {
      const groups = new Map<string, Pick[]>()
      for (const pick of picks) {
        if (fetched.has(pickId(pick))) continue
        const group = groups.get(pick.matchKey) ?? []
        if (!group.some((other) => pickId(other) === pickId(pick))) {
          group.push(pick)
        }
        groups.set(pick.matchKey, group)
      }
      fetchTotal += groups.size
      const failed = new Set<string>()
      for (const [key, group] of groups) {
        const match = matches.find((candidate) => candidate.key === key)!
        const windows = await owners.get(key)!.fetch({
          match,
          windows: group.map(({ startMs, endMs }) => ({ startMs, endMs })),
          projectId: project.id,
          scratch,
          signal,
        })
        group.forEach((pick, i) => {
          const found = windows?.[i]
          const window = found
            ? {
                ...found,
                asset: {
                  ...found.asset,
                  origin: { ...found.asset.origin, sourceKey: match.sourceKey },
                },
              }
            : null
          if (window) staged.set(window.asset.id, window.asset)
          fetched.set(pickId(pick), window)
        })
        if (!windows) failed.add(key)
        fetchDone++
        report(
          {
            kind: "source",
            phase: owners.get(key)!.id,
            done: fetchDone,
            total: fetchTotal,
          },
          between(FETCHING, fetchDone, fetchTotal)
        )
      }
      return failed
    }

    const excluded = new Set<string>()
    const assign = () =>
      assignShots({ slots, matches, totalMs: voiceover.durationMs, excluded })
    let assignments: Assignment[] = assign()
    const planned = assignments
    const toPick = (pick: Pick | null): ShotPick | null => {
      const window = pick ? fetched.get(pickId(pick)) : undefined
      if (!pick || !window) return null
      return clampPick(
        {
          assetId: window.asset.id,
          startMs: pick.startMs - window.offsetMs,
          endMs: pick.endMs - window.offsetMs,
        },
        window.asset.durationMs
      )
    }
    for (let round = 1; ; round++) {
      const chosen = assignments.flatMap((assignment) =>
        assignment.chosen ? [assignment.chosen] : []
      )
      const failed = await fetchPicks(chosen)
      for (const pick of chosen) {
        if (fetched.get(pickId(pick)) && !toPick(pick)) {
          failed.add(pick.matchKey)
        }
      }
      if (failed.size === 0 || round === FETCH_ROUNDS) break
      for (const key of failed) excluded.add(key)
      assignments = assign()
    }
    const pending = pendingSlots({
      slots,
      planned,
      final: assignments.map((assignment) => ({
        ...assignment,
        chosen: toPick(assignment.chosen) ? assignment.chosen : null,
      })),
      matchesByKey: new Map(matches.map((match) => [match.key, match])),
      youtubeSkipped,
    })
    await fetchPicks(
      assignments.flatMap((assignment) =>
        toPick(assignment.chosen) ? assignment.alternatives : []
      )
    )

    const picked = new Map<
      number,
      { chosen: ShotPick; alternatives: ShotPick[] }
    >()
    assignments.forEach((assignment, i) => {
      const chosen = toPick(assignment.chosen)
      if (!chosen) return
      picked.set(i, {
        chosen,
        alternatives: assignment.alternatives.flatMap((pick) => {
          const alternative = toPick(pick)
          return alternative ? [alternative] : []
        }),
      })
    })

    const empty = scenes.flatMap((scene) => {
      const sceneSlots = slots.flatMap((slot, i) =>
        slot.sceneId === scene.id && !picked.has(i) ? [{ slot, i }] : []
      )
      const index = input.scenes.indexOf(scene)
      return sceneSlots.length ? [{ scene, index, sceneSlots }] : []
    })
    const stills = await fillStills({
      scenes: empty.map(({ scene, index, sceneSlots }) => ({
        scene,
        index,
        slots: sceneSlots.map(({ slot }) => slot),
      })),
      sources: input.stills,
      judge,
      vision: stillVision,
      projectId: project.id,
      scratch,
      signal,
      onProgress(phase, done, total) {
        report(
          { kind: "source", phase, done, total },
          between(PROGRESS[phase], done, total)
        )
      },
    })
    for (const asset of stills.values()) staged.set(asset.id, asset)

    // A scoped run only looks for footage; a slot it can't fill keeps its own.
    const carded: typeof empty = []
    for (const entry of empty) {
      const still = stills.get(entry.scene.id)
      const first = entry.sceneSlots[0]!.slot.startMs
      const picks = entry.sceneSlots.map(({ slot }) =>
        still
          ? clampPick(
              {
                assetId: still.id,
                startMs: slot.startMs - first,
                endMs: slot.endMs - first,
              },
              still.durationMs
            )
          : null
      )
      if (!picks.every(Boolean)) {
        if (!scope) carded.push(entry)
        continue
      }
      entry.sceneSlots.forEach(({ i }, n) =>
        picked.set(i, { chosen: picks[n]!, alternatives: [] })
      )
    }

    if (carded.length) {
      report(
        { kind: "source", phase: "cards", done: 0, total: carded.length },
        PROGRESS.cards[0]
      )
    }
    const layouts = await designCards({
      designer: input.cards,
      project,
      scenes: carded.map(({ scene }) => scene),
      signal,
    })
    for (const [done, { scene, sceneSlots }] of carded.entries()) {
      const layout = layouts.get(scene.id)
      const designed =
        layout &&
        (await stageCard({
          projectId: project.id,
          layout,
          language: project.brief.language,
          scratch,
          signal,
        }).catch(designFailed({ sceneId: scene.id })))
      const card =
        designed ||
        (await stageTitleCard({
          projectId: project.id,
          text: scene.narration,
          language: project.brief.language,
          scratch,
          signal,
        }))
      staged.set(card.id, card)
      for (const { slot, i } of sceneSlots) {
        picked.set(i, {
          chosen: {
            assetId: card.id,
            startMs: 0,
            endMs: slot.endMs - slot.startMs,
          },
          alternatives: [],
        })
      }
      report(
        {
          kind: "source",
          phase: "cards",
          done: done + 1,
          total: carded.length,
        },
        between(PROGRESS.cards, done + 1, carded.length)
      )
    }
    throwIfAborted(signal)

    const shots: NewShot[] = slots.flatMap((slot, i) => {
      const pick = picked.get(i)
      return pick
        ? [
            {
              ...slot,
              ...pick,
              youtubePending: pending.has(`${slot.sceneId}:${slot.slot}`),
            },
          ]
        : []
    })
    const used = new Set(
      shots.flatMap((shot) =>
        [shot.chosen, ...shot.alternatives].map((pick) => pick.assetId)
      )
    )
    const unused = [...staged.values()].filter((asset) => !used.has(asset.id))
    await removeStaged(unused)
    const byTier: Sourced["byTier"] = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
      card: 0,
      titleCard: 0,
    }
    for (const shot of shots) {
      const { licence, tier } = staged.get(shot.chosen.assetId)!.origin
      byTier[
        licence === "title_card"
          ? "titleCard"
          : licence === "designed_card"
            ? "card"
            : tier
      ]++
    }
    return {
      assets: [...staged.values()].filter((asset) => used.has(asset.id)),
      shots,
      byTier,
      visionCalls: vision.used,
      stillVisionCalls: stillVision.used,
      youtubeSkipped,
    }
  } catch (error) {
    await removeStaged([...staged.values()])
    throw error
  }
}

function designFailed(context: Record<string, unknown>) {
  return (error: unknown) => {
    if (!providerProblem(error)) throw error
    logger.warn(
      { ...context, code: error.code, message: error.message },
      "couldn't design a card, using a title card"
    )
    return null
  }
}

async function designCards({
  designer,
  project,
  scenes,
  signal,
}: {
  designer: CardDesigner | null
  project: AiProject
  scenes: readonly Scene[]
  signal: AbortSignal
}) {
  const layouts = new Map<string, CardLayout>()
  const { language } = project.brief
  if (!designer || !CARD_LANGUAGES.includes(language)) return layouts
  const set = cardFontSet(language)
  const calls = createBudget(FOOTAGE.cardCalls)
  const wanted = scenes.slice(0, FOOTAGE.cards)
  for (let at = 0; at < wanted.length; at += FOOTAGE.cardScenesPerCall) {
    if (!calls.take()) break
    const batch = wanted.slice(at, at + FOOTAGE.cardScenesPerCall)
    const designed = await designer
      .design(
        {
          topic: project.brief.topic,
          language,
          scenes: batch.map((scene) => ({
            sceneId: scene.id,
            narration: scene.narration,
            visual: scene.visual,
            onScreenText: scene.onScreenText ?? null,
          })),
        },
        signal
      )
      .catch(designFailed({ scenes: batch.length }))
    for (const [sceneId, layout] of designed ?? []) {
      if (cardFontsRender(layout, set) && cardTexts(layout, set)) {
        layouts.set(sceneId, layout)
      }
    }
  }
  return layouts
}

export async function saveFootage(
  db: Db,
  {
    jobId,
    project,
    scriptId,
    sourced,
  }: {
    jobId: string
    project: AiProject
    scriptId: string
    sourced: Sourced
  }
): Promise<void> {
  let replaced: string[]
  try {
    replaced = await withTransaction(db, async (tx) => {
      if (!(await jobQueue(tx).lockRunning(jobId))) {
        throw new AppError("CANCELLED", "Job was cancelled")
      }
      const assets = assetRepository(tx)
      for (const asset of sourced.assets) {
        await assets.create({ ...asset, projectId: project.id })
      }
      const footage = footageRepository(tx)
      await footage.replaceShots(project.id, scriptId, sourced.shots)
      const inUse = await footage.assetIdsInUse(project.id)
      const stale = (await assets.listForProject(project.id)).filter(
        (asset) =>
          (asset.kind === "footage" || asset.kind === "still") &&
          !inUse.has(asset.id)
      )
      for (const asset of stale) await assets.delete(asset.id)
      await completeStep(tx, project.id, "composing", "compose")
      return stale.map((asset) => asset.storageKey)
    })
  } catch (error) {
    await removeStaged(sourced.assets)
    throw error
  }

  const storage = getStorage()
  await Promise.all(
    replaced.map((key) =>
      storage.remove(key).catch((error: unknown) =>
        logger.warn(
          {
            projectId: project.id,
            key,
            message: error instanceof Error ? error.message : String(error),
          },
          "couldn't remove replaced footage"
        )
      )
    )
  )
}
