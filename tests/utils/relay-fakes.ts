import { readFileSync } from "node:fs"
import { chmod, writeFile } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { setTimeout as sleep } from "node:timers/promises"

import { relayRepository } from "@/features/relay/repository"
import type {
  RelayRequest,
  RelayTask,
  TransferRequest,
} from "@/features/relay/schema"
import type { Db } from "@/lib/db"
import type { StorageAdapter, UploadedPart } from "@/lib/storage/types"

export const VIDEO_URL = "https://rr1.googlevideo.com/videoplayback?itag=137"
export const AUDIO_URL = "https://rr1.googlevideo.com/videoplayback?itag=140"
export const COMBINED_URL = "https://rr1.googlevideo.com/videoplayback?itag=18"
export const YOUTUBE = "https://www.youtube.com/watch?v=abc"
export const SEARCH_URL = "https://www.youtube.com/results?search_query=gta"
export const CAPTIONS_URL = "https://www.youtube.com/api/timedtext?v=abc"
export const SEARCH_JSON = readFileSync(
  path.join(
    import.meta.dirname,
    "../../features/downloads/__fixtures__/ytsearch.json"
  ),
  "utf8"
)
const CAPTIONS_VTT =
  "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nRelayed opening\n"

// Through a proxy it fetches the page with curl and prints what the relay
// answered; without one it behaves like a direct yt-dlp.
export const STUB = `#!/bin/sh
echo "$*" >> "$CALLS"
proxy=""; out=""; prev=""; for a in "$@"; do [ "$prev" = "--proxy" ] && proxy="$a"; [ "$prev" = "--paths" ] && out="$a"; prev="$a"; done
case "$*" in
  *--proxy*relay-blocked*) echo "ERROR: [youtube] relay-blocked: Sign in to confirm you're not a bot" >&2; exit 1 ;;
  *--proxy*ytsearch*) curl -sfk --proxy "$proxy" "${SEARCH_URL}" || exit 1 ;;
  *--proxy*--write-subs*) curl -sfk --proxy "$proxy" -o "$out/captions.en.vtt" "${CAPTIONS_URL}" || exit 1 ;;
  *--proxy*--print*) curl -sfk --proxy "$proxy" "${YOUTUBE}&print=1" || exit 1 ;;
  *--proxy*) curl -sfk --proxy "$proxy" "${YOUTUBE}" || exit 1 ;;
  *blocked*) echo "ERROR: [youtube] blocked: Sign in to confirm you're not a bot" >&2; exit 1 ;;
  *) echo '{"id":"abc","title":"Direct","duration":60}' ;;
esac
`

export function memoryStorage(partSize = 64 * 1024) {
  const objects = new Map<string, Buffer>()
  const parts = new Map<string, Buffer>()
  const calls = {
    targets: [] as string[],
    completed: [] as string[],
    aborted: [] as string[],
    removed: [] as string[],
    partBytes: [] as Array<number | undefined>,
  }
  const storage = {
    async uploadTarget(
      key: string,
      { bytes, partBytes }: { bytes: number; partBytes?: number }
    ) {
      calls.targets.push(key)
      calls.partBytes.push(partBytes)
      return {
        kind: "multipart" as const,
        uploadId: `upload-${calls.targets.length}`,
        partSize,
        partCount: Math.max(1, Math.ceil(bytes / partSize)),
      }
    },
    async signUploadParts(
      _key: string,
      upload: { uploadId: string },
      numbers: readonly number[]
    ) {
      return numbers.map((partNumber) => ({
        partNumber,
        url: `memory://${upload.uploadId}/${partNumber}`,
      }))
    },
    async completeUpload(
      key: string,
      uploadId: string,
      list: readonly UploadedPart[]
    ) {
      const sorted = [...list].sort((a, b) => a.partNumber - b.partNumber)
      objects.set(
        key,
        Buffer.concat(
          sorted.map((p) => parts.get(`memory://${uploadId}/${p.partNumber}`)!)
        )
      )
      calls.completed.push(key)
    },
    async abortUpload(key: string) {
      calls.aborted.push(key)
    },
    read(key: string) {
      return Readable.from([objects.get(key)!])
    },
    async remove(key: string) {
      objects.delete(key)
      calls.removed.push(key)
    },
  }
  return { storage: storage as unknown as StorageAdapter, parts, calls }
}

export type Format = {
  url: string
  ext: string
  vcodec: string
  acodec: string
  filesize?: number
}

export const VIDEO: Format = {
  url: VIDEO_URL,
  ext: "mp4",
  vcodec: "avc1.64001f",
  acodec: "none",
}
export const AUDIO: Format = {
  url: AUDIO_URL,
  ext: "m4a",
  vcodec: "none",
  acodec: "mp4a.40.2",
}
export const COMBINED: Format = {
  url: COMBINED_URL,
  ext: "mp4",
  vcodec: "avc1.64001f",
  acodec: "mp4a.40.2",
}

export function printed(formats: Format[], sources: Map<string, Buffer>) {
  const sized = formats.map((format) => ({
    ...format,
    filesize: format.filesize ?? sources.get(format.url)!.length,
    protocol: "https",
  }))
  return sized.length === 1
    ? `[]\n${JSON.stringify(sized[0])}\n`
    : `${JSON.stringify(sized)}\n{}\n`
}

export function fakeExtension(
  db: Db,
  sources: Map<string, Buffer>,
  userId: string,
  options: {
    formats?: Format[]
    images?: Map<string, Buffer>
    parts?: Map<string, Buffer>
    transfer?: "fail"
    transferDelayMs?: number
    finish?: (task: RelayTask) => boolean
  } = {}
) {
  const repo = relayRepository(db)
  let running = true
  const answer = (task: RelayTask) => {
    if (task.kind === "fetch") {
      const { url } = task.request as RelayRequest
      const image = options.images?.get(url)
      if (image) {
        return {
          result: {
            status: 200,
            headers: { "content-type": "image/jpeg" },
            body: image.toString("base64"),
          },
        }
      }
      const body =
        url === SEARCH_URL
          ? SEARCH_JSON
          : url === CAPTIONS_URL
            ? CAPTIONS_VTT
            : url.includes("print=1")
              ? printed(options.formats ?? [VIDEO, AUDIO], sources)
              : JSON.stringify({ id: "abc", title: "Relayed", duration: 60 })
      return {
        result: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(body).toString("base64"),
        },
      }
    }
    if (options.transfer === "fail") return { error: "network error" }
    const request = task.request as TransferRequest
    const [part] = request.parts
    const start = (part!.partNumber - 1) * request.partSize
    const end = Math.min(start + request.partSize, request.bytes)
    options.parts?.set(
      part!.url,
      sources.get(request.url)!.subarray(start, end)
    )
    return {
      result: { parts: [{ partNumber: part!.partNumber, etag: `e${start}` }] },
    }
  }
  const seen: RelayTask[] = []
  const late: Promise<unknown>[] = []
  // Like the extension, a slow transfer holds one of four slots.
  let busy = 0
  const loop = (async () => {
    while (running) {
      const claimed = busy < 4 ? await repo.claim(userId, 4 - busy) : []
      for (const task of claimed) {
        seen.push(task)
        if (options.finish && !options.finish(task)) continue
        if (task.kind === "transfer" && options.transferDelayMs) {
          busy++
          late.push(
            sleep(options.transferDelayMs)
              .then(() => repo.finish(task.id, userId, answer(task)))
              .finally(() => busy--)
          )
          continue
        }
        await repo.finish(task.id, userId, answer(task))
      }
      await sleep(5)
    }
  })()
  const extension = {
    seen,
    async stop() {
      running = false
      await loop
      await Promise.allSettled(late)
    },
  }
  return extension
}

export async function writeYtDlpStub(file: string) {
  await writeFile(file, STUB)
  await chmod(file, 0o755)
}
