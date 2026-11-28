import "server-only"

import { and, asc, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm"

import { newId, now, withTransaction, type Db } from "@/lib/db"
import { relayTasks } from "@/lib/db/schema"

import type {
  RelayRequest,
  RelayResponse,
  RelayTask,
  RelayTaskKind,
  TransferRequest,
  TransferResult,
} from "./schema"

export type CreateRelayTaskInput = {
  jobId: string
  userId: string
  kind: RelayTaskKind
  request: RelayRequest | TransferRequest
}

export type RelayOutcome =
  { result: RelayResponse | TransferResult } | { error: string }

export function relayRepository(db: Db) {
  return {
    async create(input: CreateRelayTaskInput): Promise<RelayTask> {
      const [row] = await db
        .insert(relayTasks)
        .values({ id: newId(), ...input })
        .returning()
      return row!
    },

    claim(userId: string, limit: number): Promise<RelayTask[]> {
      return withTransaction(db, async (tx) => {
        const next = await tx
          .select({ id: relayTasks.id })
          .from(relayTasks)
          .where(
            and(eq(relayTasks.userId, userId), eq(relayTasks.status, "pending"))
          )
          // A page fetch blocks yt-dlp; a transfer can wait behind it.
          .orderBy(
            desc(sql`${relayTasks.kind} = 'fetch'`),
            asc(relayTasks.createdAt)
          )
          .limit(limit)
          .for("update", { skipLocked: true })
        if (!next.length) return []
        const rows = await tx
          .update(relayTasks)
          .set({ status: "claimed", claimedAt: now() })
          .where(
            inArray(
              relayTasks.id,
              next.map((row) => row.id)
            )
          )
          .returning()
        return rows.sort(
          (a, b) =>
            Number(b.kind === "fetch") - Number(a.kind === "fetch") ||
            a.createdAt.getTime() - b.createdAt.getTime()
        )
      })
    },

    async finish(
      id: string,
      userId: string,
      outcome: RelayOutcome
    ): Promise<boolean> {
      const rows = await db
        .update(relayTasks)
        .set(
          "error" in outcome
            ? { status: "failed", error: outcome.error, finishedAt: now() }
            : { status: "done", result: outcome.result, finishedAt: now() }
        )
        .where(
          and(
            eq(relayTasks.id, id),
            eq(relayTasks.userId, userId),
            eq(relayTasks.status, "claimed")
          )
        )
        .returning({ id: relayTasks.id })
      return rows.length > 0
    },

    async get(id: string): Promise<RelayTask | null> {
      const [row] = await db
        .select()
        .from(relayTasks)
        .where(eq(relayTasks.id, id))
      return row ?? null
    },

    getMany(ids: readonly string[]): Promise<RelayTask[]> {
      if (!ids.length) return Promise.resolve([])
      return db
        .select()
        .from(relayTasks)
        .where(inArray(relayTasks.id, [...ids]))
    },

    async failOpen(jobId: string, error: string): Promise<void> {
      await db
        .update(relayTasks)
        .set({ status: "failed", error, finishedAt: now() })
        .where(
          and(
            eq(relayTasks.jobId, jobId),
            inArray(relayTasks.status, ["pending", "claimed"])
          )
        )
    },

    async hasPending(userId: string): Promise<boolean> {
      const [row] = await db
        .select({ one: sql<number>`1` })
        .from(relayTasks)
        .where(
          and(
            eq(relayTasks.userId, userId),
            inArray(relayTasks.status, ["pending", "claimed"])
          )
        )
        .limit(1)
      return row !== undefined
    },

    async activeSince(userId: string, since: Date): Promise<boolean> {
      const [row] = await db
        .select({ one: sql<number>`1` })
        .from(relayTasks)
        .where(
          and(
            eq(relayTasks.userId, userId),
            or(
              eq(relayTasks.status, "claimed"),
              gt(relayTasks.claimedAt, since),
              gt(relayTasks.finishedAt, since)
            )
          )
        )
        .limit(1)
      return row !== undefined
    },

    async deleteForJob(jobId: string): Promise<void> {
      await db.delete(relayTasks).where(eq(relayTasks.jobId, jobId))
    },

    async deleteOlderThan(before: Date): Promise<number> {
      const rows = await db
        .delete(relayTasks)
        .where(lt(relayTasks.createdAt, before))
        .returning({ id: relayTasks.id })
      return rows.length
    },
  }
}
