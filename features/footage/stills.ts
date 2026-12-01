import "server-only"

import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import type { Scene } from "../ai/schema"
import { createBudget } from "./budget"
import { FOOTAGE } from "./config"
import type { PhotoChoice, ShotJudge } from "./judge"
import {
  photoSheet,
  removeStaged,
  stageKenBurns,
  type StagedAsset,
} from "./media"
import { KEN_BURNS_MIN_MS } from "./media-args"
import { PHOTO_SHEET } from "./sheets"
import type { StillCandidate, StillSource } from "./still-sources"

type StillScene = {
  scene: Scene
  slots: readonly { startMs: number; endMs: number }[]
}
type Entry = { still: StillScene; index: number; candidates: StillCandidate[] }

function providerProblem(error: unknown): error is AppError {
  return error instanceof AppError && error.code !== "CANCELLED"
}

// Generated names only: ffmpeg's image2 reads a "%d" or "proto:" in a name.
const scratchFile = (scratch: string, name: string) =>
  path.join(scratch, `${randomUUID()}-${name}`)

const clipLength = (slots: StillScene["slots"]) =>
  Math.max(
    KEN_BURNS_MIN_MS,
    Math.max(...slots.map((slot) => slot.endMs)) -
      Math.min(...slots.map((slot) => slot.startMs))
  )

export async function fillStills(input: {
  scenes: readonly StillScene[]
  sources: readonly StillSource[]
  judge: ShotJudge | null
  projectId: string
  scratch: string
  signal: AbortSignal
  onProgress: (phase: StillSource["id"], done: number, total: number) => void
}): Promise<Map<string, StagedAsset>> {
  const { judge, projectId, scratch, signal } = input
  const filled = new Map<string, StagedAsset>()
  if (!judge) return filled
  const vision = createBudget(FOOTAGE.stillVisionCalls)
  const used = new Set<string>()
  const full = () => filled.size >= FOOTAGE.stills || vision.left === 0

  async function choose(source: StillSource, entries: readonly Entry[]) {
    const tiles: (string | null)[] = []
    try {
      for (const { candidates } of entries) {
        for (let n = 0; n < PHOTO_SHEET.columns; n++) {
          const candidate = candidates[n]
          tiles.push(candidate ? await preview(source, candidate) : null)
        }
      }
      const scenes = entries.flatMap(({ still }, row) => {
        const listed = tiles.flatMap((file, tile) =>
          file && Math.floor(tile / PHOTO_SHEET.columns) === row ? [tile] : []
        )
        const { id, visual, narration } = still.scene
        return listed.length
          ? [{ sceneId: id, visual, narration, tiles: listed }]
          : []
      })
      if (scenes.length === 0) return []
      let choices: PhotoChoice[]
      try {
        const sheet = await photoSheet({ tiles, scratch, signal })
        if (!vision.take()) return []
        choices = await judge!.choosePhotos({ sheet, scenes }, signal)
      } catch (error) {
        if (!providerProblem(error)) throw error
        logger.warn(
          { code: error.code, message: error.message, source: source.id },
          "couldn't judge a sheet of stills, moving on"
        )
        return []
      }
      return choices.filter(
        (choice) =>
          choice.score >= FOOTAGE.matchThreshold &&
          scenes.some(
            (scene) =>
              scene.sceneId === choice.sceneId &&
              scene.tiles.includes(choice.tile)
          )
      )
    } finally {
      await Promise.all(
        tiles.flatMap((file) => (file ? [rm(file, { force: true })] : []))
      )
    }
  }

  async function preview(source: StillSource, candidate: StillCandidate) {
    const file = scratchFile(scratch, "preview")
    try {
      await source.downloadPreview(candidate, file, signal)
      return file
    } catch (error) {
      await rm(file, { force: true })
      if (!providerProblem(error)) throw error
      logger.warn(
        { code: error.code, message: error.message, source: source.id },
        "couldn't fetch a still's preview, leaving its tile empty"
      )
      return null
    }
  }

  async function stage(
    source: StillSource,
    { still, index }: Entry,
    candidates: readonly StillCandidate[]
  ) {
    let tries = 0
    for (const candidate of candidates) {
      if (tries >= FOOTAGE.stillTries || filled.size >= FOOTAGE.stills) return
      if (used.has(candidate.key)) continue
      used.add(candidate.key)
      tries++
      const file = scratchFile(scratch, "photo")
      try {
        await source.download(candidate, file, signal)
        const asset = await stageKenBurns({
          projectId,
          image: file,
          durationMs: clipLength(still.slots),
          seed: index,
          origin: candidate.origin,
          scratch,
          signal,
        })
        filled.set(still.scene.id, asset)
        return
      } catch (error) {
        if (!providerProblem(error)) throw error
        logger.warn(
          { code: error.code, message: error.message, source: source.id },
          "couldn't stage a still, dropping the candidate"
        )
      } finally {
        await rm(file, { force: true })
      }
    }
  }

  async function fill(source: StillSource) {
    const open = input.scenes.flatMap((still, index) =>
      filled.has(still.scene.id) ? [] : [{ still, index }]
    )
    let done = 0
    const advance = (count: number) => {
      done += count
      input.onProgress(source.id, done, open.length)
    }
    input.onProgress(source.id, 0, open.length)

    let group: Entry[] = []
    const flush = async () => {
      const entries = group
      group = []
      if (entries.length === 0) return
      const choices = full() ? [] : await choose(source, entries)
      for (const [row, entry] of entries.entries()) {
        const best = choices
          .filter((choice) => choice.sceneId === entry.still.scene.id)
          .sort((a, b) => b.score - a.score)
          .map(
            (choice) =>
              entry.candidates[choice.tile - row * PHOTO_SHEET.columns]!
          )
        await stage(source, entry, best)
      }
      advance(entries.length)
    }

    for (const { still, index } of open) {
      if (full()) break
      let candidates: StillCandidate[]
      try {
        candidates = (await source.candidates(still.scene, signal))
          .filter((candidate) => !used.has(candidate.key))
          .slice(0, PHOTO_SHEET.columns)
      } catch (error) {
        if (!providerProblem(error)) throw error
        logger.warn(
          { code: error.code, message: error.message, source: source.id },
          "still search failed, skipping the rest of this source"
        )
        break
      }
      if (candidates.length === 0) advance(1)
      else group.push({ still, index, candidates })
      if (group.length === PHOTO_SHEET.scenes) await flush()
    }
    await flush()
  }

  try {
    for (const source of input.sources) {
      if (full() || filled.size === input.scenes.length) break
      await fill(source)
    }
    return filled
  } catch (error) {
    await removeStaged([...filled.values()])
    throw error
  }
}
