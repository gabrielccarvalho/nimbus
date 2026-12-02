import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import { storedParts, type ClipPart } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import type { ClipEdit } from "@/features/clips/schema"
import {
  applyManualSelection,
  createClipFromRange,
  planClipEffects,
} from "@/features/clips/service"
import { syncAutoEffects } from "@/features/effects/service"
import { FOOTAGE } from "@/features/footage/config"
import { footageRepository } from "@/features/footage/repository"
import type { FootageOrigin } from "@/features/footage/schema"
import { jobQueue } from "@/features/jobs/queue"
import { getClipEditor, getProjectClips } from "@/features/projects/queries"
import { assetRepository } from "@/features/projects/repository"
import { startEditRender } from "@/features/render/service"
import { transcriptRepository } from "@/features/transcription/repository"

import {
  aiVoiceovers,
  assets,
  jobs,
  projects,
  workspaces,
} from "@/lib/db/schema"
import { mediaUrl } from "@/lib/format"

import { seedHorizontalClip, seedNarration } from "../utils/multi-source"
import { saveClip } from "../utils/clips"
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
): Omit<ClipEdit, "version"> => ({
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

const origin = (sourceKey: string): FootageOrigin => ({
  tier: 4,
  licence: "pexels",
  sourceUrl: `https://www.pexels.com/video/${sourceKey}/`,
  title: sourceKey,
  channel: null,
  channelUrl: null,
  sourceStartMs: 0,
  sourceKey,
})

// wide and standard run 20 s, noAudio 3 s. Every shot's alternatives are the
// other two files; extra is footage of the project no shot offers.
async function seedAiDraft(
  layout: (ids: {
    wide: string
    standard: string
    noAudio: string
  }) => { assetId: string; startMs: number; endMs: number }[]
) {
  const { projectId, clipId, assetIds } = await seedHorizontalClip(env.db, {
    kind: "ai",
  })
  const [wide, standard, noAudio] = assetIds as [string, string, string]
  for (const [id, key] of [
    [wide, "wide"],
    [standard, "standard"],
    [noAudio, "no-audio"],
  ] as const) {
    await env.db
      .update(assets)
      .set({ origin: origin(key) })
      .where(eq(assets.id, id))
  }
  const { scriptId } = await seedNarration(env.db, projectId)
  const picks = layout({ wide, standard, noAudio })
  const footage = footageRepository(env.db)
  let at = 0
  await footage.replaceShots(
    projectId,
    scriptId,
    picks.map((pick, slot) => {
      const startMs = at
      at += pick.endMs - pick.startMs
      return {
        sceneId: "s1",
        slot,
        startMs,
        endMs: at,
        chosen: pick,
        alternatives: [wide, standard, noAudio]
          .filter((assetId) => assetId !== pick.assetId)
          .map((assetId) => ({ assetId, startMs: 0, endMs: 3_000 })),
        youtubePending: false,
      }
    })
  )
  const shots = await footage.shotsFor(projectId, scriptId)
  const source = await assetRepository(env.db).get(noAudio)
  const extra = await assetRepository(env.db).create({
    projectId,
    kind: "footage",
    storageKey: source!.storageKey,
    mime: "video/mp4",
    bytes: source!.bytes,
    durationMs: source!.durationMs,
    origin: origin("extra"),
  })
  const parts: ClipPart[] = picks.map((pick, i) => ({
    ...pick,
    shotId: shots[i]!.id,
  }))
  await clipRepository(env.db).update(clipId, storedParts(parts))
  const clip = await clipRepository(env.db).getOrThrow(clipId)
  return {
    projectId,
    clipId,
    clip,
    parts,
    shots,
    wide,
    standard,
    noAudio,
    extra: extra.id,
  }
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
    await saveClip(env.db, projectId, clipId, editFrom(clip, { parts }))
    const saved = await clipRepository(env.db).getOrThrow(clipId)
    expect(saved.parts![0]).toMatchObject({ assetId: assetIds[0] })
    expect(saved.startMs).toBe(0)
  })

  it("answers NOT_FOUND for a file from another project", async () => {
    const other = await seedHorizontalClip(env.db)
    const { projectId, clipId } = await seedHorizontalClip(env.db)
    const clip = await clipRepository(env.db).getOrThrow(clipId)
    await expect(
      saveClip(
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
    await saveClip(env.db, projectId, clipId, editFrom(clip, { parts }))
    const saved = await clipRepository(env.db).getOrThrow(clipId)
    expect(saved.endMs).toBe(240_000)
  })
})

describe("updateClip on an AI draft", () => {
  it("marks a swapped shot edited and keeps its old pick as an alternative", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 12_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 8_000, endMs: 14_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 1 ? { ...part, assetId: draft.noAudio, endMs: 3_000 } : part
    )
    await saveClip(
      env.db,
      draft.projectId,
      draft.clipId,
      editFrom(draft.clip, { parts })
    )
    const [first, swapped, last] = await footageRepository(env.db).shotsFor(
      draft.projectId,
      draft.shots[0]!.scriptId
    )
    expect(swapped!.chosen).toEqual({
      assetId: draft.noAudio,
      startMs: 0,
      endMs: 3_000,
    })
    expect(swapped!.alternatives).toEqual([
      { assetId: draft.wide, startMs: 0, endMs: 3_000 },
      { assetId: draft.standard, startMs: 0, endMs: 6_000 },
    ])
    expect(swapped!.alternatives.length).toBeLessThanOrEqual(
      FOOTAGE.alternatives + 1
    )
    expect(swapped!.editedAt).toBeInstanceOf(Date)
    expect(first!.editedAt).toBeNull()
    expect(last!.editedAt).toBeNull()
    const saved = await clipRepository(env.db).getOrThrow(draft.clipId)
    expect(saved.parts![1]).toMatchObject({
      assetId: draft.noAudio,
      shotId: draft.shots[1]!.id,
    })
  })

  it("refuses a swap that brings a source over 15% of the video", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 8_000, endMs: 14_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 0 ? { ...part, assetId: draft.noAudio, endMs: 3_000 } : part
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({
      code: "VALIDATION",
      message: "At most 15% of the video can come from one source",
    })
    const saved = await clipRepository(env.db).getOrThrow(draft.clipId)
    expect(saved.parts).toEqual(draft.clip.parts)
    const [shot] = await footageRepository(env.db).shotsFor(
      draft.projectId,
      draft.shots[0]!.scriptId
    )
    expect(shot!.chosen.assetId).toBe(draft.parts[0]!.assetId)
    expect(shot!.editedAt).toBeNull()
  })

  it("never refuses a trim of a part already in the clip", async () => {
    const draft = await seedAiDraft(({ wide, standard, noAudio }) => [
      { assetId: wide, startMs: 0, endMs: 12_750 },
      { assetId: noAudio, startMs: 0, endMs: 3_000 },
      { assetId: standard, startMs: 0, endMs: 3_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 2 ? { ...part, endMs: part.endMs + 500 } : part
    )
    await saveClip(
      env.db,
      draft.projectId,
      draft.clipId,
      editFrom(draft.clip, { parts })
    )
    const saved = await clipRepository(env.db).getOrThrow(draft.clipId)
    expect(saved.parts![2]!.endMs).toBe(3_500)
    const shots = await footageRepository(env.db).shotsFor(
      draft.projectId,
      draft.shots[0]!.scriptId
    )
    expect(shots[2]!.chosen).toEqual(draft.shots[2]!.chosen)
    expect(shots[2]!.alternatives).toEqual(draft.shots[2]!.alternatives)
    expect(shots[2]!.editedAt).toBeInstanceOf(Date)
    expect(shots[0]!.editedAt).toBeNull()
  })

  it("refuses a swap into a source already over its share", async () => {
    const draft = await seedAiDraft(({ wide, standard, noAudio }) => [
      { assetId: wide, startMs: 0, endMs: 12_750 },
      { assetId: noAudio, startMs: 0, endMs: 3_000 },
      { assetId: standard, startMs: 0, endMs: 3_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 2 ? { ...part, assetId: draft.noAudio } : part
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({ code: "VALIDATION" })
  })

  it("measures a source's share against the narration", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 8_000, endMs: 16_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 1 ? { ...part, assetId: draft.noAudio, endMs: 3_000 } : part
    )
    await saveClip(
      env.db,
      draft.projectId,
      draft.clipId,
      editFrom(draft.clip, { parts })
    )
    const saved = await clipRepository(env.db).getOrThrow(draft.clipId)
    expect(saved.parts![1]!.assetId).toBe(draft.noAudio)
  })

  it("refuses footage that isn't one of the shot's picks", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 1 ? { ...part, assetId: draft.extra, endMs: 3_000 } : part
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Pick one of this shot's alternatives",
    })
  })

  it("leaves the shots a swap's refit moved unedited", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 12_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 8_000, endMs: 14_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 1
        ? { ...part, assetId: draft.noAudio, endMs: 3_000 }
        : i === 2
          ? { ...part, startMs: 5_000 }
          : part
    )
    await saveClip(
      env.db,
      draft.projectId,
      draft.clipId,
      editFrom(draft.clip, { parts })
    )
    const shots = await footageRepository(env.db).shotsFor(
      draft.projectId,
      draft.shots[0]!.scriptId
    )
    expect(shots[1]!.editedAt).toBeInstanceOf(Date)
    expect(shots[2]!.editedAt).toBeNull()
  })

  it("answers NOT_FOUND for a part pointing at another project's footage", async () => {
    const other = await seedHorizontalClip(env.db)
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 0 ? { ...part, assetId: other.assetIds[0]! } : part
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("answers NOT_FOUND for another project's shot", async () => {
    const other = await seedAiDraft(({ wide }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
    ])
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    const parts = draft.parts.map((part, i) =>
      i === 1 ? { ...part, shotId: other.shots[0]!.id } : part
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("refuses a part without its shot", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    const parts = draft.parts.map(({ shotId, ...part }, i) =>
      i === 1 ? part : { ...part, shotId }
    )
    await expect(
      saveClip(
        env.db,
        draft.projectId,
        draft.clipId,
        editFrom(draft.clip, { parts })
      )
    ).rejects.toMatchObject({ code: "VALIDATION" })
  })

  it("sends an edited rendered draft back to approved", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    await clipRepository(env.db).update(draft.clipId, { status: "rendered" })
    const parts = draft.parts.map((part, i) =>
      i === 1 ? { ...part, endMs: 5_000 } : part
    )
    const saved = await saveClip(
      env.db,
      draft.projectId,
      draft.clipId,
      editFrom(draft.clip, { parts })
    )
    expect(saved.status).toBe("approved")
  })
})

describe("an AI video without a recording", () => {
  it("refuses to render an edit, import clips or add one from a range", async () => {
    const { projectId } = await seedHorizontalClip(env.db, { kind: "ai" })
    await expect(startEditRender(env.db, projectId)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    await expect(
      applyManualSelection(env.db, projectId, "[]")
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      createClipFromRange(env.db, projectId, { startMs: 0, endMs: 20_000 })
    ).rejects.toMatchObject({ code: "CONFLICT" })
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
    const data = await getClipEditor(projectId, clipId)
    expect(data?.narration).toBeNull()
    expect(data?.ai).toBeNull()
  })

  it("lists the shots and the voiced scenes of an AI draft", async () => {
    const draft = await seedAiDraft(({ wide, standard }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
      { assetId: standard, startMs: 0, endMs: 6_000 },
    ])
    await ownProject(draft.projectId)
    const data = await getClipEditor(draft.projectId, draft.clipId)
    expect(data?.ai?.shots.map((shot) => shot.id)).toEqual(
      draft.shots.map((shot) => shot.id)
    )
    expect(data?.ai?.shots[0]).toMatchObject({
      chosen: {
        assetId: draft.wide,
        kind: "footage",
        origin: { sourceKey: "wide" },
      },
      alternatives: [{ assetId: draft.standard }, { assetId: draft.noAudio }],
      edited: false,
    })
    expect(data?.ai?.scenes).toEqual([
      {
        id: "s1",
        narration: "GTA 6 ends with a twist.",
        startMs: 0,
        endMs: 30_000,
      },
    ])
    expect(data?.ai).toMatchObject({
      searchesLeft: FOOTAGE.searchesPerVideo,
      revoice: { usedCharacters: 0, capCharacters: 12 },
      revision: null,
    })
  })

  it("counts the searches and characters left and names the last update", async () => {
    const draft = await seedAiDraft(({ wide }) => [
      { assetId: wide, startMs: 0, endMs: 6_000 },
    ])
    await ownProject(draft.projectId)
    await env.db
      .update(projects)
      .set({ aiSearches: 3 })
      .where(eq(projects.id, draft.projectId))
    const job = await jobQueue(env.db).enqueue({
      type: "refind_footage",
      projectId: draft.projectId,
      payload: { mode: "youtube" },
    })
    await env.db
      .update(aiVoiceovers)
      .set({ revoicedCharacters: 5 })
      .where(eq(aiVoiceovers.projectId, draft.projectId))
    expect(
      (await getClipEditor(draft.projectId, draft.clipId))?.ai
    ).toMatchObject({
      searchesLeft: FOOTAGE.searchesPerVideo - 3,
      revoice: { usedCharacters: 5, capCharacters: 12 },
      revision: null,
    })
    await env.db
      .update(jobs)
      .set({ status: "succeeded" })
      .where(eq(jobs.id, job.id))
    expect(
      (await getClipEditor(draft.projectId, draft.clipId))?.ai
    ).toMatchObject({ revision: job.id })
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
