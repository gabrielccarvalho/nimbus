export const NIMBUS_ORIGINS = ["https://heycamps.dev", "http://localhost:3000"]

export type Use = "nimbus" | "fetch" | "download" | "upload"

const YOUTUBE_DOMAINS = ["youtube.com", "googlevideo.com", "ytimg.com"]
const YOUTUBEI = "youtubei.googleapis.com"

function within(host: string, domain: string) {
  return host === domain || host.endsWith(`.${domain}`)
}

function hostAllowed(host: string, use: Exclude<Use, "nimbus">) {
  switch (use) {
    case "fetch":
      return (
        host === YOUTUBEI ||
        YOUTUBE_DOMAINS.some((domain) => within(host, domain))
      )
    case "download":
      return within(host, "googlevideo.com")
    case "upload":
      return host.endsWith(".r2.cloudflarestorage.com")
  }
}

export function isAllowed(url: string, use: Use, nimbusOrigin?: string) {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.username || parsed.password) return false
  if (use === "nimbus")
    return (
      !!nimbusOrigin &&
      NIMBUS_ORIGINS.includes(nimbusOrigin) &&
      parsed.origin === nimbusOrigin
    )
  return (
    parsed.protocol === "https:" &&
    parsed.port === "" &&
    hostAllowed(parsed.hostname, use)
  )
}
