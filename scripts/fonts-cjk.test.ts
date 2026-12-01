import { createHash } from "node:crypto"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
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

import { installScriptFonts } from "./fonts-cjk"

const data = Buffer.from("not really a font")
const font = {
  file: "NotoSansJP-Bold.otf",
  url: "https://fonts.test/NotoSansJP-Bold.otf",
  sha256: createHash("sha256").update(data).digest("hex"),
  bytes: data.length,
}
let dir: string
let requests: Request[]

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nimbus-fonts-"))
  requests = []
})
afterEach(async () => {
  server.resetHandlers()
  await rm(dir, { recursive: true, force: true })
})
afterAll(() => server.close())

function serve(body: Buffer) {
  server.use(
    http.get(font.url, ({ request }) => {
      requests.push(request)
      return new HttpResponse(new Uint8Array(body))
    })
  )
}

describe("pnpm fonts:cjk", () => {
  it("downloads a pinned file with a generic User-Agent", async () => {
    serve(data)
    expect(await installScriptFonts({ dir, fonts: [font] })).toEqual([
      { file: font.file, status: "installed" },
    ])
    expect(await readFile(path.join(dir, font.file))).toEqual(data)
    expect(requests[0]!.headers.get("user-agent")).toBe("NimbusFonts/1.0")
  })

  it("refuses a file whose checksum doesn't match and removes it", async () => {
    serve(Buffer.from("not really a fonT"))
    await expect(installScriptFonts({ dir, fonts: [font] })).rejects.toThrow(
      /NotoSansJP-Bold\.otf: checksum mismatch/
    )
    expect(await readdir(dir)).toEqual([])
  })

  it("refuses a file of the wrong size and removes it", async () => {
    serve(Buffer.concat([data, data]))
    await expect(installScriptFonts({ dir, fonts: [font] })).rejects.toThrow(
      /NotoSansJP-Bold\.otf: expected 17 bytes, got 34/
    )
    expect(await readdir(dir)).toEqual([])
  })

  it("skips a file that is already installed", async () => {
    serve(data)
    await writeFile(path.join(dir, font.file), data)
    expect(await installScriptFonts({ dir, fonts: [font] })).toEqual([
      { file: font.file, status: "skipped" },
    ])
    expect(requests).toHaveLength(0)
  })

  it("replaces an installed file that doesn't match the pin", async () => {
    serve(data)
    await writeFile(path.join(dir, font.file), "old")
    expect(await installScriptFonts({ dir, fonts: [font] })).toEqual([
      { file: font.file, status: "installed" },
    ])
    expect(await readFile(path.join(dir, font.file))).toEqual(data)
  })

  it("fails on an HTTP error", async () => {
    server.use(
      http.get(font.url, () => new HttpResponse(null, { status: 404 }))
    )
    await expect(installScriptFonts({ dir, fonts: [font] })).rejects.toThrow(
      /NotoSansJP-Bold\.otf: download failed \(404\)/
    )
    expect(await readdir(dir)).toEqual([])
  })
})
