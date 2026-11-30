import { readFileSync } from "node:fs"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { parseSearch, vttText } from "./yt-dlp-parse"

vi.mock("server-only", () => ({}))

const { YtDlpDownloader } = await import("./yt-dlp")

const readFixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, "__fixtures__", name), "utf8")

let dir: string
let calls: string

// Fails like YouTube does for signed-in requests, succeeds without cookies.
const STUB = `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  *--cookies*blocked*) echo "ERROR: [youtube] blocked: Requested format is not available. Use --list-formats for a list of available formats" >&2; exit 1 ;;
  *blocked*) echo "ERROR: [youtube] blocked: Sign in to confirm you're not a bot" >&2; exit 1 ;;
  *--cookies*) echo "ERROR: [youtube] abc: Requested format is not available. Use --list-formats for a list of available formats" >&2; exit 1 ;;
  *ytsearch*) echo '{"_type":"playlist","entries":[{"id":"abcdefghijk","title":"Hit","channel_id":"UCabc","channel":"Chan","duration":61.5,"view_count":7}]}' ;;
  *--write-subs*nosubs*) ;;
  *--write-subs*) out=""; prev=""; for a in "$@"; do [ "$prev" = "--paths" ] && out="$a"; prev="$a"; done; printf 'WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nhi <c>there</c>\\n' > "$out/captions.en.vtt" ;;
  *--print*) echo '[{"url":"https://rr1.googlevideo.com/v?itag=18","filesize":10,"vcodec":"avc1","acodec":"mp4a","ext":"mp4","protocol":"https"}]'; echo '{}' ;;
  *--format*) out=""; prev=""; for a in "$@"; do [ "$prev" = "--paths" ] && out="$a"; prev="$a"; done; : > "$out/source.mp4" ;;
  *) echo '{"id":"abc","title":"Clip","duration":60}' ;;
esac
`

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "yt-dlp-test-"))
  calls = path.join(dir, "calls.txt")
  await writeFile(path.join(dir, "yt-dlp"), STUB)
  await chmod(path.join(dir, "yt-dlp"), 0o755)
  vi.stubEnv("CALLS", calls)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

function downloader(
  cookiesFile?: string,
  proxy?: { url: string; timeoutMs: number }
) {
  return new YtDlpDownloader({
    binary: path.join(dir, "yt-dlp"),
    ffmpeg: "ffmpeg",
    cookiesFile,
    proxy,
  })
}

describe("YtDlpDownloader", () => {
  it("retries without cookies when signed-in requests get no formats", async () => {
    const file = await downloader("/tmp/cookies.txt").download({
      url: "https://www.youtube.com/watch?v=abc",
      dir,
      maxBytes: 1000,
    })

    expect(file).toBe(path.join(dir, "source.mp4"))
    const lines = (await readFile(calls, "utf8")).trim().split("\n")
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain("--cookies /tmp/cookies.txt")
    expect(lines[1]).not.toContain("--cookies")
  })

  it("retries the info call the same way", async () => {
    const info = await downloader("/tmp/cookies.txt").info(
      "https://www.youtube.com/watch?v=abc"
    )

    expect(info.title).toBe("Clip")
  })

  it("reports the signed-in failure when the retry without cookies fails too", async () => {
    await expect(
      downloader("/tmp/cookies.txt").info(
        "https://www.youtube.com/watch?v=blocked"
      )
    ).rejects.toThrow(/out of date/)
  })

  it("doesn't retry when no cookies were sent", async () => {
    await downloader().download({
      url: "https://www.youtube.com/watch?v=abc",
      dir,
      maxBytes: 1000,
    })

    const lines = (await readFile(calls, "utf8")).trim().split("\n")
    expect(lines).toHaveLength(1)
  })
  it("sends every call through the proxy without checking certificates", async () => {
    await downloader(undefined, {
      url: "http://127.0.0.1:9",
      timeoutMs: 90_000,
    }).info("https://www.youtube.com/watch?v=abc")

    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain(
      "--proxy http://127.0.0.1:9 --no-check-certificates --socket-timeout 90"
    )
  })

  it("resolves the selected formats without downloading", async () => {
    const formats = await downloader().resolve(
      "https://www.youtube.com/watch?v=abc"
    )

    expect(formats).toEqual([
      {
        url: "https://rr1.googlevideo.com/v?itag=18",
        bytes: 10,
        ext: "mp4",
        video: true,
        audio: true,
      },
    ])
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain("--format bv*[height<=1080]")
    expect(line).not.toContain("--paths")
  })

  it("runs a search with the requested count", async () => {
    const hits = await downloader().search("GTA 6", 25)

    expect(hits).toEqual([
      {
        videoId: "abcdefghijk",
        title: "Hit",
        channelId: "UCabc",
        channelTitle: "Chan",
        durationMs: 61_500,
        views: 7,
      },
    ])
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain("--flat-playlist")
    expect(line).toContain("ytsearch25:GTA 6")
  })

  it("reads the caption file in the requested language", async () => {
    const text = await downloader().captions(
      "abc",
      "pt",
      path.join(dir, "captions")
    )

    expect(text).toBe("hi there")
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain("--sub-langs pt.*,pt --sub-format vtt")
    expect(line).toContain("https://www.youtube.com/watch?v=abc")
  })

  it("returns no captions when the video has none", async () => {
    expect(
      await downloader().captions("nosubs", "en", path.join(dir, "captions"))
    ).toBeNull()
  })
})

describe("parseSearch", () => {
  it("parses a ytsearch result", () => {
    const hits = parseSearch(readFixture("ytsearch.json"))
    expect(hits).toHaveLength(5)
    expect(hits[0]).toMatchObject({
      videoId: expect.stringMatching(/^[\w-]{11}$/),
      channelId: expect.stringMatching(/^UC/),
    })
    expect(hits[0]).toEqual({
      videoId: "C0ce_TW2iFI",
      title: "I Found Every Ending in GTA 6",
      channelId: "UCPSK03NlFkv5bzbwv0pI32Q",
      channelTitle: "MrWasted",
      durationMs: 578_000,
      views: 263_753,
    })
  })

  it("skips entries without a channel id", () => {
    expect(
      parseSearch(JSON.stringify({ entries: [{ id: "x", title: "t" }] }))
    ).toEqual([])
  })

  it("rejects output that isn't JSON", () => {
    expect(() => parseSearch("nope")).toThrow(/unreadable/)
  })
})

describe("vttText", () => {
  it("keeps the first 90 s of captions once, without rolling repeats", () => {
    const vtt = `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nhello there\n\n00:00:02.000 --> 00:00:04.000\nhello there\ngeneral\n\n00:01:40.000 --> 00:01:42.000\nlate line`
    expect(vttText(vtt)).toBe("hello there general")
  })

  it("drops the header, cue settings, inline timings and tags", () => {
    const vtt = [
      "WEBVTT",
      "Kind: captions",
      "Language: en",
      "",
      "00:00.500 --> 00:02.000 align:start position:0%",
      "so<00:00:00.900><c> today</c><00:00:01.200><c> we&amp;you</c>",
      "",
      "00:00:02.000 --> 00:00:02.010 align:start position:0%",
      "so today we&amp;you",
      " ",
    ].join("\n")
    expect(vttText(vtt, 1000)).toBe("so today we&you")
  })
})
