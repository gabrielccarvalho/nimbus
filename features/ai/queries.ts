import "server-only"

import { connection } from "next/server"

import { getDb } from "@/lib/db"
import { getLocale } from "@/lib/i18n/server"

import { planFor } from "../accounts/schema"
import { requireViewer } from "../accounts/session"
import { publishingRepository } from "../publishing/repository"
import { getAppSettings } from "../settings/service"
import { aiVideosLeft } from "./metering"
import { briefLanguage } from "./schema"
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
