import type { ContentToBackground, ExtensionToPage } from "./protocol"

type FromPage = {
  source?: unknown
  type?: unknown
  token?: unknown
  pending?: unknown
}

export function bridgePage(
  win: Window,
  send: (message: ContentToBackground) => Promise<unknown>
) {
  const origin = win.location.origin
  const post = (message: ExtensionToPage) => win.postMessage(message, origin)

  async function onMessage(event: MessageEvent) {
    if (event.source !== win || event.origin !== origin) return
    const data = event.data as FromPage | null
    if (data?.source !== "nimbus-page") return
    try {
      if (data.type === "nimbus:pair" && typeof data.token === "string") {
        const answer = (await send({
          type: "nimbus:pair",
          token: data.token,
          origin,
        })) as { ok?: unknown } | undefined
        if (answer?.ok === true)
          post({ source: "nimbus-extension", type: "nimbus:paired", ok: true })
      } else if (
        data.type === "nimbus:pending" &&
        typeof data.pending === "boolean"
      ) {
        await send({ type: "nimbus:pending", pending: data.pending, origin })
      }
    } catch {
      // The background is gone, e.g. the extension was updated; a reload fixes it.
    }
  }

  const listener = (event: MessageEvent) => void onMessage(event)
  win.addEventListener("message", listener)
  post({ source: "nimbus-extension", type: "nimbus:hello" })
  return () => win.removeEventListener("message", listener)
}
