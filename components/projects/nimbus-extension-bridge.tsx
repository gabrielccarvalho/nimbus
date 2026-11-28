"use client"

import * as React from "react"

import { useNimbusExtension } from "./nimbus-extension"

const RESEND_MS = 60_000

export function NimbusExtensionBridge({ pending }: { pending: boolean }) {
  const { notifyPending } = useNimbusExtension()
  React.useEffect(() => {
    notifyPending(pending)
    if (!pending) return
    const timer = setInterval(() => notifyPending(true), RESEND_MS)
    return () => clearInterval(timer)
  }, [pending, notifyPending])
  return null
}
