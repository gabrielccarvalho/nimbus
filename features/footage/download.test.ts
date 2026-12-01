import { existsSync } from "node:fs"
import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { http, HttpResponse } from "msw"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { server } from "@/tests/utils/msw"

import { downloadFile } from "./download"

let file = ""

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
beforeEach(async () => {
  file = path.join(await mkdtemp(path.join(os.tmpdir(), "download-")), "a.mp4")
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const redirect = (location: string) =>
  new HttpResponse(null, { status: 302, headers: { location } })

const video = (body: BodyInit = "video bytes", type = "video/mp4") =>
  new HttpResponse(body, { headers: { "content-type": type } })

const input = (
  overrides: Partial<Parameters<typeof downloadFile>[0]> = {}
): Parameters<typeof downloadFile>[0] => ({
  url: "https://cdn.pixabay.com/a.mp4",
  hosts: ["pixabay.com", "cdn.pixabay.com"],
  file,
  accept: "video",
  maxBytes: 1_000,
  provider: "pixabay",
  ...overrides,
})

describe("downloadFile", () => {
  it("refuses a redirect to a host off the list and removes the partial file", async () => {
    server.use(
      http.get("https://cdn.pixabay.com/a.mp4", () =>
        redirect("https://evil.example/a.mp4")
      )
    )
    await expect(
      downloadFile(input({ hosts: ["cdn.pixabay.com"] }))
    ).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "This file link points somewhere we won't open",
      details: { provider: "pixabay", host: "evil.example" },
    })
    expect(existsSync(file)).toBe(false)
  })

  it("follows a redirect between listed hosts", async () => {
    server.use(
      http.get("https://pixabay.com/a.mp4", () =>
        redirect("https://cdn.pixabay.com/a.mp4")
      ),
      http.get("https://cdn.pixabay.com/a.mp4", ({ request }) => {
        expect(request.headers.get("x-test")).toBe("1")
        return video()
      })
    )
    await downloadFile(
      input({ url: "https://pixabay.com/a.mp4", headers: { "x-test": "1" } })
    )
    expect(await readFile(file, "utf8")).toBe("video bytes")
  })

  it("refuses http, an unlisted host and a fourth redirect", async () => {
    await expect(
      downloadFile(input({ url: "http://cdn.pixabay.com/a.mp4" }))
    ).rejects.toMatchObject({
      code: "EXTERNAL",
      details: { host: "cdn.pixabay.com" },
    })
    await expect(
      downloadFile(input({ url: "https://evil.example/a.mp4" }))
    ).rejects.toMatchObject({
      code: "EXTERNAL",
      details: { host: "evil.example" },
    })
    server.use(
      http.get("https://cdn.pixabay.com/:n", ({ params }) =>
        redirect(`https://cdn.pixabay.com/${Number(params.n) + 1}`)
      )
    )
    await expect(
      downloadFile(input({ url: "https://cdn.pixabay.com/0" }))
    ).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "This file link points somewhere we won't open",
    })
    server.use(
      http.get("https://cdn.pixabay.com/:n", ({ params }) =>
        Number(params.n) < 3
          ? redirect(`https://cdn.pixabay.com/${Number(params.n) + 1}`)
          : video()
      )
    )
    await downloadFile(input({ url: "https://cdn.pixabay.com/0" }))
    expect(await readFile(file, "utf8")).toBe("video bytes")
  })

  it("refuses userinfo, a non-default port and an IP literal", async () => {
    for (const url of [
      "https://user:pass@cdn.pixabay.com/a.mp4",
      "https://user@cdn.pixabay.com/a.mp4",
      "https://cdn.pixabay.com:8443/a.mp4",
      "https://93.184.216.34/a.mp4",
      "https://[::1]/a.mp4",
    ]) {
      await expect(downloadFile(input({ url }))).rejects.toMatchObject({
        code: "EXTERNAL",
        message: "This file link points somewhere we won't open",
      })
    }
    server.use(
      http.get("https://cdn.pixabay.com/a.mp4", () =>
        redirect("https://user:pass@cdn.pixabay.com/b.mp4")
      )
    )
    await expect(downloadFile(input())).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "This file link points somewhere we won't open",
    })
    expect(existsSync(file)).toBe(false)
  })

  it("resolves a relative Location against the current hop", async () => {
    server.use(
      http.get("https://cdn.pixabay.com/a/b.mp4", () => redirect("../c.mp4")),
      http.get("https://cdn.pixabay.com/c.mp4", () => video())
    )
    await downloadFile(input({ url: "https://cdn.pixabay.com/a/b.mp4" }))
    expect(await readFile(file, "utf8")).toBe("video bytes")
  })

  it("refuses text/html with a 200", async () => {
    server.use(
      http.get("https://cdn.pixabay.com/a.mp4", () =>
        video("<html>", "text/html")
      )
    )
    await expect(downloadFile(input())).rejects.toMatchObject({
      code: "EXTERNAL",
      message: "The file isn't the kind we asked for",
    })
    expect(existsSync(file)).toBe(false)
  })

  it("refuses image/gif and image/svg+xml for accept image", async () => {
    for (const type of ["image/gif", "image/svg+xml", "video/mp4"]) {
      server.use(
        http.get("https://cdn.pixabay.com/a.jpg", () => video("x", type))
      )
      await expect(
        downloadFile(
          input({ url: "https://cdn.pixabay.com/a.jpg", accept: "image" })
        )
      ).rejects.toMatchObject({
        code: "EXTERNAL",
        message: "The file isn't the kind we asked for",
      })
    }
    for (const type of ["image/jpeg", "image/png; charset=binary"]) {
      server.use(
        http.get("https://cdn.pixabay.com/a.jpg", () => video("x", type))
      )
      await downloadFile(
        input({ url: "https://cdn.pixabay.com/a.jpg", accept: "image" })
      )
    }
  })

  it("refuses a declared length past maxBytes before reading", async () => {
    server.use(
      http.get(
        "https://cdn.pixabay.com/a.mp4",
        () =>
          new HttpResponse("x", {
            headers: { "content-type": "video/mp4", "content-length": "5000" },
          })
      )
    )
    await expect(downloadFile(input())).rejects.toMatchObject({
      code: "TOO_LARGE",
      message: "This file is too large to use",
    })
    expect(existsSync(file)).toBe(false)
  })

  it("stops a body without content-length past maxBytes", async () => {
    server.use(
      http.get("https://cdn.pixabay.com/a.mp4", () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < 4; i++) controller.enqueue(new Uint8Array(400))
            controller.close()
          },
        })
        return new HttpResponse(stream, {
          headers: { "content-type": "video/mp4" },
        })
      })
    )
    await expect(downloadFile(input())).rejects.toMatchObject({
      code: "TOO_LARGE",
    })
    expect(existsSync(file)).toBe(false)
  })

  it("answers a failed response as EXTERNAL", async () => {
    server.use(
      http.get(
        "https://cdn.pixabay.com/a.mp4",
        () => new HttpResponse(null, { status: 404 })
      )
    )
    await expect(downloadFile(input())).rejects.toMatchObject({
      code: "EXTERNAL",
      details: { provider: "pixabay", status: 404 },
    })
    expect(existsSync(file)).toBe(false)
  })

  it("maps an abort to CANCELLED", async () => {
    server.use(http.get("https://cdn.pixabay.com/a.mp4", () => video()))
    const controller = new AbortController()
    controller.abort()
    await expect(
      downloadFile(input({ signal: controller.signal }))
    ).rejects.toMatchObject({
      code: "CANCELLED",
      message: "The download was cancelled",
    })
    expect(existsSync(file)).toBe(false)
  })

  it("maps an abort during the body to CANCELLED and removes the partial file", async () => {
    const controller = new AbortController()
    server.use(
      http.get("https://cdn.pixabay.com/a.mp4", () => {
        const stream = new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new Uint8Array(10))
          },
          async pull() {
            await new Promise((resolve) => setTimeout(resolve, 20))
            controller.abort()
          },
        })
        return new HttpResponse(stream, {
          headers: { "content-type": "video/mp4" },
        })
      })
    )
    await expect(
      downloadFile(input({ signal: controller.signal }))
    ).rejects.toMatchObject({ code: "CANCELLED" })
    expect(existsSync(file)).toBe(false)
  })
})
