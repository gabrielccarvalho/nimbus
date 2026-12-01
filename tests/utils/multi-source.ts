import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { eq } from "drizzle-orm"

import { aiRepository } from "@/features/ai/repository"
import type { AiLanguage } from "@/features/ai/schema"
import type { ClipPart } from "@/features/clips/parts"
import { storedParts } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { DEFAULT_AUDIO_MIX } from "@/features/music/schema"
import { defaultProjectSettings } from "@/features/projects/schema"
import { buildSegments } from "@/features/transcription/normalize"
import { transcriptRepository } from "@/features/transcription/repository"
import type { Db } from "@/lib/db"
import { projects } from "@/lib/db/schema"
import { getEnv } from "@/lib/env"
import { getStorage, storageKeys } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"

const FOOTAGE = [fixtures.wide, fixtures.standard, fixtures.noAudio]

function probeFootage(file: string) {
  const out = execFileSync(getEnv().FFPROBE_PATH, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    file,
  ])
  const info = JSON.parse(out.toString()) as {
    streams: {
      codec_type: string
      codec_name?: string
      channels?: number
      width?: number
      height?: number
    }[]
    format: { duration: string }
  }
  const video = info.streams.find((s) => s.codec_type === "video")!
  return {
    width: video.width!,
    height: video.height!,
    durationMs: Math.round(Number(info.format.duration) * 1000),
    codec: video.codec_name ?? null,
    audioTracks: info.streams
      .filter((s) => s.codec_type === "audio")
      .map((s, index) => ({
        index,
        codec: s.codec_name ?? "unknown",
        channels: s.channels ?? 0,
        language: null,
        title: null,
      })),
  }
}

export async function seedHorizontalClip(
  db: Db,
  opts: { parts?: ClipPart[]; kind?: "ai"; language?: AiLanguage } = {}
) {
  const project = await projectRepository(db).create({
    name: "Horizontal",
    settings: defaultProjectSettings,
    ...(opts.kind === "ai" && {
      kind: "ai",
      brief: {
        topic: "GTA 6",
        lengthMinutes: 5,
        language: opts.language ?? "en",
      },
    }),
  })
  await db
    .update(projects)
    .set({ status: "ready_for_review" })
    .where(eq(projects.id, project.id))
  const assets = assetRepository(db)
  const assetIds: string[] = []
  for (const file of FOOTAGE) {
    const data = await readFile(file)
    const storageKey = `${storageKeys.projectPrefix(project.id)}/footage/${path.basename(file)}`
    await getStorage().writeBuffer(storageKey, data)
    const asset = await assets.create({
      projectId: project.id,
      kind: "footage",
      storageKey,
      mime: "video/mp4",
      bytes: data.length,
      fps: 30,
      ...probeFootage(file),
    })
    assetIds.push(asset.id)
  }
  const [wide, standard, noAudio] = assetIds
  const parts = opts.parts ?? [
    { assetId: wide!, startMs: 2_000, endMs: 5_000 },
    { assetId: standard!, startMs: 6_000, endMs: 9_000 },
    { assetId: noAudio!, startMs: 0, endMs: 2_500 },
  ]
  const [clip] = await clipRepository(db).addCandidates(project.id, [
    {
      ...storedParts(parts),
      format: "horizontal",
      title: "Three files",
      status: "approved",
      ...(opts.kind === "ai" && {
        audioMix: { ...DEFAULT_AUDIO_MIX, sourceMuted: true },
      }),
    },
  ])
  return { projectId: project.id, clipId: clip!.id, assetIds }
}

const NARRATED_SCENES = [
  {
    id: "s1",
    narration: "GTA 6 ends with a twist.",
    visual: "The ending",
    searchTerms: ["gta 6"],
  },
]

export async function seedNarration(
  db: Db,
  projectId: string,
  { durationMs = 30_000 }: { durationMs?: number } = {}
) {
  const ai = aiRepository(db)
  const script = await ai.addScript(projectId, {
    angleIndex: 0,
    origin: "claude",
    scenes: NARRATED_SCENES,
  })
  await ai.approve(script.id, null)
  const data = await readFile(fixtures.tone)
  const storageKey = storageKeys.voiceover(projectId, Date.now())
  await getStorage().writeBuffer(storageKey, data)
  const asset = await assetRepository(db).create({
    projectId,
    kind: "voiceover",
    storageKey,
    mime: "audio/mp4",
    bytes: data.length,
    durationMs,
  })
  await ai.saveVoiceover({
    projectId,
    scriptId: script.id,
    assetId: asset.id,
    voice: "alice",
    durationMs,
    characters: NARRATED_SCENES[0]!.narration.length,
    scenes: [{ sceneId: "s1", startMs: 0, endMs: durationMs }],
  })
  const words = [
    { text: "GTA", startMs: 500, endMs: 900, confidence: 1 },
    { text: "6", startMs: 900, endMs: 1_200, confidence: 1 },
  ]
  await transcriptRepository(db).save(projectId, {
    language: "en",
    languageSource: "setting",
    words,
    segments: buildSegments(words),
    partial: null,
  })
  return { scriptId: script.id, asset, words }
}
