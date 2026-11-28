"use client"

import * as React from "react"

import { useNimbusExtension } from "./nimbus-extension"

export function NimbusExtensionBridge({ pending }: { pending: boolean }) {
  const { notifyPending } = useNimbusExtension()
  React.useEffect(() => {
    notifyPending(pending)
  }, [pending, notifyPending])
  return null
}
