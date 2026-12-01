import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { FootageOrigin } from "@/features/footage/schema"
import {
  removeStaged,
  stageFootage,
  stageStill,
  stageTitleCard,
} from "@/features/footage/media"
import { FRAMES } from "@/features/layout/geometry"
import { segmentArgs } from "@/features/render/segments"
import { getEnv } from "@/lib/env"
import { getStorage } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"
import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv
let scratch: string
const projectId = "project-footage"
const signal = new AbortController().signal
const origin: FootageOrigin = {
  tier: 1,
  licence: "own",
  sourceUrl: null,
  title: "My stream",
  channel: null,
  channelUrl: null,
  sourceStartMs: 1_000,
}
const part = { startMs: 0, endMs: 2_000 }
const frame = FRAMES.horizontal
const encoder = "libx264" as const

beforeEach(async () => {
  env = await createTestEnv()
  scratch = env.scratchDir
})
afterEach(() => env.cleanup())

it("records the audio of a recording and its absence in a silent file", async () => {
  const withAudio = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 1_000,
    endMs: 4_000,
    origin,
    scratch,
    signal,
  })
  const silent = await stageFootage({
    projectId,
    input: fixtures.noAudio,
    startMs: 0,
    endMs: 2_000,
    origin,
    scratch,
    signal,
  })
  expect(withAudio.audioTracks).toHaveLength(1)
  expect(silent.audioTracks).toEqual([])
  expect(withAudio.durationMs).toBeGreaterThan(2_950)
  expect(withAudio.durationMs).toBeLessThan(3_050)
  expect(withAudio.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/footage-[\w-]+\.mp4$/
  )
  expect(withAudio).toMatchObject({
    kind: "footage",
    mime: "video/mp4",
    width: 1920,
    height: 1080,
    fps: 30,
    codec: "h264",
    origin,
  })
  expect(withAudio.bytes).toBeGreaterThan(0)
  expect(await getStorage().stat(withAudio.storageKey)).toMatchObject({
    bytes: withAudio.bytes,
  })
  // the render takes the anullsrc path for the silent one
  expect(
    segmentArgs({
      input: "x",
      part,
      source: {
        width: silent.width,
        height: silent.height,
        hasAudio: silent.audioTracks.length > 0,
      },
      frame,
      encoder,
      output: "y",
    }).join(" ")
  ).toContain("anullsrc")
})

it("makes a 1920×1080 title card", async () => {
  const card = await stageTitleCard({
    projectId,
    text: "Scene one",
    scratch,
    signal,
  })
  expect(card).toMatchObject({
    kind: "still",
    mime: "image/jpeg",
    width: 1920,
    height: 1080,
    durationMs: null,
    fps: null,
    audioTracks: [],
  })
  expect(card.origin).toMatchObject({ tier: 5, licence: "title_card" })
  expect(card.storageKey).toMatch(
    /^projects\/[\w-]+\/media\/still-[\w-]+\.jpg$/
  )
})

it("stages a generated image from a buffer and removes what it staged", async () => {
  const png = path.join(scratch, "generated.png")
  execFileSync(getEnv().FFMPEG_PATH, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=2560x1440:d=1",
    "-frames:v",
    "1",
    png,
  ])
  const generated: FootageOrigin = {
    tier: 5,
    licence: "generated",
    sourceUrl: null,
    title: null,
    channel: null,
    channelUrl: null,
    sourceStartMs: null,
    prompt: "A neon city at night",
  }
  const still = await stageStill({
    projectId,
    image: await readFile(png),
    origin: generated,
    scratch,
    signal,
  })
  expect(still).toMatchObject({
    kind: "still",
    mime: "image/jpeg",
    width: 1920,
    height: 1080,
    origin: generated,
  })

  await removeStaged([
    still,
    { ...still, storageKey: "projects/x/media/gone.jpg" },
  ])
  expect(await getStorage().stat(still.storageKey)).toBeNull()
})

it("leaves nothing behind when ffmpeg can't read the input", async () => {
  await expect(
    stageFootage({
      projectId,
      input: fixtures.notVideo,
      startMs: 0,
      endMs: 1_000,
      origin,
      scratch,
      signal,
    })
  ).rejects.toThrow()
  expect(await getStorage().list(`projects/${projectId}/media/`)).toEqual([])
})

it("removes an upload the storage can't find again", async () => {
  const storage = getStorage()
  vi.spyOn(storage, "stat").mockResolvedValueOnce(null)
  await expect(
    stageTitleCard({ projectId, text: "Scene one", scratch, signal })
  ).rejects.toThrow("Stored file not found")
  expect(await storage.list(`projects/${projectId}/media/`)).toEqual([])
})
