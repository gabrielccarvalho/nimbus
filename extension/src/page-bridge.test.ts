// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bridgePage } from "./page-bridge"

let posted: Array<{ message: unknown; origin: string }>
let stop: (() => void) | undefined

function fromPage(
  data: unknown,
  init: { source?: MessageEventSource | null; origin?: string } = {}
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data,
      origin: init.origin ?? window.location.origin,
      source: "source" in init ? init.source : window,
    })
  )
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  posted = []
  vi.spyOn(window, "postMessage").mockImplementation(
    (message: unknown, origin?: unknown) => {
      posted.push({ message, origin: String(origin) })
    }
  )
})

afterEach(() => {
  stop?.()
  vi.restoreAllMocks()
})

describe("bridgePage", () => {
  it("says hello to the page's own origin on load", () => {
    stop = bridgePage(window, vi.fn())
    expect(posted).toEqual([
      {
        message: { source: "nimbus-extension", type: "nimbus:hello" },
        origin: window.location.origin,
      },
    ])
  })

  it("forwards a pair with the page origin and answers paired", async () => {
    const send = vi.fn(async () => ({ ok: true }))
    stop = bridgePage(window, send)
    fromPage({ source: "nimbus-page", type: "nimbus:pair", token: "tok" })
    await flush()
    expect(send).toHaveBeenCalledWith({
      type: "nimbus:pair",
      token: "tok",
      origin: window.location.origin,
    })
    expect(posted.at(-1)).toEqual({
      message: { source: "nimbus-extension", type: "nimbus:paired", ok: true },
      origin: window.location.origin,
    })
  })

  it("does not answer paired when the background refuses", async () => {
    stop = bridgePage(
      window,
      vi.fn(async () => ({ ok: false }))
    )
    fromPage({ source: "nimbus-page", type: "nimbus:pair", token: "tok" })
    await flush()
    expect(posted).toHaveLength(1)
  })

  it("forwards pending", async () => {
    const send = vi.fn(async () => undefined)
    stop = bridgePage(window, send)
    fromPage({ source: "nimbus-page", type: "nimbus:pending", pending: true })
    await flush()
    expect(send).toHaveBeenCalledWith({
      type: "nimbus:pending",
      pending: true,
      origin: window.location.origin,
    })
  })

  it("ignores messages from other windows, origins or senders", async () => {
    const send = vi.fn(async () => ({ ok: true }))
    stop = bridgePage(window, send)
    const pair = { source: "nimbus-page", type: "nimbus:pair", token: "tok" }
    fromPage(pair, { source: null })
    fromPage(pair, { origin: "https://evil.example" })
    fromPage({ ...pair, source: "nimbus-extension" })
    fromPage({ source: "nimbus-page", type: "nimbus:pair", token: 7 })
    fromPage({ source: "nimbus-page", type: "nimbus:pending", pending: "yes" })
    fromPage("nimbus:pair")
    await flush()
    expect(send).not.toHaveBeenCalled()
  })
})
