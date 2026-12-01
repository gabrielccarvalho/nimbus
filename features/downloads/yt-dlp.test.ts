import { readFileSync } from "node:fs"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { parseDetails, parseSearch, vttText } from "./yt-dlp-parse"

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
  *--playlist-end*) cat "$SEARCH_FIXTURE" ;;
  *ytsearch*) echo '{"_type":"playlist","entries":[{"id":"abcdefghijk","title":"Hit","channel_id":"UCabc","channel":"Chan","duration":61.5,"view_count":7}]}' ;;
  *--write-subs*nosubs*) ;;
  *--write-subs*) out=""; prev=""; for a in "$@"; do [ "$prev" = "--paths" ] && out="$a"; prev="$a"; done; printf 'WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nhi <c>there</c>\\n' > "$out/captions.en.vtt" ;;
  *--print*) echo '[{"url":"https://rr1.googlevideo.com/v?itag=18","filesize":10,"vcodec":"avc1","acodec":"mp4a","ext":"mp4","protocol":"https"}]'; echo '{}' ;;
  *--download-sections*) out=""; prev=""; for a in "$@"; do [ "$prev" = "--paths" ] && out="$a"; prev="$a"; done; : > "$out/section-abc-61000.mp4" ;;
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
  vi.stubEnv(
    "SEARCH_FIXTURE",
    path.join(import.meta.dirname, "__fixtures__", "ytsearch.json")
  )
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

  it("lists a search results URL as hits", async () => {
    const url =
      "https://www.youtube.com/results?search_query=gta+6&sp=EgIwAQ%253D%253D"
    const hits = await downloader().listing(url, 20)

    expect(hits).toEqual(parseSearch(readFixture("ytsearch.json")))
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain(
      `--flat-playlist --dump-single-json --skip-download --playlist-end 20 ${url}`
    )
  })

  it("asks for at least one whole result", async () => {
    const url = "https://www.youtube.com/results?search_query=gta+6"
    await downloader().listing(url, 0)
    await downloader().listing(url, 2.7)
    await downloader().listing(url, Number.NaN)
    const lines = (await readFile(calls, "utf8")).trim().split("\n")
    expect(
      lines.map((line) => line.match(/--playlist-end (\S+)/)?.[1])
    ).toEqual(["1", "2", "1"])
  })

  it("lists only YouTube pages", async () => {
    await expect(
      downloader().listing("https://example.com/results", 20)
    ).rejects.toThrow("YouTube sent a link we won't open")
    await expect(
      downloader().listing("--exec=rm https://www.youtube.com/", 20)
    ).rejects.toThrow("YouTube sent a link we won't open")
  })

  it("reads a video's details from its watch page", async () => {
    const details = await downloader().details("abc")

    expect(details).toMatchObject({ videoId: "abc", title: "Clip" })
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    expect(line).toContain(
      "--dump-single-json --skip-download https://www.youtube.com/watch?v=abc"
    )
  })

  it("refuses a video id that isn't one", async () => {
    await expect(downloader().details("../etc")).rejects.toThrow(
      "YouTube sent a link we won't open"
    )
    await expect(
      downloader().downloadSection({
        videoId: "-x",
        startMs: 0,
        endMs: 1000,
        dir,
      })
    ).rejects.toThrow("YouTube sent a link we won't open")
  })

  it("downloads only the section, video only, accurate at the cut", async () => {
    const section = await downloader().downloadSection({
      videoId: "abc",
      startMs: 61_000,
      endMs: 67_500,
      dir,
    })

    expect(section).toEqual({
      file: path.join(dir, "section-abc-61000.mp4"),
      offsetMs: 61_000,
    })
    const [line] = (await readFile(calls, "utf8")).trim().split("\n")
    const args = line!.split(" ")
    expect(args).toEqual(
      expect.arrayContaining([
        "--format",
        "bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]",
        "--download-sections",
        "*61.000-67.500",
        "--force-keyframes-at-cuts",
      ])
    )
    expect(args.at(-1)).toBe("https://www.youtube.com/watch?v=abc")
  })
})

describe("YtDlpDownloader.fetchImage", () => {
  const SHEET = "https://i.ytimg.com/sb/abc/storyboard3_L2/M0.jpg?sigh=x"

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function serve(
    body: Uint8Array<ArrayBuffer>,
    headers: Record<string, string>
  ) {
    const fetch = vi.fn(async () => new Response(body, { headers }))
    vi.stubGlobal("fetch", fetch)
    return fetch
  }

  it("fetches a storyboard sheet", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    const fetch = serve(jpeg, { "content-type": "image/jpeg" })

    expect(await downloader().fetchImage(SHEET)).toEqual(Buffer.from(jpeg))
    expect(fetch).toHaveBeenCalledWith(SHEET, expect.anything())
  })

  it.each([
    "https://example.com/sb/abc/M0.jpg",
    "https://i.ytimg.com.evil.com/sb/abc/M0.jpg",
    "http://i.ytimg.com/sb/abc/M0.jpg",
    "https://www.youtube.com/watch?v=abc",
  ])("never fetches %s", async (url) => {
    const fetch = serve(new Uint8Array([1]), { "content-type": "image/jpeg" })

    await expect(downloader().fetchImage(url)).rejects.toThrow(
      "YouTube sent a link we won't open"
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it("refuses an answer that isn't an image", async () => {
    serve(new TextEncoder().encode("<html>"), { "content-type": "text/html" })

    await expect(downloader().fetchImage(SHEET)).rejects.toThrow(
      "YouTube sent an image we can't use"
    )
  })

  it("stops reading an image past 5 MB", async () => {
    serve(new Uint8Array(5 * 1024 ** 2 + 1), { "content-type": "image/jpeg" })

    await expect(downloader().fetchImage(SHEET)).rejects.toThrow(
      "YouTube sent an image we can't use"
    )
  })
})

describe("parseDetails", () => {
  it("parses a video's licence, channel and its largest storyboard up to 320 wide", () => {
    expect(parseDetails(readFixture("details-storyboard.json"))).toMatchObject({
      license: "Creative Commons Attribution license (reuse allowed)",
      channelHandle: "@RockstarGames",
      storyboard: {
        width: 160,
        height: 90,
        columns: 5,
        rows: 5,
        fps: 0.5,
        sheets: expect.arrayContaining([
          {
            url: expect.stringMatching(/^https:\/\/i\.ytimg\.com\//),
            durationMs: 50_000,
          },
        ]),
      },
    })
  })

  it("reads the video and channel fields", () => {
    const details = parseDetails(readFixture("details-storyboard.json"))
    expect(details).toMatchObject({
      videoId: "QdBZY2fkU-0",
      title: "Grand Theft Auto VI Trailer 1",
      durationMs: 120_000,
      channelId: "UC6VcWc1rAoWdBCM0JxrRQ3A",
      channelTitle: "Rockstar Games",
    })
    expect(details.storyboard?.sheets.map((sheet) => sheet.durationMs)).toEqual(
      [50_000, 50_000, 20_000]
    )
  })

  it("skips storyboards wider than 320, sheets off ytimg.com and ones without a frame rate", () => {
    const storyboard = (
      width: number,
      url: string,
      fps: number | null = 0.9
    ) => ({
      format_note: "storyboard",
      width,
      height: (width * 9) / 16,
      columns: 3,
      rows: 3,
      fps,
      fragments: [{ url, duration: 10 }],
    })
    const details = parseDetails(
      JSON.stringify({
        id: "abc",
        formats: [
          storyboard(160, "https://i.ytimg.com/sb/abc/L2/M0.jpg"),
          storyboard(160, "https://evil.example/sb/abc/L2/M1.jpg"),
          storyboard(480, "https://i.ytimg.com/sb/abc/L4/M0.jpg"),
          storyboard(200, "https://i.ytimg.com/sb/abc/L3/M0.jpg", null),
        ],
      })
    )
    expect(details.storyboard).toEqual({
      width: 160,
      height: 90,
      columns: 3,
      rows: 3,
      fps: 0.9,
      sheets: [
        { url: "https://i.ytimg.com/sb/abc/L2/M0.jpg", durationMs: 10_000 },
      ],
    })
  })

  it("has no storyboard, licence or handle when YouTube gives none", () => {
    expect(parseDetails(JSON.stringify({ id: "abc", title: "t" }))).toEqual({
      videoId: "abc",
      title: "t",
      durationMs: null,
      channelId: null,
      channelHandle: null,
      channelTitle: null,
      license: null,
      storyboard: null,
    })
  })

  it("rejects output that isn't a video", () => {
    expect(() => parseDetails("nope")).toThrow(/unreadable/)
    expect(() => parseDetails(JSON.stringify({ title: "no id" }))).toThrow(
      /unreadable/
    )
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
