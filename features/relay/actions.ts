"use server"

import { runAction } from "@/lib/server-action"

import { requireViewer } from "../accounts/session"
import { hasDownloadingYouTubeImport } from "../projects/queries"
import { signRelayToken } from "./token"

export async function relayTokenAction() {
  return runAction(
    "relayToken",
    async () => ({ token: signRelayToken((await requireViewer()).user.id) }),
    []
  )
}

export async function youtubeImportPendingAction() {
  return runAction(
    "youtubeImportPending",
    async () => ({ pending: await hasDownloadingYouTubeImport() }),
    []
  )
}
