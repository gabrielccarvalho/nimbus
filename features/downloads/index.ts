import "server-only"

import { getDb } from "@/lib/db"
import { getEnv } from "@/lib/env"
import { getStorage } from "@/lib/storage"

import { exportBrowserCookies } from "./browser-cookies"
import { parseBrowserSpec } from "./chromium-cookies"
import { materializeCookiesText } from "./cookies-text"
import type { Downloader } from "./downloader"
import { FakeDownloader } from "./fake"
import { FallbackDownloader, RelayDownloader, UnavailableRelay } from "./relay"
import { YtDlpDownloader } from "./yt-dlp"

export function getDownloader(
  options: { relayUserId?: string | null; jobId?: string } = {}
): Downloader {
  const env = getEnv()
  if (env.DOWNLOADER === "fake")
    return new FakeDownloader(env.FAKE_DOWNLOAD_FILE)
  const browser = env.YTDLP_COOKIES_FROM_BROWSER
    ? parseBrowserSpec(env.YTDLP_COOKIES_FROM_BROWSER)
    : null
  const direct = new YtDlpDownloader({
    binary: env.YTDLP_PATH,
    ffmpeg: env.FFMPEG_PATH,
    cookiesFromBrowser: browser ? undefined : env.YTDLP_COOKIES_FROM_BROWSER,
    cookiesFile:
      env.YTDLP_COOKIES ??
      (env.YTDLP_COOKIES_TEXT && !env.YTDLP_COOKIES_FROM_BROWSER
        ? materializeCookiesText(env.SCRATCH_DIR, env.YTDLP_COOKIES_TEXT)
        : undefined),
    exportCookies: browser ? () => exportBrowserCookies(browser) : undefined,
  })
  if (
    !options.jobId ||
    env.STORAGE_BACKEND !== "s3" ||
    env.YOUTUBE_VIA_EXTENSION === "never"
  ) {
    return direct
  }
  // The importer's browser never gets the server's YouTube cookies.
  const relay = options.relayUserId
    ? new RelayDownloader({
        db: getDb(),
        userId: options.relayUserId,
        jobId: options.jobId,
        ytDlp: { binary: env.YTDLP_PATH, ffmpeg: env.FFMPEG_PATH },
        storage: getStorage(),
      })
    : new UnavailableRelay()
  return new FallbackDownloader(direct, relay, env.YOUTUBE_VIA_EXTENSION)
}
