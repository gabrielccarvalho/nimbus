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
