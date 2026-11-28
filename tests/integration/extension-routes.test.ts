import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { GET } from "@/app/api/extension/tasks/route"
import { POST } from "@/app/api/extension/tasks/[id]/route"
import { jobQueue } from "@/features/jobs/queue"
import { relayRepository } from "@/features/relay/repository"
import type { RelayRequest } from "@/features/relay/schema"
import { signRelayToken } from "@/features/relay/token"
import { user } from "@/lib/db/schema"

import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => {
  vi.useRealTimers()
  env.cleanup()
})

const request: RelayRequest = {
  method: "GET",
  url: "https://www.youtube.com/watch?v=x",
  headers: {},
  body: null,
}

async function person() {
  const id = crypto.randomUUID()
  await env.db
    .insert(user)
    .values({ id, name: "Ada", email: `${id}@example.com` })
  return id
}

async function setup() {
  const repo = relayRepository(env.db)
  const owner = await person()
  const other = await person()
  const job = await jobQueue(env.db).enqueue({
    type: "download",
    projectId: null,
  })
  const add = (userId: string) =>
    repo.create({ jobId: job.id, userId, kind: "fetch", request })
  return { repo, owner, other, add }
}

const bearer = (userId: string) => ({
  authorization: `Bearer ${signRelayToken(userId)}`,
})

const poll = (headers: Record<string, string> = {}) =>
  GET(new Request("http://nimbus.test/api/extension/tasks", { headers }))

const finish = (id: string, userId: string, body: unknown) =>
  POST(
    new Request(`http://nimbus.test/api/extension/tasks/${id}`, {
      method: "POST",
      headers: bearer(userId),
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) } as never
  )

describe("extension task routes", () => {
  it("GET returns only the caller's tasks", async () => {
    const { owner, other, add } = await setup()
    const mine = await add(owner)
    await add(other)
    const res = await poll(bearer(owner))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.tasks.map((t: { id: string }) => t.id)).toEqual([mine.id])
    expect(body.pending).toBe(true)
  })

  it("GET claims no more tasks than the extension has room for", async () => {
    const { owner, add } = await setup()
    for (let i = 0; i < 6; i++) await add(owner)
    const tasks = async (query: string) =>
      (
        await (
          await GET(
            new Request(`http://nimbus.test/api/extension/tasks${query}`, {
              headers: bearer(owner),
            })
          )
        ).json()
      ).tasks
    expect(await tasks("?limit=1")).toHaveLength(1)
    expect(await tasks("?limit=9")).toHaveLength(4)
    expect(await tasks("")).toHaveLength(1)
  })

  it("GET without a token answers 401", async () => {
    expect((await poll()).status).toBe(401)
    expect((await poll({ authorization: "Bearer nope" })).status).toBe(401)
  })

  it("GET answers pending:false when the user has nothing waiting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
    const { owner } = await setup()
    const res = poll(bearer(owner))
    await vi.advanceTimersByTimeAsync(26_000)
    expect(await (await res).json()).toEqual({ tasks: [], pending: false })
  })

  it("GET ends the poll when the request aborts", async () => {
    const { owner } = await setup()
    const controller = new AbortController()
    const res = GET(
      new Request("http://nimbus.test/api/extension/tasks", {
        headers: bearer(owner),
        signal: controller.signal,
      })
    )
    controller.abort()
    expect(await (await res).json()).toEqual({ tasks: [], pending: false })
  })

  it("GET does not claim a task that appears after the client left", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
    const { repo, owner, add } = await setup()
    const controller = new AbortController()
    const res = GET(
      new Request("http://nimbus.test/api/extension/tasks", {
        headers: bearer(owner),
        signal: controller.signal,
      })
    )
    await vi.advanceTimersByTimeAsync(100)
    const task = await add(owner)
    controller.abort()
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await (await res).json()).tasks).toEqual([])
    expect(await repo.get(task.id)).toMatchObject({ status: "pending" })
  })

  it("POST records a result and answers 204", async () => {
    const { repo, owner, add } = await setup()
    const task = await add(owner)
    await repo.claim(owner, 1)
    const result = { status: 200, headers: {}, body: "ok" }
    expect((await finish(task.id, owner, { result })).status).toBe(204)
    expect(await repo.get(task.id)).toMatchObject({ status: "done", result })
  })

  it("POST for another user's task answers 404", async () => {
    const { repo, owner, other, add } = await setup()
    const task = await add(owner)
    await repo.claim(owner, 1)
    const res = await finish(task.id, other, { error: "nope" })
    expect(res.status).toBe(404)
    expect(await repo.get(task.id)).toMatchObject({ status: "claimed" })
  })

  it("POST rejects a malformed body", async () => {
    const { owner } = await setup()
    expect((await finish("x", owner, { result: { nope: 1 } })).status).toBe(400)
  })
})
