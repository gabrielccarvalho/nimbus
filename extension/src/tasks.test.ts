import { describe, expect, it, vi } from "vitest"

import type { RelayTask } from "./protocol"
import { runTask } from "./tasks"

function fetchTask(request: Partial<RelayTask["request"]> = {}): RelayTask {
  return {
    id: "t1",
    kind: "fetch",
    request: {
      method: "POST",
      url: "https://youtubei.googleapis.com/youtubei/v1/player",
      headers: { "content-type": "application/json" },
      body: btoa('{"videoId":"x"}'),
      ...request,
    },
  } as RelayTask
}

describe("runTask", () => {
  it("fetches with credentials omit and base64-encodes the body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(new Uint8Array([0, 255, 104, 105]), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-encoding": "gzip",
            "content-length": "4",
            "x-kept": "yes",
          },
        })
    )
    const outcome = await runTask(fetchTask(), { fetch })

    expect(outcome).toEqual({
      result: {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "x-kept": "yes",
        },
        body: btoa(String.fromCharCode(0, 255, 104, 105)),
      },
    })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://youtubei.googleapis.com/youtubei/v1/player")
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      redirect: "follow",
    })
    expect(new Headers(init!.headers).get("content-type")).toBe(
      "application/json"
    )
    expect(new TextDecoder().decode(init!.body as Uint8Array)).toBe(
      '{"videoId":"x"}'
    )
  })

  it("sends no body when the request has none", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("ok"))
    await runTask(
      fetchTask({
        method: "GET",
        url: "https://www.youtube.com/watch?v=x",
        body: null,
      }),
      { fetch }
    )
    expect(fetch.mock.calls[0]![1]!.body).toBeUndefined()
  })

  it("reports an error for a disallowed host without fetching", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    for (const url of [
      "https://169.254.169.254/latest/meta-data",
      "http://www.youtube.com/",
      "https://heycamps.dev/api/extension/tasks",
    ]) {
      const outcome = await runTask(fetchTask({ url }), { fetch })
      expect(outcome).toEqual({ error: expect.stringContaining("not allowed") })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("refuses a response that was redirected off the allowlist", async () => {
    const response = new Response("hi")
    Object.defineProperty(response, "url", {
      value: "https://accounts.google.com/signin",
    })
    const outcome = await runTask(fetchTask(), {
      fetch: async () => response,
    })
    expect(outcome).toEqual({ error: expect.stringContaining("not allowed") })
  })

  it("skips a header the browser refuses instead of failing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("ok"))
    const outcome = await runTask(
      fetchTask({ headers: { "bad header": "x", accept: "*/*" } }),
      { fetch }
    )
    expect(outcome).toMatchObject({ result: { status: 200 } })
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get("accept")).toBe(
      "*/*"
    )
  })

  it("reports a network failure as an error", async () => {
    const outcome = await runTask(fetchTask(), {
      fetch: async () => {
        throw new TypeError("Failed to fetch")
      },
    })
    expect(outcome).toEqual({ error: "Failed to fetch" })
  })

  it("runs a transfer task and reports its parts", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (init?.method === "PUT")
        return new Response(null, { headers: { etag: '"e1"' } })
      const response = new Response(new Uint8Array(4), { status: 206 })
      Object.defineProperty(response, "url", { value: String(url) })
      return response
    })
    const outcome = await runTask(
      {
        id: "t2",
        kind: "transfer",
        request: {
          url: "https://rr1.googlevideo.com/videoplayback",
          bytes: 4,
          partSize: 8,
          parts: [
            { partNumber: 1, url: "https://a.r2.cloudflarestorage.com/b/k" },
          ],
        },
      },
      { fetch, sleep: async () => {} }
    )
    expect(outcome).toEqual({
      result: { parts: [{ partNumber: 1, etag: '"e1"' }] },
    })
  })
})
