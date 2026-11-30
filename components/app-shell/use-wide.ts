"use client"

import * as React from "react"

const WIDE_QUERY = "(min-width: 1180px)"

function subscribeWide(notify: () => void) {
  const query = window.matchMedia(WIDE_QUERY)
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

export function useWide() {
  return React.useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true
  )
}
