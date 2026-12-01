import "server-only"

import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import path from "node:path"

import type { Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import type { Asset } from "../projects/repository"
import { runFfmpeg } from "../render/ffmpeg-runner"
import { FOOTAGE } from "./config"
import type { ContactSheet, JudgeMatch } from "./judge"
import { removeStaged, stageFootage } from "./media"
import { findOwnMoments, type OwnMoment } from "./own-media"
import type { Match } from "./plan"
import { footageRepository, type OwnRecording } from "./repository"
import type { FootageOrigin } from "./schema"
import { rangeSheetArgs } from "./sheets"
import type { FetchedWindow, FootageSource } from "./sources"

const SHEET_FRAMES = 12

function originOf(recording: OwnRecording): FootageOrigin {
  return {
    tier: 1,
    licence: "own",
    sourceUrl: null,
    title: recording.name,
    channel: null,
    channelUrl: null,
    sourceStartMs: null,
  }
}

function toMatch(recording: OwnRecording, judged: JudgeMatch): Match {
  return {
    key: `own:${recording.projectId}:${judged.startMs}`,
    sourceKey: recording.projectId,
    tier: 1,
    kind: "footage",
    sceneId: judged.sceneId,
    startMs: judged.startMs,
    endMs: judged.endMs,
    score: judged.score,
    origin: originOf(recording),
  }
}

async function inputPath(asset: Asset, scratch: string, signal: AbortSignal) {
  const storage = getStorage()
  if (storage.localCopyCost(asset.bytes) === 0) {
    return storage.localCopy(asset.storageKey, scratch, signal)
  }
  return (
    (await storage.readUrl(asset.storageKey)) ??
    storage.localCopy(asset.storageKey, scratch, signal)
  )
}

async function sheetOf(
  input: string,
  moment: OwnMoment,
  dir: string,
  signal: AbortSignal
): Promise<ContactSheet> {
  const output = path.join(dir, `${randomUUID()}.jpg`)
  const { args, frames } = rangeSheetArgs({
    input,
    startMs: moment.startMs,
    endMs: moment.endMs,
    frames: SHEET_FRAMES,
    output,
  })
  await runFfmpeg(args, { signal })
  return {
    image: await readFile(output),
    frames,
    startMs: moment.startMs,
    endMs: moment.endMs,
  }
}

export function ownMediaSource(db: Db): FootageSource {
  // Keyed by the AI project, so a recording is only ever staged into the
  // project whose workspace it was found in.
  const found = new Map<string, Map<string, OwnRecording>>()

  return {
    id: "own",

    async matches({
      project,
      scenes,
      scratch,
      signal,
      judge,
      vision,
      onProgress,
    }) {
      const recordings = new Map<string, OwnRecording>()
      found.set(project.id, recordings)
      if (!judge || !project.workspaceId) return { matches: [], skipped: false }

      const rows = await footageRepository(db).ownRecordings(
        project.workspaceId,
        project.id,
        FOOTAGE.ownProjects
      )
      for (const row of rows) recordings.set(row.projectId, row)
      const moments = findOwnMoments(
        scenes,
        rows.flatMap((row) =>
          row.source.durationMs
            ? [{ ...row, durationMs: row.source.durationMs }]
            : []
        )
      )
      const total = Math.min(moments.length, FOOTAGE.ownVisionCalls)

      const byId = new Map(scenes.map((scene) => [scene.id, scene]))
      const inputs = new Map<string, Promise<string>>()
      const matches: Match[] = []
      let calls = 0
      const dir = await mkdtemp(path.join(scratch, "own-"))
      try {
        for (const moment of moments) {
          if (calls >= FOOTAGE.ownVisionCalls || vision.left === 0) break
          const recording = recordings.get(moment.projectId)!
          let sheet: ContactSheet
          try {
            const preview = recording.proxy ?? recording.source
            let input = inputs.get(preview.id)
            if (!input) {
              input = inputPath(preview, dir, signal)
              inputs.set(preview.id, input)
            }
            sheet = await sheetOf(await input, moment, dir, signal)
          } catch (error) {
            if (!(error instanceof AppError) || error.code === "CANCELLED")
              throw error
            logger.warn(
              {
                code: error.code,
                message: error.message,
                projectId: moment.projectId,
              },
              "couldn't read a recording's moment, skipping it"
            )
            continue
          }
          if (!vision.take()) break
          calls++
          try {
            const judged = await judge.judge(
              {
                title: recording.name,
                sheet,
                scenes: moment.sceneIds.map((sceneId) => {
                  const { visual, narration } = byId.get(sceneId)!
                  return { sceneId, visual, narration }
                }),
              },
              signal
            )
            for (const match of judged) matches.push(toMatch(recording, match))
          } catch (error) {
            if (error instanceof AppError && error.code === "CANCELLED")
              throw error
            logger.warn(
              {
                message: error instanceof Error ? error.message : String(error),
                judge: judge.id,
              },
              "couldn't judge a recording's moment, skipping it"
            )
          }
          onProgress(calls, total)
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
      return { matches, skipped: false }
    },

    async fetch({ match, windows, projectId, scratch, signal }) {
      const recording = found.get(projectId)?.get(match.sourceKey)
      if (!recording) return null
      const { source } = recording
      const durationMs = source.durationMs ?? Number.POSITIVE_INFINITY
      const fetched: FetchedWindow[] = []
      try {
        const input = await inputPath(source, scratch, signal)
        for (const window of windows) {
          const startMs = Math.max(0, window.startMs - FOOTAGE.handleMs)
          const endMs = Math.min(durationMs, window.endMs + FOOTAGE.handleMs)
          const asset = await stageFootage({
            projectId,
            input,
            startMs,
            endMs,
            origin: { ...match.origin, sourceStartMs: startMs },
            scratch,
            signal,
          })
          fetched.push({ asset, offsetMs: startMs })
        }
        return fetched
      } catch (error) {
        await removeStaged(fetched.map((window) => window.asset))
        if (!(error instanceof AppError) || error.code === "CANCELLED")
          throw error
        logger.warn(
          {
            code: error.code,
            message: error.message,
            projectId: recording.projectId,
          },
          "couldn't copy a recording's seconds, dropping the candidate"
        )
        return null
      }
    },
  }
}
