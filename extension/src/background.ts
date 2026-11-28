import { api } from "./browser"
import { createRelay, type RelayState } from "./relay"

const ALARM = "nimbus-poll"
const STATE_KEY = "relay"
const session = api.storage?.session

type FromContent = {
  type?: unknown
  token?: unknown
  pending?: unknown
  origin?: unknown
}

// Chrome stops an idle service worker after 30 s; the alarm wakes it while a
// poll is due and the saved state lets the new instance carry on.
const relay = createRelay({
  fetch: (input, init) => fetch(input, init),
  load: session
    ? async () =>
        (await session.get(STATE_KEY))[STATE_KEY] as
          Partial<RelayState> | undefined
    : undefined,
  save: session ? (state) => session.set({ [STATE_KEY]: state }) : undefined,
  onActive: (active) => {
    if (active) void api.alarms.create(ALARM, { periodInMinutes: 0.5 })
    else void api.alarms.clear(ALARM)
  },
})

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== api.runtime.id || !sender.url) return false
  const origin = new URL(sender.url).origin
  const data = message as FromContent | null
  if (data?.origin !== origin) return false
  if (data.type === "nimbus:pair" && typeof data.token === "string") {
    void relay.pair(data.token, origin).then((ok) => sendResponse({ ok }))
    return true
  }
  if (data.type === "nimbus:pending" && typeof data.pending === "boolean") {
    void relay
      .pending(data.pending, origin)
      .then(() => sendResponse({ ok: true }))
    return true
  }
  return false
})

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return
  void relay.wake().then((run) => {
    if (!run) void api.alarms.clear(ALARM)
  })
})

void relay.wake()
