import { describe, expect, it } from "vitest"

import { isAllowed } from "./allowlist"

const NIMBUS = "https://heycamps.dev"

describe("isAllowed", () => {
  it("refuses 169.254.169.254 and other hosts", () => {
    for (const url of [
      "https://169.254.169.254/",
      "http://www.youtube.com/",
      "https://evilyoutube.com/",
      "https://youtube.com.evil.net/",
      "https://foo.youtubei.googleapis.com/",
      "https://localhost/",
      "https://user:pass@www.youtube.com/",
      "https://www.youtube.com:8443/",
      "not a url",
    ])
      expect(isAllowed(url, "fetch", NIMBUS), url).toBe(false)
  })

  it("lets fetch tasks reach the YouTube hosts only", () => {
    for (const url of [
      "https://youtube.com/watch?v=x",
      "https://www.youtube.com/watch?v=x",
      "https://m.youtube.com/",
      "https://rr1---sn-abc.googlevideo.com/videoplayback",
      "https://i.ytimg.com/vi/x/hq.jpg",
      "https://youtubei.googleapis.com/youtubei/v1/player",
    ])
      expect(isAllowed(url, "fetch", NIMBUS), url).toBe(true)
    expect(
      isAllowed(
        "https://bucket.abc.r2.cloudflarestorage.com/k",
        "fetch",
        NIMBUS
      )
    ).toBe(false)
    expect(isAllowed(`${NIMBUS}/api/x`, "fetch", NIMBUS)).toBe(false)
  })

  it("downloads from googlevideo and uploads to R2 only", () => {
    const video = "https://rr1---sn-abc.googlevideo.com/videoplayback"
    const part = "https://abc.r2.cloudflarestorage.com/bucket/key?partNumber=1"
    expect(isAllowed(video, "download", NIMBUS)).toBe(true)
    expect(isAllowed("https://www.youtube.com/", "download", NIMBUS)).toBe(
      false
    )
    expect(isAllowed(part, "upload", NIMBUS)).toBe(true)
    expect(isAllowed(video, "upload", NIMBUS)).toBe(false)
    expect(
      isAllowed("https://r2.cloudflarestorage.com.evil.net/", "upload", NIMBUS)
    ).toBe(false)
  })

  it("allows the paired Nimbus origin, over http only on localhost", () => {
    expect(isAllowed(`${NIMBUS}/api/extension/tasks`, "nimbus", NIMBUS)).toBe(
      true
    )
    expect(
      isAllowed(
        "http://localhost:3000/api/extension/tasks",
        "nimbus",
        "http://localhost:3000"
      )
    ).toBe(true)
    expect(
      isAllowed("http://localhost:3000/api/extension/tasks", "nimbus", NIMBUS)
    ).toBe(false)
    expect(
      isAllowed("https://evil.dev/api", "nimbus", "https://evil.dev")
    ).toBe(false)
    expect(
      isAllowed("http://heycamps.dev/api", "nimbus", "http://heycamps.dev")
    ).toBe(false)
  })
})
