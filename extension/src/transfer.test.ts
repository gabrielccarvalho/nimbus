import { describe, expect, it, vi } from "vitest"

import type { TransferRequest } from "./protocol"
import { partRange, transfer } from "./transfer"

const VIDEO = "https://rr1---sn-abc.googlevideo.com/videoplayback?id=1"
const MiB = 1024 * 1024

function request(overrides: Partial<TransferRequest> = {}): TransferRequest {
  return {
    url: VIDEO,
    bytes: 12 * MiB,
    partSize: 5 * MiB,
    parts: [
      { partNumber: 1, url: "https://a.r2.cloudflarestorage.com/b/k?n=1" },
    ],
    ...overrides,
  }
}

function rangeLength(init: RequestInit | undefined) {
  const match = new Headers(init?.headers)
    .get("range")!
    .match(/^bytes=(\d+)-(\d+)$/)!
  return Number(match[2]) - Number(match[1]) + 1
}

function video(body: BodyInit, url = VIDEO) {
  const response = new Response(body, { status: 206 })
  Object.defineProperty(response, "url", { value: url })
  return response
}

function fakeStorage() {
  return vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "PUT")
      return new Response(null, {
        headers: {
          etag: `"etag-${new URL(String(url)).searchParams.get("n")}"`,
        },
      })
    return video(new Uint8Array(rangeLength(init)))
  })
}

const noSleep = async () => {}

describe("partRange", () => {
  it("cuts the last part short at the end of the file", () => {
    expect(partRange(1, 5 * MiB, 12 * MiB)).toEqual({
      start: 0,
      end: 5 * MiB - 1,
    })
    expect(partRange(2, 5 * MiB, 12 * MiB)).toEqual({
      start: 5 * MiB,
      end: 10 * MiB - 1,
    })
    expect(partRange(3, 5 * MiB, 12 * MiB)).toEqual({
      start: 10 * MiB,
      end: 12 * MiB - 1,
    })
  })
})

describe("transfer", () => {
  it("downloads the part's byte range and PUTs it to the part URL", async () => {
    const fetch = fakeStorage()
    await transfer(
      request({
        parts: [
          { partNumber: 3, url: "https://a.r2.cloudflarestorage.com/b/k?n=3" },
        ],
      }),
      { fetch, sleep: noSleep }
    )

    const [getUrl, get] = fetch.mock.calls[0]!
    expect(getUrl).toBe(VIDEO)
    expect(get).toMatchObject({ credentials: "omit" })
    expect(new Headers(get!.headers).get("range")).toBe(
      `bytes=${10 * MiB}-${12 * MiB - 1}`
    )
    const [putUrl, put] = fetch.mock.calls[1]!
    expect(putUrl).toBe("https://a.r2.cloudflarestorage.com/b/k?n=3")
    expect(put).toMatchObject({
      method: "PUT",
      credentials: "omit",
      redirect: "error",
    })
    expect((put!.body as Uint8Array).byteLength).toBe(2 * MiB)
  })

  it("downloads a large part in ranges of at most 10 MiB and PUTs it once", async () => {
    const fetch = fakeStorage()
    await transfer(
      request({
        bytes: 40 * MiB,
        partSize: 16 * MiB,
        parts: [
          { partNumber: 2, url: "https://a.r2.cloudflarestorage.com/b/k?n=2" },
        ],
      }),
      { fetch, sleep: noSleep }
    )

    const ranges = fetch.mock.calls
      .filter(([, init]) => init?.method !== "PUT")
      .map(([, init]) => new Headers(init!.headers).get("range"))
    expect(ranges).toEqual([
      `bytes=${16 * MiB}-${26 * MiB - 1}`,
      `bytes=${26 * MiB}-${32 * MiB - 1}`,
    ])
    const puts = fetch.mock.calls.filter(([, init]) => init?.method === "PUT")
    expect(puts).toHaveLength(1)
    expect((puts[0]![1]!.body as Uint8Array).byteLength).toBe(16 * MiB)
  })

  it("checks every range's length and final host", async () => {
    const big = request({ bytes: 16 * MiB, partSize: 16 * MiB })
    let gets = 0
    const short = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      if (init?.method === "PUT") return new Response(null)
      gets += 1
      return video(new Uint8Array(rangeLength(init) - (gets % 2 === 0 ? 1 : 0)))
    })
    await expect(
      transfer(big, { fetch: short, sleep: noSleep })
    ).rejects.toThrow(`expected ${6 * MiB} bytes, got ${6 * MiB - 1}`)

    gets = 0
    const redirected = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      gets += 1
      return video(
        new Uint8Array(rangeLength(init)),
        gets % 2 === 0 ? "https://169.254.169.254/x" : VIDEO
      )
    })
    await expect(
      transfer(big, { fetch: redirected, sleep: noSleep })
    ).rejects.toThrow(/not allowed/)
    expect(
      redirected.mock.calls.some(([, init]) => init?.method === "PUT")
    ).toBe(false)
  })

  it("reports ETags in part order", async () => {
    const result = await transfer(
      request({
        parts: [2, 1, 3].map((n) => ({
          partNumber: n,
          url: `https://a.r2.cloudflarestorage.com/b/k?n=${n}`,
        })),
      }),
      { fetch: fakeStorage(), sleep: noSleep }
    )
    expect(result).toEqual({
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ],
    })
  })

  it("retries a failed part three times then fails", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("nope", { status: 503 })
    )
    await expect(
      transfer(request(), { fetch, sleep: noSleep })
    ).rejects.toThrow(/part 1/)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it("recovers when a retry succeeds", async () => {
    const storage = fakeStorage()
    let calls = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      calls += 1
      if (calls === 1) throw new TypeError("Failed to fetch")
      return storage(url, init)
    })
    const result = await transfer(request(), { fetch, sleep: noSleep })
    expect(result.parts).toEqual([{ partNumber: 1, etag: '"etag-1"' }])
  })

  it("retries when the download is shorter than the range", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      video(new Uint8Array(10))
    )
    await expect(
      transfer(request(), { fetch, sleep: noSleep })
    ).rejects.toThrow(/expected 5242880 bytes, got 10/)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it("fails when storage answers without an ETag", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
      init?.method === "PUT"
        ? new Response(null)
        : video(new Uint8Array(rangeLength(init)))
    )
    await expect(
      transfer(request(), { fetch, sleep: noSleep })
    ).rejects.toThrow(/ETag/)
  })

  it("refuses a source or part URL off the allowlist without fetching", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(
      transfer(request({ url: "https://169.254.169.254/" }), {
        fetch,
        sleep: noSleep,
      })
    ).rejects.toThrow(/not allowed/)
    await expect(
      transfer(
        request({
          parts: [{ partNumber: 1, url: "https://evil.example/upload" }],
        }),
        { fetch, sleep: noSleep }
      )
    ).rejects.toThrow(/not allowed/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("fails a part whose download redirected off the allowlist without uploading", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
      video(new Uint8Array(rangeLength(init)), "https://169.254.169.254/x")
    )
    await expect(
      transfer(request(), { fetch, sleep: noSleep })
    ).rejects.toThrow(/not allowed/)
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(
      false
    )
  })

  it("refuses a part past the end of the file", async () => {
    await expect(
      transfer(
        request({
          parts: [
            { partNumber: 4, url: "https://a.r2.cloudflarestorage.com/b/k" },
          ],
        }),
        { fetch: fakeStorage(), sleep: noSleep }
      )
    ).rejects.toThrow(/part 4/)
  })
})
