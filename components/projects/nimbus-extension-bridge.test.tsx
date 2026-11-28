import { render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { NimbusExtensionBridge } from "./nimbus-extension-bridge"
import { resetNimbusExtension } from "./nimbus-extension"

vi.mock("@/features/relay/actions", () => ({
  relayTokenAction: vi.fn().mockResolvedValue({
    ok: true,
    value: { token: "tok" },
  }),
}))

let pendingMessages: () => unknown[]

beforeEach(() => {
  resetNimbusExtension()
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

describe("NimbusExtensionBridge", () => {
  it("re-sends pending every minute and stops once it turns false", () => {
    const { rerender, unmount } = render(<NimbusExtensionBridge pending />)
    expect(pendingMessages()).toEqual([true])
    vi.advanceTimersByTime(120_000)
    expect(pendingMessages()).toEqual([true, true, true])
    rerender(<NimbusExtensionBridge pending={false} />)
    expect(pendingMessages()).toEqual([true, true, true, false])
    vi.advanceTimersByTime(180_000)
    expect(pendingMessages()).toHaveLength(4)
    unmount()
  })

  it("clears the interval on unmount", () => {
    const { unmount } = render(<NimbusExtensionBridge pending />)
    unmount()
    vi.advanceTimersByTime(180_000)
    expect(pendingMessages()).toEqual([true])
  })
})
