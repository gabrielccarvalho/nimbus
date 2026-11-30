import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { importFromUrl } from "@/features/downloads/service"
import { jobQueue } from "@/features/jobs/queue"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { user } from "@/lib/db/schema"

import { fixtures } from "../../scripts/make-fixtures"
import { createTestEnv, type TestEnv } from "../utils/test-env"

const url = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv({
    DOWNLOADER: "fake",
    FAKE_DOWNLOAD_FILE: fixtures.wide,
  })
})
afterEach(() => env.cleanup())

async function account() {
  const id = crypto.randomUUID()
  const email = `${id}@example.com`
  await env.db.insert(user).values({ id, name: "Ada", email })
  const workspace = await accountRepository(env.db).createPersonalWorkspace({
    id,
    name: "Ada",
    email,
  })
  return { userId: id, workspaceId: workspace.id }
}

describe("researchingFor", () => {
  it("is true only while the viewer's own AI video is researching", async () => {
    const { userId, workspaceId } = await account()
    const other = await account()
    const projects = projectRepository(env.db)
    await importFromUrl(env.db, url, {}, workspaceId, userId)
    expect(await projects.researchingFor(userId)).toBe(false)

    const project = await projects.create({
      workspaceId,
      name: "GTA 6",
      settings: defaultProjectSettings,
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
      importedBy: userId,
    })
    expect(await projects.researchingFor(userId)).toBe(true)
    expect(await projects.researchingFor(other.userId)).toBe(false)

    await projects.transition(project.id, "cancelled")
    expect(await projects.researchingFor(userId)).toBe(false)
  })
})

describe("importFromUrl", () => {
  it("records the importer", async () => {
    const { userId, workspaceId } = await account()
    const { projectId } = await importFromUrl(
      env.db,
      url,
      {},
      workspaceId,
      userId
    )
    expect((await projectRepository(env.db).get(projectId))?.importedBy).toBe(
      userId
    )
  })

  it("leaves the importer empty when nobody is given", async () => {
    const { workspaceId } = await account()
    const { projectId } = await importFromUrl(env.db, url, {}, workspaceId)
    expect(
      (await projectRepository(env.db).get(projectId))?.importedBy
    ).toBeNull()
  })

  it("lists the importer's queued download links and no one else's", async () => {
    const { userId, workspaceId } = await account()
    const other = await account()
    const { projectId } = await importFromUrl(
      env.db,
      url,
      {},
      workspaceId,
      userId
    )
    await importFromUrl(env.db, url + "x", {}, other.workspaceId, other.userId)
    expect(await projectRepository(env.db).downloadingUrls(userId)).toEqual([
      url,
    ])
    expect(await jobQueue(env.db).listForProject(projectId)).toMatchObject([
      { type: "download", status: "queued" },
    ])
  })
})
