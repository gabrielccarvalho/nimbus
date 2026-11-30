import { and, eq } from "drizzle-orm"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { aiRepository } from "@/features/ai/repository"
import { researchAgain } from "@/features/ai/service"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { publishingRepository } from "@/features/publishing/repository"
import { withTransaction, type Db } from "@/lib/db"
import { account, jobs, projects, user } from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"

import {
  connect,
  dropDatabase,
  postgresReachable,
  recreateDatabase,
} from "../utils/postgres"

const NAME = `nimbus_ai_research_race_${process.pid}`
const reachable = await postgresReachable()

const pause = () => new Promise((resolve) => setTimeout(resolve, 300))

describe.runIf(reachable)("researching again on Postgres", () => {
  let url: string

  beforeAll(async () => {
    url = await recreateDatabase(NAME)
  }, 30_000)

  afterAll(async () => {
    await dropDatabase(NAME)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetEnvCache()
  })

  async function seedProject(db: Db) {
    const userId = crypto.randomUUID()
    await db
      .insert(user)
      .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
    const workspace = await accountRepository(db).createPersonalWorkspace({
      id: userId,
      name: "Ada",
      email: `${userId}@example.com`,
    })
    const accountId = crypto.randomUUID()
    await db.insert(account).values({
      id: accountId,
      accountId: "g-1",
      providerId: "google",
      userId,
      accessToken: "token",
      refreshToken: "refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    })
    await publishingRepository(db).upsertChannel({
      workspaceId: workspace.id,
      accountId,
      channelId: "UC-mine",
      title: "My Channel",
    })
    const project = await projectRepository(db).create({
      workspaceId: workspace.id,
      name: "GTA 6",
      settings: defaultProjectSettings,
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
    })
    await db
      .update(projects)
      .set({ status: "awaiting_angle" })
      .where(eq(projects.id, project.id))
    await aiRepository(db).saveResearch(project.id, {
      queries: ["GTA 6"],
      outliers: [],
      angles: [],
    })
    return project
  }

  it("a second research again waiting on the first is refused", async () => {
    vi.stubEnv("AI_WRITER", "fake")
    resetEnvCache()
    const { db, pool } = connect(url)
    try {
      const project = await seedProject(db)

      let overlapping: Promise<unknown> | undefined
      await withTransaction(db, async (tx) => {
        await researchAgain(tx, project.id)
        overlapping = researchAgain(db, project.id).catch(
          (error: unknown) => error
        )
        await pause()
      })

      expect(await overlapping).toMatchObject({
        code: "CONFLICT",
        message: "Wait for the current step to finish",
      })
      const queued = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, project.id), eq(jobs.type, "research")))
      expect(queued).toHaveLength(1)
    } finally {
      await pool.end()
    }
  }, 30_000)
})
