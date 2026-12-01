import "server-only"

import { rm, writeFile } from "node:fs/promises"
import path from "node:path"

import type { Db } from "@/lib/db"
import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"
import { getFfmpegCapabilities } from "@/lib/media/capabilities"
import { getStorage, storageKeys } from "@/lib/storage"
import { assertDiskSpace } from "@/lib/storage/disk"

import { narrationFor } from "../../ai/narration"
import { NARRATION_MISSING_MESSAGE } from "../../ai/service"
import { buildAss } from "../../captions/ass"
import { overlaysInClip } from "../../captions/overlay"
import {
  clipCaptionLanes,
  clipCaptionsEnabled,
  wordsInRange,
} from "../../captions/pages"
import {
  captionBaseline,
  resolveCaptionStyle,
  scriptFontFor,
} from "../../captions/styles"
import {
  clipParts,
  isMultiSource,
  timelineItems,
  type ClipPart,
} from "../../clips/parts"
import { clipRepository } from "../../clips/repository"
import type { JobHandler } from "../../jobs/worker-loop"
import { FRAMES, planLayout } from "../../layout/geometry"
import { FILL_LAYOUT, renderableLayout } from "../../layout/schema"
import { planAudio } from "../../music/envelope"
import { musicRepository } from "../../music/repository"
import { assetRepository, projectRepository } from "../../projects/repository"
import { publishingRepository } from "../../publishing/repository"
import { estimateRenderBytes } from "../../render/disk"
import { effectCommands, effectsGraph } from "../../render/effects-graph"
import { runFfmpeg } from "../../render/ffmpeg-runner"
import {
  chooseEncoder,
  encoderPreference,
  type Encoder,
  outputFps,
  renderArgs,
  seekFor,
  verticalGraph,
} from "../../render/filtergraph"
import {
  CAPTION_FONTS_DIR,
  SCRIPT_FONT_MISSING_MESSAGE,
  scriptFontInstalled,
} from "../../render/fonts"
import { SEGMENT_FPS, concatList, segmentArgs } from "../../render/segments"
import { renderQualityCrf } from "../../settings/schema"
import { recordUsage } from "../../accounts/usage"
import { getAppSettings } from "../../settings/service"
import { speakerTranscriptWords } from "../../captions/speaker"
import { transcriptRepository } from "../../transcription/repository"
import { produceFile, sourceFile, throwIfAborted } from "./common"

export const renderClipStep: JobHandler = async ({
  job,
  db,
  signal,
  scratch,
  reportProgress,
  logger,
}) => {
  const clipId = job.payload.clipId
  if (!job.projectId || typeof clipId !== "string") {
    throw new AppError("VALIDATION", "Render job is missing its clip")
  }
  const project = await projectRepository(db).get(job.projectId)
  if (!project) throw new AppError("CANCELLED", "Project was deleted")
  const clips = clipRepository(db)
  const clip = await clips.get(clipId)
  if (!clip || clip.projectId !== project.id) {
    throw new AppError("CANCELLED", "Clip was deleted")
  }
  const parts = clipParts(clip)
  const footage = isMultiSource(parts)
    ? await footageFiles(db, project.id, parts)
    : undefined
  const frame = footage ? FRAMES.horizontal : FRAMES.vertical
  const layout = footage ? FILL_LAYOUT : renderableLayout(clip.layout)
  const recording = footage ? undefined : await sourceFile(db, project)
  const source = recording ?? { ...frame, fps: SEGMENT_FPS }
  if (!source.width || !source.height) {
    throw new AppError("CONFLICT", "The source hasn't been probed")
  }

  const narration =
    project.kind === "ai" ? await narrationFor(db, project.id) : undefined
  if (narration === null) {
    throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE)
  }
  const { audioMix } = clip
  const durationMs = clip.endMs - clip.startMs
  const overlays = overlaysInClip(clip.textOverlays, durationMs)
  const musicRepo = musicRepository(db)
  const tracks = new Map<
    string,
    { durationMs: number; storageKey: string; bytes: number }
  >()
  for (const trackId of new Set(audioMix?.music.map((m) => m.trackId))) {
    const track = await musicRepo.get(trackId)
    if (track?.workspaceId !== project.workspaceId) {
      throw new AppError(
        "CONFLICT",
        "A music track on this clip was deleted. Pick another track or remove that music."
      )
    }
    if (track.status !== "ready" || track.durationMs === null) {
      throw new AppError(
        "CONFLICT",
        "A music track on this clip isn't ready. Pick another track or remove that music."
      )
    }
    tracks.set(trackId, {
      durationMs: track.durationMs,
      storageKey: track.storageKey,
      bytes: track.bytes,
    })
  }

  const env = getEnv()
  const capabilities = await getFfmpegCapabilities(env.FFMPEG_PATH)
  const captions = clipCaptionsEnabled(clip, project.settings)
  if ((captions || overlays.length > 0) && !capabilities.hasLibass) {
    throw new AppError(
      "DEPENDENCY_MISSING",
      captions
        ? "This ffmpeg can't burn in captions (no libass). Install one with libass or turn captions off for this clip."
        : "This ffmpeg can't burn in on-screen text (no libass). Install one with libass or remove the text."
    )
  }
  const transcript =
    narration || !(captions || overlays.length > 0 || audioMix?.duck)
      ? undefined
      : await transcriptRepository(db).get(project.id)
  const language =
    project.kind === "ai" ? project.brief?.language : transcript?.language
  if (
    (captions || overlays.length > 0) &&
    scriptFontFor(language) &&
    !scriptFontInstalled(language)
  ) {
    throw new AppError("DEPENDENCY_MISSING", SCRIPT_FONT_MISSING_MESSAGE)
  }
  const storage = getStorage()
  const inputs = [
    ...(footage?.values() ?? []),
    ...(recording ? [recording] : []),
  ]
  // Segments sit in scratch next to the final render.
  await assertDiskSpace(
    env.SCRATCH_DIR,
    estimateRenderBytes(durationMs, frame) * (footage ? 2 : 1) +
      storage.localCopyCost(
        [
          ...inputs,
          ...tracks.values(),
          ...(narration ? [narration.asset] : []),
        ].reduce((sum, f) => sum + f.bytes, 0)
      )
  )

  const transcriptWords = narration
    ? narration.words
    : captions || audioMix?.duck
      ? speakerTranscriptWords(transcript)
      : []
  // A multi-source clip's transcript is already on the clip's own timeline.
  const words = footage
    ? transcriptWords
    : timelineItems(transcriptWords, parts)
  const audio = planAudio(
    audioMix,
    tracks,
    durationMs,
    wordsInRange(words, clip.startMs, clip.endMs),
    narration?.voiceover
  )

  const stamp = Date.now()
  const workFile = (name: string) => path.join(scratch, `${clip.id}.${name}`)
  let subtitles: { file: string; fontsDir: string } | undefined
  if (captions || overlays.length > 0) {
    const style = resolveCaptionStyle(
      clip.captionOverrides?.style ?? project.settings.captionStyle
    )
    await writeFile(
      workFile("ass"),
      buildAss({
        lanes: captions
          ? clipCaptionLanes(
              words,
              clip,
              style,
              captionBaseline(style, layout, frame)
            )
          : [],
        style,
        overlays,
        ...frame,
        language,
      })
    )
    subtitles = {
      file: workFile("ass"),
      fontsDir: CAPTION_FONTS_DIR,
    }
  }

  const fps = outputFps(source.fps)
  const events = clip.effects?.events ?? []
  const range = { startMs: clip.startMs, endMs: clip.endMs, fps }
  const joined = footage ? undefined : parts
  let graph: string
  let commands = ""
  if (events.length > 0) {
    const effects = {
      layout,
      source: { width: source.width, height: source.height },
      events,
      frame,
      ...range,
    }
    commands = effectCommands(effects)
    // sendcmd refuses an empty file.
    if (commands) await writeFile(workFile("cmds.txt"), commands)
    graph = effectsGraph({
      ...effects,
      commandsFile: commands ? workFile("cmds.txt") : undefined,
      subtitles,
      audio,
      parts: joined,
    })
  } else {
    graph = verticalGraph({
      plan: planLayout(layout, source.width, source.height, frame),
      ...range,
      subtitles,
      audio,
      parts: joined,
      frame,
    })
  }
  await writeFile(workFile("graph.txt"), graph)
  const settings = await getAppSettings(db, project.workspaceId)
  const encoder = chooseEncoder(
    encoderPreference(settings.hardwareEncoding, env.VIDEO_ENCODER),
    capabilities.encoders
  )
  const outputKey = storageKeys.render(project.id, clip.id, stamp)
  reportProgress(2)

  const segments: { file: string; durationMs: number }[] = []
  try {
    const input = recording
      ? await storage.localCopy(recording.storageKey, scratch, signal)
      : workFile("list.txt")
    if (footage) {
      await renderSegments({
        parts,
        footage,
        encoder,
        scratch,
        signal,
        durationMs,
        workFile,
        segments,
        onProgress: (p) => reportProgress(2 + p * 0.58),
      })
      await writeFile(input, concatList(segments))
    }
    const files = new Map<string, string>()
    for (const plan of audio?.music ?? []) {
      if (files.has(plan.trackId)) continue
      const track = tracks.get(plan.trackId)!
      files.set(
        plan.trackId,
        await storage.localCopy(track.storageKey, scratch, signal)
      )
    }
    const music = (audio?.music ?? []).map((plan) => ({
      file: files.get(plan.trackId)!,
      seekMs: plan.inMs,
    }))
    if (narration && audio?.voice) {
      music.push({
        file: await storage
          .localCopy(narration.asset.storageKey, scratch, signal)
          .catch((error: unknown) => {
            if (error instanceof AppError && error.code === "NOT_FOUND") {
              throw new AppError("CONFLICT", NARRATION_MISSING_MESSAGE, {
                cause: error,
              })
            }
            throw error
          }),
        seekMs: 0,
      })
    }
    await produceFile(scratch, outputKey, async (output) => {
      await runFfmpeg(
        renderArgs({
          input,
          inputFormat: footage ? "concat" : undefined,
          seekMs: footage
            ? 0
            : parts.map((part) => seekFor(part.startMs).seekMs),
          music,
          graphFile: workFile("graph.txt"),
          encoder,
          crf: renderQualityCrf[project.settings.renderQuality],
          output,
        }),
        {
          signal,
          expectedDurationMs: durationMs,
          onProgress: (p) =>
            reportProgress(footage ? 60 + p * 0.38 : 2 + p * 0.97),
        }
      )
      throwIfAborted(signal)
    })
  } finally {
    await Promise.all(
      [...segments.map((s) => s.file), workFile("list.txt")].map((file) =>
        rm(file, { force: true })
      )
    )
  }

  const assets = assetRepository(db)
  const asset = await assets.create({
    projectId: project.id,
    kind: "render",
    storageKey: outputKey,
    mime: "video/mp4",
    bytes: (await storage.stat(outputKey))?.bytes ?? 0,
    durationMs,
    width: frame.width,
    height: frame.height,
    fps,
    codec: encoder,
  })
  const previous = clip.renderAssetId
    ? await assets.get(clip.renderAssetId)
    : undefined
  await clips.update(clip.id, {
    status: "rendered",
    renderAssetId: asset.id,
    error: null,
  })
  if (
    previous &&
    !(await publishingRepository(db).assetInActiveUse(previous.id))
  ) {
    await assets.delete(previous.id)
    await storage.remove(previous.storageKey)
  }
  await recordUsage(db, project, "render_seconds", durationMs / 1000)
  logger.info(
    {
      clipId: clip.id,
      format: clip.format,
      encoder,
      captions,
      music: audio?.music.length ?? 0,
      overlays: overlays.length,
      bytes: asset.bytes,
    },
    "clip rendered"
  )
}

const SHOT_MISSING_MESSAGE =
  "A shot in this clip is missing. Remove or replace it, then render again."

type Footage = {
  storageKey: string
  bytes: number
  width: number
  height: number
  hasAudio: boolean
}

async function footageFiles(
  db: Db,
  projectId: string,
  parts: readonly ClipPart[]
) {
  const assets = assetRepository(db)
  const footage = new Map<string, Footage>()
  for (const id of new Set(parts.map((part) => part.assetId!))) {
    const asset = await assets.get(id)
    if (asset?.projectId !== projectId) {
      throw new AppError("CONFLICT", SHOT_MISSING_MESSAGE)
    }
    if (!asset.width || !asset.height) {
      throw new AppError("CONFLICT", "The source hasn't been probed")
    }
    footage.set(id, {
      storageKey: asset.storageKey,
      bytes: asset.bytes,
      width: asset.width,
      height: asset.height,
      hasAudio: (asset.audioTracks ?? []).length > 0,
    })
  }
  return footage
}

async function renderSegments({
  parts,
  footage,
  encoder,
  scratch,
  signal,
  durationMs,
  workFile,
  segments,
  onProgress,
}: {
  parts: readonly ClipPart[]
  footage: ReadonlyMap<string, Footage>
  encoder: Encoder
  scratch: string
  signal: AbortSignal
  durationMs: number
  workFile: (name: string) => string
  segments: { file: string; durationMs: number }[]
  onProgress: (percent: number) => void
}) {
  const storage = getStorage()
  const files = new Map<string, string>()
  for (const [id, file] of footage) {
    const local = await storage
      .localCopy(file.storageKey, scratch, signal)
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === "NOT_FOUND") {
          throw new AppError("CONFLICT", SHOT_MISSING_MESSAGE, { cause: error })
        }
        throw error
      })
    files.set(id, local)
  }
  let doneMs = 0
  for (const [i, part] of parts.entries()) {
    const file = footage.get(part.assetId!)!
    const output = workFile(`seg-${i}.mp4`)
    const lengthMs = part.endMs - part.startMs
    segments.push({ file: output, durationMs: lengthMs })
    await runFfmpeg(
      segmentArgs({
        input: files.get(part.assetId!)!,
        part,
        source: file,
        frame: FRAMES.horizontal,
        encoder,
        output,
      }),
      {
        signal,
        expectedDurationMs: lengthMs,
        onProgress: (p) =>
          onProgress(((doneMs + (p / 100) * lengthMs) / durationMs) * 100),
      }
    )
    throwIfAborted(signal)
    doneMs += lengthMs
  }
}
