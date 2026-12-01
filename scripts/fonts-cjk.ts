import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream } from "node:stream/web"
import { fileURLToPath } from "node:url"

import { SCRIPT_FONTS } from "../features/captions/styles"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const USER_AGENT = "NimbusFonts/1.0"

type PinnedFont = { file: string; url: string; sha256: string; bytes: number }

async function matches(file: string, font: PinnedFont) {
  const size = await stat(file).then(
    (s) => s.size,
    () => -1
  )
  if (size !== font.bytes) return false
  const hash = createHash("sha256")
  await pipeline(createReadStream(file), hash)
  return hash.digest("hex") === font.sha256
}

async function download(font: PinnedFont, target: string) {
  const partial = `${target}.part`
  try {
    const response = await fetch(font.url, {
      headers: { "User-Agent": USER_AGENT },
    })
    if (!response.ok || !response.body) {
      throw new Error(`${font.file}: download failed (${response.status})`)
    }
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream),
      createWriteStream(partial)
    )
    const { size } = await stat(partial)
    if (size !== font.bytes) {
      throw new Error(`${font.file}: expected ${font.bytes} bytes, got ${size}`)
    }
    if (!(await matches(partial, font))) {
      throw new Error(`${font.file}: checksum mismatch`)
    }
    await rename(partial, target)
  } finally {
    await rm(partial, { force: true })
  }
}

export async function installScriptFonts({
  dir = path.join(ROOT, "assets/fonts"),
  fonts = Object.values(SCRIPT_FONTS),
}: { dir?: string; fonts?: readonly PinnedFont[] } = {}) {
  await mkdir(dir, { recursive: true })
  const results: { file: string; status: "installed" | "skipped" }[] = []
  for (const font of fonts) {
    const target = path.join(dir, font.file)
    if (await matches(target, font)) {
      results.push({ file: font.file, status: "skipped" })
      continue
    }
    await download(font, target)
    results.push({ file: font.file, status: "installed" })
  }
  return results
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    for (const { file, status } of await installScriptFonts()) {
      console.log(`${file}: ${status}`)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
