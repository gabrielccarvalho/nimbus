import { describe, expect, it } from "vitest"

import { wordSchema } from "../transcription/schema"
import {
  type CharAlignment,
  evenAlignment,
  layoutScenes,
  narrationCharacters,
  pcmBytesAt,
  pcmMs,
  SCENE_PAUSE_MS,
  silence,
  usableAlignment,
  wordsFromAlignment,
} from "./timeline"

const hello: CharAlignment = {
  characters: [..."Hi there"],
  startsMs: [0, 50, 100, 150, 200, 250, 300, 350],
  endsMs: [50, 100, 150, 200, 250, 300, 350, 400],
}

describe("wordsFromAlignment", () => {
  it("groups characters into words and shifts them", () => {
    expect(wordsFromAlignment(hello, 1_000, 400, "pt")).toEqual([
      { text: "Hi", startMs: 1_000, endMs: 1_100, confidence: 1 },
      { text: "there", startMs: 1_150, endMs: 1_400, confidence: 1 },
    ])
  })

  it("returns nothing for an empty alignment", () => {
    const empty = { characters: [], startsMs: [], endsMs: [] }
    expect(wordsFromAlignment(empty, 500, 400, "en")).toEqual([])
    expect(wordsFromAlignment(evenAlignment("", 400), 0, 400, "en")).toEqual([])
  })

  it("keeps a punctuation-only token as its own word", () => {
    const words = wordsFromAlignment(
      evenAlignment("go - now", 800),
      0,
      800,
      "en"
    )
    expect(words.map((w) => w.text)).toEqual(["go", "-", "now"])
  })

  it("ignores runs of whitespace", () => {
    const words = wordsFromAlignment(
      evenAlignment(" a \n b ", 700),
      0,
      700,
      "en"
    )
    expect(words.map((w) => w.text)).toEqual(["a", "b"])
  })

  it.each([
    ["ja", "こんにちは世界。今日は晴れです"],
    ["zh", "我喜欢吃苹果，你呢"],
  ] as const)("splits %s text into several words", (language, text) => {
    const words = wordsFromAlignment(
      evenAlignment(text, 1_400),
      100,
      1_400,
      language
    )
    expect(words.length).toBeGreaterThan(1)
    expect(words.map((w) => w.text).join("")).toBe(text)
    words.forEach((word, i) => {
      expect(word.endMs).toBeGreaterThanOrEqual(word.startMs)
      if (i > 0)
        expect(word.startMs).toBeGreaterThanOrEqual(words[i - 1]!.endMs)
      expect(wordSchema.safeParse(word).success).toBe(true)
    })
    expect(words[0]!.startMs).toBe(100)
    expect(words.at(-1)!.endMs).toBe(1_500)
  })

  it("keeps punctuation with the neighbouring unspaced word", () => {
    const words = wordsFromAlignment(
      evenAlignment("「こんにちは」世界。", 900),
      0,
      900,
      "ja"
    )
    expect(words.every((w) => /[\p{L}]/u.test(w.text))).toBe(true)
  })

  it("rounds a fractional offset", () => {
    const [word] = wordsFromAlignment(
      evenAlignment("hi", 100),
      1_000.6,
      100,
      "en"
    )
    expect(word).toMatchObject({ startMs: 1_001, endMs: 1_101 })
  })

  it("keeps a word whose characters have zero duration", () => {
    const alignment: CharAlignment = {
      characters: [..."a b"],
      startsMs: [0, 100, 100],
      endsMs: [100, 100, 100],
    }
    expect(wordsFromAlignment(alignment, 0, 100, "en")).toEqual([
      { text: "a", startMs: 0, endMs: 100, confidence: 1 },
      { text: "b", startMs: 100, endMs: 100, confidence: 1 },
    ])
  })

  it("clamps times into the clip and rounds to whole milliseconds", () => {
    const alignment: CharAlignment = {
      characters: [..."ab"],
      startsMs: [-20.4, 380.6],
      endsMs: [10, 430],
    }
    const words = wordsFromAlignment(alignment, 100, 400, "en")
    expect(words).toEqual([
      { text: "ab", startMs: 100, endMs: 500, confidence: 1 },
    ])
  })

  it("produces words the transcript schema accepts", () => {
    for (const word of wordsFromAlignment(hello, 1_000, 400, "pt")) {
      expect(wordSchema.safeParse(word).success).toBe(true)
    }
  })

  it("spreads words evenly when there is no alignment", () => {
    const words = wordsFromAlignment(
      evenAlignment("one two", 700),
      0,
      700,
      "en"
    )
    expect(words.map((w) => w.text)).toEqual(["one", "two"])
    expect(words.at(-1)!.endMs).toBe(700)
  })
})

describe("usableAlignment", () => {
  it("refuses an alignment it can't trust", () => {
    expect(usableAlignment(null, 400)).toBeNull()
    expect(
      usableAlignment({ ...hello, endsMs: hello.endsMs.slice(1) }, 400)
    ).toBeNull()
    expect(
      usableAlignment(
        { ...hello, endsMs: [...hello.endsMs.slice(0, 7), 900] },
        400
      )
    ).toBeNull()
    expect(
      usableAlignment(
        { ...hello, startsMs: [NaN, ...hello.startsMs.slice(1)] },
        400
      )
    ).toBeNull()
    expect(usableAlignment(hello, 400)).toBe(hello)
  })

  it("refuses an empty alignment", () => {
    expect(
      usableAlignment({ characters: [], startsMs: [], endsMs: [] }, 400)
    ).toBeNull()
  })

  it("refuses starts that go backwards and ends before their start", () => {
    const backwards = [...hello.startsMs]
    backwards[3] = 10
    expect(usableAlignment({ ...hello, startsMs: backwards }, 400)).toBeNull()
    const inverted = [...hello.endsMs]
    inverted[2] = 90
    expect(usableAlignment({ ...hello, endsMs: inverted }, 400)).toBeNull()
  })

  it("accepts zero-duration characters and a small overrun", () => {
    const flat: CharAlignment = {
      characters: [..."ab"],
      startsMs: [0, 100],
      endsMs: [0, 450],
    }
    expect(usableAlignment(flat, 400)).toBe(flat)
    expect(usableAlignment({ ...flat, endsMs: [0, 451] }, 400)).toBeNull()
  })
})

describe("evenAlignment", () => {
  it("covers the whole duration with equal slices", () => {
    const alignment = evenAlignment("abcd", 400)
    expect(alignment.startsMs).toEqual([0, 100, 200, 300])
    expect(alignment.endsMs).toEqual([100, 200, 300, 400])
    expect(usableAlignment(alignment, 400)).toBe(alignment)
  })

  it("splits by code point", () => {
    expect(evenAlignment("a😀", 100).characters).toEqual(["a", "😀"])
  })
})

describe("layoutScenes", () => {
  it("lays scenes out with a pause between them", () => {
    expect(layoutScenes([48_000, 96_000, 24_000])).toEqual([
      { startMs: 0, endMs: 1_000 },
      { startMs: 1_300, endMs: 3_300 },
      { startMs: 3_600, endMs: 4_100 },
    ])
  })

  it("measures from the joined audio, so rounding doesn't drift", () => {
    const scenes = layoutScenes([36, 36, 36])
    expect(scenes).toEqual([
      { startMs: 0, endMs: 1 },
      { startMs: 301, endMs: 302 },
      { startMs: 602, endMs: 602 },
    ])
    expect(scenes.at(-1)!.endMs).toBe(
      pcmMs(3 * 36 + 2 * silence(SCENE_PAUSE_MS).length)
    )
  })

  it("handles no scenes and one scene", () => {
    expect(layoutScenes([])).toEqual([])
    expect(layoutScenes([38_400])).toEqual([{ startMs: 0, endMs: 800 }])
  })
})

describe("pcm helpers", () => {
  it("measures and makes 24 kHz PCM", () => {
    expect(pcmMs(48_000)).toBe(1_000)
    expect(silence(300).length).toBe(14_400)
  })

  it("makes zeroed silence at another rate", () => {
    const buffer = silence(10, 16_000)
    expect(buffer.length).toBe(320)
    expect(buffer.every((byte) => byte === 0)).toBe(true)
  })
})

describe("narrationCharacters", () => {
  it("counts characters as code points", () => {
    expect(narrationCharacters("𠮷野家")).toBe(3)
    expect(narrationCharacters("café")).toBe(4)
  })
})

describe("pcmBytesAt", () => {
  it("is an even byte offset that pcmMs reads back", () => {
    for (const ms of [0, 1, 333, 9_000, 61_237]) {
      const bytes = pcmBytesAt(ms)
      expect(bytes % 2).toBe(0)
      expect(pcmMs(bytes)).toBe(ms)
    }
    expect(pcmBytesAt(1_000)).toBe(48_000)
  })
})
