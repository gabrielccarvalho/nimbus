import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  isSupportedBrowser,
  resetNimbusExtension,
  useNimbusExtension,
} from "./nimbus-extension"

const { relayToken } = vi.hoisted(() => ({ relayToken: vi.fn() }))
vi.mock("@/features/relay/actions", () => ({ relayTokenAction: relayToken }))

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"

let posted: unknown[]

function fromExtension(
  data: unknown,
  init: { source?: MessageEventSource | null; origin?: string } = {}
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin: init.origin ?? window.location.origin,
        source: "source" in init ? init.source : window,
      })
    )
  })
}

beforeEach(() => {
  resetNimbusExtension()
  posted = []
  relayToken.mockResolvedValue({ ok: true, value: { token: "tok" } })
  vi.spyOn(window, "postMessage").mockImplementation((message: unknown) => {
    posted.push(message)
  })
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME_UA)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("useNimbusExtension", () => {
  it("sends the token to the page's own origin on mount", async () => {
    renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toEqual({
      source: "nimbus-page",
      type: "nimbus:pair",
      token: "tok",
    })
    expect(window.postMessage).toHaveBeenCalledWith(
      expect.anything(),
      window.location.origin
    )
  })

  it("pairs once per page load across renders and consumers", async () => {
    const { rerender } = renderHook(() => useNimbusExtension())
    renderHook(() => useNimbusExtension())
    rerender()
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(relayToken).toHaveBeenCalledTimes(1)
  })

  it("is connected after a paired reply", async () => {
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    fromExtension({
      source: "nimbus-extension",
      type: "nimbus:paired",
      ok: true,
    })
    expect(result.current.status).toBe("connected")
  })

  it("is missing when nothing answers within 1.5 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(result.current.status).toBe("checking")
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(result.current.status).toBe("missing")
  })

  it("ignores replies from other origins, frames and sources", async () => {
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    const paired = {
      source: "nimbus-extension",
      type: "nimbus:paired",
      ok: true,
    }
    fromExtension(paired, { origin: "https://evil.example" })
    fromExtension(paired, { source: null })
    fromExtension({ ...paired, source: "something-else" })
    expect(result.current.status).toBe("checking")
  })

  it("pairs again when the extension announces itself late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    fromExtension({ source: "nimbus-extension", type: "nimbus:hello" })
    expect(posted).toHaveLength(2)
    fromExtension({
      source: "nimbus-extension",
      type: "nimbus:paired",
      ok: true,
    })
    expect(result.current.status).toBe("connected")
  })

  it("notifyPending sends nimbus:pending to the extension", async () => {
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    result.current.notifyPending(true)
    expect(posted[1]).toEqual({
      source: "nimbus-page",
      type: "nimbus:pending",
      pending: true,
    })
  })

  it("sends the last pending state again when the extension says hello", async () => {
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toHaveLength(1))
    result.current.notifyPending(true)
    fromExtension({ source: "nimbus-extension", type: "nimbus:hello" })
    expect(posted.at(-1)).toEqual({
      source: "nimbus-page",
      type: "nimbus:pending",
      pending: true,
    })
  })

  it("is unsupported on Safari and sends nothing", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
    )
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(result.current.status).toBe("unsupported"))
    result.current.notifyPending(true)
    expect(posted).toEqual([])
    expect(relayToken).not.toHaveBeenCalled()
  })

  it("is missing when the token cannot be issued", async () => {
    relayToken.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "no" },
    })
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(result.current.status).toBe("missing"))
    expect(posted).toEqual([])
  })

  const pair = (token: string) => ({
    source: "nimbus-page",
    type: "nimbus:pair",
    token,
  })
  const pending = {
    source: "nimbus-page",
    type: "nimbus:pending",
    pending: true,
  }

  it("mints a new token before pending once the old one is 11 hours old", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toEqual([pair("tok")]))
    act(() => {
      vi.advanceTimersByTime(11 * 60 * 60_000 - 1000)
    })
    result.current.notifyPending(true)
    expect(posted).toEqual([pair("tok"), pending])
    expect(relayToken).toHaveBeenCalledTimes(1)

    relayToken.mockResolvedValue({ ok: true, value: { token: "tok2" } })
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    result.current.notifyPending(true)
    await waitFor(() =>
      expect(posted.slice(2)).toEqual([pair("tok2"), pending])
    )
    expect(relayToken).toHaveBeenCalledTimes(2)
  })

  it("answers hello with a new token once the old one is 11 hours old", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderHook(() => useNimbusExtension())
    await waitFor(() => expect(posted).toEqual([pair("tok")]))
    relayToken.mockResolvedValue({ ok: true, value: { token: "tok2" } })
    act(() => {
      vi.advanceTimersByTime(11 * 60 * 60_000)
    })
    fromExtension({ source: "nimbus-extension", type: "nimbus:hello" })
    await waitFor(() => expect(posted).toEqual([pair("tok"), pair("tok2")]))
  })

  it("tries for a token again on the next pending after a failure", async () => {
    relayToken.mockResolvedValueOnce({
      ok: false,
      error: { code: "INTERNAL", message: "down" },
    })
    const { result } = renderHook(() => useNimbusExtension())
    await waitFor(() => expect(result.current.status).toBe("missing"))
    result.current.notifyPending(true)
    await waitFor(() => expect(posted).toEqual([pair("tok"), pending]))
    fromExtension({
      source: "nimbus-extension",
      type: "nimbus:paired",
      ok: true,
    })
    expect(result.current.status).toBe("connected")
  })
})

describe("isSupportedBrowser", () => {
  it.each([
    [CHROME_UA, undefined, true],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0",
      undefined,
      true,
    ],
    [CHROME_UA, { brands: [{ brand: "Chromium" }], mobile: false }, true],
    [
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
      { brands: [{ brand: "Chromium" }], mobile: true },
      false,
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/130.0 Mobile/15E148 Safari/604.1",
      undefined,
      false,
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15",
      undefined,
      false,
    ],
  ])("%s", (userAgent, userAgentData, expected) => {
    expect(isSupportedBrowser({ userAgent, userAgentData })).toBe(expected)
  })
})
