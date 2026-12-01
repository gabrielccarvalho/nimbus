import "server-only"

import { connection } from "next/server"
import { cache } from "react"

import { getDb, type Db } from "@/lib/db"
import { mediaUrl } from "@/lib/format"
import { getLocale } from "@/lib/i18n/server"

import { planFor } from "../accounts/schema"
import { getSession, requireViewer } from "../accounts/session"
import { clipRepository } from "../clips/repository"
import { footageRepository } from "../footage/repository"
import {
  shotsEditable,
  type FootageOrigin,
  type ShotPick,
} from "../footage/schema"
import { getProjectSnapshot } from "../pipeline/snapshot"
import {
  assetRepository,
  projectRepository,
  type Asset,
} from "../projects/repository"
import { publishingRepository } from "../publishing/repository"
import { getAppSettings } from "../settings/service"
import { voiceSynthAvailable } from "../voice/synth"
import { aiVideosLeft, FREE_RESEARCH_RERUNS } from "./metering"
import { aiRepository } from "./repository"
import { briefLanguage } from "./schema"
import { goMaxMinutes } from "./script"
import type { AiProject } from "./service"
import { aiWriterAvailable } from "./writer"

export type PageShotMedia = {
  assetId: string
  url: string
  kind: "footage" | "still"
  startMs: number
  endMs: number
  origin: FootageOrigin
}

export type PageShot = {
  id: string
  sceneId: string
  slot: number
  startMs: number
  endMs: number
  youtubePending: boolean
  edited: boolean
  chosen: PageShotMedia
  alternatives: PageShotMedia[]
}

function shotMedia(
  pick: ShotPick,
  assets: ReadonlyMap<string, Asset>
): PageShotMedia | null {
  const asset = assets.get(pick.assetId)
  if (!asset?.origin || (asset.kind !== "footage" && asset.kind !== "still")) {
    return null
  }
  return {
    ...pick,
    url: mediaUrl(asset.storageKey),
    kind: asset.kind,
    origin: asset.origin,
  }
}

export async function pageShots(
  db: Db,
  projectId: string,
  scriptId: string
): Promise<PageShot[]> {
  const [rows, assets] = await Promise.all([
    footageRepository(db).shotsFor(projectId, scriptId),
    assetRepository(db).listForProject(projectId),
  ])
  const byId = new Map(assets.map((each) => [each.id, each]))
  return rows.flatMap((row): PageShot[] => {
    const chosen = shotMedia(row.chosen, byId)
    if (!chosen) return []
    return [
      {
        id: row.id,
        sceneId: row.sceneId,
        slot: row.slot,
        startMs: row.startMs,
        endMs: row.endMs,
        youtubePending: row.youtubePending,
        edited: row.editedAt !== null,
        chosen,
        alternatives: row.alternatives.flatMap(
          (pick) => shotMedia(pick, byId) ?? []
        ),
      },
    ]
  })
}

export async function getNewAiVideoPage() {
  await connection()
  const { workspace } = await requireViewer()
  const db = getDb()
  const [settings, channel, left, locale] = await Promise.all([
    getAppSettings(db, workspace.id),
    publishingRepository(db).getChannel(workspace.id),
    aiVideosLeft(db, workspace.id),
    getLocale(),
  ])
  const plan = planFor(workspace.plan)
  return {
    workspaceName: workspace.name,
    defaults: { language: briefLanguage(settings.language, locale) },
    hasChannel: Boolean(channel),
    writerAvailable: aiWriterAvailable(),
    plan: {
      aiVideos: plan.aiVideos,
      left,
      maxMinutes: plan.aiVideoMaxMinutes,
    },
  }
}

export const getAiProject = cache(async (id: string) => {
  await connection()
  const db = getDb()
  const [viewer, project] = await Promise.all([
    getSession(),
    projectRepository(db).get(id),
  ])
  if (
    !viewer ||
    project?.workspaceId !== viewer.workspace.id ||
    project.kind !== "ai" ||
    !project.brief
  ) {
    return undefined
  }
  const ai = aiRepository(db)
  const [research, script, snapshot, left, clips] = await Promise.all([
    ai.getResearch(id),
    ai.latestScript(id),
    getProjectSnapshot(db, id),
    aiVideosLeft(db, viewer.workspace.id),
    clipRepository(db).listForProject(id),
  ])
  if (!snapshot) return undefined
  const voiced = script ? await ai.voiceoverFor(id, script.id) : undefined
  const [shots, voiceAsset] = voiced
    ? await Promise.all([
        pageShots(db, id, voiced.scriptId),
        assetRepository(db).get(voiced.assetId),
      ])
    : []
  const asset = voiceAsset?.projectId === id ? voiceAsset : undefined
  const aiProject: AiProject = { ...project, kind: "ai", brief: project.brief }
  return {
    project: aiProject,
    research: research ?? null,
    script: script ?? null,
    snapshot,
    aiVideosLeft: left,
    goMaxMinutes: goMaxMinutes(
      planFor(viewer.workspace.plan).aiVideoMaxMinutes
    ),
    freeRerunsLeft: Math.max(
      0,
      1 + FREE_RESEARCH_RERUNS - (research?.runs ?? 0)
    ),
    voiceAvailable: voiceSynthAvailable(),
    voiceover:
      voiced && asset
        ? {
            url: mediaUrl(asset.storageKey),
            durationMs: voiced.durationMs,
            voice: voiced.voice,
            scenes: voiced.scenes,
          }
        : null,
    shots: shots?.length ? shots : null,
    shotsEditable: shotsEditable(project),
    draftClipId: clips.find((clip) => clip.format === "horizontal")?.id ?? null,
  }
})

export type AiProjectPage = NonNullable<
  Awaited<ReturnType<typeof getAiProject>>
>
