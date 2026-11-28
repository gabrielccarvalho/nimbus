import { describe, expect, it, vi } from "vitest"

import type { PollAnswer, RelayTask } from "./protocol"
import { createRelay } from "./relay"

const NIMBUS = "https://heycamps.dev"
const TASKS = `${NIMBUS}/api/extension/tasks`

function setup(
  answer: (call: number) => PollAnswer | Response,
  options: {
    stepMs?: number
    onPoll?: (call: number, relay: ReturnType<typeof createRelay>) => void
  } = {}
) {
  let clock = 0
  let polls = 0
  const posted: Array<{ url: string; body: unknown; auth: string | null }> = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input)
    if (url === TASKS) {
      polls += 1
      options.onPoll?.(polls, relay)
      clock += options.stepMs ?? 25_000
      const next = answer(polls)
      return next instanceof Response ? next : Response.json(next)
    }
    if (url.startsWith(`${TASKS}/`)) {
      posted.push({
        url,
        body: JSON.parse(String(init?.body)),
        auth: new Headers(init?.headers).get("authorization"),
      })
      return new Response(null, { status: 204 })
    }
    return new Response("page")
  })
  const onActive = vi.fn()
  const relay = createRelay({
    fetch,
    now: () => clock,
    sleep: async () => {},
    onActive,
  })
  return { relay, fetch, posted, onActive, polls: () => polls }
}

const idle: PollAnswer = { tasks: [], pending: false }

describe("relay polling", () => {
  it("polling stops when the server answers pending:false", async () => {
    const answers = [true, true, false]
    const { relay, polls, onActive } = setup(
      (n) => ({ tasks: [], pending: answers[n - 1]! }),
      { stepMs: 60_000 }
    )
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(3)
    expect(onActive.mock.calls).toEqual([[true], [false]])
  })

  it("stops two minutes after the last page ping when the server is idle", async () => {
    const { relay, polls } = setup(() => idle)
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(5)
  })

  it("keeps polling while the page keeps pinging", async () => {
    const { relay, polls } = setup(() => idle, {
      onPoll: (n, self) => {
        if (n <= 8) void self.pending(true, NIMBUS)
      },
    })
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(12)
  })

  it("stops right away when the page says the import ended", async () => {
    const { relay, polls } = setup(() => idle)
    await relay.pair("tok", NIMBUS)
    await relay.pending(false, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(0)
  })

  it("polls with the bearer token and without cookies", async () => {
    const { relay, fetch } = setup(() => idle, { stepMs: 200_000 })
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(TASKS)
    expect(init).toMatchObject({ credentials: "omit" })
    expect(new Headers(init!.headers).get("authorization")).toBe("Bearer tok")
  })

  it("does not poll before it is paired", async () => {
    const { relay, fetch } = setup(() => idle)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("refuses to pair with an origin that is not Nimbus", async () => {
    const { relay } = setup(() => idle)
    expect(await relay.pair("tok", "https://evil.example")).toBe(false)
    expect(await relay.pair("tok", NIMBUS)).toBe(true)
  })
})

describe("relay tasks", () => {
  function fetchTask(id: string): RelayTask {
    return {
      id,
      kind: "fetch",
      request: {
        method: "GET",
        url: `https://www.youtube.com/watch?v=${id}`,
        headers: {},
        body: null,
      },
    }
  }

  it("runs claimed tasks concurrently and posts each outcome", async () => {
    const tasks = ["a", "b", "c", "d"].map(fetchTask)
    const { relay, posted, fetch } = setup(
      (n) => (n === 1 ? { tasks, pending: true } : idle),
      { stepMs: 200_000 }
    )
    let inFlight = 0
    let peak = 0
    const base = fetch.getMockImplementation()!
    fetch.mockImplementation(async (input, init) => {
      if (!String(input).startsWith("https://www.youtube.com/"))
        return base(input, init)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return new Response("page")
    })
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()

    expect(peak).toBe(4)
    expect(posted.map(({ url }) => url).sort()).toEqual(
      ["a", "b", "c", "d"].map((id) => `${TASKS}/${id}`)
    )
    expect(posted[0]).toMatchObject({
      auth: "Bearer tok",
      body: { result: { status: 200, body: btoa("page") } },
    })
  })

  it("drops the token and stops on a 401 from the task list", async () => {
    const { relay, polls, onActive } = setup(
      () => new Response(null, { status: 401 })
    )
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(1)
    expect(relay.paired()).toBe(false)
    expect(onActive).toHaveBeenLastCalledWith(false)

    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(1)
  })

  it("drops the token and stops on a 401 when posting a result", async () => {
    const { relay, polls, fetch } = setup(() => ({
      tasks: [fetchTask("a")],
      pending: true,
    }))
    const base = fetch.getMockImplementation()!
    fetch.mockImplementation(async (input, init) =>
      String(input).startsWith(`${TASKS}/`)
        ? new Response(null, { status: 401 })
        : base(input, init)
    )
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(1)
    expect(relay.paired()).toBe(false)
  })

  it("forgets the server's pending answer after a failed poll", async () => {
    const { relay, polls } = setup(
      (n) =>
        n === 1
          ? { tasks: [], pending: true }
          : new Response("down", { status: 502 }),
      { stepMs: 200_000 }
    )
    await relay.pair("tok", NIMBUS)
    await relay.pending(true, NIMBUS)
    await relay.wake()
    expect(polls()).toBe(2)
  })

  it("resumes polling from saved state after a restart", async () => {
    const saved = vi.fn()
    const first = createRelay({
      fetch: () => new Promise<Response>(() => {}),
      now: () => 0,
      save: saved,
    })
    await first.pair("tok", NIMBUS)
    await first.pending(true, NIMBUS)
    const state = saved.mock.lastCall![0]

    let polls = 0
    let clock = 0
    const second = createRelay({
      fetch: async () => {
        polls += 1
        clock += 200_000
        return Response.json(idle)
      },
      now: () => clock,
      sleep: async () => {},
      load: async () => state,
    })
    await second.wake()
    expect(polls).toBe(1)
  })
})
