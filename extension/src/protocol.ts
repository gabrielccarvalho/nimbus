// Copied from the app (components/projects/nimbus-extension-protocol.ts and
// features/relay/schema.ts): the extension is built on its own and never
// imports from it.

// The page re-sends `nimbus:pending` with `pending: true` every 60 s while a
// YouTube import of the viewer is queued or running, and sends `pending: false`
// once when it ends. The extension keeps polling while it heard `pending: true`
// within the last 2 minutes or the server's last answer was pending.
export type PageToExtension =
  | { source: "nimbus-page"; type: "nimbus:pair"; token: string }
  | { source: "nimbus-page"; type: "nimbus:pending"; pending: boolean }

export type ExtensionToPage =
  | { source: "nimbus-extension"; type: "nimbus:paired"; ok: true }
  | { source: "nimbus-extension"; type: "nimbus:hello" }

export type ContentToBackground =
  | { type: "nimbus:pair"; token: string; origin: string }
  | { type: "nimbus:pending"; pending: boolean; origin: string }

export type RelayRequest = {
  method: string
  url: string
  headers: Record<string, string>
  body: string | null
}

export type RelayResponse = {
  status: number
  headers: Record<string, string>
  body: string
}

export type TransferRequest = {
  url: string
  bytes: number
  partSize: number
  parts: Array<{ partNumber: number; url: string }>
}

export type TransferResult = {
  parts: Array<{ partNumber: number; etag: string }>
}

export type RelayTask =
  | { id: string; kind: "fetch"; request: RelayRequest }
  | { id: string; kind: "transfer"; request: TransferRequest }

export type TaskOutcome =
  { result: RelayResponse | TransferResult } | { error: string }

export type PollAnswer = { tasks: RelayTask[]; pending: boolean }
