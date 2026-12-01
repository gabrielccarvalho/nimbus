import "server-only"

import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { runFfmpeg } from "../render/ffmpeg-runner"

const cache = new Map<string, Promise<Buffer>>()

async function render(width: number, height: number) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nimbus-fake-jpeg-"))
  try {
    const output = path.join(dir, "still.jpg")
    await runFfmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=c=0x1e3a5f:s=${width}x${height}`,
      "-frames:v",
      "1",
      output,
    ])
    return await readFile(output)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function fakeJpeg(width: number, height: number) {
  const key = `${width}x${height}`
  let jpeg = cache.get(key)
  if (!jpeg) {
    jpeg = render(width, height)
    cache.set(key, jpeg)
    jpeg.catch(() => cache.delete(key))
  }
  return jpeg
}
