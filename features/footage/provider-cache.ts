import "server-only"

import { createHash } from "node:crypto"

import { and, eq, gt, lte } from "drizzle-orm"

import { now, type Db } from "@/lib/db"
import { providerCache as table } from "@/lib/db/schema"

import { FOOTAGE } from "./config"

export type ProviderCache = {
  get(provider: string, url: URL): Promise<unknown | undefined>
  set(provider: string, url: URL, body: unknown): Promise<void>
}

function cacheKey(provider: string, url: URL) {
  const keyless = new URL(url)
  keyless.searchParams.delete("key")
  keyless.searchParams.sort()
  return createHash("sha256")
    .update(provider + keyless.toString())
    .digest("hex")
}

export function providerCache(db: Db) {
  return {
    async get(provider: string, url: URL): Promise<unknown | undefined> {
      const [row] = await db
        .select({ body: table.body })
        .from(table)
        .where(
          and(
            eq(table.key, cacheKey(provider, url)),
            gt(table.expiresAt, now())
          )
        )
      return row?.body
    },

    async set(provider: string, url: URL, body: unknown): Promise<void> {
      const key = cacheKey(provider, url)
      const expiresAt = new Date(now().getTime() + FOOTAGE.providerCacheMs)
      await db
        .insert(table)
        .values({ key, provider, body, expiresAt })
        .onConflictDoUpdate({ target: table.key, set: { body, expiresAt } })
    },

    async sweep(at = now()): Promise<number> {
      const rows = await db
        .delete(table)
        .where(lte(table.expiresAt, at))
        .returning({ key: table.key })
      return rows.length
    },
  } satisfies ProviderCache & { sweep(at?: Date): Promise<number> }
}
