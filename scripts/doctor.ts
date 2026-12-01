import "@/lib/load-env"

import {
  access,
  constants,
  mkdir,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"

import {
  DeleteObjectCommand,
  GetBucketCorsCommand,
  HeadBucketCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3"
import { Client } from "pg"

import { cookieDatabasePath } from "@/features/downloads/browser-cookies"
import { parseBrowserSpec } from "@/features/downloads/chromium-cookies"
import {
  YTDLP_STALE_DAYS,
  ytDlpAgeDays,
} from "@/features/downloads/yt-dlp-parse"
import {
  CAPTION_FONT_IDS,
  CAPTION_FONTS,
  SCRIPT_FONTS,
} from "@/features/captions/styles"
import { chooseEncoder } from "@/features/render/filtergraph"
import {
  ICON_FONT_PATH,
  installedCaptionFonts,
  scriptFontInstalled,
} from "@/features/render/fonts"
import { ELEVENLABS_URL } from "@/features/voice/elevenlabs"
import { COMMONS_API, commonsUserAgent } from "@/features/footage/commons"
import { PEXELS_URL } from "@/features/footage/pexels"
import { PIXABAY_URL } from "@/features/footage/pixabay"
import { STOCK_VOICES, VOICE_KEYS } from "@/features/voice/voices"
import { getEnv } from "@/lib/env"
import { getFfmpegCapabilities } from "@/lib/media/capabilities"
import { runProcess } from "@/lib/process/run"
import { createS3Client } from "@/lib/storage"

import { modelFile } from "./setup-vision"

type Level = "ok" | "warn" | "fail"
type Check = { name: string; level: Level; detail: string }

const checks: Check[] = []
const add = (name: string, level: Level, detail: string) =>
  checks.push({ name, level, detail })

async function main() {
  const strict = process.argv.includes("--strict")

  const [major] = process.versions.node.split(".").map(Number)
  add(
    "node",
    (major ?? 0) >= 22 ? "ok" : "fail",
    `v${process.versions.node} (needs ≥ 22)`
  )

  let env: ReturnType<typeof getEnv>
  try {
    env = getEnv()
    add("env", "ok", "valid")
  } catch (error) {
    add("env", "fail", String(error))
    return finish(strict)
  }

  if (env.NIMBUS_ROLE === "web") {
    add("worker tools", "ok", "skipped (NIMBUS_ROLE=web, worker only)")
  } else {
    await checkWorkerTools(env)
  }

  add(
    "anthropic",
    env.ANTHROPIC_API_KEY
      ? "ok"
      : env.HIGHLIGHT_SELECTOR === "anthropic"
        ? "fail"
        : "warn",
    env.ANTHROPIC_API_KEY
      ? `key configured, model ${env.ANTHROPIC_MODEL}`
      : "ANTHROPIC_API_KEY missing"
  )

  const unsetSecrets = ["BETTER_AUTH_SECRET", "NIMBUS_SECRET_KEY"].filter(
    (name) => !process.env[name]
  )
  const socialProviders = [
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && "Google",
    env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && "Twitch",
  ].filter(Boolean)
  add(
    "accounts",
    unsetSecrets.length ? "warn" : "ok",
    [
      unsetSecrets.length
        ? `${unsetSecrets.join(" and ")} unset: using development secrets (required in production)`
        : "secrets configured",
      socialProviders.length
        ? `sign-in with ${socialProviders.join(" and ")}`
        : "email and password only",
    ].join("; ")
  )

  const googleConfigured = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
  )
  add(
    "youtube",
    googleConfigured ? "ok" : "warn",
    googleConfigured
      ? "Google credentials configured"
      : "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET unset: clips cannot be published to YouTube"
  )

  const aiVideoReady =
    (env.AI_WRITER === "fake" || Boolean(env.ANTHROPIC_API_KEY)) &&
    googleConfigured
  add(
    "ai video",
    aiVideoReady ? "ok" : "warn",
    aiVideoReady
      ? `writer ${env.AI_WRITER}, Google OAuth client configured`
      : "AI video research needs ANTHROPIC_API_KEY and a Google OAuth client (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET)"
  )

  await checkVoice(env)
  await checkStock(env)
  await checkCommons(env)
  checkCards(env)

  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 3_000,
  })
  try {
    await client.connect()
    const { rows } = await client.query<{ version: string }>(
      "select current_setting('server_version') as version"
    )
    add(
      "postgres",
      "ok",
      `${rows[0]?.version ?? "connected"} (${new URL(env.DATABASE_URL).host})`
    )
  } catch (error) {
    add(
      "postgres",
      "fail",
      `${String(error)}; start it with docker compose up -d db`
    )
  } finally {
    await client.end().catch(() => undefined)
  }

  try {
    await mkdir(env.DATA_DIR, { recursive: true })
    const probeFile = path.join(env.DATA_DIR, `.doctor-${process.pid}`)
    await writeFile(probeFile, "ok")
    await rm(probeFile)
    add("data dir", "ok", `${env.DATA_DIR} writable`)
  } catch (error) {
    add("data dir", "fail", `${env.DATA_DIR}: ${String(error)}`)
  }

  await checkStorage(env)
  await checkScratchDir(env)

  finish(strict)
}

async function checkWorkerTools(env: ReturnType<typeof getEnv>) {
  const caps = await getFfmpegCapabilities(env.FFMPEG_PATH)
  add(
    "ffmpeg",
    caps.available ? "ok" : "fail",
    caps.available
      ? `${env.FFMPEG_PATH} ${caps.version}`
      : `${env.FFMPEG_PATH} not found`
  )
  if (caps.available) {
    add(
      "libx264",
      caps.hasLibx264 ? "ok" : "fail",
      caps.hasLibx264 ? "available" : "missing encoder libx264"
    )
    add(
      "libass",
      caps.hasLibass ? "ok" : "warn",
      caps.hasLibass
        ? "ass filter available"
        : "no ass filter: captions can't be burned in (see README → ffmpeg with libass)"
    )
    for (const filter of ["silencedetect", "ebur128"]) {
      add(
        filter,
        caps.filters.has(filter) ? "ok" : "fail",
        caps.filters.has(filter) ? "available" : "missing"
      )
    }
    for (const filter of ["drawtext", "tile", "untile"]) {
      add(
        filter,
        caps.filters.has(filter) ? "ok" : "warn",
        caps.filters.has(filter)
          ? "available"
          : `missing: AI video footage needs ${filter}`
      )
    }
    add(
      "hw encoders",
      "ok",
      caps.hardwareEncoders.length
        ? caps.hardwareEncoders.join(", ")
        : "none (software only)"
    )
    const encoder = chooseEncoder(env.VIDEO_ENCODER, caps.encoders)
    add(
      "video encoder",
      caps.encoders.has(encoder) ? "ok" : "fail",
      `${encoder} (VIDEO_ENCODER=${env.VIDEO_ENCODER})`
    )
  }

  try {
    const probe = await runProcess(env.FFPROBE_PATH, ["-version"], {
      timeoutMs: 10_000,
    })
    add("ffprobe", probe.code === 0 ? "ok" : "fail", env.FFPROBE_PATH)
  } catch {
    add("ffprobe", "fail", `${env.FFPROBE_PATH} not found`)
  }

  add(
    "transcription",
    "ok",
    env.TRANSCRIBER === "fake"
      ? "fake transcriber"
      : "Groq whisper with each workspace's key; skipped when a workspace has none"
  )
  try {
    const ytdlp = await runProcess(env.YTDLP_PATH, ["--version"], {
      timeoutMs: 10_000,
    })
    const version = ytdlp.stdout.trim()
    const age = ytdlp.code === 0 ? ytDlpAgeDays(version) : null
    if (age !== null && age > YTDLP_STALE_DAYS) {
      add(
        "yt-dlp",
        "warn",
        `${version} is ${age} days old; YouTube breaks old releases (brew upgrade yt-dlp)`
      )
    } else {
      add(
        "yt-dlp",
        ytdlp.code === 0 ? "ok" : "warn",
        ytdlp.code === 0
          ? `${version} (link imports)`
          : `${env.YTDLP_PATH} failed; link imports won't work`
      )
    }
  } catch {
    add(
      "yt-dlp",
      "warn",
      `${env.YTDLP_PATH} not found; link imports won't work (brew install yt-dlp)`
    )
  }
  const cookies = [
    env.YTDLP_COOKIES_FROM_BROWSER &&
      `browser: ${env.YTDLP_COOKIES_FROM_BROWSER}`,
    env.YTDLP_COOKIES && `file: ${env.YTDLP_COOKIES}`,
    env.YTDLP_COOKIES_TEXT && "text (YTDLP_COOKIES_TEXT)",
  ].filter(Boolean)
  const browser = env.YTDLP_COOKIES_FROM_BROWSER
    ? parseBrowserSpec(env.YTDLP_COOKIES_FROM_BROWSER)
    : null
  if (browser) {
    try {
      await access(cookieDatabasePath(browser), constants.R_OK)
    } catch {
      add(
        "yt-dlp cookies",
        "warn",
        `no cookies for ${browser.browser} profile "${browser.profile}" at ${cookieDatabasePath(browser)}`
      )
    }
  }
  add(
    "yt-dlp cookies",
    cookies.length > 0 ? "ok" : "warn",
    cookies.length > 0
      ? cookies.join(", ")
      : 'not set; YouTube may block imports with a "confirm you\'re not a bot" check (set YTDLP_COOKIES_FROM_BROWSER)'
  )
  try {
    await access(modelFile, constants.R_OK)
    add("face detection", "ok", path.relative(process.cwd(), modelFile))
  } catch {
    add(
      "face detection",
      "warn",
      "MediaPipe assets missing; run pnpm run setup:vision (border detection still works)"
    )
  }

  const missingFonts = CAPTION_FONT_IDS.filter(
    (id) => !installedCaptionFonts().includes(id)
  )
  add(
    "caption fonts",
    missingFonts.length ? "warn" : "ok",
    missingFonts.length
      ? `missing ${missingFonts.map((id) => CAPTION_FONTS[id].file).join(", ")} in assets/fonts (see README → Caption fonts)`
      : `${CAPTION_FONT_IDS.length} installed`
  )
  const missingScripts = Object.entries(SCRIPT_FONTS).filter(
    ([language]) => !scriptFontInstalled(language)
  )
  add(
    "CJK fonts",
    missingScripts.length ? "warn" : "ok",
    missingScripts.length
      ? `missing ${missingScripts.map(([, font]) => font.file).join(", ")}; Japanese, Korean and Chinese captions won't render (run pnpm fonts:cjk)`
      : `${Object.keys(SCRIPT_FONTS).length} installed`
  )
}

async function checkVoice(env: ReturnType<typeof getEnv>) {
  if (env.VOICE_SYNTH === "fake") {
    add("voice", "ok", "synth fake")
    return
  }
  const apiKey = env.ELEVENLABS_API_KEY
  if (!apiKey) {
    add("voice", "warn", "AI video voicing needs ELEVENLABS_API_KEY")
    return
  }
  const missing: string[] = []
  for (const voice of Object.values(STOCK_VOICES)) {
    const response = await fetch(
      `${ELEVENLABS_URL}/v1/voices/${voice.elevenLabsId}`,
      { headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(10_000) }
    ).catch(() => null)
    if (!response?.ok) missing.push(voice.name)
  }
  const found = VOICE_KEYS.length - missing.length
  add(
    "voice",
    missing.length ? "warn" : "ok",
    missing.length
      ? `key configured, model ${env.ELEVENLABS_MODEL}, ${found} voices found; missing ${missing.join(", ")}`
      : `key configured, model ${env.ELEVENLABS_MODEL}, ${found} voices found`
  )
}

async function checkStock(env: ReturnType<typeof getEnv>) {
  if (env.STOCK_FOOTAGE === "fake") {
    add("stock", "ok", "library fake")
    return
  }
  if (env.STOCK_FOOTAGE === "pixabay") {
    await checkPixabay(env.PIXABAY_API_KEY)
    return
  }
  const apiKey = env.PEXELS_API_KEY
  if (!apiKey) {
    add("stock", "warn", "AI video stock footage needs PEXELS_API_KEY")
    return
  }
  const response = await fetch(
    `${PEXELS_URL}/v1/videos/search?query=nature&per_page=1`,
    { headers: { authorization: apiKey }, signal: AbortSignal.timeout(10_000) }
  ).catch(() => null)
  if (!response?.ok) {
    add(
      "stock",
      "warn",
      `key configured, search failed${response ? ` (${response.status})` : ""}`
    )
    return
  }
  add(
    "stock",
    "ok",
    `key configured, ${response.headers.get("x-ratelimit-remaining") ?? "unknown"} requests left this month`
  )
}

async function checkPixabay(apiKey: string | undefined) {
  if (!apiKey) {
    add("stock", "warn", "AI video stock footage needs PIXABAY_API_KEY")
    return
  }
  const url = new URL("/api/videos/", PIXABAY_URL)
  url.search = new URLSearchParams({
    key: apiKey,
    q: "nature",
    per_page: "3",
  }).toString()
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!response?.ok) {
    add(
      "stock",
      "warn",
      `key configured, search failed${response ? ` (${response.status})` : ""}`
    )
    return
  }
  add(
    "stock",
    "ok",
    `key configured, ${response.headers.get("x-ratelimit-remaining") ?? "unknown"} requests left this minute`
  )
}

async function checkCommons(env: ReturnType<typeof getEnv>) {
  if (env.COMMONS_LIBRARY !== "wikimedia") {
    add("commons", "ok", `library ${env.COMMONS_LIBRARY}`)
    return
  }
  const url = new URL(COMMONS_API)
  url.search = new URLSearchParams({
    action: "query",
    meta: "siteinfo",
    format: "json",
  }).toString()
  const response = await fetch(url, {
    headers: { "user-agent": commonsUserAgent(env.COMMONS_CONTACT) },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  await response?.body?.cancel()
  if (!response?.ok) {
    add(
      "commons",
      "warn",
      `Wikimedia Commons didn't answer${response ? ` (${response.status})` : ""}`
    )
    return
  }
  add("commons", "ok", "reachable")
  if (!env.COMMONS_CONTACT) {
    add(
      "commons",
      "warn",
      "set COMMONS_CONTACT so Wikimedia can reach the operator"
    )
  }
}

function checkCards(env: ReturnType<typeof getEnv>) {
  if (env.CARD_DESIGNER === "fake") {
    add("cards", "ok", "designer fake")
    return
  }
  if (!env.ANTHROPIC_API_KEY) {
    add(
      "cards",
      "warn",
      "Designed cards need ANTHROPIC_API_KEY; empty shots get plain title cards"
    )
    return
  }
  if (!existsSync(ICON_FONT_PATH)) {
    add(
      "cards",
      "warn",
      `Claude designs, icon font missing (${path.relative(process.cwd(), ICON_FONT_PATH)})`
    )
    return
  }
  add("cards", "ok", "Claude designs, icon font found")
}

async function checkStorage(env: ReturnType<typeof getEnv>) {
  if (env.STORAGE_BACKEND === "local") {
    add("storage", "ok", `local (${env.DATA_DIR})`)
    return
  }
  const bucket = env.S3_BUCKET!
  const client = createS3Client(env)
  const target = env.S3_ENDPOINT ?? `AWS ${env.S3_REGION}`
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }))
    const key = `doctor/probe-${process.pid}`
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: "ok" })
    )
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    add(
      "storage",
      "ok",
      `s3 bucket ${bucket} at ${target} reachable and writable`
    )
  } catch (error) {
    add("storage", "fail", `s3 bucket ${bucket} at ${target}: ${String(error)}`)
    return
  }
  const origin = new URL(env.BETTER_AUTH_URL).origin
  try {
    const { CORSRules = [] } = await client.send(
      new GetBucketCorsCommand({ Bucket: bucket })
    )
    const missing = ["GET", "PUT", "HEAD"].filter(
      (method) =>
        !CORSRules.some(
          (rule) =>
            rule.AllowedMethods?.includes(method) &&
            rule.AllowedOrigins?.some((o) => o === "*" || o === origin)
        )
    )
    add(
      "storage cors",
      missing.length ? "warn" : "ok",
      missing.length
        ? `${origin} is not allowed for ${missing.join(", ")}: browsers can't load or upload media (see docs/DEPLOY.md)`
        : `${origin} allowed for GET, PUT, HEAD`
    )
  } catch (error) {
    const { name } = error as { name?: string }
    add(
      "storage cors",
      "warn",
      name === "NoSuchCORSConfiguration"
        ? `no CORS rules: browsers can't load or upload media from ${origin} (see docs/DEPLOY.md)`
        : `can't read bucket CORS (${name ?? String(error)}); set it by hand (see docs/DEPLOY.md)`
    )
  }
}

async function checkScratchDir(env: ReturnType<typeof getEnv>) {
  try {
    await mkdir(env.SCRATCH_DIR, { recursive: true })
    const probeFile = path.join(env.SCRATCH_DIR, `.doctor-${process.pid}`)
    await writeFile(probeFile, "ok")
    await rm(probeFile)
    const { bavail, bsize } = await statfs(env.SCRATCH_DIR)
    add(
      "scratch dir",
      "ok",
      `${env.SCRATCH_DIR} writable, ${((bavail * bsize) / 1024 ** 3) | 0} GiB free`
    )
  } catch (error) {
    add("scratch dir", "fail", `${env.SCRATCH_DIR}: ${String(error)}`)
  }
}

function finish(strict: boolean) {
  const icon: Record<Level, string> = { ok: "✔", warn: "!", fail: "✖" }
  const width = Math.max(...checks.map((c) => c.name.length))
  for (const check of checks) {
    console.log(
      `${icon[check.level]} ${check.name.padEnd(width)}  ${check.detail}`
    )
  }
  const failed = checks.some(
    (c) => c.level === "fail" || (strict && c.level === "warn")
  )
  process.exitCode = failed ? 1 : 0
}

void main()
