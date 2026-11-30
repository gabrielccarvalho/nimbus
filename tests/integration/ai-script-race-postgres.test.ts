import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { aiRepository } from "@/features/ai/repository"
import { saveScript } from "@/features/ai/service"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { withTransaction } from "@/lib/db"
import { projects } from "@/lib/db/schema"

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
    url = await recreateDatabase(NAME)
  }, 30_000)

  afterAll(async () => {
    await dropDatabase(NAME)
  })

  it("a save waiting on another one updates its edit version", async () => {
    const { db, pool } = connect(url)
    try {
      const project = await projectRepository(db).create({
        name: "GTA 6",
        settings: defaultProjectSettings,
        kind: "ai",
        brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
      })
      await db
        .update(projects)
        .set({ status: "awaiting_script" })
        .where(eq(projects.id, project.id))
      await aiRepository(db).addScript(project.id, {
        angleIndex: 0,
        origin: "claude",
        scenes: [scene("The trailer broke every record.")],
      })

      let overlapping: Promise<unknown> | undefined
      const first = await withTransaction(db, async (tx) => {
        const saved = await saveScript(tx, project.id, [scene("One")])
        overlapping = saveScript(db, project.id, [scene("Two")]).catch(
          (error: unknown) => error
        )
        await pause()
        return saved
      })

      expect(first.version).toBe(2)
      expect(await overlapping).toMatchObject({ version: 2 })
      expect(await aiRepository(db).latestScript(project.id)).toMatchObject({
        origin: "edit",
        version: 2,
      })
    } finally {
      await pool.end()
    }
  }, 30_000)
})
