import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { resetEnvCache } from "@/lib/env"

import { getStorage, isServableKey, storageKeys } from "./index"
import { LocalStorage } from "./local"
import { S3Storage } from "./s3"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvCache()
})

describe("getStorage", () => {
  it("uses the local driver by default", () => {
    vi.stubEnv("STORAGE_BACKEND", "")
    vi.stubEnv("DATA_DIR", path.join(os.tmpdir(), "nimbus-storage-index"))
    resetEnvCache()
    expect(getStorage()).toBeInstanceOf(LocalStorage)
  })

  it("uses S3 when STORAGE_BACKEND=s3", () => {
    vi.stubEnv("STORAGE_BACKEND", "s3")
    vi.stubEnv("S3_ENDPOINT", "http://localhost:9010")
    vi.stubEnv("S3_BUCKET", "nimbus")
    vi.stubEnv("S3_ACCESS_KEY_ID", "key")
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "secret")
    resetEnvCache()
    expect(getStorage()).toBeInstanceOf(S3Storage)
  })
})

describe("isServableKey", () => {
  it("serves a project's media and its voiceover", () => {
    expect(storageKeys.voiceover("p1", 1)).toBe(
      "projects/p1/media/voiceover-1.m4a"
    )
    expect(storageKeys.media("p1", "footage-x.mp4")).toBe(
      "projects/p1/media/footage-x.mp4"
    )
    expect(isServableKey("projects/p1/voiceover-1.m4a")).toBe(true)
    expect(isServableKey("projects/p1/media/voiceover-1.m4a")).toBe(true)
    expect(isServableKey("projects/p1/media/footage-x.mp4")).toBe(true)
    expect(isServableKey("projects/p1/media/still-x.jpg")).toBe(true)
    expect(isServableKey("projects/p1/media/../source.mp4")).toBe(false)
    expect(isServableKey("projects/p1/renders/edit-1.mp4")).toBe(true)
    expect(isServableKey("projects/p1/../p2/voiceover-1.m4a")).toBe(false)
    expect(isServableKey("music/w1/t1.m4a")).toBe(false)
  })
})
