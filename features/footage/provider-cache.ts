import "server-only"

import { createHash } from "node:crypto"

import { now, type Db } from "@/lib/db"
import { logger } from "@/lib/logger"

import { FOOTAGE } from "./config"
import { providerCacheRepository } from "./repository"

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

// Postgres jsonb refuses \u0000, which provider text can carry.
export function withoutNul(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\0", "")
  if (Array.isArray(value)) return value.map(withoutNul)
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name.replaceAll("\0", ""),
        withoutNul(item),
      ])
    )
  }
  return value
}

// A database error's message can quote the query's params, so only its name is logged.
function skipped(provider: string, action: "read" | "write", error: unknown) {
  logger.warn(
    { provider, error: error instanceof Error ? error.name : typeof error },
    `provider cache ${action} failed, searching uncached`
  )
}

export function providerCache(db: Db): ProviderCache {
  const rows = providerCacheRepository(db)
  return {
    async get(provider, url) {
      try {
        return await rows.get(cacheKey(provider, url))
      } catch (error) {
        skipped(provider, "read", error)
        return undefined
      }
    },

    async set(provider, url, body) {
      try {
        await rows.put({
          key: cacheKey(provider, url),
          provider,
          body: withoutNul(body),
          expiresAt: new Date(now().getTime() + FOOTAGE.providerCacheMs),
        })
      } catch (error) {
        skipped(provider, "write", error)
      }
    },
  }
}
