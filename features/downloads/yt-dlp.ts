import "server-only"

import { mkdir, readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { AppError } from "@/lib/errors"
import { runProcess, type RunOptions } from "@/lib/process/run"

import type { ExportedCookies } from "./browser-cookies"
import type {
  DownloadInput,
  Downloader,
  SearchHit,
  VideoInfo,
} from "./downloader"
import {
  describeYtDlpError,
  parseInfo,
  parseResolvedFormats,
  parseSearch,
  PROGRESS_TEMPLATE,
  RESOLVE_TEMPLATES,
  downloadProgress,
  type ResolvedFormat,
  vttText,
} from "./yt-dlp-parse"

const FORMAT = [
  "bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]",
  "bv*[height<=1080]+ba",
  "b[height<=1080]",
  "b",
].join("/")

const INFO_TIMEOUT_MS = 60_000

// Signed-in requests can get no playable formats from YouTube while anonymous ones do.
const NO_FORMATS = /Requested format is not available/i

export type YtDlpOptions = {
  binary: string
  ffmpeg: string
  cookiesFromBrowser?: string
  cookiesFile?: string
  exportCookies?: () => Promise<ExportedCookies>
  viaExtension?: boolean
  // Relay mode: a request may wait timeoutMs for the importer's browser, and
  // the relay session rather than a fixed timeout ends a stalled call.
  proxy?: { url: string; timeoutMs: number }
}

export class YtDlpDownloader implements Downloader {
  readonly id = "yt-dlp"

  constructor(private readonly options: YtDlpOptions) {}

  private hasCookies() {
    return Boolean(
      this.options.cookiesFromBrowser ||
      this.options.cookiesFile ||
      this.options.exportCookies
    )
  }

  private async run(args: string[], options: RunOptions) {
    const exported = await this.options.exportCookies?.()
    let result
    try {
      result = await runProcess(
        this.options.binary,
        [...this.baseArgs(exported?.file ?? this.options.cookiesFile), ...args],
        options
      )
    } finally {
      await exported?.cleanup()
    }
    if (
      result.code !== 0 &&
      this.hasCookies() &&
      NO_FORMATS.test(result.stderrTail)
    ) {
      const anonymous = await runProcess(
        this.options.binary,
        [...this.baseArgs(undefined, { anonymous: true }), ...args],
        options
      )
      if (anonymous.code === 0) return anonymous
    }
    return result
  }

  private baseArgs(
    cookiesFile: string | undefined,
    { anonymous = false }: { anonymous?: boolean } = {}
  ) {
    const args = ["--no-playlist", "--no-warnings", "--ignore-config"]
    if (this.options.ffmpeg.includes("/")) {
      args.push("--ffmpeg-location", this.options.ffmpeg)
    }
    const { proxy } = this.options
    if (proxy) {
      args.push(
        "--proxy",
        proxy.url,
        "--no-check-certificates",
        "--socket-timeout",
        String(Math.ceil(proxy.timeoutMs / 1000))
      )
    }
    if (anonymous) return args
    if (this.options.cookiesFromBrowser) {
      args.push("--cookies-from-browser", this.options.cookiesFromBrowser)
    }
    if (cookiesFile) {
      args.push("--cookies", cookiesFile)
    }
    return args
  }

  private infoTimeoutMs() {
    return this.options.proxy ? undefined : INFO_TIMEOUT_MS
  }

  private describeError(stderr: string, { research = false } = {}) {
    return describeYtDlpError(stderr, {
      withCookies: this.hasCookies(),
      viaExtension: this.options.viaExtension,
      relayed: this.options.proxy !== undefined,
      research,
    })
  }

  async info(url: string, signal?: AbortSignal): Promise<VideoInfo> {
    const result = await this.run(
      ["--flat-playlist", "--dump-single-json", "--skip-download", url],
      { signal, timeoutMs: this.infoTimeoutMs(), stderrTailBytes: 8192 }
    )
    if (result.code !== 0) throw this.describeError(result.stderrTail)
    return parseInfo(result.stdout)
  }

  async search(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]> {
    const result = await this.run(
      [
        "--flat-playlist",
        "--dump-single-json",
        "--skip-download",
        `ytsearch${limit}:${query}`,
      ],
      { signal, timeoutMs: this.infoTimeoutMs(), stderrTailBytes: 8192 }
    )
    if (result.code !== 0) {
      throw this.describeError(result.stderrTail, { research: true })
    }
    return parseSearch(result.stdout)
  }

  async captions(
    videoId: string,
    language: string,
    dir: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    await mkdir(dir, { recursive: true })
    const result = await this.run(
      [
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs",
        `${language}.*,${language}`,
        "--sub-format",
        "vtt",
        "--paths",
        dir,
        "--output",
        "captions.%(ext)s",
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { signal, timeoutMs: this.infoTimeoutMs(), stderrTailBytes: 8192 }
    )
    if (result.code !== 0) {
      throw this.describeError(result.stderrTail, { research: true })
    }
    const file = (await readdir(dir))
      .sort()
      .find((name) => name.endsWith(".vtt"))
    if (!file) return null
    return vttText(await readFile(path.join(dir, file), "utf8")) || null
  }

  async resolve(url: string, signal?: AbortSignal): Promise<ResolvedFormat[]> {
    const result = await this.run(
      [
        "--format",
        FORMAT,
        ...RESOLVE_TEMPLATES.flatMap((template) => ["--print", template]),
        url,
      ],
      { signal, timeoutMs: this.infoTimeoutMs(), stderrTailBytes: 8192 }
    )
    if (result.code !== 0) throw this.describeError(result.stderrTail)
    return parseResolvedFormats(result.stdout)
  }

  async download({
    url,
    dir,
    maxBytes,
    signal,
    onProgress,
  }: DownloadInput): Promise<string> {
    const onLine = onProgress ? downloadProgress(onProgress) : undefined
    const result = await this.run(
      [
        "--format",
        FORMAT,
        "--merge-output-format",
        "mp4/mkv",
        "--max-filesize",
        String(maxBytes),
        "--newline",
        "--progress-template",
        PROGRESS_TEMPLATE,
        "--paths",
        dir,
        "--output",
        "source.%(ext)s",
        url,
      ],
      {
        signal,
        collectStdout: false,
        stderrTailBytes: 8192,
        onStdoutLine: onLine,
      }
    )
    if (result.code !== 0) throw this.describeError(result.stderrTail)
    const file = (await readdir(dir)).find((name) =>
      /^source\.(mp4|mkv|webm|mov)$/.test(name)
    )
    if (!file) {
      throw new AppError(
        "UNSUPPORTED_MEDIA",
        "The downloaded video isn't in a supported format"
      )
    }
    return path.join(dir, file)
  }
}
