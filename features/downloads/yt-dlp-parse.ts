import type { DownloadProgress } from "./downloader"
import { AppError } from "@/lib/errors"

import type { AudiencePoint } from "../analysis/schema"
import type {
  SearchHit,
  Storyboard,
  VideoDetails,
  VideoInfo,
} from "./downloader"
import { isYouTubeImageUrl } from "./url"

export const PROGRESS_PREFIX = "progress"
export const PROGRESS_TEMPLATE = `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s`

export function parseInfo(json: string): VideoInfo {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(json) as Record<string, unknown>
  } catch {
    throw new AppError("EXTERNAL", "yt-dlp returned unreadable video details")
  }
  if (raw._type === "playlist") {
    throw new AppError(
      "VALIDATION",
      "This is a playlist or channel link. Paste a link to a single video."
    )
  }
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : null
  const duration = number(raw.duration)
  return {
    title: typeof raw.title === "string" ? raw.title.trim() : "",
    language: typeof raw.language === "string" ? raw.language : null,
    durationMs: duration === null ? null : Math.round(duration * 1000),
    isLive:
      raw.is_live === true ||
      raw.live_status === "is_live" ||
      raw.live_status === "is_upcoming" ||
      raw.live_status === "post_live",
    approxBytes: number(raw.filesize_approx) ?? number(raw.filesize),
    thumbnailUrl:
      typeof raw.thumbnail === "string" && raw.thumbnail.startsWith("https://")
        ? raw.thumbnail
        : null,
    heatmap: parseHeatmap(raw.heatmap),
  }
}

export function parseSearch(stdout: string): SearchHit[] {
  let raw: { entries?: unknown }
  try {
    raw = JSON.parse(stdout) as { entries?: unknown }
  } catch {
    throw new AppError("EXTERNAL", "yt-dlp returned unreadable video details")
  }
  if (!Array.isArray(raw.entries)) return []
  const count = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? value
      : null
  return raw.entries.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return []
    const { id, title, channel_id, channel, uploader, duration, view_count } =
      entry as Record<string, unknown>
    if (typeof id !== "string" || typeof channel_id !== "string") return []
    const seconds = count(duration)
    return [
      {
        videoId: id,
        title: typeof title === "string" ? title.trim() : "",
        channelId: channel_id,
        channelTitle:
          typeof channel === "string"
            ? channel
            : typeof uploader === "string"
              ? uploader
              : "",
        durationMs: seconds === null ? null : Math.round(seconds * 1000),
        views: count(view_count),
      },
    ]
  })
}

const STORYBOARD_MAX_WIDTH = 320

export function parseDetails(json: string): VideoDetails {
  let raw: Record<string, unknown> | null
  try {
    raw = JSON.parse(json) as Record<string, unknown> | null
  } catch {
    raw = null
  }
  if (typeof raw?.id !== "string") {
    throw new AppError("EXTERNAL", "yt-dlp returned unreadable video details")
  }
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null
  const duration =
    typeof raw.duration === "number" &&
    Number.isFinite(raw.duration) &&
    raw.duration > 0
      ? Math.round(raw.duration * 1000)
      : null
  const handle = text(raw.uploader_id)
  return {
    videoId: raw.id,
    title: text(raw.title) ?? "",
    durationMs: duration,
    channelId: text(raw.channel_id),
    channelHandle: handle?.startsWith("@") ? handle : null,
    channelTitle: text(raw.channel) ?? text(raw.uploader),
    license: text(raw.license),
    storyboard: parseStoryboard(raw.formats),
  }
}

// A sheet off ytimg.com drops its whole storyboard: the sheets' times add up.
function parseStoryboard(formats: unknown): Storyboard | null {
  if (!Array.isArray(formats)) return null
  const size = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value > 0
      ? value
      : null
  let best: Storyboard | null = null
  for (const format of formats) {
    if (typeof format !== "object" || format === null) continue
    const { format_note, fragments, ...fields } = format as Record<
      string,
      unknown
    >
    const width = size(fields.width)
    const height = size(fields.height)
    const columns = size(fields.columns)
    const rows = size(fields.rows)
    const fps =
      typeof fields.fps === "number" &&
      Number.isFinite(fields.fps) &&
      fields.fps > 0
        ? fields.fps
        : null
    if (
      format_note !== "storyboard" ||
      !Array.isArray(fragments) ||
      !width ||
      !height ||
      !columns ||
      !rows ||
      !fps ||
      width > STORYBOARD_MAX_WIDTH ||
      (best && width <= best.width)
    ) {
      continue
    }
    const sheets = fragments.flatMap((fragment: unknown) => {
      const { url, duration } = (fragment ?? {}) as Record<string, unknown>
      return typeof url === "string" &&
        isYouTubeImageUrl(url) &&
        typeof duration === "number" &&
        Number.isFinite(duration) &&
        duration > 0
        ? [{ url, durationMs: Math.round(duration * 1000) }]
        : []
    })
    if (sheets.length > 0 && sheets.length === fragments.length) {
      best = { width, height, columns, rows, fps, sheets }
    }
  }
  return best
}

const CUE_TIMING = /^((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->/

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
}

function cueStartMs(timestamp: string) {
  const seconds = timestamp
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0)
  return Math.round(seconds * 1000)
}

// Auto captions roll: each cue repeats the line before it.
export function vttText(vtt: string, maxMs = 90_000): string {
  const kept: string[] = []
  for (const block of vtt.split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/)
    const timing = lines.findIndex((line) => CUE_TIMING.test(line))
    if (timing < 0) continue
    if (cueStartMs(CUE_TIMING.exec(lines[timing]!)![1]!) >= maxMs) continue
    for (const line of lines.slice(timing + 1)) {
      const text = line
        .replace(/<[^>]*>/g, "")
        .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity]!)
        .replace(/\s+/g, " ")
        .trim()
      if (text && text !== kept.at(-1)) kept.push(text)
    }
  }
  return kept.join(" ")
}

export type ResolvedFormat = {
  url: string
  bytes: number
  ext: string
  video: boolean
  audio: boolean
}

const RESOLVE_FIELDS = "url,filesize,vcodec,acodec,ext,protocol"

// The first line lists the merged formats, the second the single selected one.
export const RESOLVE_TEMPLATES = [
  `%(requested_formats.:.{${RESOLVE_FIELDS}})j`,
  `%(.{${RESOLVE_FIELDS}})j`,
]

export function parseResolvedFormats(stdout: string): ResolvedFormat[] {
  let requested: unknown
  let selected: unknown
  try {
    const [first, second] = stdout.trim().split(/\r?\n/)
    requested = JSON.parse(first ?? "")
    selected = JSON.parse(second ?? "")
  } catch {
    throw new AppError("EXTERNAL", "yt-dlp returned unreadable video details")
  }
  const raw =
    Array.isArray(requested) && requested.length > 0 ? requested : [selected]
  return raw.map((format) => {
    const { url, filesize, vcodec, acodec, ext, protocol } = (format ??
      {}) as Record<string, unknown>
    if (typeof url !== "string" || typeof ext !== "string") {
      throw new AppError("EXTERNAL", "yt-dlp returned unreadable video details")
    }
    if (protocol !== "https" && protocol !== "http") {
      throw new AppError(
        "UNSUPPORTED_MEDIA",
        "This video's formats can't be fetched through the browser"
      )
    }
    const bytes =
      typeof filesize === "number" && filesize > 0
        ? filesize
        : Number(URL.parse(url)?.searchParams.get("clen"))
    if (!Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new AppError("EXTERNAL", "YouTube didn't report this video's size")
    }
    const has = (codec: unknown) =>
      typeof codec === "string" && codec !== "none"
    return { url, bytes, ext, video: has(vcodec), audio: has(acodec) }
  })
}

export function parseHeatmap(raw: unknown): AudiencePoint[] {
  if (!Array.isArray(raw)) return []
  const points: AudiencePoint[] = []
  for (const point of raw) {
    if (typeof point !== "object" || point === null) continue
    const { start_time, end_time, value } = point as Record<string, unknown>
    if (
      typeof start_time !== "number" ||
      typeof end_time !== "number" ||
      typeof value !== "number" ||
      !Number.isFinite(start_time + end_time + value) ||
      start_time < 0 ||
      end_time <= start_time
    ) {
      continue
    }
    points.push({
      startMs: Math.round(start_time * 1000),
      endMs: Math.round(end_time * 1000),
      value: Math.min(1, Math.max(0, value)),
    })
  }
  return points.sort((a, b) => a.startMs - b.startMs)
}

const positive = (value: string | undefined) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

export function parseProgressLine(line: string) {
  const parts = line.trim().split(/\s+/)
  if (parts[0] !== PROGRESS_PREFIX) return null
  const downloaded = Number(parts[1])
  const total = positive(parts[2]) ?? positive(parts[3])
  if (!Number.isFinite(downloaded) || !total) return null
  return {
    percent: Math.min(100, Math.max(0, (downloaded / total) * 100)),
    downloadedBytes: downloaded,
    totalBytes: total,
    bytesPerSecond: positive(parts[4]),
    etaSeconds: positive(parts[5]),
  }
}

const VIDEO_SHARE = 90

export function downloadProgress(
  onProgress: (progress: DownloadProgress) => void
) {
  let streams = 0
  let finishedBytes = 0
  let current = 0
  return (line: string) => {
    if (line.startsWith("[download] Destination:")) {
      streams++
      finishedBytes += current
      current = 0
      return
    }
    const parsed = parseProgressLine(line)
    if (parsed === null) return
    current = parsed.downloadedBytes
    onProgress({
      ...parsed,
      percent:
        streams <= 1
          ? (parsed.percent * VIDEO_SHARE) / 100
          : VIDEO_SHARE + (parsed.percent * (100 - VIDEO_SHARE)) / 100,
      downloadedBytes: finishedBytes + parsed.downloadedBytes,
      totalBytes: finishedBytes + parsed.totalBytes,
    })
  }
}

const KNOWN_ERRORS: [RegExp, AppError["code"], string][] = [
  [/private video/i, "VALIDATION", "This video is private"],
  [
    /members.only|join this channel/i,
    "VALIDATION",
    "This video is for channel members only",
  ],
  [
    /confirm your age|age.restricted|inappropriate for some users/i,
    "VALIDATION",
    "This video is age-restricted and can't be downloaded without signing in",
  ],
  [
    /HTTP Error 429|too many requests/i,
    "EXTERNAL",
    "The site is rate limiting downloads. Try again in a few minutes.",
  ],
  [
    /larger than max-filesize|File is larger than/i,
    "TOO_LARGE",
    "This video is larger than the upload limit",
  ],
  [
    /unsupported url|is not a valid url/i,
    "VALIDATION",
    "This link isn't a video page yt-dlp can download",
  ],
  [
    /video unavailable|video is unavailable|has been removed|does not exist|HTTP Error 404/i,
    "NOT_FOUND",
    "This video is unavailable or was removed",
  ],
  [
    /live event will begin|premieres in/i,
    "VALIDATION",
    "This video hasn't premiered yet",
  ],
  [
    /unable to download webpage|getaddrinfo|timed out|connection (reset|refused)/i,
    "EXTERNAL",
    "Couldn't reach the site. Check your connection and try again.",
  ],
  [
    /Requested format is not available|No video formats found/i,
    "DEPENDENCY_MISSING",
    "yt-dlp found nothing it can play for this video, which usually means it's out of date. Update it (brew upgrade yt-dlp) and try again.",
  ],
]

const RESEARCH_ERRORS: [RegExp, AppError["code"], string][] = [
  [
    /HTTP Error 429|too many requests/i,
    "EXTERNAL",
    "YouTube is limiting searches right now. Research again in a few minutes.",
  ],
  [
    /unable to download webpage|getaddrinfo|timed out|connection (reset|refused)/i,
    "EXTERNAL",
    "Couldn't reach YouTube. Check your connection and research again.",
  ],
  [
    /Requested format is not available|No video formats found|unsupported url/i,
    "DEPENDENCY_MISSING",
    "yt-dlp couldn't search YouTube, which usually means it's out of date. Update it (brew upgrade yt-dlp) and research again.",
  ],
]

export const YTDLP_STALE_DAYS = 21

export function ytDlpAgeDays(version: string, now = new Date()): number | null {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(version.trim())
  if (!match) return null
  const released = Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!)
  return Math.floor((now.getTime() - released) / 86_400_000)
}

export function describeYtDlpError(
  stderr: string,
  {
    withCookies = false,
    viaExtension = false,
    relayed = false,
    research = false,
  }: {
    withCookies?: boolean
    viaExtension?: boolean
    relayed?: boolean
    research?: boolean
  } = {}
): AppError {
  if (/not a bot/i.test(stderr)) {
    return new AppError(
      "DEPENDENCY_MISSING",
      relayed
        ? research
          ? "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then research again."
          : "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then import the link again."
        : viaExtension
          ? research
            ? "YouTube wants to confirm this isn't a bot. Install the Nimbus extension and research again."
            : "YouTube wants to confirm this isn't a bot. Install the Nimbus extension and import the link again."
          : withCookies
            ? "YouTube still wants a sign-in to confirm this isn't a bot. Sign in to YouTube in the browser set in YTDLP_COOKIES_FROM_BROWSER (or refresh YTDLP_COOKIES) and try again."
            : "YouTube wants a sign-in to confirm this isn't a bot. Set YTDLP_COOKIES_FROM_BROWSER to a browser you're signed in to (dia, chrome, safari, firefox, ...) in .env.local, restart, and try again.",
      { details: { botCheck: true } }
    )
  }
  for (const [pattern, code, message] of research
    ? RESEARCH_ERRORS
    : KNOWN_ERRORS) {
    if (pattern.test(stderr)) return new AppError(code, message)
  }
  const lastError = stderr
    .split(/\r?\n/)
    .reverse()
    .find((line) => line.startsWith("ERROR:"))
  const reason = lastError
    ?.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{6,}:\s+)?/, "")
    .slice(0, 200)
  if (research) {
    return new AppError(
      "EXTERNAL",
      reason ? `YouTube search failed: ${reason}` : "YouTube search failed"
    )
  }
  return new AppError(
    "EXTERNAL",
    reason ? `Download failed: ${reason}` : "Download failed"
  )
}
