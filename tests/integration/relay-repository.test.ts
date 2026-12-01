import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { jobQueue } from "@/features/jobs/queue"
import { relayRepository } from "@/features/relay/repository"
import type { RelayRequest } from "@/features/relay/schema"
import { jobs, relayTasks, user } from "@/lib/db/schema"

import { createTestEnv, type TestEnv } from "../utils/test-env"

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => env.cleanup())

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
  return { id }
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
  return { repo, owner, other, job, add }
}

describe("relayRepository", () => {
  it("claim returns only the caller's pending tasks", async () => {
    const { repo, owner, other, add } = await setup()
    const mine = await add(owner.id)
    await add(other.id)
    const claimed = await repo.claim(owner.id, 10)
    expect(claimed.map((t) => t.id)).toEqual([mine.id])
    expect(claimed[0]).toMatchObject({ status: "claimed" })
    expect(claimed[0]!.claimedAt).toBeInstanceOf(Date)
  })

  it("claims oldest first up to the limit", async () => {
    const { repo, owner, add } = await setup()
    const first = await add(owner.id)
    const second = await add(owner.id)
    await add(owner.id)
    await env.db
      .update(relayTasks)
      .set({ createdAt: new Date(0) })
      .where(eq(relayTasks.id, second.id))
    const claimed = await repo.claim(owner.id, 2)
    expect(claimed.map((t) => t.id)).toEqual([second.id, first.id])
  })

  it("claims fetches before transfers, then oldest first", async () => {
    const { repo, owner, job, add } = await setup()
    const transfer = await repo.create({
      jobId: job.id,
      userId: owner.id,
      kind: "transfer",
      request: {
        url: "https://x.googlevideo.com/v",
        bytes: 1,
        partSize: 1,
        parts: [],
      },
    })
    const older = await add(owner.id)
    const newer = await add(owner.id)
    await env.db
      .update(relayTasks)
      .set({ createdAt: new Date(0) })
      .where(eq(relayTasks.id, transfer.id))
    await env.db
      .update(relayTasks)
      .set({ createdAt: new Date(1000) })
      .where(eq(relayTasks.id, older.id))
    expect((await repo.claim(owner.id, 2)).map((t) => t.id)).toEqual([
      older.id,
      newer.id,
    ])
    expect((await repo.claim(owner.id, 2)).map((t) => t.id)).toEqual([
      transfer.id,
    ])
  })

  it("activeSince sees any of the user's claimed or recently settled tasks", async () => {
    const { repo, owner, other, add } = await setup()
    const since = new Date(Date.now() - 60_000)
    await add(owner.id)
    expect(await repo.activeSince(owner.id, since)).toBe(false)
    const [task] = await repo.claim(owner.id, 1)
    expect(await repo.activeSince(owner.id, since)).toBe(true)
    expect(await repo.activeSince(other.id, since)).toBe(false)
    await repo.finish(task!.id, owner.id, { error: "x" })
    expect(await repo.activeSince(owner.id, since)).toBe(true)
    expect(await repo.activeSince(owner.id, new Date(Date.now() + 1000))).toBe(
      false
    )
  })

  it("claimed tasks are not claimed twice", async () => {
    const { repo, owner, add } = await setup()
    await add(owner.id)
    expect(await repo.claim(owner.id, 10)).toHaveLength(1)
    expect(await repo.claim(owner.id, 10)).toHaveLength(0)
  })

  it("finish refuses another user's task", async () => {
    const { repo, owner, other, add } = await setup()
    const task = await add(owner.id)
    await repo.claim(owner.id, 1)
    expect(await repo.finish(task.id, other.id, { error: "x" })).toBe(false)
    expect(await repo.finish(task.id, owner.id, { error: "x" })).toBe(true)
    expect(await repo.get(task.id)).toMatchObject({
      status: "failed",
      error: "x",
    })
  })

  it("finish refuses a task that was never claimed", async () => {
    const { repo, owner, add } = await setup()
    const task = await add(owner.id)
    expect(
      await repo.finish(task.id, owner.id, {
        result: { status: 200, headers: {}, body: "" },
      })
    ).toBe(false)
  })

  it("stores a result and reports pending work", async () => {
    const { repo, owner, add } = await setup()
    const task = await add(owner.id)
    expect(await repo.hasPending(owner.id)).toBe(true)
    await repo.claim(owner.id, 1)
    expect(await repo.hasPending(owner.id)).toBe(true)
    const result = { status: 200, headers: { a: "b" }, body: "aGk=" }
    expect(await repo.finish(task.id, owner.id, { result })).toBe(true)
    expect(await repo.get(task.id)).toMatchObject({ status: "done", result })
    expect(await repo.hasPending(owner.id)).toBe(false)
  })

  it("deletes a job's tasks", async () => {
    const { repo, owner, job, add } = await setup()
    const task = await add(owner.id)
    await repo.deleteForJob(job.id)
    expect(await repo.get(task.id)).toBeNull()
  })

  it.each([
    ["research", { requeued: 1 }],
    ["source", { failed: [expect.anything()] }],
    ["refind_footage", { failed: [expect.anything()] }],
  ] as const)(
    "drops a %s job's tasks when its expired lease is recovered",
    async (type, recovered) => {
      const repo = relayRepository(env.db)
      const owner = await person()
      const job = await jobQueue(env.db).enqueue({ type, projectId: null })
      const task = await repo.create({
        jobId: job.id,
        userId: owner.id,
        kind: "fetch",
        request,
      })
      await env.db
        .update(jobs)
        .set({ status: "running", attempts: 1, leasedUntil: new Date(0) })
        .where(eq(jobs.id, job.id))
      expect(await jobQueue(env.db).recoverExpired()).toMatchObject(recovered)
      expect(await repo.get(task.id)).toBeNull()
    }
  )

  it("deleteOlderThan removes rows created before the cutoff", async () => {
    const { repo, owner, add } = await setup()
    const old = await add(owner.id)
    const fresh = await add(owner.id)
    await env.db
      .update(relayTasks)
      .set({ createdAt: new Date(Date.now() - 48 * 3_600_000) })
      .where(eq(relayTasks.id, old.id))
    expect(
      await repo.deleteOlderThan(new Date(Date.now() - 24 * 3_600_000))
    ).toBe(1)
    expect(await repo.get(old.id)).toBeNull()
    expect(await repo.get(fresh.id)).not.toBeNull()
  })

  it("getMany returns the tasks it was asked for", async () => {
    const { repo, owner, add } = await setup()
    const first = await add(owner.id)
    await add(owner.id)
    const third = await add(owner.id)
    const tasks = await repo.getMany([first.id, third.id])
    expect(tasks.map((t) => t.id).sort()).toEqual([first.id, third.id].sort())
    expect(await repo.getMany([])).toEqual([])
  })

  it("failOpen fails the job's unfinished tasks and keeps finished ones", async () => {
    const { repo, owner, job, add } = await setup()
    const done = await add(owner.id)
    await repo.claim(owner.id, 1)
    const result = { status: 200, headers: {}, body: "" }
    await repo.finish(done.id, owner.id, { result })
    const claimed = await add(owner.id)
    await repo.claim(owner.id, 1)
    const pending = await add(owner.id)

    await repo.failOpen(job.id, "gone")

    expect(await repo.get(done.id)).toMatchObject({ status: "done" })
    for (const task of [claimed, pending]) {
      expect(await repo.get(task.id)).toMatchObject({
        status: "failed",
        error: "gone",
      })
    }
    expect(await repo.claim(owner.id, 10)).toEqual([])
  })
})
