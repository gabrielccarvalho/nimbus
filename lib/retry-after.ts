export function retryAfterMs(
  response: Response,
  fallback: number,
  maxMs: number,
  name = "retry-after"
) {
  const header = response.headers.get(name)
  if (!header) return fallback
  const seconds = Number(header)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(header) - Date.now()
  return Number.isNaN(ms) ? fallback : Math.min(Math.max(ms, 0), maxMs)
}
