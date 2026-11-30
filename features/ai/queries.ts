import "server-only"

import { connection } from "next/server"
import { cache } from "react"

import { getDb } from "@/lib/db"
import { mediaUrl } from "@/lib/format"
import { getLocale } from "@/lib/i18n/server"

import { planFor } from "../accounts/schema"
import { getSession, requireViewer } from "../accounts/session"
import { getProjectSnapshot } from "../pipeline/snapshot"
import { assetRepository, projectRepository } from "../projects/repository"
import { publishingRepository } from "../publishing/repository"
import { getAppSettings } from "../settings/service"
import { voiceSynthAvailable } from "../voice/synth"
import { aiVideosLeft, FREE_RESEARCH_RERUNS } from "./metering"
import { aiRepository } from "./repository"
import { briefLanguage } from "./schema"
import { goMaxMinutes } from "./script"
import type { AiProject } from "./service"
import { aiWriterAvailable } from "./writer"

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
  const [research, script, snapshot, left] = await Promise.all([
    ai.getResearch(id),
    ai.latestScript(id),
    getProjectSnapshot(db, id),
    aiVideosLeft(db, viewer.workspace.id),
  ])
  if (!snapshot) return undefined
  const voiced = script ? await ai.voiceoverFor(id, script.id) : undefined
  const asset = voiced
    ? await assetRepository(db).get(voiced.assetId)
    : undefined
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
  }
})

export type AiProjectPage = NonNullable<
  Awaited<ReturnType<typeof getAiProject>>
>
