import "server-only"

import { AppError } from "@/lib/errors"

import { aiRepository } from "../../ai/repository"
import { aiProjectOrThrow, NARRATION_MISSING_MESSAGE } from "../../ai/service"
import { getDownloader } from "../../downloads"
import { commonsSource } from "../../footage/commons-source"
import { getCardDesigner } from "../../footage/card-designer"
import { cardFontSet } from "../../footage/cards"
import { FOOTAGE } from "../../footage/config"
import { getShotJudge } from "../../footage/judge"
import { ownMediaSource } from "../../footage/own-source"
import { photosSource } from "../../footage/photos-source"
import {
  SAVING_PROGRESS,
  saveFootage,
  sourceFootage,
} from "../../footage/sourcing"
import { getCommonsLibrary } from "../../footage/still-sources"
import { getStockLibrary } from "../../footage/stock"
import { stockSource } from "../../footage/stock-source"
import { youtubeSource } from "../../footage/youtube-source"
import type { JobHandler } from "../../jobs/worker-loop"
import { relaysYouTube } from "../../relay/enabled"
import { relayRepository } from "../../relay/repository"
import {
  SCRIPT_FONT_MISSING_MESSAGE,
  scriptFontInstalled,
} from "../../render/fonts"
import { beginStep } from "./common"

export const sourceStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  reportDetail,
  logger,
}) => {
  const { id } = await beginStep(db, job.projectId, "sourcing")
  const project = await aiProjectOrThrow(db, id)
  const script = await aiRepository(db).latestScript(id)
  if (!script?.approvedAt) {
    throw new AppError("VALIDATION", "Press Go on the script first")
  }
  const voiceover = await aiRepository(db).voiceoverFor(id, script.id)
  if (!voiceover) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  const { language } = project.brief
  if (cardFontSet(language) !== "latin" && !scriptFontInstalled(language)) {
    throw new AppError("DEPENDENCY_MISSING", SCRIPT_FONT_MISSING_MESSAGE, {
      retryable: false,
    })
  }
  await relayRepository(db).deleteForJob(job.id)
  const stock = getStockLibrary(db)
  const commons = getCommonsLibrary()
  const sourced = await sourceFootage({
    project,
    scenes: script.scenes,
    voiceover,
    sources: [
      ownMediaSource(db),
      youtubeSource(
        getDownloader({
          relayUserId: project.importedBy,
          jobId: job.id,
          logger,
          firstPickupMs: FOOTAGE.relayProbeMs,
        }),
        { relayed: relaysYouTube() }
      ),
      ...(stock ? [stockSource(stock)] : []),
    ],
    stills: [
      ...(stock ? [photosSource(stock)] : []),
      ...(commons ? [commonsSource(commons)] : []),
    ],
    judge: getShotJudge(),
    cards: getCardDesigner(),
    scratch,
    signal,
    report(detail, progress) {
      reportProgress(progress)
      reportDetail(detail)
    },
  })
  reportProgress(SAVING_PROGRESS)
  reportDetail({ kind: "source", phase: "saving", done: 0, total: 0 })
  await saveFootage(db, {
    jobId: job.id,
    project,
    scriptId: script.id,
    sourced,
  })
  logger.info(
    {
      shots: sourced.shots.length,
      byTier: sourced.byTier,
      youtubePending: sourced.shots.filter((shot) => shot.youtubePending)
        .length,
      stockFiles: sourced.assets.filter((a) => a.origin.tier === 4).length,
      photos: sourced.assets.filter(
        (a) =>
          a.origin.tier === 5 &&
          (a.origin.licence === "pixabay" || a.origin.licence === "pexels")
      ).length,
      commons: sourced.assets.filter((a) => a.origin.licence === "commons")
        .length,
      cards: sourced.assets.filter((a) => a.origin.licence === "designed_card")
        .length,
      titleCards: sourced.assets.filter(
        (a) => a.origin.licence === "title_card"
      ).length,
      visionCalls: sourced.visionCalls,
      stillVisionCalls: sourced.stillVisionCalls,
    },
    "footage sourced"
  )
}
