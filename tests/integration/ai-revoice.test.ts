import path from "node:path"

import { and, eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { revoiceSceneAction } from "@/features/ai/actions"
import { cancelDraftEdit, DRAFT_BUSY_MESSAGE } from "@/features/ai/draft-lock"
import { chargeAiVideo } from "@/features/ai/metering"
import { narrationFor } from "@/features/ai/narration"
import { aiRepository } from "@/features/ai/repository"
import { requestRevoice } from "@/features/ai/revoice-service"
import type { Scene } from "@/features/ai/schema"
import {
  decodeNarration,
  encodeNarration,
  voiceScript,
} from "@/features/ai/voiceover"
import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { stageFootage } from "@/features/footage/media"
import { footageRepository } from "@/features/footage/repository"
import type { FootageOrigin } from "@/features/footage/schema"
import { jobQueue } from "@/features/jobs/queue"
import { narrationMusic } from "@/features/music/narration"
import { musicRepository } from "@/features/music/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { revoiceStep } from "@/features/pipeline/steps/revoice"
import { startClipRenders } from "@/features/render/service"
import { buildSegments } from "@/features/transcription/normalize"
import { transcriptRepository } from "@/features/transcription/repository"
import { FakeVoiceSynth } from "@/features/voice/fake"
import { narrationCharacters, pcmMs } from "@/features/voice/timeline"
import type { Db } from "@/lib/db"
import { assets, clips, user } from "@/lib/db/schema"
import { logger } from "@/lib/logger"
import { getStorage } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"
import { runJobs } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"
import { testViewer } from "../utils/viewer"

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock(
  "@/features/accounts/session",
  async () => (await import("../utils/viewer")).sessionMock
)

let env: TestEnv
let db: Db
let workspaceId: string

const signal = new AbortController().signal
const FRAME_MS = 1000 / 30
const scenes: Scene[] = [
  {
    id: "s1",
    narration: "Rockstar kept the ending of the trailer a secret for months.",
    visual: "The trailer",
    searchTerms: ["gta 6"],
  },
  {
    id: "s2",
    narration: "Then one frame changed everything we thought we knew.",
    visual: "A frame",
    searchTerms: ["gta 6 frame"],
  },
  {
    id: "s3",
    narration: "Nobody saw the twist coming, and that was the point.",
    visual: "A crowd",
    searchTerms: ["crowd"],
  },
]
const longer =
  "Then one frame, hidden in the last second of the trailer, changed everything."
const own: FootageOrigin = {
  tier: 1,
  licence: "own",
  sourceUrl: null,
  title: "My stream",
  channel: null,
  channelUrl: null,
  sourceStartMs: 0,
}

async function seedWorkspace() {
  const userId = crypto.randomUUID()
  await db
    .insert(user)
    .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
  const workspace = await accountRepository(db).createPersonalWorkspace({
    id: userId,
    name: "Ada",
    email: `${userId}@example.com`,
  })
  return workspace.id
}

async function seedDraft({
  script: sceneList = scenes,
  trackMs,
}: { script?: Scene[]; trackMs?: number } = {}) {
  const projectRows = projectRepository(db)
  const project = await projectRows.create({
    workspaceId,
    name: "GTA 6 ends with a twist nobody saw coming",
    settings: defaultProjectSettings,
    kind: "ai",
    brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
  })
  const projectId = project.id
  const script = await aiRepository(db).addScript(projectId, {
    angleIndex: 0,
    origin: "claude",
    scenes: sceneList,
  })
  for (const status of [
    "awaiting_angle",
    "scripting",
    "awaiting_script",
    "voicing",
    "sourcing",
    "composing",
  ] as const) {
    await projectRows.transition(projectId, status)
  }
  await chargeAiVideo(db, await projectRows.getOrThrow(projectId), script.id)

  const pcmFile = path.join(env.scratchDir, `${projectId}.pcm`)
  const narration = await voiceScript({
    scenes: sceneList,
    language: "en",
    voiceId: "george",
    synth: new FakeVoiceSynth(),
    pcmFile,
    signal,
    onScene: () => {},
  })
  const file = await encodeNarration({
    projectId,
    pcmFile,
    durationMs: narration.durationMs,
    scratch: env.scratchDir,
    signal,
  })
  const assets = assetRepository(db)
  const voice = await assets.create({
    projectId,
    kind: "voiceover",
    storageKey: file.key,
    mime: "audio/mp4",
    bytes: file.bytes,
    durationMs: narration.durationMs,
  })
  await aiRepository(db).saveVoiceover({
    projectId,
    scriptId: script.id,
    assetId: voice.id,
    voice: "george",
    durationMs: narration.durationMs,
    characters: narration.characters,
    scenes: narration.scenes,
  })
  await transcriptRepository(db).save(projectId, {
    language: "en",
    languageSource: "setting",
    words: narration.words,
    segments: buildSegments(narration.words),
    partial: null,
  })
  const footage = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 0,
    endMs: 8_000,
    origin: own,
    scratch: env.scratchDir,
    signal,
  })
  await assets.create({ ...footage, projectId })
  await footageRepository(db).replaceShots(
    projectId,
    script.id,
    narration.scenes.map(({ sceneId, startMs, endMs }) => ({
      sceneId,
      slot: 0,
      startMs,
      endMs,
      chosen: { assetId: footage.id, startMs: 0, endMs: 8_000 },
      alternatives: [],
      youtubePending: false,
    }))
  )
  if (trackMs) {
    await musicRepository(db).create({
      id: `track-${projectId}`,
      workspaceId,
      title: "Bed",
      storageKey: `workspaces/${workspaceId}/music/bed.m4a`,
      mime: "audio/mp4",
      durationMs: trackMs,
    })
  }
  await jobQueue(db).enqueue({ type: "compose", projectId })
  await runJobs(db, ["compose"])
  expect((await projectRepository(db).getOrThrow(projectId)).status).toBe(
    "ready_for_review"
  )
  return { projectId, scriptId: script.id, narration }
}

const draftClip = async (projectId: string) =>
  (await clipRepository(db).listForProject(projectId))[0]!

const revoiceJobs = async (projectId: string) =>
  (await jobQueue(db).listForProject(projectId)).filter(
    (job) => job.type === "revoice"
  )

const voiceoverFiles = async (projectId: string) =>
  (await getStorage().list(`projects/${projectId}/media/`)).filter((key) =>
    key.includes("/voiceover-")
  )

const voiceoverOf = async (projectId: string, scriptId: string) =>
  (await aiRepository(db).voiceoverFor(projectId, scriptId))!

beforeEach(async () => {
  env = await createTestEnv()
  db = env.db
  workspaceId = await seedWorkspace()
  testViewer.workspaceId = workspaceId
})
afterEach(() => {
  vi.restoreAllMocks()
  testViewer.workspaceId = null
  env.cleanup()
})

describe("re-voicing one scene", () => {
  it("re-voices one scene and keeps the rest of the narration", async () => {
    const { projectId, scriptId, narration } = await seedDraft()
    const before = await narrationFor(db, projectId)
    const clipBefore = await draftClip(projectId)
    const shotsBefore = await footageRepository(db).shotsFor(
      projectId,
      scriptId
    )

    expect(await revoiceSceneAction(projectId, "s2", longer)).toEqual({
      ok: true,
      value: undefined,
    })
    expect((await voiceoverOf(projectId, scriptId)).revoicedCharacters).toBe(
      narrationCharacters(longer)
    )
    await runJobs(db, ["revoice"])
    expect(await revoiceJobs(projectId)).toMatchObject([
      { status: "succeeded" },
    ])

    const after = (await narrationFor(db, projectId))!
    expect(after.scriptId).toBe(scriptId)
    expect(after.script.version).toBe(before!.script.version)
    expect(after.script.scenes.map((scene) => scene.narration)).toEqual([
      scenes[0]!.narration,
      longer,
      scenes[2]!.narration,
    ])
    const [s1, s2, s3] = narration.scenes
    const [n1, n2, n3] = after.voiceover.scenes
    const deltaMs = n2!.endMs - s2!.endMs
    expect(deltaMs).toBeGreaterThan(500)
    expect(n1).toEqual(s1)
    expect(n2!.startMs).toBe(s2!.startMs)
    expect(n3).toEqual({
      sceneId: "s3",
      startMs: s3!.startMs + deltaMs,
      endMs: s3!.endMs + deltaMs,
    })
    expect(after.voiceover).toMatchObject({
      durationMs: narration.durationMs + deltaMs,
      characters: narration.characters,
      revoicedCharacters: narrationCharacters(longer),
    })

    const pcm = await decodeNarration({
      storageKey: after.asset.storageKey,
      durationMs: after.voiceover.durationMs,
      scratch: env.scratchDir,
      signal,
    })
    expect(
      Math.abs(pcmMs(pcm.length) - after.voiceover.durationMs)
    ).toBeLessThanOrEqual(FRAME_MS)

    const inScene =
      (scene: { startMs: number; endMs: number }) =>
      (word: { startMs: number }) =>
        word.startMs >= scene.startMs && word.startMs < scene.endMs
    expect(after.words.filter(inScene(n1!))).toEqual(
      before!.words.filter(inScene(s1!))
    )
    expect(after.words.filter(inScene(n3!))).toEqual(
      before!.words.filter(inScene(s3!)).map((word) => ({
        ...word,
        startMs: word.startMs + deltaMs,
        endMs: word.endMs + deltaMs,
      }))
    )
    expect(
      after.words
        .filter(inScene(n2!))
        .map((word) => word.text)
        .join(" ")
    ).toBe(longer)

    expect(await assetRepository(db).get(before!.asset.id)).toBeUndefined()
    expect(await getStorage().stat(before!.asset.storageKey)).toBeNull()

    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(shots[2]).toMatchObject({
      startMs: shotsBefore[2]!.startMs + deltaMs,
      endMs: shotsBefore[2]!.endMs + deltaMs,
    })
    const clip = await draftClip(projectId)
    expect(clip.version).toBe(clipBefore.version + 1)
    expect(partsDuration(clip.parts!)).toBe(
      partsDuration(clipBefore.parts!) + deltaMs
    )
  })

  it("sends a rendered draft back to approved", async () => {
    const { projectId } = await seedDraft()
    const clip = await draftClip(projectId)
    await clipRepository(db).update(clip.id, { status: "rendered" })
    await requestRevoice(db, projectId, "s3", "Nobody saw it coming.")
    await runJobs(db, ["revoice"])
    expect(await draftClip(projectId)).toMatchObject({
      status: "approved",
      version: clip.version + 1,
    })
  })

  it("refuses a re-voice over half the script's characters", async () => {
    const { projectId, scriptId, narration } = await seedDraft()
    await requestRevoice(db, projectId, "s2", longer)
    await runJobs(db, ["revoice"])
    const left =
      Math.floor(narration.characters / 2) - narrationCharacters(longer)
    const tooLong = `${scenes[0]!.narration} ${"x".repeat(left)}`

    expect(await revoiceSceneAction(projectId, "s1", tooLong)).toMatchObject({
      ok: false,
      error: {
        code: "CONFLICT",
        message: `Re-voicing is capped at half the script: ${left} characters left.`,
      },
    })
    expect((await voiceoverOf(projectId, scriptId)).revoicedCharacters).toBe(
      narrationCharacters(longer)
    )
    expect(await revoiceJobs(projectId)).toHaveLength(1)
  })

  it("refuses a re-voice while a render runs and a render while it runs", async () => {
    const rendering = await seedDraft()
    const clip = await draftClip(rendering.projectId)
    await clipRepository(db).update(clip.id, { status: "approved" })
    await startClipRenders(db, rendering.projectId, [clip.id])
    await expect(
      requestRevoice(db, rendering.projectId, "s2", longer)
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await revoiceJobs(rendering.projectId)).toEqual([])

    workspaceId = await seedWorkspace()
    const { projectId } = await seedDraft()
    const draft = await draftClip(projectId)
    await clipRepository(db).update(draft.id, { status: "approved" })
    await requestRevoice(db, projectId, "s2", longer)
    await expect(
      startClipRenders(db, projectId, [draft.id])
    ).rejects.toMatchObject({ code: "CONFLICT", message: DRAFT_BUSY_MESSAGE })
    await expect(
      requestRevoice(db, projectId, "s3", "Nobody saw it coming.")
    ).rejects.toMatchObject({ code: "CONFLICT", message: DRAFT_BUSY_MESSAGE })
  })

  it("refuses an unchanged narration, an unknown scene and another workspace", async () => {
    const { projectId } = await seedDraft()
    expect(
      await revoiceSceneAction(projectId, "s2", scenes[1]!.narration)
    ).toMatchObject({
      ok: false,
      error: {
        code: "VALIDATION",
        message: "Change the narration before re-voicing",
      },
    })
    expect(await revoiceSceneAction(projectId, "s9", longer)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: "Scene not found" },
    })
    expect(await revoiceSceneAction(projectId, "s2", "  ")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    })
    testViewer.workspaceId = await seedWorkspace()
    expect(await revoiceSceneAction(projectId, "s2", longer)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
    expect(await revoiceJobs(projectId)).toEqual([])
  })

  it("starts the count again for a new script and keeps it for the same one", async () => {
    const { projectId, scriptId } = await seedDraft()
    await requestRevoice(db, projectId, "s2", longer)
    const voiceover = await voiceoverOf(projectId, scriptId)
    const rest = {
      projectId,
      scriptId,
      assetId: voiceover.assetId,
      voice: voiceover.voice,
      durationMs: voiceover.durationMs,
      characters: voiceover.characters,
      scenes: voiceover.scenes,
    }
    await aiRepository(db).saveVoiceover(rest)
    expect((await voiceoverOf(projectId, scriptId)).revoicedCharacters).toBe(
      voiceover.revoicedCharacters
    )
    const next = await aiRepository(db).addScript(projectId, {
      angleIndex: 0,
      origin: "claude",
      scenes,
    })
    await aiRepository(db).saveVoiceover({ ...rest, scriptId: next.id })
    expect(
      (await aiRepository(db).voiceoverFor(projectId, next.id))!
        .revoicedCharacters
    ).toBe(0)
  })

  async function unchanged(projectId: string) {
    const before = (await narrationFor(db, projectId))!
    const clip = await draftClip(projectId)
    return async () => {
      const after = (await narrationFor(db, projectId))!
      expect(after.voiceover).toMatchObject({
        assetId: before.voiceover.assetId,
        durationMs: before.voiceover.durationMs,
        scenes: before.voiceover.scenes,
      })
      expect(after.script.scenes).toEqual(before.script.scenes)
      expect(after.words).toEqual(before.words)
      expect(await draftClip(projectId)).toMatchObject({
        version: clip.version,
        parts: clip.parts,
      })
      expect(await voiceoverFiles(projectId)).toEqual([before.asset.storageKey])
      expect(await getStorage().stat(before.asset.storageKey)).not.toBeNull()
    }
  }

  it("changes nothing and leaves no file when the job is cancelled", async () => {
    const { projectId } = await seedDraft()
    const check = await unchanged(projectId)
    await requestRevoice(db, projectId, "s2", longer)
    const [queued] = await revoiceJobs(projectId)
    await cancelDraftEdit(db, projectId)
    const job = (await jobQueue(db).get(queued!.id))!
    expect(job.status).toBe("cancelled")

    await expect(
      revoiceStep({
        job,
        db,
        logger,
        signal,
        scratch: env.scratchDir,
        reportProgress: () => {},
        reportDetail: () => {},
      })
    ).rejects.toMatchObject({ code: "CANCELLED" })
    await check()
  })

  it("fails before saving when the shots can't fit the new narration", async () => {
    const { projectId } = await seedDraft()
    const check = await unchanged(projectId)
    await db
      .update(assets)
      .set({ durationMs: 500 })
      .where(and(eq(assets.projectId, projectId), eq(assets.kind, "footage")))
    await requestRevoice(db, projectId, "s2", longer)
    await runJobs(db, ["revoice"])
    expect(await revoiceJobs(projectId)).toMatchObject([
      {
        status: "failed",
        error: expect.stringContaining(
          "The draft's shots can't be fitted to the new narration."
        ),
      },
    ])
    await check()
  })

  it("fails once when the draft's stored settings can't be read", async () => {
    const { projectId } = await seedDraft()
    await db
      .update(clips)
      .set({ textOverlays: [{ text: 1 }] as never })
      .where(eq(clips.projectId, projectId))
    const check = await unchanged(projectId)
    await requestRevoice(db, projectId, "s2", longer)
    await runJobs(db, ["revoice"])
    expect(await revoiceJobs(projectId)).toMatchObject([
      {
        status: "failed",
        attempts: 1,
        error: expect.stringContaining(
          "The draft's settings can't be read. Save it in the editor, then try again."
        ),
      },
    ])
    await check()
  })

  it("fails without voicing when the voiceover file is missing", async () => {
    const { projectId } = await seedDraft()
    const synth = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    const { asset } = (await narrationFor(db, projectId))!
    await getStorage().remove(asset.storageKey)
    await requestRevoice(db, projectId, "s2", longer)
    await runJobs(db, ["revoice"])
    expect(await revoiceJobs(projectId)).toMatchObject([
      { status: "failed", attempts: 1 },
    ])
    expect((await revoiceJobs(projectId))[0]!.error).toContain(
      "The narration is missing for this script"
    )
    expect(synth).not.toHaveBeenCalled()
  })

  it("doesn't voice a scene again once its narration is saved", async () => {
    const { projectId } = await seedDraft()
    await requestRevoice(db, projectId, "s2", longer)
    await runJobs(db, ["revoice"])
    const done = (await narrationFor(db, projectId))!
    const synth = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    await jobQueue(db).enqueue({
      type: "revoice",
      projectId,
      payload: { sceneId: "s2", narration: longer },
    })
    await runJobs(db, ["revoice"])
    expect(synth).not.toHaveBeenCalled()
    expect((await narrationFor(db, projectId))!.voiceover).toMatchObject({
      assetId: done.voiceover.assetId,
      durationMs: done.voiceover.durationMs,
    })
  })

  it.each([
    ["a longer", longer],
    ["a shorter", "Then it changed."],
  ])("lays compose's music bed again for %s scene", async (_, narration) => {
    const trackMs = 30_000
    const { projectId } = await seedDraft({
      script: [
        ...scenes.slice(0, 2),
        {
          ...scenes[2]!,
          narration: Array(7).fill(scenes[2]!.narration).join(" "),
        },
      ],
      trackMs,
    })
    const track = { id: `track-${projectId}`, durationMs: trackMs }
    const before = await draftClip(projectId)
    expect(before.audioMix!.music).toEqual(
      narrationMusic(track, partsDuration(before.parts!)).music
    )
    expect(before.audioMix!.music).toHaveLength(2)

    await requestRevoice(db, projectId, "s2", narration)
    await runJobs(db, ["revoice"])
    const after = await draftClip(projectId)
    expect(partsDuration(after.parts!)).not.toBe(partsDuration(before.parts!))
    expect(after.audioMix!.music).toEqual(
      narrationMusic(track, partsDuration(after.parts!)).music
    )
  })
})
