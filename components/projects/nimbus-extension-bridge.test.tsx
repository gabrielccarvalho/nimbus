import { act, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { NimbusExtensionBridge } from "./nimbus-extension-bridge"
import { notifyPending, resetNimbusExtension } from "./nimbus-extension"

const { importPending } = vi.hoisted(() => ({ importPending: vi.fn() }))
vi.mock("@/features/relay/actions", () => ({
  relayTokenAction: vi.fn().mockResolvedValue({
    ok: true,
    value: { token: "tok" },
  }),
  youtubeImportPendingAction: importPending,
}))

let pendingMessages: () => unknown[]

beforeEach(() => {
  resetNimbusExtension()
  importPending.mockReset()
  vi.useFakeTimers()
  const post = vi.spyOn(window, "postMessage").mockImplementation(() => {})
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36"
  )
  pendingMessages = () =>
    post.mock.calls
      .map(([message]) => message as { type: string; pending?: boolean })
      .filter((message) => message.type === "nimbus:pending")
      .map((message) => message.pending)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe("NimbusExtensionBridge", () => {
  it("keeps re-sending while the server still reports a pending import", async () => {
    importPending.mockResolvedValue({ ok: true, value: { pending: true } })
    render(<NimbusExtensionBridge pending />)
    await tick(120_000)
    expect(pendingMessages()).toEqual([true, true, true, true])
  })

  it("posts false once and stops when the server reports none", async () => {
    importPending.mockResolvedValue({ ok: true, value: { pending: false } })
    render(<NimbusExtensionBridge pending />)
    await tick(60_000)
    expect(pendingMessages()).toEqual([true, true, false])
    await tick(180_000)
    expect(pendingMessages()).toEqual([true, true, false])
    expect(importPending).toHaveBeenCalledTimes(1)
  })

  it("starts the loop when the import card announces an import", async () => {
    importPending.mockResolvedValue({ ok: true, value: { pending: true } })
    render(<NimbusExtensionBridge pending={false} />)
    act(() => notifyPending(true))
    await tick(60_000)
    expect(pendingMessages()).toEqual([false, true, true, true])
  })

  it("sends false once and stops when the prop turns false", async () => {
    importPending.mockResolvedValue({ ok: true, value: { pending: true } })
    const { rerender } = render(<NimbusExtensionBridge pending />)
    rerender(<NimbusExtensionBridge pending={false} />)
    await tick(180_000)
    expect(pendingMessages()).toEqual([true, false, false])
    expect(importPending).not.toHaveBeenCalled()
  })
})
