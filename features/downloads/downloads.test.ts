import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { describe, expect, it, vi } from "vitest"

import { fakeJpeg } from "../footage/fake-jpeg"
import type { DownloadProgress, Downloader } from "./downloader"
import { FakeDownloader } from "./fake"
import {
  isPublicUrl,
  isYouTubeImageUrl,
  isYouTubeUrl,
  isYouTubeVideoId,
  parseVideoUrl,
  placeholderName,
} from "./url"
import {
  describeYtDlpError,
  parseHeatmap,
  parseInfo,
  parseProgressLine,
  parseResolvedFormats,
  downloadProgress,
  ytDlpAgeDays,
} from "./yt-dlp-parse"

describe("parseVideoUrl", () => {
  it.each([
    [
      "https://www.youtube.com/watch?v=abc123#t=10",
      "https://www.youtube.com/watch?v=abc123",
    ],
    ["  youtu.be/abc123 ", "https://youtu.be/abc123"],
    ["http://www.twitch.tv/videos/42", "http://www.twitch.tv/videos/42"],
  ])("accepts %s", (input, expected) => {
    expect(parseVideoUrl(input)).toBe(expected)
  })

  it.each([
    [""],
    ["not a link"],
    ["ftp://example.com/video.mp4"],
    ["file:///etc/passwd"],
    ["javascript:alert(1)"],
    ["http://localhost:3000/video"],
    ["http://127.0.0.1/video"],
    ["http://192.168.1.10/video"],
    ["http://10.0.0.1/video"],
    ["http://[::1]/video"],
    ["http://printer.local/video"],
    [`https://example.com/${"a".repeat(2100)}`],
    [42],
  ])("rejects %j", (input) => {
    expect(() => parseVideoUrl(input)).toThrow("Paste a link to a video")
  })

  it("checks thumbnail links the same way", () => {
    expect(isPublicUrl("https://i.ytimg.com/vi/abc/hq.jpg")).toBe(true)
    expect(isPublicUrl("https://127.0.0.1/hq.jpg")).toBe(false)
  })

  it("names a project from the video id until the title is known", () => {
    expect(placeholderName("https://www.youtube.com/watch?v=abc123")).toBe(
      "youtube.com abc123"
    )
    expect(placeholderName("https://youtu.be/xyz")).toBe("youtu.be xyz")
    expect(placeholderName("https://example.com/")).toBe("example.com")
  })
})

describe("parseInfo", () => {
  it("reads title, duration, live state and size", () => {
    expect(
      parseInfo(
        JSON.stringify({
          title: " My stream ",
          duration: 3725.5,
          live_status: "was_live",
          filesize_approx: 1_500_000_000,
          thumbnail: "https://i.ytimg.com/vi/abc/maxresdefault.jpg",
          language: "pt-BR",
          heatmap: [
            { start_time: 37.255, end_time: 74.51, value: 0.42 },
            { start_time: 0, end_time: 37.255, value: 1 },
          ],
        })
      )
    ).toEqual({
      title: "My stream",
      language: "pt-BR",
      durationMs: 3_725_500,
      isLive: false,
      approxBytes: 1_500_000_000,
      thumbnailUrl: "https://i.ytimg.com/vi/abc/maxresdefault.jpg",
      heatmap: [
        { startMs: 0, endMs: 37_255, value: 1 },
        { startMs: 37_255, endMs: 74_510, value: 0.42 },
      ],
    })
  })

  it("flags live and upcoming streams", () => {
    expect(parseInfo('{"is_live":true}').isLive).toBe(true)
    expect(parseInfo('{"live_status":"is_upcoming"}').isLive).toBe(true)
  })

  it("tolerates missing fields", () => {
    expect(parseInfo("{}")).toEqual({
      title: "",
      language: null,
      durationMs: null,
      isLive: false,
      approxBytes: null,
      thumbnailUrl: null,
      heatmap: [],
    })
    expect(
      parseInfo('{"thumbnail":"file:///etc/passwd"}').thumbnailUrl
    ).toBeNull()
  })

  it("skips malformed heatmap points and clamps values", () => {
    expect(
      parseHeatmap([
        { start_time: 10, end_time: 5, value: 0.5 },
        { start_time: "0", end_time: 5, value: 0.5 },
        null,
        { start_time: 0, end_time: 5, value: 1.4 },
      ])
    ).toEqual([{ startMs: 0, endMs: 5000, value: 1 }])
    expect(parseHeatmap(null)).toEqual([])
  })

  it("rejects playlists and garbage", () => {
    expect(() => parseInfo('{"_type":"playlist"}')).toThrow(/single video/)
    expect(() => parseInfo("nope")).toThrow(/unreadable/)
  })
})

describe("progress", () => {
  it("parses progress lines", () => {
    expect(parseProgressLine("progress 50 200 NA 25 6")).toEqual({
      percent: 25,
      downloadedBytes: 50,
      totalBytes: 200,
      bytesPerSecond: 25,
      etaSeconds: 6,
    })
    expect(parseProgressLine("progress 50 NA 100 NA NA")).toMatchObject({
      percent: 50,
      bytesPerSecond: null,
      etaSeconds: null,
    })
    expect(parseProgressLine("progress 10 NA NA")).toBeNull()
    expect(parseProgressLine("[download] Destination: x")).toBeNull()
  })

  it("weights the video stream before the audio stream", () => {
    const onProgress = vi.fn()
    const line = downloadProgress(onProgress)
    line("[download] Destination: dir/source.f137.mp4")
    line("progress 50 100 NA")
    line("progress 100 100 NA")
    line("[download] Destination: dir/source.f140.m4a")
    line("progress 100 100 NA")
    line("[Merger] Merging formats into dir/source.mp4")
    const calls = onProgress.mock.calls.map(([p]) => p as DownloadProgress)
    expect(calls.map((p) => p.percent)).toEqual([45, 90, 100])
    expect(calls.at(-1)).toMatchObject({
      downloadedBytes: 200,
      totalBytes: 200,
    })
  })
})

describe("isYouTubeUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=abc", true],
    ["https://m.youtube.com/watch?v=abc", true],
    ["https://youtu.be/abc", true],
    ["https://www.twitch.tv/videos/1", false],
    ["https://notyoutube.com/watch?v=abc", false],
    ["not a url", false],
  ])("%s → %s", (url, expected) => {
    expect(isYouTubeUrl(url)).toBe(expected)
  })
})

describe("isYouTubeImageUrl", () => {
  it.each([
    ["https://i.ytimg.com/sb/abc/storyboard3_L2/M0.jpg?sigh=x", true],
    ["https://i9.ytimg.com/vi/abc/hqdefault.jpg", true],
    ["http://i.ytimg.com/sb/abc/M0.jpg", false],
    ["https://i.ytimg.com.evil.com/sb/abc/M0.jpg", false],
    ["https://evilytimg.com/sb/abc/M0.jpg", false],
    ["https://www.youtube.com/watch?v=abc", false],
    ["https://user@i.ytimg.com/sb/abc/M0.jpg", false],
    ["https://i.ytimg.com:8443/sb/abc/M0.jpg", false],
    ["not a url", false],
  ])("%s → %s", (url, expected) => {
    expect(isYouTubeImageUrl(url)).toBe(expected)
  })
})

describe("isYouTubeVideoId", () => {
  it.each([
    ["QdBZY2fkU-0", true],
    ["yt-cc-1", true],
    ["-abc", false],
    ["../etc", false],
    ["a b", false],
    ["", false],
    ["a".repeat(65), false],
  ])("%s → %s", (id, expected) => {
    expect(isYouTubeVideoId(id)).toBe(expected)
  })
})

describe("FakeDownloader footage", () => {
  const fake: Downloader = new FakeDownloader(undefined)

  it("lists Creative Commons hits for a CC-filtered search", async () => {
    const hits = await fake.listing(
      "https://www.youtube.com/results?search_query=gta&sp=EgIwAQ%253D%253D",
      20
    )
    expect(hits.map((hit) => hit.videoId)).toEqual([
      "yt-cc-1",
      "yt-cc-2",
      "yt-cc-3",
    ])
    expect(hits[0]!.title).toBe("gta: Fake CC footage 1")
    expect(hits.every((hit) => hit.durationMs === 20_000)).toBe(true)
  })

  it("lists official hits otherwise", async () => {
    const hits = await fake.listing(
      "https://www.youtube.com/@RockstarGames/search?query=gta",
      20
    )
    expect(hits.map((hit) => hit.videoId)).toEqual([
      "yt-official-1",
      "yt-official-2",
    ])
    expect(hits[1]!.title).toBe("gta: Fake official footage 2")
  })

  it("gives CC videos the CC licence and official ones the channel handle", async () => {
    expect(await fake.details("yt-cc-2")).toMatchObject({
      license: "Creative Commons Attribution license (reuse allowed)",
    })
    expect(await fake.details("yt-official-1")).toMatchObject({
      license: null,
      channelHandle: "@RockstarGames",
    })
  })

  it("describes one 5×5 storyboard sheet covering 20 s", async () => {
    expect((await fake.details("yt-cc-1")).storyboard).toEqual({
      width: 160,
      height: 90,
      columns: 5,
      rows: 5,
      fps: 0.5,
      sheets: [
        { url: "https://i.ytimg.com/sb/fake/0.jpg", durationMs: 20_000 },
      ],
    })
  })

  it("fetches an 800×450 JPEG", async () => {
    expect(await fake.fetchImage("https://i.ytimg.com/sb/fake/0.jpg")).toBe(
      await fakeJpeg(800, 450)
    )
  })

  it("copies the fake file for a section, from its start", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "fake-section-"))
    try {
      const source = path.join(dir, "fake.mp4")
      await writeFile(source, "video")
      const section = await new FakeDownloader(source).downloadSection({
        videoId: "yt-cc-1",
        startMs: 4_000,
        endMs: 9_000,
        dir: path.join(dir, "out"),
      })
      expect(section.offsetMs).toBe(0)
      expect(await readFile(section.file, "utf8")).toBe("video")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("ytDlpAgeDays", () => {
  it("reads the release date from the version", () => {
    const now = new Date("2026-11-27T12:00:00Z")
    expect(ytDlpAgeDays("2026.10.26", now)).toBe(32)
    expect(ytDlpAgeDays("2026.11.23.232614", now)).toBe(4)
    expect(ytDlpAgeDays("nightly", now)).toBeNull()
  })
})

describe("describeYtDlpError", () => {
  it.each([
    ["ERROR: [youtube] abc: Private video. Sign in", "VALIDATION", /private/],
    [
      "ERROR: [youtube] abc: Join this channel to get access",
      "VALIDATION",
      /members only/,
    ],
    [
      "ERROR: [youtube] abc: Sign in to confirm your age",
      "VALIDATION",
      /age-restricted/,
    ],
    [
      "ERROR: [youtube] abc: Sign in to confirm you’re not a bot",
      "DEPENDENCY_MISSING",
      /YTDLP_COOKIES_FROM_BROWSER/,
    ],
    ["ERROR: HTTP Error 429: Too Many Requests", "EXTERNAL", /rate limiting/],
    ["ERROR: [youtube] abc: Video unavailable", "NOT_FOUND", /unavailable/],
    [
      "ERROR: [youtube] xxxxxxxxxxx: This video is unavailable",
      "NOT_FOUND",
      /unavailable/,
    ],
    [
      "ERROR: [youtube] jNQXAC9IVRw: Something new broke",
      "EXTERNAL",
      /^Download failed: Something new broke$/,
    ],
    ["ERROR: Unsupported URL: https://x.com", "VALIDATION", /isn't a video/],
    [
      "ERROR: [youtube] abc: Requested format is not available. Use --list-formats for a list of available formats",
      "DEPENDENCY_MISSING",
      /out of date/,
    ],
    [
      "ERROR: [youtube] abc: No video formats found!; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues",
      "DEPENDENCY_MISSING",
      /out of date/,
    ],
    [
      "ERROR: Unable to download webpage: <urlopen error getaddrinfo failed>",
      "EXTERNAL",
      /Couldn't reach/,
    ],
    [
      "ERROR: [generic] something odd",
      "EXTERNAL",
      /^Download failed: something odd$/,
    ],
    ["", "EXTERNAL", /^Download failed$/],
  ])("maps %j", (stderr, code, message) => {
    const error = describeYtDlpError(stderr)
    expect(error.code).toBe(code)
    expect(error.message).toMatch(message)
  })

  it("tells the user to refresh cookies when they're already set", () => {
    const error = describeYtDlpError(
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot",
      { withCookies: true }
    )
    expect(error.code).toBe("DEPENDENCY_MISSING")
    expect(error.message).toMatch(/still wants a sign-in/)
  })

  it("points hosted instances at the extension instead of cookies", () => {
    const error = describeYtDlpError(
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot",
      { viaExtension: true }
    )
    expect(error.message).toBe(
      "YouTube wants to confirm this isn't a bot. Install the Nimbus extension and import the link again."
    )
    expect(error.details).toEqual({ botCheck: true })
  })

  it("asks the importer's browser when a relayed request is bot-checked", () => {
    const error = describeYtDlpError(
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot",
      { relayed: true, withCookies: true }
    )
    expect(error.message).toBe(
      "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then import the link again."
    )
    expect(error.details).toEqual({ botCheck: true })
  })

  it("asks for research again, not an import, when a search fails", () => {
    const botCheck = "ERROR: [youtube] abc: Sign in to confirm you're not a bot"
    expect(
      describeYtDlpError(botCheck, { relayed: true, research: true }).message
    ).toBe(
      "YouTube is asking your browser to confirm this isn't a bot. Open YouTube in this browser, then research again."
    )
    expect(
      describeYtDlpError(botCheck, { viaExtension: true, research: true })
        .message
    ).toBe(
      "YouTube wants to confirm this isn't a bot. Install the Nimbus extension and research again."
    )
    expect(
      describeYtDlpError("ERROR: something broke", { research: true }).message
    ).toBe("YouTube search failed: something broke")
  })

  it.each([
    [
      "ERROR: HTTP Error 429: Too Many Requests",
      "YouTube is limiting searches right now. Research again in a few minutes.",
    ],
    [
      "ERROR: Unable to download webpage: timed out",
      "Couldn't reach YouTube. Check your connection and research again.",
    ],
  ])("words known search failures for research: %s", (stderr, message) => {
    expect(describeYtDlpError(stderr, { research: true }).message).toBe(message)
  })

  it("marks the bot check so it can be retried through the browser", () => {
    expect(
      describeYtDlpError(
        "ERROR: [youtube] abc: Sign in to confirm you're not a bot"
      ).details
    ).toEqual({ botCheck: true })
    expect(
      describeYtDlpError("ERROR: Video unavailable").details
    ).toBeUndefined()
  })
})

describe("parseResolvedFormats", () => {
  const video = {
    url: "https://rr1.googlevideo.com/videoplayback?itag=137&clen=1000",
    filesize: 900,
    vcodec: "avc1.640028",
    acodec: "none",
    ext: "mp4",
    protocol: "https",
  }
  const audio = {
    url: "https://rr1.googlevideo.com/videoplayback?itag=140&clen=200",
    vcodec: "none",
    acodec: "mp4a.40.2",
    ext: "m4a",
    protocol: "https",
  }

  it("reads the requested video and audio formats", () => {
    const stdout = `${JSON.stringify([video, audio])}\n${JSON.stringify({ ext: "mp4" })}\n`
    expect(parseResolvedFormats(stdout)).toEqual([
      { url: video.url, bytes: 900, ext: "mp4", video: true, audio: false },
      { url: audio.url, bytes: 200, ext: "m4a", video: false, audio: true },
    ])
  })

  it("falls back to the single selected format", () => {
    const single = {
      ...video,
      url: "https://x.googlevideo.com/v?itag=18",
      acodec: "mp4a.40.2",
    }
    expect(parseResolvedFormats(`[]\n${JSON.stringify(single)}\n`)).toEqual([
      { url: single.url, bytes: 900, ext: "mp4", video: true, audio: true },
    ])
  })

  it("refuses formats without an exact size or over a manifest", () => {
    const unsized = { ...audio, url: "https://x.googlevideo.com/v?itag=140" }
    expect(() =>
      parseResolvedFormats(`[]\n${JSON.stringify(unsized)}`)
    ).toThrow(/didn't report/)
    const manifest = { ...video, protocol: "m3u8_native" }
    expect(() =>
      parseResolvedFormats(`[]\n${JSON.stringify(manifest)}`)
    ).toThrow(/can't be fetched through the browser/)
    expect(() => parseResolvedFormats("nonsense")).toThrow(/unreadable/)
  })
})
