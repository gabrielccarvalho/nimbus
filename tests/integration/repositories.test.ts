import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import type { Angle, Scene } from "@/features/ai/schema"
import { signalsRepository } from "@/features/analysis/repository"
import { clipRepository } from "@/features/clips/repository"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { cancelProject } from "@/features/projects/service"
import { settingsRepository } from "@/features/settings/repository"
import { defaultAppSettings } from "@/features/settings/schema"
import { transcriptRepository } from "@/features/transcription/repository"
import { AppError } from "@/lib/errors"
import { logger } from "@/lib/logger"

import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})

afterEach(() => {
  env.cleanup()
})

async function seedProject(name = "Stream") {
  return projectRepository(env.db).create({
    name,
    settings: defaultProjectSettings,
  })
}

describe("migrations", () => {
  it("creates every table", async () => {
    const { rows } = (await env.db.execute(
      sql`select table_name as name from information_schema.tables where table_schema = 'public'`
    )) as unknown as { rows: { name: string }[] }
    expect(rows.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "projects",
        "assets",
        "transcripts",
        "signals",
        "clips",
        "jobs",
        "settings",
      ])
    )
  })

  it("indexes the voiceover's script and asset", async () => {
    const { rows } = (await env.db.execute(
      sql`select indexdef as def from pg_indexes where tablename = 'ai_voiceovers'`
    )) as unknown as { rows: { def: string }[] }
    expect(rows.map((r) => r.def)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/\(script_id\)$/),
        expect.stringMatching(/\(asset_id\)$/),
      ])
    )
  })
})

describe("projectRepository", () => {
  it("creates, lists and transitions projects", async () => {
    const repo = projectRepository(env.db)
    const project = await seedProject()
    expect(project.status).toBe("uploaded")
    expect(project.createdAt).toBeInstanceOf(Date)

    expect((await repo.transition(project.id, "probing")).status).toBe(
      "probing"
    )
    await expect(repo.transition(project.id, "done")).rejects.toThrow(AppError)

    const failed = await repo.markFailed(project.id, "ffprobe crashed")
    expect(failed).toMatchObject({
      status: "failed",
      failedStep: "probing",
      error: "ffprobe crashed",
    })
    expect((await repo.resumeFailed(project.id, "probing")).status).toBe(
      "probing"
    )
  })

  it("records the step a project was cancelled at", async () => {
    const repo = projectRepository(env.db)
    const project = await seedProject()
    await repo.transition(project.id, "probing")
    expect((await repo.transition(project.id, "cancelled")).failedStep).toBe(
      "probing"
    )
  })

  it("lists with clip counts, duration and thumbnail", async () => {
    const project = await seedProject()
    const assetsRepo = assetRepository(env.db)
    await assetsRepo.create({
      projectId: project.id,
      kind: "source",
      storageKey: `projects/${project.id}/source.mp4`,
      mime: "video/mp4",
      durationMs: 20_000,
    })
    await assetsRepo.create({
      projectId: project.id,
      kind: "thumbnail",
      storageKey: `projects/${project.id}/thumb.jpg`,
      mime: "image/jpeg",
    })
    await clipRepository(env.db).replaceCandidates(project.id, [
      { startMs: 0, endMs: 15_000, title: "A", score: 0.9 },
      { startMs: 16_000, endMs: 31_000, title: "B", score: 0.4 },
    ])
    const [item] = await projectRepository(env.db).list()
    expect(item).toMatchObject({
      clipCount: 2,
      durationMs: 20_000,
      thumbnailKey: `projects/${project.id}/thumb.jpg`,
    })
  })

  it("cascades deletes to dependent rows", async () => {
    const project = await seedProject()
    await assetRepository(env.db).create({
      projectId: project.id,
      kind: "source",
      storageKey: "k",
      mime: "video/mp4",
    })
    await transcriptRepository(env.db).save(project.id, {
      language: "en",
      words: [],
      segments: [],
    })
    await projectRepository(env.db).delete(project.id)
    expect(await assetRepository(env.db).listForProject(project.id)).toEqual([])
    expect(await transcriptRepository(env.db).get(project.id)).toBeUndefined()
  })

  it("throws NOT_FOUND for unknown ids", async () => {
    await expect(projectRepository(env.db).getOrThrow("nope")).rejects.toThrow(
      "Project not found"
    )
  })
})

describe("clipRepository", () => {
  it("replaces candidates but keeps approved clips", async () => {
    const project = await seedProject()
    const repo = clipRepository(env.db)
    const [first] = await repo.replaceCandidates(project.id, [
      { startMs: 0, endMs: 20_000, title: "Keep me", score: 0.5 },
      { startMs: 30_000, endMs: 50_000, title: "Drop me", score: 0.8 },
    ])
    await repo.setStatus([first!.id], "approved")
    await repo.replaceCandidates(project.id, [
      { startMs: 60_000, endMs: 80_000, title: "New", score: 0.7 },
    ])
    const titles = (await repo.listForProject(project.id)).map((c) => c.title)
    expect(titles).toEqual(["New", "Keep me"])
    expect(await repo.listByStatus(project.id, ["approved"])).toHaveLength(1)
  })

  it("updates caption overrides as JSON", async () => {
    const project = await seedProject()
    const repo = clipRepository(env.db)
    const [clip] = await repo.replaceCandidates(project.id, [
      { startMs: 0, endMs: 20_000, title: "A", score: 0.5 },
    ])
    const updated = await repo.update(clip!.id, {
      captionOverrides: {
        pages: [{ index: 0, text: "Hello" }],
        added: [],
        lanes: [],
      },
    })
    expect(updated.captionOverrides?.pages[0]?.text).toBe("Hello")
  })

  it("reads stored effects through the schema", async () => {
    const project = await seedProject()
    const repo = clipRepository(env.db)
    const [legacy, broken, none] = await repo.replaceCandidates(project.id, [
      { startMs: 0, endMs: 20_000, title: "Legacy", score: 0.5 },
      { startMs: 30_000, endMs: 50_000, title: "Broken", score: 0.4 },
      { startMs: 60_000, endMs: 70_000, title: "None", score: 0.3 },
    ])
    await env.db.execute(
      sql`update clips set effects = ${JSON.stringify({
        edited: true,
        events: [{ kind: "focus", startMs: 1000, endMs: 3000 }],
      })}::jsonb where id = ${legacy!.id}`
    )
    await env.db.execute(
      sql`update clips set effects = ${JSON.stringify({
        events: [{ kind: "spin" }],
      })}::jsonb where id = ${broken!.id}`
    )
    const focus = { kind: "focus", startMs: 1000, endMs: 3000, target: "cam" }
    expect((await repo.getOrThrow(legacy!.id)).effects).toEqual({
      edited: true,
      events: [focus],
    })
    expect(
      (await repo.listForProject(project.id)).map((clip) => clip.effects)
    ).toEqual([{ edited: true, events: [focus] }, null, null])
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {})
    expect((await repo.getOrThrow(none!.id)).effects).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    expect((await repo.getOrThrow(broken!.id)).effects).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ clipId: broken!.id }),
      "invalid stored clip effects"
    )
    warn.mockRestore()
  })
})

describe("transcript and signals repositories", () => {
  it("upserts transcripts and signals", async () => {
    const project = await seedProject()
    const words = [{ text: "hi", startMs: 0, endMs: 200, confidence: 0.9 }]
    await transcriptRepository(env.db).save(project.id, {
      language: "en",
      words,
      segments: [],
    })
    await transcriptRepository(env.db).save(project.id, {
      language: "pt",
      words,
      segments: [],
    })
    expect(await transcriptRepository(env.db).get(project.id)).toMatchObject({
      language: "pt",
      words,
    })

    await signalsRepository(env.db).save(project.id, {
      silences: [{ startMs: 1000, endMs: 2000 }],
      loudness: [-20, -18],
      loudnessIntervalMs: 250,
      speechDensity: [],
    })
    expect((await signalsRepository(env.db).get(project.id))?.loudness).toEqual(
      [-20, -18]
    )
  })
})

describe("aiRepository", () => {
  const scene = (narration: string): Scene => ({
    id: crypto.randomUUID(),
    narration,
    visual: "A city skyline at night",
    searchTerms: ["city night"],
  })
  const angle: Angle = {
    title: "The leak",
    hook: "Nobody expected this",
    structure: ["Setup", "Leak", "Fallout"],
    why: "It outperformed the channel",
    evidence: ["abc"],
  }

  async function aiProject() {
    const project = await projectRepository(env.db).create({
      name: "GTA 6",
      settings: defaultProjectSettings,
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
    })
    return project.id
  }

  it("versions scripts: Claude's stay, edits collapse into one row on a new version", async () => {
    const projectId = await aiProject()
    const repo = aiRepository(env.db)
    await repo.addScript(projectId, {
      angleIndex: 1,
      origin: "claude",
      scenes: [scene("a")],
    })
    await repo.saveEdit(projectId, [scene("a edited")])
    await repo.saveEdit(projectId, [scene("a edited twice")])
    const latest = await repo.latestScript(projectId)
    expect(latest).toMatchObject({ version: 3, origin: "edit", angleIndex: 1 })
    expect(latest!.scenes[0]!.narration).toBe("a edited twice")

    await repo.addScript(projectId, {
      angleIndex: 0,
      origin: "claude",
      scenes: [scene("b")],
    })
    expect(await repo.latestScript(projectId)).toMatchObject({
      version: 4,
      origin: "claude",
    })
    expect(await repo.countScripts(projectId, "claude")).toBe(2)
  })

  it("starts a new edit version once the latest is approved, and tracks its charge", async () => {
    const projectId = await aiProject()
    const repo = aiRepository(env.db)
    await repo.addScript(projectId, {
      angleIndex: 0,
      origin: "claude",
      scenes: [scene("a")],
    })
    await repo.saveEdit(projectId, [scene("edited")])
    const edit = await repo.latestScript(projectId)
    await repo.approve(edit!.id, "event-1")
    expect(await repo.chargedScript(projectId)).toMatchObject({
      id: edit!.id,
      usageEventId: "event-1",
      approvedAt: expect.any(Date),
    })

    await repo.saveEdit(projectId, [scene("after approval")])
    expect(await repo.latestScript(projectId)).toMatchObject({
      version: 3,
      origin: "edit",
      approvedAt: null,
    })
    expect(await repo.chargedScript(projectId)).toMatchObject({ version: 2 })

    await repo.clearCharge(edit!.id)
    expect(await repo.chargedScript(projectId)).toBeUndefined()
  })

  it("counts research runs and resets the chosen angle", async () => {
    const projectId = await aiProject()
    const repo = aiRepository(env.db)
    const research = { queries: ["gta 6"], outliers: [], angles: [angle] }
    expect(await repo.saveResearch(projectId, research)).toMatchObject({
      runs: 1,
      chosenAngle: null,
    })
    await repo.chooseAngle(projectId, 0)
    expect((await repo.getResearch(projectId))?.chosenAngle).toBe(0)
    await repo.saveResearch(projectId, { ...research, queries: ["gta vi"] })
    expect(await repo.getResearch(projectId)).toMatchObject({
      runs: 2,
      chosenAngle: null,
      queries: ["gta vi"],
      angles: [angle],
    })
  })

  it("removes research and scripts with the project", async () => {
    const projectId = await aiProject()
    const repo = aiRepository(env.db)
    await repo.saveResearch(projectId, {
      queries: ["gta 6"],
      outliers: [],
      angles: [angle],
    })
    await repo.addScript(projectId, {
      angleIndex: 0,
      origin: "claude",
      scenes: [scene("a")],
    })
    await projectRepository(env.db).delete(projectId)
    expect(await repo.getResearch(projectId)).toBeUndefined()
    expect(await repo.latestScript(projectId)).toBeUndefined()
  })

  it("cancels research back to the angles it already has", async () => {
    const projectId = await aiProject()
    await aiRepository(env.db).saveResearch(projectId, {
      queries: ["gta 6"],
      outliers: [],
      angles: [angle],
    })
    await cancelProject(env.db, projectId)
    expect((await projectRepository(env.db).getOrThrow(projectId)).status).toBe(
      "awaiting_angle"
    )
  })
})

describe("settingsRepository", () => {
  it("returns defaults until saved and validates on save", async () => {
    const repo = settingsRepository(env.db)
    expect(await repo.get()).toEqual(defaultAppSettings)
    expect((await repo.get({ selectorMode: "anthropic" })).selectorMode).toBe(
      "anthropic"
    )
    await repo.save({ ...defaultAppSettings, clipMaxMs: 45_000 })
    expect((await repo.get()).clipMaxMs).toBe(45_000)
    await expect(
      repo.save({ ...defaultAppSettings, clipMinMs: 60_000, clipMaxMs: 30_000 })
    ).rejects.toThrow()
  })
})
