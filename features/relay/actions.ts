"use server"

import { runAction } from "@/lib/server-action"

import { requireViewer } from "../accounts/session"
import { signRelayToken } from "./token"

export async function relayTokenAction() {
  return runAction(
    "relayToken",
    async () => ({ token: signRelayToken((await requireViewer()).user.id) }),
    []
  )
}
