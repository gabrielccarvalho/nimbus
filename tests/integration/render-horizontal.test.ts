import { execFileSync, spawnSync } from "node:child_process"
import { writeFile } from "node:fs/promises"
import path from "node:path"

import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import { NARRATION_MISSING_MESSAGE } from "@/features/ai/service"
import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { FRAMES } from "@/features/layout/geometry"
import { assetRepository } from "@/features/projects/repository"
import { runFfmpeg } from "@/features/render/ffmpeg-runner"
import * as fonts from "@/features/render/fonts"
import { audioGraph } from "@/features/render/filtergraph"
import { concatList, segmentArgs } from "@/features/render/segments"
import { startClipRenders } from "@/features/render/service"
import { jobs } from "@/lib/db/schema"
import { getEnv } from "@/lib/env"
import { getStorage } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"

import { seedHorizontalClip, seedNarration } from "../utils/multi-source"
import { runJobs } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => {
  vi.restoreAllMocks()
  return env.cleanup()
})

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
    audioStreams: info.streams.filter((s) => s.codec_type === "audio").length,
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
    expect((await render(seeded)).error).toBe(shotMissing)
  })

  it("fails with CONFLICT when a part's stored file is gone", async () => {
    const seeded = await seedHorizontalClip(env.db)
    const asset = await assetRepository(env.db).get(seeded.assetIds[1]!)
    await getStorage().remove(asset!.storageKey)
    expect((await render(seeded)).error).toBe(shotMissing)
  })
})

function meanVolume(file: string) {
  const { stderr } = spawnSync(getEnv().FFMPEG_PATH, [
    "-hide_banner",
    "-i",
    file,
    "-af",
    "volumedetect",
    "-f",
    "null",
    "-",
  ])
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr.toString())?.[1])
}

describe("render_clip for an AI video", () => {
  it("renders an AI clip with its narration as the only voice", async () => {
    const seeded = await seedHorizontalClip(env.db, { kind: "ai" })
    await seedNarration(env.db, seeded.projectId)
    const clip = await render(seeded)
    expect(clip.error).toBeNull()
    expect(clip.status).toBe("rendered")
    const asset = (await assetRepository(env.db).get(clip.renderAssetId!))!
    const file = path.join(env.dataDir, asset.storageKey)
    const info = probe(file)
    expect(info.audioStreams).toBe(1)
    expect(Math.abs(info.audioMs - partsDuration(clip.parts!))).toBeLessThan(34)
    expect(meanVolume(file)).toBeGreaterThan(-40)
  })

  it("refuses to render an AI clip whose script has no narration", async () => {
    const seeded = await seedHorizontalClip(env.db, { kind: "ai" })
    expect((await render(seeded)).error).toBe(NARRATION_MISSING_MESSAGE)
  })

  it("refuses a narration whose stored file is gone", async () => {
    const seeded = await seedHorizontalClip(env.db, { kind: "ai" })
    const { asset } = await seedNarration(env.db, seeded.projectId)
    await getStorage().remove(asset.storageKey)
    expect((await render(seeded)).error).toBe(NARRATION_MISSING_MESSAGE)
  })

  it("refuses Japanese captions without the Japanese font", async () => {
    const seeded = await seedHorizontalClip(env.db, {
      kind: "ai",
      language: "ja",
    })
    await seedNarration(env.db, seeded.projectId)
    vi.spyOn(fonts, "scriptFontInstalled").mockReturnValue(false)
    const clip = await render(seeded)
    expect(clip.status).not.toBe("rendered")
    expect(clip.error).toBe(
      "This video needs the Japanese, Korean or Chinese caption font. Run pnpm fonts:cjk on the server."
    )
  })

  it("renders Japanese without captions or text when the font is missing", async () => {
    const seeded = await seedHorizontalClip(env.db, {
      kind: "ai",
      language: "ja",
    })
    await seedNarration(env.db, seeded.projectId)
    await clipRepository(env.db).update(seeded.clipId, {
      captionOverrides: { enabled: false, pages: [], added: [], lanes: [] },
    })
    vi.spyOn(fonts, "scriptFontInstalled").mockReturnValue(false)
    expect((await render(seeded)).status).toBe("rendered")
  })

  it("refuses a narration of an older script", async () => {
    const seeded = await seedHorizontalClip(env.db, { kind: "ai" })
    await seedNarration(env.db, seeded.projectId)
    const ai = aiRepository(env.db)
    const latest = await ai.saveEdit(
      seeded.projectId,
      (await ai.latestScript(seeded.projectId))!.scenes
    )
    await ai.approve(latest.id, null)
    expect((await render(seeded)).error).toBe(NARRATION_MISSING_MESSAGE)
  })
})

describe("the narration in the mix", () => {
  it("plays a mono voiceover as loud as the same voice in stereo", async () => {
    const plan = {
      trackId: "voiceover",
      startMs: 0,
      inMs: 0,
      musicDb: 0,
      lengthMs: 3_000,
      fadeInMs: 0,
      fadeOutMs: 0,
      duck: [],
    }
    const tone = "sine=f=440:d=3:sample_rate=48000"
    const level = async (graph: string, voice: string) => {
      const file = path.join(env.scratchDir, "mix.wav")
      await runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo:d=3",
        "-f",
        "lavfi",
        "-i",
        voice,
        "-filter_complex",
        graph,
        "-map",
        "[a]",
        "-y",
        file,
      ])
      return meanVolume(file)
    }
    const mono = await level(
      audioGraph({
        from: "0",
        to: "3",
        audio: { sourceDb: null, music: [], voice: plan },
      }),
      tone
    )
    const stereo = await level(
      audioGraph({
        from: "0",
        to: "3",
        audio: { sourceDb: null, music: [plan], voice: null },
      }),
      `${tone},pan=stereo|c0=c0|c1=c0`
    )
    expect(Math.abs(mono - stereo)).toBeLessThan(0.2)
  })
})

const shotMissing =
  "A shot in this clip is missing. Remove or replace it, then render again."

describe("segments", () => {
  it("join at their parts' lengths when those aren't whole frames", async () => {
    const parts = Array.from({ length: 6 }, (_, i) => ({
      startMs: 1_000 + i * 2_000,
      endMs: 2_010 + i * 2_000,
    }))
    const segments = []
    for (const [i, part] of parts.entries()) {
      const file = path.join(env.scratchDir, `seg-${i}.mp4`)
      await runFfmpeg(
        segmentArgs({
          input: fixtures.wide,
          part,
          source: { width: 1920, height: 1080, hasAudio: i % 2 === 0 },
          frame: FRAMES.horizontal,
          encoder: "libx264",
          output: file,
        })
      )
      segments.push({ file, durationMs: part.endMs - part.startMs })
    }
    const list = path.join(env.scratchDir, "list.txt")
    await writeFile(list, concatList(segments))
    const frameTimes = (args: string[]) =>
      execFileSync(getEnv().FFPROBE_PATH, [
        "-v",
        "error",
        ...args,
        "-select_streams",
        "v",
        "-show_entries",
        "packet=pts_time",
        "-of",
        "csv=p=0",
      ])
        .toString()
        .trim()
        .split("\n")
        .map((s) => Number(s) * 1000)
        .sort((a, b) => a - b)
    const joined = frameTimes(["-f", "concat", "-safe", "0", "-i", list])
    let first = 0
    let partStartMs = 0
    for (const segment of segments) {
      expect(Math.abs(joined[first]! - partStartMs)).toBeLessThan(34)
      first += frameTimes(["-i", segment.file]).length
      partStartMs += segment.durationMs
    }
  })
})
