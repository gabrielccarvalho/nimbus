"use client"

import * as React from "react"

import {
  relayTokenAction,
  youtubeImportPendingAction,
} from "@/features/relay/actions"

import type {
  ExtensionToPage,
  PageToExtension,
} from "./nimbus-extension-protocol"

export type NimbusExtensionStatus =
  "checking" | "connected" | "missing" | "unsupported"

const REPLY_TIMEOUT_MS = 1500
const KEEP_ALIVE_MS = 60_000
// The token lasts 12 h; an import page can stay open longer than that.
const TOKEN_RENEW_MS = 11 * 60 * 60_000

const listeners = new Set<() => void>()
let status: NimbusExtensionStatus = "checking"
let started = false
let token: string | null = null
let tokenAt = 0
let minting: Promise<boolean> | null = null
let lastPending: boolean | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let keepAlive: ReturnType<typeof setInterval> | undefined

function setStatus(next: NimbusExtensionStatus) {
  if (status === next) return
  status = next
  listeners.forEach((listener) => listener())
}

function post(message: PageToExtension) {
  window.postMessage(message, window.location.origin)
}

export function isSupportedBrowser(
  navigatorLike: Pick<Navigator, "userAgent"> & {
    userAgentData?: { brands?: { brand: string }[]; mobile?: boolean }
  }
) {
  const { userAgent, userAgentData } = navigatorLike
  if (
    userAgentData?.mobile ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)
  )
    return false
  if (userAgentData?.brands?.some(({ brand }) => brand === "Chromium"))
    return true
  return /Chrom(e|ium)\/|Firefox\//.test(userAgent)
}

function sendPair() {
  if (!token) return
  clearTimeout(timer)
  post({ source: "nimbus-page", type: "nimbus:pair", token })
  timer = setTimeout(() => {
    if (status === "checking") setStatus("missing")
  }, REPLY_TIMEOUT_MS)
}

function onMessage(event: MessageEvent) {
  if (event.source !== window || event.origin !== window.location.origin) return
  const data = event.data as Partial<ExtensionToPage> | null
  if (data?.source !== "nimbus-extension") return
  if (data.type === "nimbus:paired" && data.ok === true) {
    clearTimeout(timer)
    setStatus("connected")
  } else if (data.type === "nimbus:hello") {
    whenTokenFresh(() => {
      sendPair()
      if (lastPending !== null) notifyPending(lastPending)
    })
  }
}

function renewToken() {
  minting = relayTokenAction()
    .then((result) => {
      if (!result.ok) return false
      token = result.value.token
      tokenAt = Date.now()
      return true
    })
    .catch(() => false)
    .finally(() => {
      minting = null
    })
  return minting
}

function whenTokenFresh(run: (renewed: boolean) => void) {
  const stale =
    started &&
    !minting &&
    (token === null || Date.now() - tokenAt >= TOKEN_RENEW_MS)
  if (!stale) return run(false)
  void renewToken().then(run)
}

async function start() {
  if (started) return
  started = true
  if (!isSupportedBrowser(navigator)) {
    setStatus("unsupported")
    return
  }
  window.addEventListener("message", onMessage)
  if (!(await renewToken())) {
    setStatus("missing")
    return
  }
  sendPair()
  if (lastPending !== null) notifyPending(lastPending)
}

async function recheckPending() {
  const result = await youtubeImportPendingAction()
  if (!result.ok || lastPending !== true) return
  notifyPending(result.value.pending)
}

export function notifyPending(pending: boolean) {
  lastPending = pending
  clearInterval(keepAlive)
  keepAlive = pending
    ? setInterval(() => void recheckPending(), KEEP_ALIVE_MS)
    : undefined
  if (status === "unsupported") return
  if (!pending) {
    post({ source: "nimbus-page", type: "nimbus:pending", pending })
    return
  }
  whenTokenFresh((renewed) => {
    if (renewed) sendPair()
    post({
      source: "nimbus-page",
      type: "nimbus:pending",
      pending: lastPending === true,
    })
  })
}

export function resetNimbusExtension() {
  window.removeEventListener("message", onMessage)
  clearTimeout(timer)
  clearInterval(keepAlive)
  keepAlive = undefined
  started = false
  token = null
  tokenAt = 0
  minting = null
  lastPending = null
  status = "checking"
  listeners.clear()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useNimbusExtension() {
  const current = React.useSyncExternalStore(
    subscribe,
    () => status,
    () => "checking" as const
  )
  React.useEffect(() => {
    void start()
  }, [])
  return { status: current, notifyPending }
}
