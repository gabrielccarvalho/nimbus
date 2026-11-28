import { isAllowed } from "./allowlist"
import type { RelayRequest, RelayTask, TaskOutcome } from "./protocol"
import { transfer, type TransferDeps } from "./transfer"

const MAX_ERROR_LENGTH = 1000
// The browser has already decoded the body, so these no longer describe it.
const DROPPED_HEADERS = new Set(["content-encoding", "content-length"])

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
}

function toBase64(bytes: Uint8Array) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function requestHeaders(headers: Record<string, string>) {
  const result = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    try {
      result.set(name, value)
    } catch {
      // An invalid name or value is left out rather than failing the task.
    }
  }
  return result
}

async function relayFetch(request: RelayRequest, { fetch }: TransferDeps) {
  if (!isAllowed(request.url, "fetch"))
    throw new Error(`${request.url} is not allowed`)
  const response = await fetch(request.url, {
    method: request.method,
    headers: requestHeaders(request.headers),
    body: request.body === null ? undefined : fromBase64(request.body),
    credentials: "omit",
    redirect: "follow",
  })
  if (response.url && !isAllowed(response.url, "fetch"))
    throw new Error(`redirect to ${response.url} is not allowed`)
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    if (!DROPPED_HEADERS.has(name)) headers[name] = value
  })
  return {
    status: response.status,
    headers,
    body: toBase64(new Uint8Array(await response.arrayBuffer())),
  }
}

export async function runTask(
  task: RelayTask,
  deps: TransferDeps
): Promise<TaskOutcome> {
  try {
    switch (task.kind) {
      case "fetch":
        return { result: await relayFetch(task.request, deps) }
      case "transfer":
        return { result: await transfer(task.request, deps) }
      default:
        throw new Error("Unknown task")
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { error: message.slice(0, MAX_ERROR_LENGTH) || "Task failed" }
  }
}
