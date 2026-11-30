import { execFileSync } from "node:child_process"
import path from "node:path"

import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { assetRepository } from "@/features/projects/repository"
import { startClipRenders } from "@/features/render/service"
import { jobs } from "@/lib/db/schema"
import { getEnv } from "@/lib/env"

import { seedHorizontalClip } from "../utils/multi-source"
import { runJobs } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => env.cleanup())

function probe(file: string) {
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
      width?: number
      height?: number
      r_frame_rate?: string
      duration?: string
    }[]
    format: { duration: string }
  }
  const video = info.streams.find((s) => s.codec_type === "video")!
  const audio = info.streams.find((s) => s.codec_type === "audio")!
  const [num, den] = video.r_frame_rate!.split("/").map(Number)
  return {
    width: video.width,
    height: video.height,
    fps: num! / den!,
    durationMs: Number(info.format.duration) * 1000,
    videoMs: Number(video.duration) * 1000,
    audioMs: Number(audio.duration) * 1000,
  }
}

async function render(seeded: { projectId: string; clipId: string }) {
  await startClipRenders(env.db, seeded.projectId, [seeded.clipId])
  await env.db
    .update(jobs)
    .set({ maxAttempts: 1 })
    .where(eq(jobs.type, "render_clip"))
  await runJobs(env.db, ["render_clip"])
  return (await clipRepository(env.db).get(seeded.clipId))!
}

describe("render_clip for a horizontal clip", () => {
  it("renders parts of three files into one 1920x1080 video", async () => {
    const seeded = await seedHorizontalClip(env.db)
    const clip = await render(seeded)
    expect(clip.error).toBeNull()
    expect(clip.status).toBe("rendered")
    const asset = (await assetRepository(env.db).get(clip.renderAssetId!))!
    expect(asset).toMatchObject({ width: 1920, height: 1080, fps: 30 })
    const info = probe(path.join(env.dataDir, asset.storageKey))
    expect(info).toMatchObject({ width: 1920, height: 1080, fps: 30 })
    expect(info.durationMs).toBeCloseTo(partsDuration(clip.parts!), -2)
    expect(Math.abs(info.videoMs - info.audioMs)).toBeLessThan(34)
  })

  it("fails with CONFLICT when a part's file is gone", async () => {
    const seeded = await seedHorizontalClip(env.db)
    await assetRepository(env.db).delete(seeded.assetIds[1]!)
    expect((await render(seeded)).error).toBe(
      "A shot in this clip is missing. Remove or replace it, then render again."
    )
  })
})
