import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { clipRepository } from "@/features/clips/repository"
import type { ClipEdit } from "@/features/clips/schema"
import { updateClip } from "@/features/clips/service"
import { getClipEditor } from "@/features/projects/queries"

import { projects, workspaces } from "@/lib/db/schema"

import { seedHorizontalClip } from "../utils/multi-source"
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
    viewer.workspaceId = crypto.randomUUID()
    await env.db
      .insert(workspaces)
      .values({ id: viewer.workspaceId, name: "Studio" })
    await env.db
      .update(projects)
      .set({ workspaceId: viewer.workspaceId })
      .where(eq(projects.id, projectId))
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
