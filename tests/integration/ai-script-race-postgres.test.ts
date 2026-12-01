import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import { aiVideosLeft, chargeAiVideo } from "@/features/ai/metering"
import { saveScript, startAiVideo } from "@/features/ai/service"
import { projectRepository } from "@/features/projects/repository"
import {
  defaultProjectSettings,
  type ProjectStatus,
} from "@/features/projects/schema"
import { retryProject } from "@/features/projects/service"
import { withTransaction, type Db } from "@/lib/db"
import { projects, workspaces } from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"

import {
  connect,
  dropDatabase,
  postgresReachable,
  recreateDatabase,
} from "../utils/postgres"

const NAME = `nimbus_ai_script_race_${process.pid}`
const reachable = await postgresReachable()

const scene = (narration: string) => ({
  id: "s1",
  narration,
  visual: "Trailer view counter",
  searchTerms: ["gta 6 trailer"],
})

const pause = () => new Promise((resolve) => setTimeout(resolve, 300))

describe.runIf(reachable)("saving AI scripts on Postgres", () => {
  let url: string

  beforeAll(async () => {
    vi.stubEnv("VOICE_SYNTH", "fake")
    resetEnvCache()
    url = await recreateDatabase(NAME)
  }, 30_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    resetEnvCache()
    await dropDatabase(NAME)
  })

  async function seedProject(db: Db, status: ProjectStatus) {
    const workspaceId = crypto.randomUUID()
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: "Studio", plan: "free" })
    const project = await projectRepository(db).create({
      workspaceId,
      name: "GTA 6",
      settings: defaultProjectSettings,
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
    })
    await db
      .update(projects)
      .set({
        status,
        failedStep: status === "failed" ? "voicing" : null,
      })
      .where(eq(projects.id, project.id))
    const script = await aiRepository(db).addScript(project.id, {
      angleIndex: 0,
      origin: "claude",
      scenes: [scene(Array.from({ length: 160 }, () => "record").join(" "))],
    })
    if (status === "failed") await aiRepository(db).approve(script.id, null)
    return project
  }

  it("a save waiting on another one from the same version is refused cleanly", async () => {
    const { db, pool } = connect(url)
    try {
      const project = await seedProject(db, "awaiting_script")

      let overlapping: Promise<unknown> | undefined
      const first = await withTransaction(db, async (tx) => {
        const saved = await saveScript(tx, project.id, [scene("One")], 1)
        overlapping = saveScript(db, project.id, [scene("Two")], 1).catch(
          (error: unknown) => error
        )
        await pause()
        return saved
      })

      expect(first.version).toBe(2)
      expect(await overlapping).toMatchObject({
        code: "CONFLICT",
        message:
          "This script changed since you opened it. Reload to see the latest.",
      })
      expect(await aiRepository(db).latestScript(project.id)).toMatchObject({
        origin: "edit",
        version: 2,
      })
    } finally {
      await pool.end()
    }
  }, 30_000)

  it("a retry waiting on another one is told the project isn't failed", async () => {
    const { db, pool } = connect(url)
    try {
      const project = await seedProject(db, "failed")

      let overlapping: Promise<unknown> | undefined
      await withTransaction(db, async (tx) => {
        await retryProject(tx, project.id)
        overlapping = retryProject(db, project.id).catch(
          (error: unknown) => error
        )
        await pause()
      })

      expect(await overlapping).toMatchObject({
        code: "INVALID_TRANSITION",
        message: "Only failed projects can be retried (status is voicing)",
      })
      expect(await aiVideosLeft(db, project.workspaceId!)).toBe(0)
    } finally {
      await pool.end()
    }
  }, 30_000)

  it("a Go waiting on another one after a cancel moves the charge and counts the Go once", async () => {
    const { db, pool } = connect(url)
    try {
      const project = await seedProject(db, "awaiting_script")
      const ai = aiRepository(db)
      const first = (await ai.latestScript(project.id))!
      await withTransaction(db, (tx) => chargeAiVideo(tx, project, first.id))
      const edited = await ai.saveEdit(project.id, first.scenes)

      let overlapping: Promise<unknown> | undefined
      await withTransaction(db, async (tx) => {
        await startAiVideo(tx, project.id, edited.version)
        overlapping = startAiVideo(db, project.id, edited.version).catch(
          (error: unknown) => error
        )
        await pause()
      })

      expect(await overlapping).toMatchObject({ code: "INVALID_TRANSITION" })
      expect(await aiVideosLeft(db, project.workspaceId!)).toBe(0)
      expect((await projectRepository(db).getOrThrow(project.id)).aiGoes).toBe(
        1
      )
      expect((await ai.chargedScript(project.id))!.version).toBe(edited.version)
      expect((await ai.getScript(project.id, first.id))!.usageEventId).toBe(
        null
      )
    } finally {
      await pool.end()
    }
  }, 30_000)
})
