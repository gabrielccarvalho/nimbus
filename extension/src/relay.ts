import { NIMBUS_ORIGINS } from "./allowlist"
import type { PollAnswer, RelayTask } from "./protocol"
import { runTask } from "./tasks"

const PAGE_PING_TTL_MS = 2 * 60_000
const MAX_CONCURRENT = 4
const RETRY_MS = 5000
const RESULT_RETRIES = 3
const RESULT_RETRY_MS = 1000

export type RelayState = {
  token: string | null
  origin: string | null
  pageAt: number | null
  serverPending: boolean
}

export type RelayDeps = {
  fetch: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  load?: () => Promise<Partial<RelayState> | undefined>
  save?: (state: RelayState) => void | Promise<void>
  onActive?: (active: boolean) => void
}

class Unpaired extends Error {}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function createRelay(deps: RelayDeps) {
  const { fetch, now = Date.now, sleep = wait } = deps
  let state: RelayState = {
    token: null,
    origin: null,
    pageAt: null,
    serverPending: false,
  }
  let running: Promise<void> | null = null
  const ready = Promise.resolve()
    .then(() => deps.load?.())
    .then((saved) => {
      state = { ...state, ...saved }
    })
    .catch(() => {})

  async function persist() {
    try {
      await deps.save?.({ ...state })
    } catch {
      // Losing the saved copy only costs a restart until the page pings again.
    }
  }

  function shouldPoll() {
    if (!state.token || !state.origin) return false
    return (
      state.serverPending ||
      (state.pageAt !== null && now() - state.pageAt < PAGE_PING_TTL_MS)
    )
  }

  async function call(token: string, url: string, init: RequestInit = {}) {
    const response = await fetch(url, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 401) throw new Unpaired()
    if (!response.ok) throw new Error(`Nimbus answered ${response.status}`)
    return response
  }

  async function settle(task: RelayTask, token: string, origin: string) {
    const outcome = await runTask(task, { fetch, sleep })
    for (let attempt = 0; ; attempt++) {
      try {
        await call(
          token,
          `${origin}/api/extension/tasks/${encodeURIComponent(task.id)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(outcome),
          }
        )
        return
      } catch (error) {
        if (error instanceof Unpaired || attempt === RESULT_RETRIES) throw error
        await sleep(RESULT_RETRY_MS * (attempt + 1))
      }
    }
  }

  function unpair(token: string) {
    if (state.token === token)
      state = { ...state, token: null, serverPending: false }
  }

  async function loop() {
    deps.onActive?.(true)
    const active = new Set<Promise<void>>()
    let unpaired = false
    try {
      while (!unpaired && shouldPoll()) {
        if (active.size >= MAX_CONCURRENT) {
          await Promise.race(active)
          continue
        }
        const token = state.token!
        const origin = state.origin!
        let answer: PollAnswer
        try {
          const response = await call(
            token,
            `${origin}/api/extension/tasks?limit=${MAX_CONCURRENT - active.size}`
          )
          answer = (await response.json()) as PollAnswer
          if (!Array.isArray(answer.tasks)) throw new Error("Bad answer")
        } catch (error) {
          if (error instanceof Unpaired) {
            unpair(token)
            break
          }
          state = { ...state, serverPending: false }
          await persist()
          await sleep(RETRY_MS)
          continue
        }
        state = { ...state, serverPending: answer.pending === true }
        await persist()
        for (const task of answer.tasks) {
          const run: Promise<void> = settle(task, token, origin)
            .catch((error: unknown) => {
              if (!(error instanceof Unpaired)) return
              unpaired = true
              unpair(token)
            })
            .finally(() => active.delete(run))
          active.add(run)
        }
      }
      await Promise.all(active)
    } finally {
      await persist()
      deps.onActive?.(false)
    }
  }

  async function wake() {
    await ready
    if (!running && shouldPoll())
      running = loop().finally(() => {
        running = null
      })
    return running ?? undefined
  }

  return {
    wake,
    paired: () => state.token !== null,
    async pair(token: string, origin: string) {
      await ready
      if (!token || !NIMBUS_ORIGINS.includes(origin)) return false
      state = {
        ...state,
        token,
        origin,
        serverPending: state.origin === origin && state.serverPending,
      }
      await persist()
      void wake()
      return true
    },
    async pending(pending: boolean, origin: string) {
      const at = now()
      await ready
      if (!NIMBUS_ORIGINS.includes(origin)) return
      if (state.origin && state.origin !== origin) return
      state = { ...state, pageAt: pending ? at : null }
      await persist()
      void wake()
    },
  }
}
