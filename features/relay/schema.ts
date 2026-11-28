import type { UploadedPart } from "@/lib/storage/types"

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

export type TransferResult = { parts: UploadedPart[] }

export type RelayTaskKind = "fetch" | "transfer"
export type RelayTaskStatus = "pending" | "claimed" | "done" | "failed"

export type RelayTask = {
  id: string
  jobId: string
  userId: string
  kind: RelayTaskKind
  request: RelayRequest | TransferRequest
  status: RelayTaskStatus
  result: RelayResponse | TransferResult | null
  error: string | null
  createdAt: Date
  claimedAt: Date | null
  finishedAt: Date | null
}
