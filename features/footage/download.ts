import "server-only"

import { createWriteStream } from "node:fs"
import { rm } from "node:fs/promises"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as WebReadableStream } from "node:stream/web"

import { AppError } from "@/lib/errors"

const MAX_REDIRECTS = 3
const IMAGE_TYPES = ["image/jpeg", "image/png"]

type DownloadInput = {
  url: string
  hosts: readonly string[]
  file: string
  accept: "video" | "image"
  maxBytes: number
  signal?: AbortSignal
  headers?: Record<string, string>
  timeoutMs?: number
  provider: string
}

const tooLarge = () =>
  new AppError("TOO_LARGE", "This file is too large to use")

function limited(max: number) {
  let seen = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      seen += chunk.length
      if (seen > max) {
        callback(tooLarge())
        return
      }
      callback(null, chunk)
    },
  })
}

const allowed = (url: URL | null, hosts: readonly string[]) =>
  url?.protocol === "https:" &&
  !url.username &&
  !url.password &&
  hosts.includes(url.host)

const parse = (link: string, base?: URL) =>
  URL.canParse(link, base) ? new URL(link, base) : null

export const onHosts = (link: string, hosts: readonly string[]) =>
  allowed(parse(link), hosts)

function pinned(
  link: string,
  hosts: readonly string[],
  provider: string,
  base?: URL
) {
  const url = parse(link, base)
  if (url && allowed(url, hosts)) return url
  throw new AppError(
    "EXTERNAL",
    "This file link points somewhere we won't open",
    { retryable: false, details: { provider, host: url?.host ?? null } }
  )
}

function accepted(type: string | null, accept: DownloadInput["accept"]) {
  const mime = type?.split(";")[0]!.trim().toLowerCase() ?? ""
  return accept === "video"
    ? mime.startsWith("video/")
    : IMAGE_TYPES.includes(mime)
}

async function open(input: DownloadInput, signal: AbortSignal) {
  let url = pinned(input.url, input.hosts, input.provider)
  for (let hop = 0; ; hop++) {
    const response = await fetch(url, {
      headers: input.headers,
      redirect: "manual",
      signal,
    })
    const location = response.headers.get("location")
    if (response.status < 300 || response.status >= 400 || !location) {
      return response
    }
    await response.body?.cancel()
    url = pinned(
      location,
      hop < MAX_REDIRECTS ? input.hosts : [],
      input.provider,
      url
    )
  }
}

export async function downloadFile(input: DownloadInput): Promise<void> {
  const { file, accept, maxBytes, provider, signal } = input
  const timeout = AbortSignal.timeout(input.timeoutMs ?? 120_000)
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await open(input, both)
    const details = { provider, status: response.status }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new AppError("EXTERNAL", "This file couldn't be downloaded", {
        retryable: false,
        details,
      })
    }
    if (!accepted(response.headers.get("content-type"), accept)) {
      await response.body.cancel()
      throw new AppError("EXTERNAL", "The file isn't the kind we asked for", {
        retryable: false,
        details,
      })
    }
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body.cancel()
      throw tooLarge()
    }
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream),
      limited(maxBytes),
      createWriteStream(file),
      { signal: both }
    )
  } catch (cause) {
    await rm(file, { force: true })
    if (signal?.aborted) {
      throw new AppError("CANCELLED", "The download was cancelled")
    }
    if (cause instanceof AppError) throw cause
    throw new AppError("EXTERNAL", "This file couldn't be downloaded", {
      cause,
      retryable: true,
      details: { provider },
    })
  }
}
