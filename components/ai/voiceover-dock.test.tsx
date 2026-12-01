import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { VoiceoverDock } from "./voiceover-dock"

const scenes = [
  { sceneId: "a", startMs: 0, endMs: 6_000 },
  { sceneId: "b", startMs: 6_300, endMs: 12_300 },
]

function dock(selected = 0, onSelect = vi.fn()) {
  return (
    <VoiceoverDock
      src="/v.m4a"
      durationMs={12_300}
      scenes={scenes}
      selected={selected}
      onSelect={onSelect}
    />
  )
}

const time = (text: string) =>
  screen.getByText(
    (_, element) =>
      element?.tagName === "SPAN" &&
      element.classList.contains("font-mono") &&
      element.textContent === text
  )

describe("VoiceoverDock", () => {
  afterEach(() => vi.restoreAllMocks())

  it("draws the narration's scenes with the time and the Space key", () => {
    render(dock())
    expect(screen.getByRole("region", { name: "Voiceover" })).toBeVisible()
    expect(screen.getByRole("group", { name: "Voice" })).toBeVisible()
    expect(screen.getByRole("button", { name: /Scene 1/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(screen.getByText("Scenes")).toBeVisible()
    expect(screen.getByRole("button", { name: /Play/ })).toHaveAttribute(
      "aria-keyshortcuts",
      "Space"
    )
    expect(time("0:00 / 0:12")).toBeVisible()
  })

  it("seeks to a scene's start when it's selected", async () => {
    const onSelect = vi.fn()
    render(dock(0, onSelect))
    await userEvent.click(screen.getByRole("button", { name: /Scene 2/ }))
    expect(document.querySelector("audio")!.currentTime).toBe(6.3)
    expect(onSelect).toHaveBeenCalledWith(1)
  })

  it("selects the scene the playhead enters", () => {
    const onSelect = vi.fn()
    render(dock(0, onSelect))
    const audio = document.querySelector("audio")!
    audio.currentTime = 7
    fireEvent.timeUpdate(audio)
    expect(onSelect).toHaveBeenCalledWith(1)
    expect(time("0:07 / 0:12")).toBeVisible()
  })

  it("seeks to a scene picked elsewhere while paused", () => {
    const { rerender } = render(dock(0))
    rerender(dock(1))
    expect(document.querySelector("audio")!.currentTime).toBe(6.3)
  })

  it("draws a Footage lane with a block per shot that selects its scene", async () => {
    const onSelect = vi.fn()
    const media = (kind: "footage" | "still", url: string) => ({
      assetId: url,
      url,
      kind,
      startMs: 4_000,
      endMs: 10_000,
      origin: {
        tier: 4 as const,
        licence: "pexels" as const,
        sourceUrl: null,
        title: null,
        channel: null,
        channelUrl: null,
        sourceStartMs: 0,
      },
    })
    const shot = (
      id: string,
      sceneId: string,
      startMs: number,
      endMs: number,
      chosen: ReturnType<typeof media>
    ) => ({
      id,
      sceneId,
      slot: 0,
      startMs,
      endMs,
      youtubePending: false,
      edited: false,
      chosen,
      alternatives: [],
    })
    render(
      <VoiceoverDock
        src="/v.m4a"
        durationMs={12_300}
        scenes={scenes}
        shots={[
          shot("x", "a", 0, 6_300, media("footage", "/a.mp4")),
          shot("y", "b", 6_300, 9_300, media("still", "/b.jpg")),
          shot("z", "b", 9_300, 12_300, media("footage", "/c.mp4")),
        ]}
        selected={0}
        onSelect={onSelect}
      />
    )
    const lane = screen.getByRole("group", { name: "Footage" })
    expect(lane.querySelector("video")).toHaveAttribute("src", "/a.mp4#t=4")
    expect(lane.querySelector("video")).toHaveProperty("muted", true)
    expect(lane.querySelector("img")).toHaveAttribute("src", "/b.jpg")
    expect(screen.getByRole("button", { name: "Shot 1" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    await userEvent.click(screen.getByRole("button", { name: "Shot 3" }))
    expect(onSelect).toHaveBeenCalledWith(1)
    expect(document.querySelector("audio")!.currentTime).toBe(9.3)
  })

  it("flags title and designed cards in pink and names each kind", () => {
    const shot = (
      id: string,
      startMs: number,
      licence: "pexels" | "designed_card" | "title_card"
    ) => ({
      id,
      sceneId: "a",
      slot: 0,
      startMs,
      endMs: startMs + 3_000,
      youtubePending: false,
      edited: false,
      chosen: {
        assetId: id,
        url: `/${id}.jpg`,
        kind: "still" as const,
        startMs: 0,
        endMs: 3_000,
        origin: {
          tier: 5 as const,
          licence,
          sourceUrl: null,
          title: null,
          channel: null,
          channelUrl: null,
          sourceStartMs: null,
        },
      },
      alternatives: [],
    })
    const { rerender } = render(
      <VoiceoverDock
        src="/v.m4a"
        durationMs={12_300}
        scenes={scenes}
        shots={[shot("x", 0, "pexels"), shot("y", 3_000, "designed_card")]}
        selected={0}
        onSelect={vi.fn()}
      />
    )
    expect(screen.getByRole("button", { name: "Shot 2" })).toHaveAttribute(
      "data-variant",
      "tone"
    )
    expect(screen.getByRole("button", { name: "Shot 1" })).toHaveAttribute(
      "data-variant",
      "muted"
    )
    expect(screen.getByText("Designed card")).toBeVisible()
    expect(screen.queryByText("Title card")).toBeNull()

    rerender(
      <VoiceoverDock
        src="/v.m4a"
        durationMs={12_300}
        scenes={scenes}
        shots={[shot("x", 0, "title_card"), shot("y", 3_000, "designed_card")]}
        selected={0}
        onSelect={vi.fn()}
      />
    )
    expect(screen.getByText("Title card · Designed card")).toBeVisible()
  })

  it("plays and pauses with Space outside fields", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue()
    render(
      <>
        <input aria-label="Notes" />
        {dock()}
      </>
    )
    await userEvent.type(screen.getByLabelText("Notes"), " ")
    expect(play).not.toHaveBeenCalled()
    screen.getByLabelText("Notes").blur()
    await userEvent.keyboard(" ")
    expect(play).toHaveBeenCalled()
  })
})
