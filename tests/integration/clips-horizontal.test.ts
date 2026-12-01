import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import { clipRepository } from "@/features/clips/repository"
import type { ClipEdit } from "@/features/clips/schema"
import { planClipEffects, updateClip } from "@/features/clips/service"
import { syncAutoEffects } from "@/features/effects/service"
import { getClipEditor, getProjectClips } from "@/features/projects/queries"
import { transcriptRepository } from "@/features/transcription/repository"

import { projects, workspaces } from "@/lib/db/schema"
import { mediaUrl } from "@/lib/format"

import { seedHorizontalClip, seedNarration } from "../utils/multi-source"
import { createTestEnv, type TestEnv } from "../utils/test-env"

const viewer: { workspaceId: string } = { workspaceId: "" }

vi.mock("@/features/accounts/session", async () => ({
  ...(await import("../utils/viewer")).sessionMock,
  getSession: async () => ({ workspace: { id: viewer.workspaceId } }),
}))
vi.mock("next/server", () => ({ connection: async () => {} }))

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => env.cleanup())

const camTop: ClipEdit["layout"] = {
  webcamRect: null,
  gameplayRect: { x: 0, y: 0, w: 1, h: 1 },
  gameplayFocusX: 0.5,
  mode: "no-cam-fill",
  camPosition: "top",
}

const editFrom = (
  clip: Awaited<ReturnType<ReturnType<typeof clipRepository>["getOrThrow"]>>,
  overrides: Partial<ClipEdit> = {}
): ClipEdit => ({
  startMs: clip.startMs,
  endMs: clip.endMs,
  parts: clip.parts,
  title: clip.title,
  hook: clip.hook,
  captionOverrides: { pages: [], added: [], lanes: [] },
  layout: camTop,
  effects: clip.effects,
  audioMix: clip.audioMix,
  textOverlays: clip.textOverlays,
  ...overrides,
})

async function ownProject(projectId: string) {
  viewer.workspaceId = crypto.randomUUID()
  await env.db
    .insert(workspaces)
    .values({ id: viewer.workspaceId, name: "Studio" })
  await env.db
    .update(projects)
    .set({ workspaceId: viewer.workspaceId })
    .where(eq(projects.id, projectId))
}

const zoom = {
  kind: "zoom" as const,
  startMs: 1_000,
  endMs: 2_000,
  scale: 1.4,
  focus: { x: 0.5, y: 0.5 },
  lane: 0,
}

describe("updateClip on a horizontal clip", () => {
  it("saves a trimmed shot and keeps its file", async () => {
    const { projectId, clipId, assetIds } = await seedHorizontalClip(env.db)
    const clip = await clipRepository(env.db).getOrThrow(clipId)
    const parts = clip.parts!.map((p, i) =>
      i === 0 ? { ...p, endMs: p.endMs - 500 } : p
    )
    await updateClip(env.db, projectId, clipId, editFrom(clip, { parts }))
    const saved = await clipRepository(env.db).getOrThrow(clipId)
    expect(saved.parts![0]).toMatchObject({ assetId: assetIds[0] })
    expect(saved.startMs).toBe(0)
  })

  it("answers NOT_FOUND for a file from another project", async () => {
    const other = await seedHorizontalClip(env.db)
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    const clip = await clipRepository(env.db).getOrThrow(clipId)
    await expect(
      updateClip(
        env.db,
        projectId,
        clipId,
        editFrom(clip, {
          parts: [{ assetId: other.assetIds[0]!, startMs: 0, endMs: 2_000 }],
        })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("lets a horizontal clip run past the vertical length limit", async () => {
    const { projectId, clipId, assetIds } = await seedHorizontalClip(env.db)
    const clip = await clipRepository(env.db).getOrThrow(clipId)
    const parts = Array.from({ length: 80 }, () => ({
      assetId: assetIds[0]!,
      startMs: 0,
      endMs: 3_000,
    }))
    await updateClip(env.db, projectId, clipId, editFrom(clip, { parts }))
    const saved = await clipRepository(env.db).getOrThrow(clipId)
    expect(saved.endMs).toBe(240_000)
  })
})

describe("getClipEditor on a horizontal clip", () => {
  it("lists every file with its name and no loudness", async () => {
    const { projectId, clipId, assetIds } = await seedHorizontalClip(env.db)
    await ownProject(projectId)
    const data = await getClipEditor(projectId, clipId)
    expect(data?.format).toBe("horizontal")
    expect(data?.loudness).toBeNull()
    expect(data?.partSources.map((s) => s.assetId)).toEqual(assetIds)
    expect(data?.partSources[0]).toMatchObject({
      name: expect.stringMatching(/\.mp4$/),
      url: expect.stringContaining("/"),
      durationMs: expect.any(Number),
    })
  })
})

describe("getClipEditor on an AI video", () => {
  it("plays the narration and captions its words", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db, {
      kind: "ai",
    })
    await ownProject(projectId)
    const { asset, words } = await seedNarration(env.db, projectId)
    const data = await getClipEditor(projectId, clipId)
    expect(data?.narration).toEqual({
      url: mediaUrl(asset.storageKey),
      durationMs: 30_000,
    })
    expect(data?.words.map((w) => w.text)).toEqual(words.map((w) => w.text))
  })

  it("leaves out the narration of an older script", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db, {
      kind: "ai",
    })
    await ownProject(projectId)
    await seedNarration(env.db, projectId)
    const ai = aiRepository(env.db)
    const edited = await ai.saveEdit(
      projectId,
      (await ai.latestScript(projectId))!.scenes
    )
    await ai.approve(edited.id, null)
    const data = await getClipEditor(projectId, clipId)
    expect(data?.narration).toBeNull()
    expect(data?.words).toEqual([])
  })

  it("has no narration on a stream clip", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    await ownProject(projectId)
    expect((await getClipEditor(projectId, clipId))?.narration).toBeNull()
  })
})

describe("getProjectClips on a horizontal clip", () => {
  it("captions words already on the clip's timeline", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    await ownProject(projectId)
    await transcriptRepository(env.db).save(projectId, {
      language: "en",
      words: [{ text: "hello", startMs: 7_000, endMs: 7_400, confidence: 1 }],
      segments: [
        {
          text: "hello",
          startMs: 7_000,
          endMs: 7_400,
          firstWord: 0,
          lastWord: 0,
        },
      ],
    })
    const data = await getProjectClips(projectId)
    const pages = data!.captions[clipId]!.lanes.flatMap((lane) => lane.pages)
    expect(pages.map((page) => page.startMs)).toEqual([7_000])
  })
})

describe("auto effects on a horizontal clip", () => {
  it("leaves the clip alone when auto effects are switched", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    const effects = { edited: false, events: [zoom] }
    await clipRepository(env.db).update(clipId, { effects })
    await syncAutoEffects(env.db, projectId, true)
    await syncAutoEffects(env.db, projectId, false)
    const saved = await clipRepository(env.db).getOrThrow(clipId)
    expect(saved.effects).toEqual(effects)
  })

  it("refuses to plan effects", async () => {
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    await expect(
      planClipEffects(env.db, projectId, clipId, {
        startMs: 0,
        endMs: 3_000,
        layout: camTop,
      })
    ).rejects.toMatchObject({ code: "VALIDATION" })
  })
})
