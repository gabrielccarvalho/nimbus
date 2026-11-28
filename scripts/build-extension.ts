import { createWriteStream } from "node:fs"
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"
import yazl from "yazl"

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../extension"
)
const dist = path.join(root, "dist")
const ZIP_MTIME = new Date("2026-01-01T00:00:00Z")

type Manifest = Record<string, unknown> & {
  browser_specific_settings?: unknown
  minimum_chrome_version?: string
}

function forBrowser(manifest: Manifest, browser: "chrome" | "firefox") {
  const { browser_specific_settings, minimum_chrome_version, ...common } =
    manifest
  return browser === "chrome"
    ? {
        ...common,
        minimum_chrome_version,
        background: { service_worker: "background.js" },
      }
    : {
        ...common,
        browser_specific_settings,
        background: { scripts: ["background.js"] },
      }
}

async function files(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name)
  )) {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory())
      found.push(...(await files(path.join(dir, entry.name), `${name}/`)))
    else found.push(name)
  }
  return found
}

async function zip(dir: string, out: string) {
  const file = new yazl.ZipFile()
  for (const name of await files(dir))
    file.addBuffer(await readFile(path.join(dir, name)), name, {
      mtime: ZIP_MTIME,
    })
  file.end()
  await pipeline(file.outputStream, createWriteStream(out))
}

const manifest = JSON.parse(
  await readFile(path.join(root, "manifest.json"), "utf8")
) as Manifest

await rm(dist, { recursive: true, force: true })
for (const browser of ["chrome", "firefox"] as const) {
  const outdir = path.join(dist, browser)
  await mkdir(outdir, { recursive: true })
  await build({
    entryPoints: {
      background: path.join(root, "src/background.ts"),
      content: path.join(root, "src/content.ts"),
    },
    outdir,
    bundle: true,
    format: "iife",
    target: ["chrome120", "firefox140"],
    legalComments: "none",
    logLevel: "warning",
  })
  await cp(path.join(root, "icons"), path.join(outdir, "icons"), {
    recursive: true,
  })
  await writeFile(
    path.join(outdir, "manifest.json"),
    `${JSON.stringify(forBrowser(manifest, browser), null, 2)}\n`
  )
  await zip(outdir, path.join(dist, `nimbus-${browser}.zip`))
  console.log(`extension/dist/nimbus-${browser}.zip`)
}
