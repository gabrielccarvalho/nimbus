import "server-only"

import { AppError } from "@/lib/errors"

import { aiRepository } from "../../ai/repository"
import { aiProjectOrThrow, NARRATION_MISSING_MESSAGE } from "../../ai/service"
import { getDownloader } from "../../downloads"
import { commonsSource } from "../../footage/commons-source"
import { FOOTAGE } from "../../footage/config"
import { getShotJudge } from "../../footage/judge"
import { removeStaged } from "../../footage/media"
import { ownMediaSource } from "../../footage/own-source"
import { photosSource } from "../../footage/photos-source"
import { saveRefound } from "../../footage/refind"
import { footageRepository } from "../../footage/repository"
import { footageSource } from "../../footage/service"
import { SAVING_PROGRESS, sourceFootage } from "../../footage/sourcing"
import { getCommonsLibrary } from "../../footage/still-sources"
import { getStockLibrary } from "../../footage/stock"
import { stockSource } from "../../footage/stock-source"
import { youtubeSource } from "../../footage/youtube-source"
import { jobPayloadSchemas } from "../../jobs/schema"
import type { JobHandler } from "../../jobs/worker-loop"
import { assetRepository } from "../../projects/repository"
import { relaysYouTube } from "../../relay/enabled"
import { relayRepository } from "../../relay/repository"
import type { RefindDetail } from "../detail"

export const refindStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  if (!job.projectId) throw new AppError("VALIDATION", "Job has no project")
  const request = jobPayloadSchemas.refind_footage.parse(job.payload)
  const project = await aiProjectOrThrow(db, job.projectId)
  const ai = aiRepository(db)
  const script = await ai.latestScript(project.id)
  const voiceover =
    script?.approvedAt && (await ai.voiceoverFor(project.id, script.id))
  if (!script || !voiceover) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  const footage = footageRepository(db)
  const targets =
    request.mode === "youtube"
      ? await footage.waitingForYouTube(project.id)
      : (await footage.shotsFor(project.id, script.id)).filter(
          (shot) => shot.id === request.shotId
        )
  if (targets.length === 0) return
  const assets = new Map(
    (await assetRepository(db).listForProject(project.id)).map((asset) => [
      asset.id,
      asset,
    ])
  )
  const exclude = new Set(
    request.mode === "search"
      ? targets.flatMap((shot) =>
          [shot.chosen, ...shot.alternatives].flatMap(
            (pick) => footageSource(assets.get(pick.assetId)) ?? []
          )
        )
      : []
  )

  await relayRepository(db).deleteForJob(job.id)
  const youtube = youtubeSource(
    getDownloader({
      relayUserId: project.importedBy,
      jobId: job.id,
      logger,
      firstPickupMs: FOOTAGE.relayProbeMs,
    }),
    { relayed: relaysYouTube() }
  )
  const stock = getStockLibrary(db)
  const commons = getCommonsLibrary()
  const sourced = await sourceFootage({
    project,
    scenes: script.scenes,
    voiceover,
    sources:
      request.mode === "youtube"
        ? [youtube]
        : [ownMediaSource(db), youtube, ...(stock ? [stockSource(stock)] : [])],
    stills:
      request.mode === "youtube"
        ? []
        : [
            ...(stock ? [photosSource(stock)] : []),
            ...(commons ? [commonsSource(commons)] : []),
          ],
    judge: getShotJudge(),
    cards: null,
    scratch,
    signal,
    report(detail, progress) {
      reportProgress(progress)
      reportDetail(detail)
    },
    scope: {
      sceneIds: new Set(targets.map((shot) => shot.sceneId)),
      exclude,
    },
  })
  if (request.mode === "youtube" && sourced.youtubeSkipped) {
    await removeStaged(sourced.assets)
    reportDetail({
      kind: "refind",
      outcome: "no_browser",
    } satisfies RefindDetail)
    logger.info("no browser picked up the YouTube search")
    return
  }
  reportProgress(SAVING_PROGRESS)
  reportDetail({ kind: "source", phase: "saving", done: 0, total: 0 })
  const changed = await saveRefound(db, {
    jobId: job.id,
    projectId: project.id,
    request,
    targets,
    sourced,
  })
  if (!changed) {
    reportDetail({
      kind: "refind",
      outcome: "no_matches",
    } satisfies RefindDetail)
  }
  logger.info(
    {
      mode: request.mode,
      shots: targets.length,
      found: sourced.shots.length,
      changed,
    },
    "footage found again"
  )
}
