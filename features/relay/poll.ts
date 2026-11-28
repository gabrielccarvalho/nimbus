import "server-only"

import { getDb } from "@/lib/db"

import { relayRepository } from "./repository"
import type { RelayTask } from "./schema"

export const MAX_TASKS = 4

type PollOptions = { limit?: number; intervalMs?: number; deadlineMs?: number }

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
  })
}

export async function pollRelayTasks(
  userId: string,
  signal: AbortSignal,
  {
    limit = MAX_TASKS,
    intervalMs = 1000,
    deadlineMs = 25_000,
  }: PollOptions = {}
): Promise<{ tasks: RelayTask[]; pending: boolean }> {
  const repo = relayRepository(getDb())
  const deadline = Date.now() + deadlineMs
  while (!signal.aborted) {
    const tasks = await repo.claim(userId, limit)
    if (tasks.length > 0) return { tasks, pending: true }
    if (Date.now() >= deadline) break
    await sleep(intervalMs, signal)
  }
  return { tasks: [], pending: await repo.hasPending(userId) }
}
