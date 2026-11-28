import { isAllowed } from "./allowlist"
import type { TransferRequest, TransferResult } from "./protocol"

const RETRIES = 3
const RETRY_DELAY_MS = 2000

export type TransferDeps = {
  fetch: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function partRange(partNumber: number, partSize: number, bytes: number) {
  const start = (partNumber - 1) * partSize
  return { start, end: Math.min(partNumber * partSize, bytes) - 1 }
}

async function sendPart(
  request: TransferRequest,
  part: TransferRequest["parts"][number],
  { start, end }: { start: number; end: number },
  { fetch }: TransferDeps
) {
  const download = await fetch(request.url, {
    headers: { Range: `bytes=${start}-${end}` },
    credentials: "omit",
  })
  if (!download.ok) throw new Error(`download answered ${download.status}`)
  if (!download.url || !isAllowed(download.url, "download"))
    throw new Error("download redirected to a host that is not allowed")
  const body = new Uint8Array(await download.arrayBuffer())
  const expected = end - start + 1
  if (body.byteLength !== expected)
    throw new Error(`expected ${expected} bytes, got ${body.byteLength}`)

  const upload = await fetch(part.url, {
    method: "PUT",
    body,
    credentials: "omit",
    redirect: "error",
  })
  if (!upload.ok) throw new Error(`upload answered ${upload.status}`)
  const etag = upload.headers.get("etag")
  if (!etag) throw new Error("upload answered without an ETag")
  return etag
}

export async function transfer(
  request: TransferRequest,
  deps: TransferDeps
): Promise<TransferResult> {
  if (!isAllowed(request.url, "download"))
    throw new Error("video URL not allowed")
  const planned = request.parts.map((part) => {
    if (!isAllowed(part.url, "upload"))
      throw new Error(`part ${part.partNumber} URL not allowed`)
    const range = partRange(part.partNumber, request.partSize, request.bytes)
    if (part.partNumber < 1 || range.start >= request.bytes)
      throw new Error(`part ${part.partNumber} is outside the video`)
    return { part, range }
  })
  const sleep = deps.sleep ?? wait
  const parts: TransferResult["parts"] = []
  for (const { part, range } of planned) {
    for (let attempt = 0; ; attempt++) {
      try {
        parts.push({
          partNumber: part.partNumber,
          etag: await sendPart(request, part, range, deps),
        })
        break
      } catch (error) {
        if (attempt === RETRIES)
          throw new Error(
            `part ${part.partNumber} failed: ${(error as Error).message}`
          )
        await sleep(RETRY_DELAY_MS * (attempt + 1))
      }
    }
  }
  return { parts: parts.sort((a, b) => a.partNumber - b.partNumber) }
}
