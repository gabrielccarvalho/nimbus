import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { cancelDraftEditAction } from "@/features/ai/actions"
import { chargeAiVideo } from "@/features/ai/metering"
import { aiRepository } from "@/features/ai/repository"
import type { Scene } from "@/features/ai/schema"
import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { FakeDownloader } from "@/features/downloads/fake"
import {
  fetchYouTubeMatchesAction,
  searchShotAgainAction,
} from "@/features/footage/actions"
import { FOOTAGE } from "@/features/footage/config"
import { FakeCommons } from "@/features/footage/fake-commons"
import { FakeStockLibrary } from "@/features/footage/fake-stock"
import { stageFootage } from "@/features/footage/media"
import { requestRefind } from "@/features/footage/refind"
import { footageRepository } from "@/features/footage/repository"
import type { FootageOrigin } from "@/features/footage/schema"
import { swapShot } from "@/features/footage/timeline"
import { jobQueue } from "@/features/jobs/queue"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { startClipRenders } from "@/features/render/service"
import { relayRepository } from "@/features/relay/repository"
import { relayUnavailable } from "@/features/relay/session"
import { buildSegments } from "@/features/transcription/normalize"
import { transcriptRepository } from "@/features/transcription/repository"
import type { Db } from "@/lib/db"
import { projects, relayTasks, user } from "@/lib/db/schema"
import { getStorage } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"
import { runJobs } from "../utils/pipeline"
import { saveClip } from "../utils/clips"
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
// Eight 6 s scenes, so one YouTube source may fill a whole shot.
const scenes: Scene[] = Array.from({ length: 8 }, (_, i) => ({
  id: `s${i + 1}`,
  narration: `Scene ${i + 1} of the twist.`,
  visual: "The GTA 6 trailer",
  searchTerms: ["gta 6"],
}))
const voiced = scenes.map((scene, i) => ({
  sceneId: scene.id,
  startMs: i * 6_000,
  endMs: (i + 1) * 6_000,
}))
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
const stock = (n: number): FootageOrigin => ({
  tier: 4,
  licence: "pixabay",
  sourceUrl: `https://pixabay.com/videos/id-fake-${n}/`,
  title: null,
  channel: "Fake author",
  channelUrl: null,
  sourceStartMs: 0,
  sourceKey: `fake:fake-${n}`,
})
const PENDING = new Set(["s2", "s3"])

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

async function newAiProject(inWorkspace = workspaceId) {
  const project = await projectRepository(db).create({
    workspaceId: inWorkspace,
    name: "GTA 6 ends with a twist nobody saw coming",
    settings: defaultProjectSettings,
    kind: "ai",
    brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
  })
  const script = await aiRepository(db).addScript(project.id, {
    angleIndex: 0,
    origin: "claude",
    scenes,
  })
  return { projectId: project.id, scriptId: script.id }
}

async function seedDraft() {
  const { projectId, scriptId } = await newAiProject()
  const projectRows = projectRepository(db)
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
  await chargeAiVideo(db, await projectRows.getOrThrow(projectId), scriptId)
  const assets = assetRepository(db)
  const voice = await assets.create({
    projectId,
    kind: "voiceover",
    storageKey: `projects/${projectId}/media/voiceover-1.m4a`,
    mime: "audio/mp4",
    bytes: 1,
    durationMs: 48_000,
  })
  await aiRepository(db).saveVoiceover({
    projectId,
    scriptId,
    assetId: voice.id,
    voice: "george",
    durationMs: 48_000,
    characters: 200,
    scenes: voiced,
  })
  await transcriptRepository(db).save(projectId, {
    language: "en",
    languageSource: "setting",
    words,
    segments: buildSegments(words),
    partial: null,
  })
  const staged = []
  for (const origin of [own, stock(1), stock(2)]) {
    const asset = await stageFootage({
      projectId,
      input: fixtures.wide,
      startMs: 0,
      endMs: 8_000,
      origin,
      scratch: env.scratchDir,
      signal,
    })
    await assets.create({ ...asset, projectId })
    staged.push(asset)
  }
  const [mine, stock1, stock2] = staged as [
    (typeof staged)[0],
    (typeof staged)[0],
    (typeof staged)[0],
  ]
  await footageRepository(db).replaceShots(
    projectId,
    scriptId,
    voiced.map(({ sceneId, startMs, endMs }) => ({
      sceneId,
      slot: 0,
      startMs,
      endMs,
      chosen: {
        assetId: PENDING.has(sceneId) ? stock1.id : mine.id,
        startMs: 0,
        endMs: 6_000,
      },
      alternatives: PENDING.has(sceneId)
        ? [{ assetId: stock2.id, startMs: 0, endMs: 6_000 }]
        : [],
      youtubePending: PENDING.has(sceneId),
    }))
  )
  await jobQueue(db).enqueue({ type: "compose", projectId })
  await runJobs(db, ["compose"])
  expect(await status(projectId)).toBe("ready_for_review")
  const shots = await footageRepository(db).shotsFor(projectId, scriptId)
  const shotOf = (sceneId: string) =>
    shots.find((shot) => shot.sceneId === sceneId)!
  return { projectId, scriptId, stock1, stock2, shotOf }
}

const status = async (projectId: string) =>
  (await projectRepository(db).getOrThrow(projectId)).status

const searches = async (projectId: string) =>
  (await projectRepository(db).getOrThrow(projectId)).aiSearches

const draftClip = async (projectId: string) =>
  (await clipRepository(db).listForProject(projectId))[0]!

const refindJobs = async (projectId: string) =>
  (await jobQueue(db).listForProject(projectId)).filter(
    (job) => job.type === "refind_footage"
  )

async function originOf(projectId: string, assetId: string) {
  return (await assetRepository(db).get(assetId))?.projectId === projectId
    ? (await assetRepository(db).get(assetId))!.origin!
    : null
}

beforeEach(async () => {
  env = await createTestEnv({
    DOWNLOADER: "fake",
    FAKE_DOWNLOAD_FILE: fixtures.wide,
  })
  db = env.db
  workspaceId = await seedWorkspace()
  testViewer.workspaceId = workspaceId
})
afterEach(() => {
  vi.restoreAllMocks()
  testViewer.workspaceId = null
  env.cleanup()
})

describe("finding a draft's footage again", () => {
  it("swaps a pending shot for a YouTube match and leaves edited shots alone", async () => {
    const { projectId, scriptId, stock1, stock2, shotOf } = await seedDraft()
    const edited = shotOf("s3")
    await footageRepository(db).markEdited(edited.id)
    const before = await draftClip(projectId)
    await clipRepository(db).update(before.id, { status: "rendered" })

    expect(await fetchYouTubeMatchesAction(projectId)).toMatchObject({
      ok: true,
    })
    expect(await searches(projectId)).toBe(1)
    await runJobs(db, ["refind_footage"])

    const [job] = await refindJobs(projectId)
    expect(job).toMatchObject({
      status: "succeeded",
      payload: { mode: "youtube" },
    })
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const swapped = shots.find((shot) => shot.id === shotOf("s2").id)!
    expect([2, 3]).toContain(
      (await originOf(projectId, swapped.chosen.assetId))!.tier
    )
    expect(swapped).toMatchObject({ youtubePending: false, editedAt: null })
    expect(swapped.alternatives.map((pick) => pick.assetId)).toEqual([
      stock1.id,
      stock2.id,
    ])
    expect(shots.find((shot) => shot.id === edited.id)).toMatchObject({
      chosen: edited.chosen,
      alternatives: edited.alternatives,
      youtubePending: true,
    })

    const after = await draftClip(projectId)
    expect(after.status).toBe("approved")
    expect(partsDuration(after.parts!)).toBe(partsDuration(before.parts!))
    expect(
      after.parts!.filter((part) => part.shotId === swapped.id)
    ).toMatchObject([{ assetId: swapped.chosen.assetId }])
    expect(after.parts!.filter((part) => part.shotId === edited.id)).toEqual(
      before.parts!.filter((part) => part.shotId === edited.id)
    )

    const assets = await assetRepository(db).listForProject(projectId)
    const files = await getStorage().list(`projects/${projectId}/media`)
    expect(files.sort()).toEqual(
      assets
        .filter((asset) => asset.kind !== "voiceover")
        .map((asset) => asset.storageKey)
        .sort()
    )
  })

  it("leaves a shot that was edited while the search ran", async () => {
    const { projectId, scriptId, shotOf } = await seedDraft()
    const edited = shotOf("s2")
    const listing = FakeDownloader.prototype.listing
    vi.spyOn(FakeDownloader.prototype, "listing").mockImplementation(
      async function (this: FakeDownloader, url) {
        await footageRepository(db).markEdited(edited.id)
        return listing.call(this, url)
      }
    )
    const before = await draftClip(projectId)

    await requestRefind(db, projectId, { mode: "youtube" })
    await runJobs(db, ["refind_footage"])

    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(shots.find((shot) => shot.id === edited.id)).toMatchObject({
      chosen: edited.chosen,
      alternatives: edited.alternatives,
      youtubePending: true,
    })
    expect(
      (await draftClip(projectId)).parts!.filter(
        (part) => part.shotId === edited.id
      )
    ).toEqual(before.parts!.filter((part) => part.shotId === edited.id))
  })

  it("says when a search finds nothing new", async () => {
    const { projectId, shotOf } = await seedDraft()
    const shot = shotOf("s2")
    vi.spyOn(FakeDownloader.prototype, "listing").mockResolvedValue([])
    vi.spyOn(FakeStockLibrary.prototype, "videos").mockResolvedValue([])
    vi.spyOn(FakeStockLibrary.prototype, "photos").mockResolvedValue([])
    vi.spyOn(FakeCommons.prototype, "search").mockResolvedValue([])

    await requestRefind(db, projectId, { mode: "search", shotId: shot.id })
    await runJobs(db, ["refind_footage"])

    const [job] = await refindJobs(projectId)
    expect(job).toMatchObject({
      status: "succeeded",
      detail: { kind: "refind", outcome: "no_matches" },
    })
    expect(await footageRepository(db).getShot(projectId, shot.id)).toEqual(
      shot
    )
  })

  it("finishes without changes when the browser isn't there", async () => {
    const { projectId, scriptId } = await seedDraft()
    const [person] = await db.select().from(user).limit(1)
    vi.spyOn(FakeDownloader.prototype, "listing").mockImplementation(
      async (url) => {
        const [job] = await refindJobs(projectId)
        await relayRepository(db).create({
          jobId: job!.id,
          userId: person!.id,
          kind: "fetch",
          request: { url, method: "GET", headers: {}, body: null },
        })
        throw relayUnavailable()
      }
    )
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const clip = await draftClip(projectId)

    await requestRefind(db, projectId, { mode: "youtube" })
    await runJobs(db, ["refind_footage"])

    const [job] = await refindJobs(projectId)
    expect(job).toMatchObject({
      status: "succeeded",
      detail: { kind: "refind", outcome: "no_browser" },
    })
    expect(await footageRepository(db).shotsFor(projectId, scriptId)).toEqual(
      shots
    )
    expect(await assetRepository(db).listForProject(projectId)).toEqual(assets)
    expect((await draftClip(projectId)).parts).toEqual(clip.parts)
    expect(await searches(projectId)).toBe(1)
    expect(await db.select().from(relayTasks)).toEqual([])
  })

  it("replaces a shot's alternatives with up to 3 fresh picks", async () => {
    const { projectId, scriptId, stock2, shotOf } = await seedDraft()
    const shot = shotOf("s2")
    const clip = await draftClip(projectId)

    expect(await searchShotAgainAction(projectId, shot.id)).toMatchObject({
      ok: true,
    })
    await runJobs(db, ["refind_footage"])

    const [job] = await refindJobs(projectId)
    expect(job!.status).toBe("succeeded")
    const after = (
      await footageRepository(db).shotsFor(projectId, scriptId)
    ).find((each) => each.id === shot.id)!
    expect(after.chosen).toEqual(shot.chosen)
    expect(after.youtubePending).toBe(true)
    expect(after.alternatives.length).toBeGreaterThan(0)
    expect(after.alternatives.length).toBeLessThanOrEqual(
      FOOTAGE.alternatives + 1
    )
    const keys = await Promise.all(
      after.alternatives.map(
        async (pick) => (await originOf(projectId, pick.assetId))!.sourceKey
      )
    )
    expect(keys).not.toContain("fake:fake-1")
    expect(keys).not.toContain("fake:fake-2")
    expect((await draftClip(projectId)).parts).toEqual(clip.parts)
    const assets = await assetRepository(db).listForProject(projectId)
    expect(assets.some((asset) => asset.id === stock2.id)).toBe(true)
    expect(
      (await getStorage().list(`projects/${projectId}/media`)).sort()
    ).toEqual(
      assets
        .filter((asset) => asset.kind !== "voiceover")
        .map((asset) => asset.storageKey)
        .sort()
    )
  })

  it("holds the photos a search keeps so the editor can swap them in", async () => {
    const { projectId, scriptId, shotOf } = await seedDraft()
    const shot = shotOf("s2")
    vi.spyOn(FakeDownloader.prototype, "listing").mockResolvedValue([])
    vi.spyOn(FakeStockLibrary.prototype, "videos").mockResolvedValue([])

    await requestRefind(db, projectId, { mode: "search", shotId: shot.id })
    await runJobs(db, ["refind_footage"])

    expect((await refindJobs(projectId))[0]!.status).toBe("succeeded")
    const after = (
      await footageRepository(db).shotsFor(projectId, scriptId)
    ).find((each) => each.id === shot.id)!
    expect(after.alternatives.length).toBeGreaterThan(0)
    const assets = await assetRepository(db).listForProject(projectId)
    const byId = new Map(assets.map((asset) => [asset.id, asset]))
    for (const pick of after.alternatives) {
      const asset = byId.get(pick.assetId)!
      expect(asset.kind).toBe("footage")
      expect(asset.origin!.tier).toBe(5)
      expect(asset.durationMs!).toBeGreaterThanOrEqual(pick.endMs)
    }
    expect(assets.some((asset) => asset.kind === "still")).toBe(false)
    expect(
      (await getStorage().list(`projects/${projectId}/media`)).sort()
    ).toEqual(
      assets
        .filter((asset) => asset.kind !== "voiceover")
        .map((asset) => asset.storageKey)
        .sort()
    )

    const clip = await draftClip(projectId)
    const parts = swapShot(
      clip.parts!,
      shot.id,
      after.alternatives[0]!,
      (assetId) => byId.get(assetId)?.durationMs ?? 0
    )
    expect(parts).not.toBeNull()
    await saveClip(db, projectId, clip.id, {
      startMs: clip.startMs,
      endMs: clip.endMs,
      parts: parts!,
      title: clip.title,
      hook: clip.hook,
      captionOverrides: { pages: [], added: [], lanes: [] },
      layout: { ...clip.layout, camPosition: "top" },
      effects: clip.effects,
      audioMix: clip.audioMix,
      textOverlays: clip.textOverlays,
    })
    expect(
      (await draftClip(projectId)).parts!.filter(
        (part) => part.shotId === shot.id
      )
    ).toMatchObject([{ assetId: after.alternatives[0]!.assetId }])
  })

  it("refuses a 31st search", async () => {
    const { projectId, shotOf } = await seedDraft()
    await db
      .update(projects)
      .set({ aiSearches: FOOTAGE.searchesPerVideo })
      .where(eq(projects.id, projectId))
    await expect(
      requestRefind(db, projectId, { mode: "search", shotId: shotOf("s1").id })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "You've searched 30 times for this video.",
    })
    expect(await refindJobs(projectId)).toEqual([])
    expect(await searches(projectId)).toBe(FOOTAGE.searchesPerVideo)
  })

  it("refuses two searches at once", async () => {
    const { projectId, shotOf } = await seedDraft()
    await requestRefind(db, projectId, {
      mode: "search",
      shotId: shotOf("s1").id,
    })
    await expect(
      requestRefind(db, projectId, { mode: "youtube" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Wait for the footage or narration update to finish",
    })
    expect(await refindJobs(projectId)).toHaveLength(1)
    expect(await searches(projectId)).toBe(1)
  })

  it("refuses a clip save and a render while a search runs", async () => {
    const { projectId, shotOf } = await seedDraft()
    const clip = await draftClip(projectId)
    await clipRepository(db).update(clip.id, { status: "approved" })
    await requestRefind(db, projectId, {
      mode: "search",
      shotId: shotOf("s1").id,
    })
    const busy = {
      code: "CONFLICT",
      message: "Wait for the footage or narration update to finish",
    }
    await expect(
      saveClip(db, projectId, clip.id, {
        startMs: clip.startMs,
        endMs: clip.endMs,
        parts: clip.parts,
        title: "A new title",
        hook: clip.hook,
        captionOverrides: { pages: [], added: [], lanes: [] },
        layout: { ...clip.layout, camPosition: "top" },
        effects: clip.effects,
        audioMix: clip.audioMix,
        textOverlays: clip.textOverlays,
      })
    ).rejects.toMatchObject(busy)
    await expect(
      startClipRenders(db, projectId, [clip.id])
    ).rejects.toMatchObject(busy)
    expect((await draftClip(projectId)).title).toBe(clip.title)
    expect(await status(projectId)).toBe("ready_for_review")
  })

  it("cancels a waiting update so the clip can save and render again", async () => {
    const { projectId, shotOf } = await seedDraft()
    const clip = await draftClip(projectId)
    await clipRepository(db).update(clip.id, { status: "approved" })
    await requestRefind(db, projectId, {
      mode: "search",
      shotId: shotOf("s1").id,
    })

    expect(await cancelDraftEditAction(projectId)).toEqual({
      ok: true,
      value: undefined,
    })
    expect(await refindJobs(projectId)).toMatchObject([{ status: "cancelled" }])
    expect(await searches(projectId)).toBe(1)
    await saveClip(db, projectId, clip.id, {
      startMs: clip.startMs,
      endMs: clip.endMs,
      parts: clip.parts,
      title: "A new title",
      hook: clip.hook,
      captionOverrides: { pages: [], added: [], lanes: [] },
      layout: { ...clip.layout, camPosition: "top" },
      effects: clip.effects,
      audioMix: clip.audioMix,
      textOverlays: clip.textOverlays,
    })
    await startClipRenders(db, projectId, [clip.id])
    expect(await cancelDraftEditAction(projectId)).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: "Nothing is updating" },
    })
  })

  it("answers NOT_FOUND when cancelling another workspace's update", async () => {
    const { projectId, shotOf } = await seedDraft()
    await requestRefind(db, projectId, {
      mode: "search",
      shotId: shotOf("s1").id,
    })
    testViewer.workspaceId = await seedWorkspace()
    expect(await cancelDraftEditAction(projectId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
    expect(await refindJobs(projectId)).toMatchObject([{ status: "queued" }])
  })

  it("refuses a search while a clip renders and when no shot waits for YouTube", async () => {
    const { projectId, shotOf } = await seedDraft()
    await requestRefind(db, projectId, { mode: "youtube" })
    await runJobs(db, ["refind_footage"])
    await expect(
      requestRefind(db, projectId, { mode: "youtube" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "No shot is waiting for YouTube footage",
    })
    const clip = await draftClip(projectId)
    await clipRepository(db).update(clip.id, { status: "approved" })
    await startClipRenders(db, projectId, [clip.id])
    await expect(
      requestRefind(db, projectId, { mode: "search", shotId: shotOf("s1").id })
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await searches(projectId)).toBe(1)
  })

  it("answers NOT_FOUND for another project's shot", async () => {
    const { projectId } = await seedDraft()
    const other = await newAiProject()
    await footageRepository(db).replaceShots(other.projectId, other.scriptId, [
      {
        sceneId: "s1",
        slot: 0,
        startMs: 0,
        endMs: 6_000,
        chosen: { assetId: "theirs", startMs: 0, endMs: 6_000 },
        alternatives: [],
        youtubePending: false,
      },
    ])
    const [theirShot] = await footageRepository(db).shotsFor(
      other.projectId,
      other.scriptId
    )
    expect(await searchShotAgainAction(projectId, theirShot!.id)).toMatchObject(
      {
        ok: false,
        error: { code: "NOT_FOUND", message: "Shot not found" },
      }
    )
    testViewer.workspaceId = await seedWorkspace()
    expect(await fetchYouTubeMatchesAction(projectId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
    expect(await refindJobs(projectId)).toEqual([])
    expect(await searches(projectId)).toBe(0)
  })
})
