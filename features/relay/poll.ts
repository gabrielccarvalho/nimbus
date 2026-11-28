import "server-only"

import { getDb } from "@/lib/db"

import { relayRepository } from "./repository"
import type { RelayTask } from "./schema"

const MAX_TASKS = 4

type PollOptions = { intervalMs?: number; deadlineMs?: number }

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
  { intervalMs = 1000, deadlineMs = 25_000 }: PollOptions = {}
): Promise<{ tasks: RelayTask[]; pending: boolean }> {
  const repo = relayRepository(getDb())
  const deadline = Date.now() + deadlineMs
  for (;;) {
    const tasks = await repo.claim(userId, MAX_TASKS)
    if (tasks.length > 0) return { tasks, pending: true }
    if (signal.aborted || Date.now() >= deadline) break
    await sleep(intervalMs, signal)
  }
  return { tasks: [], pending: await repo.hasPending(userId) }
}
