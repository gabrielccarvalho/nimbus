import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod } from "@/features/accounts/schema"
import { backToScriptAction } from "@/features/ai/actions"
import { composeDraft, NO_FOOTAGE_MESSAGE } from "@/features/ai/compose"
import { chargeAiVideo } from "@/features/ai/metering"
import { aiRepository } from "@/features/ai/repository"
import type { Scene } from "@/features/ai/schema"
import {
  aiProjectOrThrow,
  backToScript,
  GO_CAP_MESSAGE,
  startAiVideo,
} from "@/features/ai/service"
import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { stageFootage, stageTitleCard } from "@/features/footage/media"
import { footageRepository } from "@/features/footage/repository"
import type { FootageOrigin } from "@/features/footage/schema"
import { jobQueue } from "@/features/jobs/queue"
import { musicRepository } from "@/features/music/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { cancelProject } from "@/features/projects/service"
import { getAppSettings, saveAppSettings } from "@/features/settings/service"
import { buildSegments } from "@/features/transcription/normalize"
import { transcriptRepository } from "@/features/transcription/repository"
import type { Db } from "@/lib/db"
import { projects, user } from "@/lib/db/schema"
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
let projectId: string
let scriptId: string

const signal = new AbortController().signal
// Long enough for Go's length check.
const words80 = (word: string) => Array(80).fill(word).join(" ")
const scenes: Scene[] = [
  {
    id: "s1",
    narration: words80("twist"),
    visual: "The ending",
    searchTerms: ["gta 6"],
  },
  {
    id: "s2",
    narration: words80("nobody"),
    visual: "A crowd",
    searchTerms: ["crowd"],
    onScreenText: "Nobody",
  },
  {
    id: "s3",
    narration: words80("why"),
    visual: "A card",
    searchTerms: ["why"],
  },
]
const voiced = [
  { sceneId: "s1", startMs: 0, endMs: 5_000 },
  { sceneId: "s2", startMs: 5_000, endMs: 11_000 },
  { sceneId: "s3", startMs: 11_000, endMs: 14_300 },
]
const words = voiced.map(({ startMs }, i) => ({
  text: `word${i + 1}.`,
  startMs: startMs + 200,
  endMs: startMs + 800,
  confidence: 1,
}))
const own: FootageOrigin = {
  tier: 1,
  licence: "own",
  sourceUrl: null,
  title: "My stream",
  channel: null,
  channelUrl: null,
  sourceStartMs: 0,
}
const stock: FootageOrigin = {
  tier: 4,
  licence: "pixabay",
  sourceUrl: "https://pixabay.com/videos/id-1/",
  title: null,
  channel: "Fake author",
  channelUrl: null,
  sourceStartMs: 0,
  sourceKey: "pixabay:1",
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

async function seedComposing({ withShots = true } = {}) {
  const projectRows = projectRepository(db)
  const project = await projectRows.create({
    workspaceId,
    name: "GTA 6 ends with a twist nobody saw coming",
    settings: defaultProjectSettings,
    kind: "ai",
    brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
  })
  projectId = project.id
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
  const ai = aiRepository(db)
  const script = await ai.addScript(projectId, {
    angleIndex: 0,
    origin: "claude",
    scenes,
  })
  scriptId = script.id
  await chargeAiVideo(db, await projectRows.getOrThrow(projectId), scriptId)
  const assets = assetRepository(db)
  const voice = await assets.create({
    projectId,
    kind: "voiceover",
    storageKey: `projects/${projectId}/media/voiceover-1.m4a`,
    mime: "audio/mp4",
    bytes: 1,
    durationMs: 14_300,
  })
  await ai.saveVoiceover({
    projectId,
    scriptId,
    assetId: voice.id,
    voice: "george",
    durationMs: 14_300,
    characters: 60,
    scenes: voiced,
  })
  await transcriptRepository(db).save(projectId, {
    language: "en",
    languageSource: "setting",
    words,
    segments: buildSegments(words),
    partial: null,
  })
  if (!withShots) return
  const scratch = env.scratchDir
  const footage = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 0,
    endMs: 8_000,
    origin: own,
    scratch,
    signal,
  })
  const short = await stageFootage({
    projectId,
    input: fixtures.wide,
    startMs: 8_000,
    endMs: 11_000,
    origin: stock,
    scratch,
    signal,
  })
  const card = await stageTitleCard({
    projectId,
    text: "Here is why.",
    language: "en",
    scratch,
    signal,
  })
  for (const asset of [footage, short, card]) {
    await assets.create({ ...asset, projectId })
  }
  await footageRepository(db).replaceShots(projectId, scriptId, [
    {
      sceneId: "s1",
      slot: 0,
      startMs: 0,
      endMs: 5_000,
      chosen: { assetId: footage.id, startMs: 0, endMs: 5_000 },
      alternatives: [{ assetId: card.id, startMs: 0, endMs: 5_000 }],
      youtubePending: false,
    },
    {
      sceneId: "s2",
      slot: 0,
      startMs: 5_000,
      endMs: 11_000,
      chosen: { assetId: short.id, startMs: 0, endMs: 3_000 },
      alternatives: [],
      youtubePending: true,
    },
    {
      sceneId: "s3",
      slot: 0,
      startMs: 11_000,
      endMs: 14_300,
      chosen: { assetId: card.id, startMs: 0, endMs: 3_300 },
      alternatives: [],
      youtubePending: true,
    },
  ])
  return { footage, short, card }
}

async function aiVideosThisMonth() {
  const { start, end } = usagePeriod()
  return (await accountRepository(db).usageTotals(workspaceId, start, end))
    .aiVideos
}

const project = () => projectRepository(db).getOrThrow(projectId)

async function compose() {
  await jobQueue(db).enqueue({ type: "compose", projectId })
  await runJobs(db, ["compose"])
}

beforeEach(async () => {
  env = await createTestEnv()
  db = env.db
  workspaceId = await seedWorkspace()
})
afterEach(() => {
  testViewer.workspaceId = null
  env.cleanup()
})

describe("composeDraft", () => {
  it("composes a sourced AI video into a draft that waits for review", async () => {
    const { card } = (await seedComposing())!
    await saveAppSettings(
      db,
      {
        ...(await getAppSettings(db, workspaceId)),
        captionStyle: { presetId: "punch", overrides: { position: "top" } },
      },
      workspaceId
    )
    await compose()

    expect(await project()).toMatchObject({ status: "ready_for_review" })
    const clips = await clipRepository(db).listForProject(projectId)
    expect(clips).toHaveLength(1)
    const [clip] = clips
    expect(clip).toMatchObject({
      format: "horizontal",
      status: "candidate",
      startMs: 0,
      title: "GTA 6 ends with a twist nobody saw coming",
      hook: "",
    })
    expect(partsDuration(clip!.parts!)).toBeGreaterThanOrEqual(14_300)
    expect(partsDuration(clip!.parts!)).toBeLessThan(15_300)
    expect(clip!.endMs).toBe(partsDuration(clip!.parts!))
    expect(
      clip!.parts!.every((p) => p.shotId && p.endMs - p.startMs >= 1_000)
    ).toBe(true)
    expect(clip!.audioMix).toMatchObject({
      sourceMuted: true,
      duck: true,
      music: [],
    })
    expect(clip!.captionOverrides!.style).toEqual({
      presetId: "punch",
      overrides: { position: "bottom" },
    })

    const assets = await assetRepository(db).listForProject(projectId)
    expect(assets.some((a) => a.id === card.id)).toBe(false)
    expect(assets.some((a) => a.kind === "still")).toBe(false)
    expect(await getStorage().stat(card.storageKey)).toBeNull()
    const heldCard = assets.find((a) => a.origin?.licence === "title_card")!
    expect(heldCard).toMatchObject({ kind: "footage", mime: "video/mp4" })
    expect(heldCard.origin).toEqual(card.origin)
    expect(heldCard.durationMs).toBeGreaterThanOrEqual(5_200)
    expect(await getStorage().stat(heldCard.storageKey)).not.toBeNull()

    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(shots[2]!.chosen).toEqual({
      assetId: heldCard.id,
      startMs: 2_000,
      endMs: 5_300,
    })
    expect(shots[0]!.alternatives).toEqual([
      { assetId: heldCard.id, startMs: 2_000, endMs: 7_000 },
    ])
    const cardPart = clip!.parts!.find((p) => p.assetId === heldCard.id)!
    expect(cardPart.shotId).toBe(shots[2]!.id)

    let at = 0
    const cardSpan = clip!.parts!.flatMap((p) => {
      const span = { startMs: at, endMs: at + p.endMs - p.startMs }
      at = span.endMs
      return p.assetId === heldCard.id ? [span] : []
    })
    const events = clip!.effects!.events
    expect(events.length).toBeGreaterThan(0)
    for (const event of events) {
      for (const span of cardSpan) {
        expect(
          event.startMs >= span.startMs && event.startMs < span.endMs
        ).toBe(false)
      }
    }
    expect(await aiVideosThisMonth()).toBe(1)
  })

  it("adds the workspace's newest ready music track", async () => {
    await seedComposing()
    const music = musicRepository(db)
    const track = (id: string, durationMs: number, at: number) => ({
      id,
      workspaceId,
      title: id,
      storageKey: `workspaces/${workspaceId}/music/${id}.m4a`,
      mime: "audio/mp4",
      durationMs,
      createdAt: new Date(at),
    })
    await music.create(track("old", 120_000, 1_000))
    await music.create(track("chosen", 60_000, 2_000))
    await music.create(track("short", 20_000, 3_000))
    await music.create({
      ...track("processing", 90_000, 4_000),
      status: "processing",
    })
    const other = await seedWorkspaceTrack()
    await compose()
    const [clip] = await clipRepository(db).listForProject(projectId)
    expect(clip!.audioMix!.music).toHaveLength(1)
    expect(clip!.audioMix!.music[0]).toMatchObject({
      trackId: "chosen",
      startMs: 0,
      db: -20,
    })
    expect(clip!.audioMix!.music[0]!.trackId).not.toBe(other)

    async function seedWorkspaceTrack() {
      const elsewhere = await seedWorkspace()
      await music.create({
        ...track("elsewhere", 60_000, 9_000),
        workspaceId: elsewhere,
      })
      return "elsewhere"
    }
  })

  it("leaves nothing behind when the job was cancelled before saving", async () => {
    const { card } = (await seedComposing())!
    const before = await getStorage().list(`projects/${projectId}/`)
    const job = await jobQueue(db).enqueue({ type: "compose", projectId })
    await cancelProject(db, projectId)
    await expect(
      composeDraft(db, {
        jobId: job.id,
        project: await aiProjectOrThrow(db, projectId),
        scratch: env.scratchDir,
        signal,
        report: () => {},
      })
    ).rejects.toMatchObject({ code: "CANCELLED" })
    expect(await project()).toMatchObject({ status: "awaiting_script" })
    expect(await clipRepository(db).listForProject(projectId)).toEqual([])
    const assets = await assetRepository(db).listForProject(projectId)
    expect(assets.find((a) => a.id === card.id)).toMatchObject({
      kind: "still",
    })
    expect(assets.filter((a) => a.kind === "footage")).toHaveLength(2)
    expect(await getStorage().list(`projects/${projectId}/`)).toEqual(before)
  })

  it("replaces the clip on a retried compose", async () => {
    await seedComposing()
    await compose()
    const [first] = await clipRepository(db).listForProject(projectId)
    const assets = await assetRepository(db).listForProject(projectId)
    await db
      .update(projects)
      .set({ status: "composing" })
      .where(eq(projects.id, projectId))
    await compose()
    const clips = await clipRepository(db).listForProject(projectId)
    expect(clips).toHaveLength(1)
    expect(clips[0]!.id).not.toBe(first!.id)
    expect(clips[0]!.parts).toEqual(first!.parts)
    expect(await assetRepository(db).listForProject(projectId)).toHaveLength(
      assets.length
    )
    expect(await project()).toMatchObject({ status: "ready_for_review" })
  })

  it("gives the AI video back when composing fails for good", async () => {
    await seedComposing({ withShots: false })
    expect(await aiVideosThisMonth()).toBe(1)
    await compose()
    expect(await project()).toMatchObject({
      status: "failed",
      failedStep: "composing",
      error: NO_FOOTAGE_MESSAGE,
    })
    expect(await aiVideosThisMonth()).toBe(0)
  })
})

describe("back to the script after a failed compose", () => {
  it("keeps the script, narration and shots, and charges again only on Go", async () => {
    await seedComposing()
    await footageRepository(db).replaceShots(projectId, scriptId, [])
    await compose()
    await footageRepository(db).replaceShots(projectId, scriptId, [
      {
        sceneId: "s1",
        slot: 0,
        startMs: 0,
        endMs: 14_300,
        chosen: { assetId: "kept", startMs: 0, endMs: 5_000 },
        alternatives: [],
        youtubePending: false,
      },
    ])
    expect(await aiVideosThisMonth()).toBe(0)

    testViewer.workspaceId = crypto.randomUUID()
    expect(await backToScriptAction(projectId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
    testViewer.workspaceId = workspaceId
    expect(await backToScriptAction(projectId)).toMatchObject({ ok: true })
    expect(await project()).toMatchObject({
      status: "awaiting_script",
      failedStep: null,
      error: null,
    })
    const ai = aiRepository(db)
    const script = (await ai.latestScript(projectId))!
    expect(script.id).toBe(scriptId)
    expect(script.approvedAt).not.toBeNull()
    expect(await ai.voiceoverFor(projectId, scriptId)).toBeDefined()
    expect(
      await footageRepository(db).shotsFor(projectId, scriptId)
    ).toHaveLength(1)
    expect(await aiVideosThisMonth()).toBe(0)

    await startAiVideo(db, projectId, script.version)
    expect(await project()).toMatchObject({ status: "voicing", aiGoes: 1 })
    expect(await aiVideosThisMonth()).toBe(1)
  })

  it("keeps the Go cap", async () => {
    await seedComposing({ withShots: false })
    await compose()
    await db
      .update(projects)
      .set({ aiGoes: 3 })
      .where(eq(projects.id, projectId))
    await backToScript(db, projectId)
    const { version } = (await aiRepository(db).latestScript(projectId))!
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      message: GO_CAP_MESSAGE,
    })
    expect(await aiVideosThisMonth()).toBe(0)
  })

  it("goes back only from a failed compose", async () => {
    await seedComposing({ withShots: false })
    await expect(backToScript(db, projectId)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
    await projectRepository(db).markFailed(projectId, "Down", "composing")
    await db
      .update(projects)
      .set({ failedStep: "sourcing" })
      .where(eq(projects.id, projectId))
    await expect(backToScript(db, projectId)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
    expect(await project()).toMatchObject({ status: "failed" })
  })
})
