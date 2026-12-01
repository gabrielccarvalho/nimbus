import { describe, expect, it } from "vitest"

import type { Scene } from "../ai/schema"
import type { SearchHit } from "../downloads/downloader"
import { OFFICIAL_CHANNELS, officialChannelsFor } from "./official-channels"
import type { Assignment, Match, Pick, ShotSlot } from "./plan"
import {
  ccSearchUrl,
  channelSearchUrl,
  isCcLicence,
  judgeOrder,
  pendingSlots,
  poolQueries,
  rankPool,
} from "./youtube"

const scene = (id: string, searchTerms: string[], visual = "Night"): Scene => ({
  id,
  narration: "It begins",
  visual,
  searchTerms,
})

const hit = (videoId: string, title: string): SearchHit => ({
  videoId,
  title,
  channelId: `UC-${videoId}`,
  channelTitle: "A channel",
  durationMs: 60_000,
  views: null,
})

describe("pool searches", () => {
  it("asks the most shared search terms first, after the topic", () => {
    expect(
      poolQueries(
        [
          scene("a", ["heist", "Vice City"]),
          scene("b", ["vice city"]),
          scene("c", ["beach"]),
        ],
        "GTA 6",
        3
      )
    ).toEqual(["GTA 6", "vice city", "heist"])
  })

  it("doesn't ask the topic twice or more than it may", () => {
    expect(
      poolQueries([scene("a", ["gta 6", " ", "heist"])], "GTA 6", 5)
    ).toEqual(["GTA 6", "heist"])
    expect(poolQueries([scene("a", ["heist"])], "GTA 6", 1)).toEqual(["GTA 6"])
  })

  it("builds the Creative Commons and channel search links", () => {
    expect(ccSearchUrl("vice city")).toBe(
      "https://www.youtube.com/results?search_query=vice%20city&sp=EgIwAQ%253D%253D"
    )
    expect(channelSearchUrl("@RockstarGames", "heist & crew")).toBe(
      "https://www.youtube.com/@RockstarGames/search?query=heist%20%26%20crew"
    )
  })
})

describe("ranking the pool", () => {
  it("ranks pool videos per scene by shared words, and judges the most wanted first", () => {
    const ranked = rankPool(
      [scene("a", ["heist"]), scene("b", ["heist crew"])],
      [
        hit("v1", "The heist crew trailer"),
        hit("v2", "Beach drive"),
        hit("v3", "Heist gameplay"),
      ]
    )
    expect(ranked).toEqual(
      new Map([
        ["v1", ["a", "b"]],
        ["v3", ["a", "b"]],
      ])
    )
    expect(judgeOrder(ranked).map((c) => c.videoId)).toEqual(["v1", "v3"])
  })

  it("keeps a scene's best three and reads its visual too", () => {
    const ranked = rankPool(
      [scene("a", ["heist"], "A night drive")],
      [
        hit("v1", "Heist"),
        hit("v2", "Night heist"),
        hit("v3", "Heist drive at night"),
        hit("v4", "Heist again"),
      ]
    )
    expect([...ranked.keys()]).toEqual(["v1", "v2", "v3"])
    expect([
      ...rankPool([scene("a", ["heist"])], [hit("v1", "Heist")], 1).keys(),
    ]).toEqual(["v1"])
  })

  it("judges videos wanted by more scenes first, then in pool order", () => {
    expect(
      judgeOrder(
        new Map([
          ["v1", ["a"]],
          ["v2", ["a", "b"]],
          ["v3", ["c"]],
        ])
      )
    ).toEqual([
      { videoId: "v2", sceneIds: ["a", "b"] },
      { videoId: "v1", sceneIds: ["a"] },
      { videoId: "v3", sceneIds: ["c"] },
    ])
  })
})

describe("licences and official channels", () => {
  it("knows a CC BY licence", () => {
    expect(
      isCcLicence("Creative Commons Attribution license (reuse allowed)")
    ).toBe(true)
    expect(isCcLicence("Standard YouTube License")).toBe(false)
    expect(isCcLicence("Creative Commons Attribution-NonCommercial")).toBe(
      false
    )
    expect(isCcLicence("Not Creative Commons")).toBe(false)
    expect(isCcLicence(null)).toBe(false)
  })

  it("matches official channels by topic", () => {
    expect(officialChannelsFor("GTA 6 ending").map((c) => c.handle)).toEqual([
      "@RockstarGames",
    ])
  })

  it("matches whole words only, and at most three channels", () => {
    expect(officialChannelsFor("A patriot's doomsday")).toEqual([])
    expect(officialChannelsFor("Assassin's Creed lore")[0]?.handle).toBe(
      "@Ubisoft"
    )
    expect(
      officialChannelsFor("Xbox vs PlayStation vs Nintendo vs Minecraft")
    ).toHaveLength(3)
    expect(officialChannelsFor("Halo and Zelda", 1)).toHaveLength(1)
  })

  it("lists every channel by handle", () => {
    for (const channel of OFFICIAL_CHANNELS) {
      expect(channel.handle).toMatch(/^@\w+$/)
      expect(channel.topics.length).toBeGreaterThan(0)
    }
  })
})

describe("pendingSlots", () => {
  const a0: ShotSlot = { sceneId: "a", slot: 0, startMs: 0, endMs: 6_000 }
  const b0: ShotSlot = { sceneId: "b", slot: 0, startMs: 6_000, endMs: 12_000 }
  const footage = (
    key: string,
    tier: Match["tier"],
    sceneId: string
  ): Match => ({
    key,
    sourceKey: key,
    tier,
    kind: "footage",
    sceneId,
    startMs: 0,
    endMs: 20_000,
    score: 0.8,
    origin: {
      tier,
      licence: tier === 2 ? "cc_by" : "pexels",
      sourceUrl: null,
      title: null,
      channel: null,
      channelUrl: null,
      sourceStartMs: 0,
    },
  })
  const yt = (sceneId: string) => footage("yt:v1", 2, sceneId)
  const stock = (sceneId: string) => footage(`pexels:${sceneId}`, 4, sceneId)
  const stockPick: Pick = { matchKey: "pexels:a", startMs: 0, endMs: 6_000 }
  const ytPick: Pick = { matchKey: "yt:v1", startMs: 0, endMs: 6_000 }
  const ownPick: Pick = { matchKey: "own:a", startMs: 0, endMs: 6_000 }
  const matches = [yt("a"), stock("a"), stock("b"), footage("own:a", 1, "a")]
  const matchesByKey = new Map(matches.map((m) => [m.key, m]))
  const assigned = (slot: ShotSlot, chosen: Pick | null): Assignment => ({
    sceneId: slot.sceneId,
    slot: slot.slot,
    chosen,
    alternatives: [],
  })

  it("marks every slot pending when YouTube was skipped", () => {
    expect(
      pendingSlots({
        slots: [a0, b0],
        planned: [assigned(a0, stockPick), assigned(b0, null)],
        final: [assigned(a0, stockPick), assigned(b0, null)],
        matchesByKey,
        youtubeSkipped: true,
      })
    ).toEqual(new Set(["a:0", "b:0"]))
  })

  it("never marks a slot whose pick is the workspace's own footage", () => {
    expect(
      pendingSlots({
        slots: [a0, b0],
        planned: [assigned(a0, ownPick), assigned(b0, stockPick)],
        final: [assigned(a0, ownPick), assigned(b0, stockPick)],
        matchesByKey,
        youtubeSkipped: true,
      })
    ).toEqual(new Set(["b:0"]))
  })

  it("marks a slot whose YouTube match couldn't be fetched", () => {
    expect(
      pendingSlots({
        slots: [a0, b0],
        planned: [assigned(a0, ytPick), assigned(b0, stockPick)],
        final: [assigned(a0, stockPick), assigned(b0, stockPick)],
        matchesByKey,
        youtubeSkipped: false,
      })
    ).toEqual(new Set(["a:0"]))
  })

  it("leaves a slot that got its YouTube match, or wasn't planned to get one", () => {
    expect(
      pendingSlots({
        slots: [a0, b0],
        planned: [assigned(a0, ytPick), assigned(b0, stockPick)],
        final: [assigned(a0, ytPick), assigned(b0, null)],
        matchesByKey,
        youtubeSkipped: false,
      })
    ).toEqual(new Set())
  })
})
