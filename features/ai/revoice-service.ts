import "server-only"

import { z } from "zod"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import { textOverlaysSchema } from "../captions/overlay"
import { captionOverridesSchema, type ClipEdit } from "../clips/schema"
import { clipRepository, type Clip } from "../clips/repository"
import { clipEffectsSchema } from "../effects/schema"
import { footageRepository } from "../footage/repository"
import { jobQueue } from "../jobs/queue"
import { jobPayloadSchemas } from "../jobs/schema"
import { layoutInputSchema } from "../layout/schema"
import { musicRepository } from "../music/repository"
import { audioMixSchema } from "../music/schema"
import { assetRepository, projectRepository } from "../projects/repository"
import { buildSegments } from "../transcription/normalize"
import { transcriptRepository } from "../transcription/repository"
import { narrationCharacters } from "../voice/timeline"
import { COMPOSE } from "./compose-config"
import { assertDraftIdle } from "./draft-lock"
import { narrationFor } from "./narration"
import { aiRepository, type AiVoiceover } from "./repository"
import { shiftClipEdit, shiftShots, spliceTimeline } from "./revoice"
import { NARRATION_MISSING_MESSAGE, type AiProject } from "./service"

const REVIEWABLE = new Set(["ready_for_review", "done"])

const REFIT_MESSAGE =
  "The draft's shots can't be fitted to the new narration. Try a different length."

const UNREADABLE_CLIP_MESSAGE =
  "The draft's settings can't be read. Save it in the editor, then try again."

export function revoiceCap(
  voiceover: Pick<AiVoiceover, "characters" | "revoicedCharacters">
) {
  const capCharacters = Math.floor(COMPOSE.revoiceShare * voiceover.characters)
  return {
    capCharacters,
    leftCharacters: Math.max(0, capCharacters - voiceover.revoicedCharacters),
  }
}

function parseNarration(narration: unknown) {
  const parsed = jobPayloadSchemas.revoice.shape.narration.safeParse(narration)
  if (parsed.success) return parsed.data
  if (parsed.error.issues[0]?.code === "too_big") {
    throw new AppError("VALIDATION", "Keep the narration to 600 characters")
  }
  throw new AppError("VALIDATION", "Write the narration before re-voicing")
}

export async function requestRevoice(
  db: Db,
  projectId: string,
  sceneId: string,
  input: unknown
): Promise<void> {
  const narration = parseNarration(input)
  await withTransaction(db, async (tx) => {
    const project = await projectRepository(tx).lock(projectId)
    if (project.kind !== "ai") {
      throw new AppError("NOT_FOUND", "AI video not found")
    }
    if (!REVIEWABLE.has(project.status)) {
      throw new AppError(
        "CONFLICT",
        "Narration can change while the draft waits for review"
      )
    }
    await assertDraftIdle(tx, projectId)
    const queue = jobQueue(tx)
    if ((await queue.countActive(projectId, ["render_clip"])) > 0) {
      throw new AppError("CONFLICT", "Wait for the render to finish")
    }
    const current = await narrationFor(tx, projectId)
    if (!current) {
      throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE)
    }
    const scene = current.script.scenes.find((each) => each.id === sceneId)
    if (
      !scene ||
      !current.voiceover.scenes.some((each) => each.sceneId === sceneId)
    ) {
      throw new AppError("NOT_FOUND", "Scene not found")
    }
    if (scene.narration === narration) {
      throw new AppError("VALIDATION", "Change the narration before re-voicing")
    }
    const characters = narrationCharacters(narration)
    const { leftCharacters } = revoiceCap(current.voiceover)
    if (characters > leftCharacters) {
      throw new AppError(
        "CONFLICT",
        `Re-voicing is capped at half the script: ${leftCharacters} characters left.`
      )
    }
    await aiRepository(tx).countRevoiced(projectId, characters)
    await queue.enqueue({
      type: "revoice",
      projectId,
      payload: { sceneId, narration },
    })
  })
}

const storedEditSchema = z.object({
  captionOverrides: captionOverridesSchema,
  layout: layoutInputSchema,
  effects: clipEffectsSchema.nullable(),
  audioMix: audioMixSchema.nullable(),
  textOverlays: textOverlaysSchema,
})

function clipEdit(clip: Clip): ClipEdit {
  const stored = storedEditSchema.safeParse({
    captionOverrides: clip.captionOverrides ?? {},
    layout: clip.layout,
    effects: clip.effects,
    audioMix: clip.audioMix,
    textOverlays: clip.textOverlays,
  })
  if (!stored.success) {
    throw new AppError("CONFLICT", UNREADABLE_CLIP_MESSAGE, {
      retryable: false,
    })
  }
  return {
    title: clip.title,
    hook: clip.hook,
    startMs: clip.startMs,
    endMs: clip.endMs,
    parts: clip.parts,
    ...stored.data,
    version: clip.version,
  }
}

export async function saveRevoiced(
  db: Db,
  {
    jobId,
    project,
    voiceover,
    sceneId,
    narration,
    spliced,
    file,
  }: {
    jobId: string
    project: AiProject
    voiceover: AiVoiceover
    sceneId: string
    narration: string
    spliced: ReturnType<typeof spliceTimeline>
    file: { key: string; bytes: number }
  }
): Promise<void> {
  const scene = voiceover.scenes.find((each) => each.sceneId === sceneId)!
  const { deltaMs } = spliced
  let previousKey: string | undefined
  try {
    previousKey = await withTransaction(db, async (tx) => {
      if (!(await jobQueue(tx).lockRunning(jobId))) {
        throw new AppError("CANCELLED", "Job was cancelled")
      }
      const clips = clipRepository(tx)
      const draft = (await clips.listForProject(project.id)).find(
        (clip) => clip.format === "horizontal"
      )
      const clip = draft && (await clips.lock(draft.id))
      const ai = aiRepository(tx)
      await ai.reviseNarration(voiceover.scriptId, sceneId, narration)
      const assets = assetRepository(tx)
      const asset = await assets.create({
        projectId: project.id,
        kind: "voiceover",
        storageKey: file.key,
        mime: "audio/mp4",
        bytes: file.bytes,
        durationMs: spliced.durationMs,
      })
      const { previousAssetId } = await ai.saveVoiceover({
        projectId: project.id,
        scriptId: voiceover.scriptId,
        assetId: asset.id,
        voice: voiceover.voice,
        durationMs: spliced.durationMs,
        characters: voiceover.characters,
        scenes: spliced.scenes,
      })
      const previous = previousAssetId
        ? await assets.get(previousAssetId)
        : undefined
      if (previous) await assets.delete(previous.id)
      await transcriptRepository(tx).save(project.id, {
        language: project.brief.language,
        languageSource: "setting",
        words: spliced.words,
        segments: buildSegments(spliced.words),
        partial: null,
      })
      const footage = footageRepository(tx)
      const shots = await footage.shotsFor(project.id, voiceover.scriptId)
      const moved = shiftShots(shots, scene, deltaMs)
      for (const [i, shot] of moved.entries()) {
        if (
          shot.startMs !== shots[i]!.startMs ||
          shot.endMs !== shots[i]!.endMs
        ) {
          await footage.moveSpan(shot.id, shot)
        }
      }
      if (clip) {
        const durations = new Map(
          (await assets.listForProject(project.id)).map((each) => [
            each.id,
            each.durationMs ?? 0,
          ])
        )
        const tracks = new Map<string, number | undefined>()
        for (const { trackId } of clip.audioMix?.music ?? []) {
          tracks.set(
            trackId,
            (await musicRepository(tx).get(trackId))?.durationMs ?? undefined
          )
        }
        const edit = shiftClipEdit(
          clipEdit(clip),
          scene,
          deltaMs,
          (id) => durations.get(id) ?? 0,
          (id) => tracks.get(id)
        )
        if (!edit) {
          throw new AppError("CONFLICT", REFIT_MESSAGE, { retryable: false })
        }
        await clips.update(clip.id, {
          startMs: edit.startMs,
          endMs: edit.endMs,
          parts: edit.parts,
          captionOverrides: edit.captionOverrides,
          effects: edit.effects,
          audioMix: edit.audioMix,
          textOverlays: edit.textOverlays,
          status: clip.status === "rendered" ? "approved" : clip.status,
          version: clip.version + 1,
        })
      }
      return previous?.storageKey
    })
  } catch (error) {
    await getStorage().remove(file.key)
    throw error
  }

  if (previousKey) {
    await getStorage()
      .remove(previousKey)
      .catch((error: unknown) =>
        logger.warn(
          {
            projectId: project.id,
            key: previousKey,
            message: error instanceof Error ? error.message : String(error),
          },
          "couldn't remove the previous voiceover"
        )
      )
  }
}
