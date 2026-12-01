import "server-only"

import { isDeepStrictEqual } from "node:util"

import { withTransaction, type Db } from "@/lib/db"
import { AppError } from "@/lib/errors"

import { assertDraftIdle } from "../ai/draft-lock"
import { overlaysInClip } from "../captions/overlay"
import { clipStartLayout } from "../layout/defaults"
import { captionsInClip } from "../captions/pages"
import { normalizeEffects, type ClipEffects } from "../effects/schema"
import { autoEffectsFor } from "../effects/service"
import { syncShotEdits } from "../footage/service"
import { postprocessCandidates } from "../highlights/postprocess"
import { parseCandidatesJson } from "../highlights/prompt"
import { musicRepository } from "../music/repository"
import { musicInClip } from "../music/schema"
import {
  assetRepository,
  projectRepository,
  type Project,
} from "../projects/repository"
import { transcriptRepository } from "../transcription/repository"
import {
  clipParts,
  mergeParts,
  partsProblem,
  partsRange,
  storedParts,
} from "./parts"
import { clipRepository } from "./repository"
import {
  CLIP_MAX_EDIT_MS,
  CLIP_MAX_EDIT_MS_HORIZONTAL,
  CLIP_MIN_EDIT_MS,
  type ClipEdit,
  type ClipPlan,
  type ClipRange,
  type ClipStatus,
} from "./schema"

const REVIEWABLE = new Set(["ready_for_review", "done"])

function assertRecording(project: Pick<Project, "kind">) {
  if (project.kind === "ai") {
    throw new AppError(
      "CONFLICT",
      "An AI video has no recording to cut clips from"
    )
  }
}

export async function applyManualSelection(
  db: Db,
  projectId: string,
  text: string
) {
  const project = await projectRepository(db).getOrThrow(projectId)
  assertRecording(project)
  if (!REVIEWABLE.has(project.status)) {
    throw new AppError(
      "CONFLICT",
      "Wait for analysis to finish before adding clips"
    )
  }
  const transcript = await transcriptRepository(db).get(projectId)
  const source = await assetRepository(db).findByKind(projectId, "source")
  const candidates = postprocessCandidates(parseCandidatesJson(text), {
    durationMs: source?.durationMs ?? 0,
    words: transcript?.words ?? [],
    segments: transcript?.segments ?? [],
    limits: {
      minMs: project.settings.clipMinMs,
      maxMs: project.settings.clipMaxMs,
      maxCount: project.settings.targetClipCount,
    },
  })
  if (candidates.length === 0) {
    throw new AppError(
      "VALIDATION",
      "None of those clips fit the recording and length limits"
    )
  }
  const repository = clipRepository(db)
  const layout = await clipStartLayout(db, project)
  const clips = await repository.replaceCandidates(
    projectId,
    candidates.map((c) => ({
      ...c,
      description: c.description ?? c.hook,
      layout,
    }))
  )
  if (project.settings.autoEffects) {
    const tracks = await autoEffectsFor(db, projectId, clips)
    for (const [id, effects] of tracks) await repository.update(id, { effects })
  }
  await projectRepository(db).setAwaitingManualSelection(projectId, false)
  return clips.length
}

const TITLE_WORDS = 8

export async function createClipFromRange(
  db: Db,
  projectId: string,
  range: ClipRange
) {
  const project = await projectRepository(db).getOrThrow(projectId)
  assertRecording(project)
  if (!REVIEWABLE.has(project.status)) {
    throw new AppError(
      "CONFLICT",
      "Wait for analysis to finish before adding clips"
    )
  }
  const source = await assetRepository(db).findByKind(projectId, "source")
  const length = range.endMs - range.startMs
  if (range.endMs > (source?.durationMs ?? 0)) {
    throw new AppError("VALIDATION", "The clip must stay inside the recording")
  }
  if (length < CLIP_MIN_EDIT_MS || length > CLIP_MAX_EDIT_MS) {
    throw new AppError(
      "VALIDATION",
      `Clips must be between ${CLIP_MIN_EDIT_MS / 1000} and ${CLIP_MAX_EDIT_MS / 1000} seconds long`
    )
  }
  const transcript = await transcriptRepository(db).get(projectId)
  const spoken = (transcript?.words ?? [])
    .filter((w) => w.startMs >= range.startMs && w.endMs <= range.endMs)
    .map((w) => w.text)
  const title =
    spoken.length === 0
      ? "New clip"
      : spoken.slice(0, TITLE_WORDS).join(" ") +
        (spoken.length > TITLE_WORDS ? "…" : "")
  const repository = clipRepository(db)
  const [clip] = await repository.addCandidates(projectId, [
    {
      ...range,
      title: title.slice(0, 100),
      reason: "Made from the transcript",
      layout: await clipStartLayout(db, project),
    },
  ])
  if (project.settings.autoEffects) {
    const effects = (await autoEffectsFor(db, projectId, [clip!])).get(clip!.id)
    if (effects) return repository.update(clip!.id, { effects })
  }
  return clip!
}

const REVIEW_STATUSES: ClipStatus[] = ["candidate", "approved", "rejected"]

export async function setClipReviewStatus(
  db: Db,
  projectId: string,
  clipId: string,
  status: ClipStatus
) {
  if (!REVIEW_STATUSES.includes(status)) {
    throw new AppError(
      "VALIDATION",
      "Clips can only be approved, rejected or reset"
    )
  }
  const clips = clipRepository(db)
  const clip = await clips.getOrThrow(clipId)
  if (clip.projectId !== projectId)
    throw new AppError("NOT_FOUND", "Clip not found")
  if (clip.status === "rendering") {
    throw new AppError("CONFLICT", "This clip is rendering")
  }
  return clips.update(clipId, { status })
}

const STALE_CLIP_MESSAGE =
  "This clip changed since you opened it. Reload to keep editing."

export async function updateClip(
  db: Db,
  projectId: string,
  clipId: string,
  edit: ClipEdit
) {
  const clips = clipRepository(db)
  const clip = await clips.getOrThrow(clipId)
  if (clip.projectId !== projectId) {
    throw new AppError("NOT_FOUND", "Clip not found")
  }
  if (clip.status === "rendering") {
    throw new AppError("CONFLICT", "Wait for this clip to finish rendering")
  }
  const horizontal = clip.format === "horizontal"
  const project = await projectRepository(db).getOrThrow(projectId)
  const ai = project.kind === "ai"
  const projectAssets = await assetRepository(db).listForProject(projectId)
  const durations = new Map(
    projectAssets
      .filter((a) => a.kind === "footage" || a.kind === "source")
      .map((a) => [a.id, a.durationMs ?? 0])
  )
  const sourceDurationMs =
    projectAssets.find((a) => a.kind === "source")?.durationMs ?? 0
  const parts = mergeParts(
    edit.parts ?? [{ startMs: edit.startMs, endMs: edit.endMs }]
  )
  if (horizontal && parts.some((p) => p.assetId && !durations.has(p.assetId))) {
    throw new AppError("NOT_FOUND", "Shot file not found")
  }
  if (ai && parts.some((p) => !p.shotId)) {
    throw new AppError("VALIDATION", "Every part of an AI video needs its shot")
  }
  const problem = partsProblem(parts, {
    format: clip.format,
    durationOf: (assetId) =>
      assetId ? durations.get(assetId) : sourceDurationMs,
  })
  if (problem) throw new AppError("VALIDATION", problem)
  const range = partsRange(parts)
  const length = range.endMs - range.startMs
  const maxMs = horizontal ? CLIP_MAX_EDIT_MS_HORIZONTAL : CLIP_MAX_EDIT_MS
  if (length < CLIP_MIN_EDIT_MS || length > maxMs) {
    throw new AppError(
      "VALIDATION",
      `Clips must be between ${CLIP_MIN_EDIT_MS / 1000} and ${maxMs / 1000} seconds long`
    )
  }
  const trimmed = !isDeepStrictEqual(parts, [...clipParts(clip)])
  const relaidOut = !isDeepStrictEqual(edit.layout, clip.layout)
  const stored = edit.effects ?? clip.effects
  let effects: ClipEffects | null | undefined
  if (stored?.edited) {
    effects = {
      edited: true,
      events: normalizeEffects(stored.events, range),
    }
  } else if (!horizontal && (trimmed || relaidOut) && stored) {
    effects =
      (
        await autoEffectsFor(db, projectId, [
          { ...clip, ...storedParts(parts), layout: edit.layout },
        ])
      ).get(clip.id) ?? null
  } else if (edit.effects) {
    effects = {
      edited: false,
      events: normalizeEffects(edit.effects.events, range),
    }
  }
  const patch = {
    ...storedParts(parts),
    title: edit.title,
    hook: edit.hook,
    captionOverrides: {
      ...edit.captionOverrides,
      pages: trimmed ? [] : edit.captionOverrides.pages,
      added: captionsInClip(edit.captionOverrides.added, length),
      lanes: edit.captionOverrides.lanes.map((lane) => ({
        ...lane,
        captions: captionsInClip(lane.captions, length),
      })),
    },
    layout: edit.layout,
    ...(effects === undefined ? {} : { effects }),
    audioMix: musicInClip(edit.audioMix, length),
    textOverlays: overlaysInClip(edit.textOverlays, length),
    status: clip.status === "rendered" ? "approved" : clip.status,
  }
  const music = patch.audioMix?.music ?? []
  const { workspaceId } = project
  return withTransaction(db, async (tx) => {
    const current = await clipRepository(tx).lock(clipId)
    if (current.status === "rendering") {
      throw new AppError("CONFLICT", "Wait for this clip to finish rendering")
    }
    if (edit.version !== undefined && edit.version !== current.version) {
      throw new AppError("CONFLICT", STALE_CLIP_MESSAGE)
    }
    if (ai) {
      await assertDraftIdle(tx, projectId)
      await syncShotEdits(tx, projectId, clipParts(current), parts)
    }
    const repo = musicRepository(tx)
    for (const trackId of [...new Set(music.map((m) => m.trackId))].sort()) {
      const track = await repo.lock(trackId, "share")
      if (!track || track.workspaceId !== workspaceId) {
        throw new AppError(
          "VALIDATION",
          "That music track is no longer in your library"
        )
      }
      if (track.status === "processing") {
        throw new AppError(
          "VALIDATION",
          "That music track is still processing. Pick it once it's ready."
        )
      }
      if (track.status === "failed" || track.durationMs === null) {
        throw new AppError(
          "VALIDATION",
          "That music track couldn't be read. Pick another track."
        )
      }
      const durationMs = track.durationMs
      if (music.some((m) => m.trackId === trackId && m.inMs >= durationMs)) {
        throw new AppError(
          "VALIDATION",
          "Start the music before the track ends"
        )
      }
    }
    return clipRepository(tx).update(clipId, {
      ...patch,
      status: current.status === "rendered" ? "approved" : current.status,
      version: current.version + 1,
    })
  })
}

export async function approveAllCandidates(db: Db, projectId: string) {
  const clips = clipRepository(db)
  const ids = (await clips.listForProject(projectId))
    .filter((clip) => clip.status === "candidate")
    .map((clip) => clip.id)
  await clips.setStatus(ids, "approved")
  return ids.length
}

export async function planClipEffects(
  db: Db,
  projectId: string,
  clipId: string,
  plan: ClipPlan
): Promise<ClipEffects> {
  const clip = await clipRepository(db).getOrThrow(clipId)
  if (clip.projectId !== projectId) {
    throw new AppError("NOT_FOUND", "Clip not found")
  }
  if (clip.format === "horizontal") {
    throw new AppError(
      "VALIDATION",
      "Effects aren't planned for horizontal clips"
    )
  }
  const effects = (
    await autoEffectsFor(db, projectId, [{ ...clip, ...plan }])
  ).get(clip.id)
  if (!effects) {
    throw new AppError(
      "CONFLICT",
      "Wait for the recording to be probed before planning effects"
    )
  }
  return effects
}
