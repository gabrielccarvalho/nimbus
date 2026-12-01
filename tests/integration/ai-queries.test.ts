import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { getAiProject } from "@/features/ai/queries"
import { aiRepository } from "@/features/ai/repository"
import { storedParts } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { footageRepository } from "@/features/footage/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import type { Db } from "@/lib/db"
import { user } from "@/lib/db/schema"
import { mediaUrl } from "@/lib/format"

import { createTestEnv, type TestEnv } from "../utils/test-env"
import { testViewer } from "../utils/viewer"

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}))
vi.mock("next/server", () => ({ connection: async () => {} }))
vi.mock(
  "@/features/accounts/session",
  async () => (await import("../utils/viewer")).sessionMock
)

let env: TestEnv
let db: Db

beforeEach(async () => {
  env = await createTestEnv()
  db = env.db
})
afterEach(() => {
  testViewer.workspaceId = null
  env.cleanup()
})

const research = { queries: ["GTA 6"], outliers: [], angles: [] }
const scenes = [
  {
    id: "s1",
    narration: "GTA 6 ends with a twist.",
    visual: "The ending",
    searchTerms: ["gta 6"],
  },
]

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

function seedProject(workspaceId: string, kind: "ai" | "stream" = "ai") {
  return projectRepository(db).create({
    workspaceId,
    name: "GTA 6",
    settings: defaultProjectSettings,
    kind,
    brief:
      kind === "ai"
        ? { topic: "GTA 6", lengthMinutes: 5, language: "en" }
        : undefined,
  })
}

describe("getAiProject", () => {
  it("loads an AI video with the free re-runs left", async () => {
    const workspaceId = await seedWorkspace()
    const project = await seedProject(workspaceId)
    testViewer.workspaceId = workspaceId

    const fresh = await getAiProject(project.id)
    expect(fresh).toMatchObject({
      project: { id: project.id, kind: "ai", brief: { topic: "GTA 6" } },
      research: null,
      script: null,
      snapshot: { id: project.id },
      aiVideosLeft: 1,
      goMaxMinutes: 5.5,
      freeRerunsLeft: 3,
    })

    const ai = aiRepository(db)
    await ai.saveResearch(project.id, research)
    expect((await getAiProject(project.id))?.freeRerunsLeft).toBe(2)
    await ai.saveResearch(project.id, research)
    await ai.saveResearch(project.id, research)
    expect((await getAiProject(project.id))?.freeRerunsLeft).toBe(0)
  })

  it("leaves out a narration of an older script", async () => {
    const workspaceId = await seedWorkspace()
    const project = await seedProject(workspaceId)
    testViewer.workspaceId = workspaceId
    expect(await getAiProject(project.id)).toMatchObject({
      voiceAvailable: true,
      voiceover: null,
    })

    const ai = aiRepository(db)
    const script = await ai.addScript(project.id, {
      angleIndex: 0,
      origin: "claude",
      scenes,
    })
    const key = `${project.id}/voiceover-1.m4a`
    const asset = await assetRepository(db).create({
      projectId: project.id,
      kind: "voiceover",
      storageKey: key,
      mime: "audio/mp4",
      bytes: 1,
      durationMs: 6_000,
    })
    const voiced = [{ sceneId: "s1", startMs: 0, endMs: 6_000 }]
    await ai.saveVoiceover({
      projectId: project.id,
      scriptId: script.id,
      assetId: asset.id,
      voice: "alice",
      durationMs: 6_000,
      characters: 40,
      scenes: voiced,
    })
    expect((await getAiProject(project.id))?.voiceover).toEqual({
      url: mediaUrl(key),
      durationMs: 6_000,
      voice: "alice",
      scenes: voiced,
    })

    await ai.addScript(project.id, { angleIndex: 1, origin: "claude", scenes })
    expect((await getAiProject(project.id))?.voiceover).toBeNull()
  })

  it("loads the shots of the voiced latest script with their media", async () => {
    const workspaceId = await seedWorkspace()
    const project = await seedProject(workspaceId)
    testViewer.workspaceId = workspaceId
    const ai = aiRepository(db)
    const assets = assetRepository(db)
    const script = await ai.addScript(project.id, {
      angleIndex: 0,
      origin: "claude",
      scenes,
    })
    const voice = await assets.create({
      projectId: project.id,
      kind: "voiceover",
      storageKey: `${project.id}/voiceover-1.m4a`,
      mime: "audio/mp4",
      bytes: 1,
      durationMs: 6_000,
    })
    const origin = {
      tier: 4 as const,
      licence: "pexels" as const,
      sourceUrl: "https://www.pexels.com/video/fake-1/",
      title: null,
      channel: "Fake author",
      channelUrl: "https://www.pexels.com/@fake",
      sourceStartMs: 0,
    }
    const generated = {
      ...origin,
      tier: 5 as const,
      licence: "generated" as const,
      sourceUrl: null,
    }
    const footage = await assets.create({
      projectId: project.id,
      kind: "footage",
      storageKey: `projects/${project.id}/media/a.mp4`,
      mime: "video/mp4",
      bytes: 1,
      durationMs: 20_000,
      origin,
    })
    const still = await assets.create({
      projectId: project.id,
      kind: "still",
      storageKey: `projects/${project.id}/media/b.jpg`,
      mime: "image/jpeg",
      bytes: 1,
      origin: generated,
    })
    await footageRepository(db).replaceShots(project.id, script.id, [
      {
        sceneId: "s1",
        slot: 0,
        startMs: 0,
        endMs: 6_000,
        chosen: { assetId: footage.id, startMs: 1_000, endMs: 7_000 },
        alternatives: [{ assetId: still.id, startMs: 0, endMs: 6_000 }],
        youtubePending: false,
      },
    ])
    expect((await getAiProject(project.id))?.shots).toBeNull()

    await ai.saveVoiceover({
      projectId: project.id,
      scriptId: script.id,
      assetId: voice.id,
      voice: "alice",
      durationMs: 6_000,
      characters: 40,
      scenes: [{ sceneId: "s1", startMs: 0, endMs: 6_000 }],
    })
    const page = await getAiProject(project.id)
    expect(page?.shotsEditable).toBe(false)
    expect(page?.shots).toEqual([
      {
        id: expect.any(String),
        sceneId: "s1",
        slot: 0,
        startMs: 0,
        endMs: 6_000,
        youtubePending: false,
        edited: false,
        chosen: {
          assetId: footage.id,
          url: mediaUrl(footage.storageKey),
          kind: "footage",
          startMs: 1_000,
          endMs: 7_000,
          origin,
        },
        alternatives: [
          {
            assetId: still.id,
            url: mediaUrl(still.storageKey),
            kind: "still",
            startMs: 0,
            endMs: 6_000,
            origin: generated,
          },
        ],
      },
    ])

    await ai.addScript(project.id, { angleIndex: 1, origin: "claude", scenes })
    expect((await getAiProject(project.id))?.shots).toBeNull()
  })

  it("points at the horizontal clip as the draft", async () => {
    const workspaceId = await seedWorkspace()
    const project = await seedProject(workspaceId)
    testViewer.workspaceId = workspaceId
    expect((await getAiProject(project.id))?.draftClipId).toBeNull()

    const voiceover = await assetRepository(db).create({
      projectId: project.id,
      kind: "voiceover",
      storageKey: `${project.id}/voiceover-1.m4a`,
      mime: "audio/mp4",
      bytes: 1,
      durationMs: 6_000,
    })
    const parts = storedParts([
      { assetId: voiceover.id, startMs: 0, endMs: 6_000 },
    ])
    const clips = clipRepository(db)
    await clips.addCandidates(project.id, [{ ...parts, title: "Vertical" }])
    expect((await getAiProject(project.id))?.draftClipId).toBeNull()

    const [draft] = await clips.addCandidates(project.id, [
      { ...parts, format: "horizontal", title: "GTA 6" },
    ])
    expect((await getAiProject(project.id))?.draftClipId).toBe(draft!.id)
  })

  it("hides another workspace's AI video", async () => {
    const theirs = await seedProject(await seedWorkspace())
    testViewer.workspaceId = await seedWorkspace()
    expect(await getAiProject(theirs.id)).toBeUndefined()
  })

  it("hides a stream project", async () => {
    const workspaceId = await seedWorkspace()
    const stream = await seedProject(workspaceId, "stream")
    testViewer.workspaceId = workspaceId
    expect(await getAiProject(stream.id)).toBeUndefined()
  })

  it("hides everything when signed out", async () => {
    const project = await seedProject(await seedWorkspace())
    expect(await getAiProject(project.id)).toBeUndefined()
  })
})
