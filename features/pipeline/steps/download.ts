import "server-only"

import path from "node:path"

import { getEnv } from "@/lib/env"
import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { getStorage, storageKeys } from "@/lib/storage"
import { assertDiskSpace } from "@/lib/storage/disk"

import { assertStorageAllowance } from "../../accounts/usage"
import { getDownloader } from "../../downloads"
import { isPublicUrl } from "../../downloads/url"
import type { JobContext, JobHandler } from "../../jobs/worker-loop"
import {
  ACCEPTED_VIDEO_TYPES,
  mimeFromFileName,
} from "../../projects/media-type"
import { assetRepository, projectRepository } from "../../projects/repository"
import { relayRepository } from "../../relay/repository"
import { runFfmpeg } from "../../render/ffmpeg-runner"
import { projectNameSchema } from "../../projects/schema"
import { normalizeLanguage } from "../../transcription/language"
import type { StepDetail } from "../detail"
import { beginStep, completeStep, produceFile, throwIfAborted } from "./common"

async function saveThumbnail(
  db: Db,
  projectId: string,
  url: string,
  { signal, scratch }: Pick<JobContext, "signal" | "scratch">
) {
  const assets = assetRepository(db)
  if (await assets.findByKind(projectId, "thumbnail")) return
  const storage = getStorage()
  const key = storageKeys.thumbnail(projectId)
  await produceFile(scratch, key, (file) =>
    runFfmpeg(
      ["-i", url, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", file],
      { signal, timeoutMs: 30_000 }
    )
  )
  await assets.create({
    projectId,
    kind: "thumbnail",
    storageKey: key,
    mime: "image/jpeg",
    bytes: (await storage.stat(key))?.bytes ?? 0,
    width: 640,
  })
}

export const downloadStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const project = await beginStep(db, job.projectId, "downloading")
  if (project.sourceAssetId) {
    await completeStep(db, project.id, "uploaded", "probe")
    return
  }
  if (!project.sourceUrl) {
    throw new AppError("VALIDATION", "This project has no link to download")
  }
  const env = getEnv()
  const storage = getStorage()
  const projects = projectRepository(db)
  // A worker that died mid-import leaves its tasks for the extension to claim.
  await relayRepository(db).deleteForJob(job.id)
  const downloader = getDownloader({
    relayUserId: project.importedBy,
    jobId: job.id,
    logger,
  })

  const reportWaiting = (waitingForBrowser: boolean) =>
    reportDetail({
      kind: "download",
      waitingForBrowser,
      downloadedBytes: 0,
      totalBytes: null,
      bytesPerSecond: null,
      etaSeconds: null,
    } satisfies StepDetail)
  const info = await downloader.info(project.sourceUrl, signal, reportWaiting)
  if (info.isLive) {
    throw new AppError(
      "VALIDATION",
      "This is a live stream. Import it once the stream has ended."
    )
  }
  const name = projectNameSchema.safeParse(info.title.slice(0, 120))
  if (name.success) await projects.rename(project.id, name.data)
  await projects.setAudienceHeatmap(project.id, info.heatmap)
  const language = normalizeLanguage(info.language)
  if (language) await projects.setSourceLanguage(project.id, language)
  if (info.thumbnailUrl && isPublicUrl(info.thumbnailUrl)) {
    await saveThumbnail(db, project.id, info.thumbnailUrl, {
      signal,
      scratch,
    }).catch((error: unknown) =>
      logger.warn({ err: error }, "couldn't save the video's thumbnail")
    )
  }
  if (info.approxBytes) {
    if (info.approxBytes > env.MAX_UPLOAD_BYTES) {
      throw new AppError(
        "TOO_LARGE",
        "This video is larger than the upload limit"
      )
    }
    await assertStorageAllowance(db, project.workspaceId, info.approxBytes)
    await assertDiskSpace(
      env.SCRATCH_DIR,
      downloader.scratchBytes?.(info.approxBytes) ?? info.approxBytes,
      "download this video"
    )
  }
  reportProgress(2)

  const file = await downloader.download({
    url: project.sourceUrl,
    dir: path.join(scratch, "download"),
    maxBytes: env.MAX_UPLOAD_BYTES,
    signal,
    onWaiting: reportWaiting,
    onProgress: ({ percent, ...stats }) => {
      reportProgress(2 + percent * 0.98)
      reportDetail({ kind: "download", ...stats } satisfies StepDetail)
    },
  })
  throwIfAborted(signal)
  const mime = mimeFromFileName(file)
  if (!mime) {
    throw new AppError(
      "UNSUPPORTED_MEDIA",
      "The downloaded video isn't in a supported format"
    )
  }
  const sourceKey = storageKeys.source(project.id, ACCEPTED_VIDEO_TYPES[mime])
  const { bytes } = await storage.putFile(file, sourceKey)
  await withTransaction(db, async (tx) => {
    const asset = await assetRepository(tx).create({
      projectId: project.id,
      kind: "source",
      storageKey: sourceKey,
      mime,
      bytes,
    })
    await projectRepository(tx).setSourceAsset(project.id, asset.id)
  })
  logger.info({ bytes, mime, downloader: downloader.id }, "downloaded")
  await completeStep(db, project.id, "uploaded", "probe")
}
