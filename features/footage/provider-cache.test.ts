import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Db } from "@/lib/db"
import { providerCache as table } from "@/lib/db/schema"
import { testDb } from "@/tests/utils/test-env"

import { FOOTAGE } from "./config"
import { providerCache } from "./provider-cache"

let db: Db

beforeEach(async () => {
  db = await testDb()
  await db.delete(table)
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"))
})
afterEach(() => {
  vi.useRealTimers()
})

const search = (key: string, extra = "") =>
  new URL(
    `https://pixabay.com/api/videos/?key=${key}&q=rain&per_page=10${extra}`
  )

describe("providerCache", () => {
  it("keys without the API key", async () => {
    const cache = providerCache(db)
    await cache.set("pixabay", search("a"), { hits: [1] })
    expect(await cache.get("pixabay", search("b"))).toEqual({ hits: [1] })
    const rows = await db.select().from(table)
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain("key=a")
    expect(rows[0]!.key).toMatch(/^[0-9a-f]{64}$/)
  })

  it("ignores the order of the parameters and tells providers apart", async () => {
    const cache = providerCache(db)
    await cache.set("pixabay", search("a"), { hits: [1] })
    expect(
      await cache.get(
        "pixabay",
        new URL("https://pixabay.com/api/videos/?per_page=10&q=rain&key=c")
      )
    ).toEqual({ hits: [1] })
    expect(await cache.get("pexels", search("a"))).toBeUndefined()
    expect(await cache.get("pixabay", search("a", "&page=2"))).toBeUndefined()
  })

  it("replaces a row on a second set", async () => {
    const cache = providerCache(db)
    await cache.set("pixabay", search("a"), { hits: [1] })
    await cache.set("pixabay", search("a"), { hits: [2] })
    expect(await cache.get("pixabay", search("a"))).toEqual({ hits: [2] })
  })

  it("misses after 24 h", async () => {
    const cache = providerCache(db)
    await cache.set("pixabay", search("a"), { hits: [1] })
    vi.setSystemTime(Date.now() + FOOTAGE.providerCacheMs - 1)
    expect(await cache.get("pixabay", search("a"))).toEqual({ hits: [1] })
    vi.setSystemTime(Date.now() + 2)
    expect(await cache.get("pixabay", search("a"))).toBeUndefined()
  })

  it("sweeps expired rows only", async () => {
    const cache = providerCache(db)
    await cache.set("pixabay", search("a"), { hits: [1] })
    vi.setSystemTime(Date.now() + FOOTAGE.providerCacheMs / 2)
    await cache.set("pixabay", search("a", "&page=2"), { hits: [2] })
    vi.setSystemTime(Date.now() + FOOTAGE.providerCacheMs / 2 + 1)
    expect(await cache.sweep()).toBe(1)
    expect(await cache.get("pixabay", search("a", "&page=2"))).toEqual({
      hits: [2],
    })
  })
})
