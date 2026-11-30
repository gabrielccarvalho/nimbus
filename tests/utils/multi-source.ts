import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { eq } from "drizzle-orm"

import type { ClipPart } from "@/features/clips/parts"
import { storedParts } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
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
  opts: { parts?: ClipPart[] } = {}
) {
  const project = await projectRepository(db).create({
    name: "Horizontal",
    settings: defaultProjectSettings,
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
    },
  ])
  return { projectId: project.id, clipId: clip!.id, assetIds }
}
