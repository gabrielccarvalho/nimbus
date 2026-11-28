import "server-only"

import { newId, withTransaction, type Db } from "@/lib/db"
import type { Logger } from "@/lib/logger"

import { assertStorageAllowance } from "../accounts/usage"
import { jobQueue } from "../jobs/queue"
import { projectRepository } from "../projects/repository"
import { parseImportOptions, projectSettingsFromApp } from "../projects/upload"
import type { AudiencePoint } from "../analysis/schema"
import { getDownloader } from "./index"
import { parseVideoUrl, placeholderName } from "./url"

export async function importFromUrl(
  db: Db,
  input: unknown,
  options: unknown = {},
  workspaceId: string | null = null,
  userId: string | null = null
) {
  const url = parseVideoUrl(input)
  await assertStorageAllowance(db, workspaceId)
  const projectId = newId()
  const settings = await projectSettingsFromApp(
    parseImportOptions(options),
    workspaceId
  )
  await withTransaction(db, async (tx) => {
    await projectRepository(tx).create({
      id: projectId,
      workspaceId,
      name: placeholderName(url).slice(0, 120),
      settings,
      sourceUrl: url,
      importedBy: userId,
    })
    await jobQueue(tx).enqueue({ type: "download", projectId })
  })
  return { projectId }
}

export async function loadAudienceHeatmap(
  db: Db,
  project: {
    id: string
    sourceUrl: string | null
    audienceHeatmap: AudiencePoint[] | null
  },
  { signal, logger }: { signal?: AbortSignal; logger: Logger }
): Promise<AudiencePoint[]> {
  if (project.audienceHeatmap || !project.sourceUrl) {
    return project.audienceHeatmap ?? []
  }
  try {
    const { heatmap } = await getDownloader().info(project.sourceUrl, signal)
    await projectRepository(db).setAudienceHeatmap(project.id, heatmap)
    return heatmap
  } catch (error) {
    if (signal?.aborted) throw error
    logger.warn({ err: error }, "couldn't fetch the video's replay heatmap")
    return []
  }
}
