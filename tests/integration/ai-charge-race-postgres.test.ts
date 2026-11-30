import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { aiVideosLeft, chargeAiVideo } from "@/features/ai/metering"
import { aiRepository } from "@/features/ai/repository"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { withTransaction, type Db } from "@/lib/db"
import { workspaces } from "@/lib/db/schema"

import {
  connect,
  dropDatabase,
  postgresReachable,
  recreateDatabase,
} from "../utils/postgres"

const NAME = `nimbus_ai_charge_race_${process.pid}`
const reachable = await postgresReachable()

async function seedScript(db: Db, workspaceId: string) {
  const project = await projectRepository(db).create({
    workspaceId,
    name: "GTA 6",
    settings: defaultProjectSettings,
    kind: "ai",
    brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
  })
  const script = await aiRepository(db).addScript(project.id, {
    angleIndex: 0,
    origin: "claude",
    scenes: [
      {
        id: "s1",
        narration: "The trailer broke every record.",
        visual: "Trailer view counter",
        searchTerms: ["gta 6 trailer"],
      },
    ],
  })
  return { project, scriptId: script.id }
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 300))

describe.runIf(reachable)("charging AI videos on Postgres", () => {
  let url: string

  beforeAll(async () => {
    url = await recreateDatabase(NAME)
  }, 30_000)

  afterAll(async () => {
    await dropDatabase(NAME)
  })

  it("a charge waiting on another one sees the plan used up", async () => {
    const { db, pool } = connect(url)
    try {
      const workspaceId = crypto.randomUUID()
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: "Studio", plan: "free" })
      const first = await seedScript(db, workspaceId)
      const second = await seedScript(db, workspaceId)

      let charging: Promise<unknown> | undefined
      await withTransaction(db, async (tx) => {
        await chargeAiVideo(tx, first.project, first.scriptId)
        charging = withTransaction(db, (other) =>
          chargeAiVideo(other, second.project, second.scriptId)
        ).catch((error: unknown) => error)
        await pause()
      })

      expect(await charging).toMatchObject({ code: "CONFLICT" })
      expect(await aiVideosLeft(db, workspaceId)).toBe(0)
      expect(
        await aiRepository(db).chargedScript(second.project.id)
      ).toBeUndefined()
    } finally {
      await pool.end()
    }
  }, 30_000)
})
