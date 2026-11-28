import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

import type { Db } from "@/lib/db"
import { AppError, toAppError } from "@/lib/errors"

import { relayRepository } from "./repository"
import type {
  RelayRequest,
  RelayResponse,
  RelayTask,
  RelayTaskKind,
  TransferRequest,
  TransferResult,
} from "./schema"

export const RELAY_UNAVAILABLE =
  "Open Nimbus in a browser with the Nimbus extension installed, then try again."

export const relayUnavailable = (details?: Record<string, unknown>) =>
  new AppError("DEPENDENCY_MISSING", RELAY_UNAVAILABLE, { details })

export type RelayTiming = {
  firstPickupMs: number
  pendingMs: number
  fetchMs: number
  transferMs: number
  pollMs: number
}

export const RELAY_TIMING: RelayTiming = {
  firstPickupMs: 600_000,
  pendingMs: 120_000,
  fetchMs: 60_000,
  transferMs: 300_000,
  pollMs: 300,
}

const MIN_TRANSFER_BYTES_PER_SECOND = 256 * 1024

type Waiter = {
  limitMs: number
  since: number
  claimedAt: number | null
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
}

export class RelaySession {
  readonly signal: AbortSignal
  failure: AppError | undefined
  private readonly controller = new AbortController()
  private readonly repo
  private readonly waiters = new Map<string, Waiter>()
  private startedAt: number | null = null
  private lastActivity = 0
  private claimed = false
  private polling = false
  private closed = false
  private failing: Promise<void> | undefined

  constructor(
    private readonly options: {
      db: Db
      jobId: string
      userId: string
      timing: RelayTiming
      signal?: AbortSignal
      onWaiting?: (waiting: boolean) => void
    }
  ) {
    this.repo = relayRepository(options.db)
    this.signal = options.signal
      ? AbortSignal.any([options.signal, this.controller.signal])
      : this.controller.signal
  }

  fetch(request: RelayRequest, signal?: AbortSignal) {
    return this.run(
      "fetch",
      request,
      this.options.timing.fetchMs,
      signal
    ) as Promise<RelayResponse>
  }

  transfer(request: TransferRequest) {
    const limitMs = Math.max(
      this.options.timing.transferMs,
      (request.partSize / MIN_TRANSFER_BYTES_PER_SECOND) * 1000
    )
    return this.run("transfer", request, limitMs) as Promise<TransferResult>
  }

  private async run(
    kind: RelayTaskKind,
    request: RelayRequest | TransferRequest,
    limitMs: number,
    signal?: AbortSignal
  ) {
    if (this.failure) throw this.failure
    if (this.startedAt === null) {
      this.startedAt = Date.now()
      this.options.onWaiting?.(true)
    }
    const task = await this.repo.create({
      jobId: this.options.jobId,
      userId: this.options.userId,
      kind,
      request,
    })
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure)
      this.waiters.set(task.id, {
        limitMs,
        since: Date.now(),
        claimedAt: null,
        resolve,
        reject,
      })
      signal?.addEventListener(
        "abort",
        () => {
          if (this.waiters.delete(task.id)) reject(signal.reason)
        },
        { once: true }
      )
      if (!this.polling) void this.poll()
    })
  }

  private async poll() {
    this.polling = true
    try {
      while (this.waiters.size) {
        await sleep(this.options.timing.pollMs, undefined, {
          signal: this.signal,
        })
        this.check(await this.repo.getMany([...this.waiters.keys()]))
      }
    } catch (error) {
      if (this.closed) return
      void this.fail(
        this.signal.aborted
          ? new AppError("CANCELLED", "Download was cancelled")
          : toAppError(error)
      )
    } finally {
      this.polling = false
    }
  }

  private check(tasks: RelayTask[]) {
    const { timing } = this.options
    const now = Date.now()
    const byId = new Map(tasks.map((task) => [task.id, task]))
    let inFlight = 0
    for (const [id, waiter] of this.waiters) {
      const status = byId.get(id)?.status
      if (status === "claimed" || status === "done") {
        if (waiter.claimedAt === null) {
          waiter.claimedAt = now
          this.lastActivity = now
        }
        if (!this.claimed) {
          this.claimed = true
          this.options.onWaiting?.(false)
        }
      }
      if (status === "claimed") inFlight++
    }
    for (const [id, waiter] of this.waiters) {
      const task = byId.get(id)
      if (!task || task.status === "failed") {
        return void this.fail(relayUnavailable({ taskError: task?.error }))
      }
      if (task.status === "done") {
        this.waiters.delete(id)
        this.lastActivity = now
        waiter.resolve(task.result)
        continue
      }
      const stale =
        task.status === "claimed"
          ? now - waiter.claimedAt! > waiter.limitMs
          : !this.claimed
            ? now - this.startedAt! > timing.firstPickupMs
            : inFlight === 0 &&
              now - Math.max(waiter.since, this.lastActivity) > timing.pendingMs
      if (stale) return void this.fail(relayUnavailable())
    }
  }

  fail(error: AppError) {
    this.failing ??= (async () => {
      this.failure = error
      this.controller.abort(error)
      for (const waiter of this.waiters.values()) waiter.reject(error)
      this.waiters.clear()
      await this.repo
        .failOpen(this.options.jobId, error.message)
        .catch(() => undefined)
    })()
    return this.failing
  }

  async close() {
    this.closed = true
    if (this.waiters.size) await this.fail(relayUnavailable())
    this.controller.abort()
    await this.failing
  }
}
