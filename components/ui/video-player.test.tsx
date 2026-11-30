import { act, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useEffect } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  useVideoPlayer,
  VideoPlayer,
  VideoPlayerControls,
  VideoPlayerMuteButton,
  VideoPlayerPlayButton,
  VideoPlayerProvider,
  VideoPlayerSeekBar,
  VideoPlayerTime,
  VideoPlayerVideo,
} from "./video-player"

let time = 0
let paused = true

beforeEach(() => {
  time = 0
  paused = true
  const proto = HTMLMediaElement.prototype
  vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) {
    paused = false
    this.dispatchEvent(new Event("play"))
    return Promise.resolve()
  })
  vi.spyOn(proto, "pause").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    paused = true
    this.dispatchEvent(new Event("pause"))
  })
  Object.defineProperty(proto, "paused", {
    configurable: true,
    get: () => paused,
  })
  Object.defineProperty(proto, "duration", {
    configurable: true,
    get: () => 90,
  })
  Object.defineProperty(proto, "currentTime", {
    configurable: true,
    get: () => time,
    set: (value: number) => {
      time = value
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function Player(props: React.ComponentProps<typeof VideoPlayer>) {
  return (
    <VideoPlayer aria-label="Clip" {...props}>
      <VideoPlayerVideo src="/clip.mp4" />
      <VideoPlayerControls>
        <VideoPlayerPlayButton />
        <VideoPlayerSeekBar />
        <VideoPlayerTime />
        <VideoPlayerMuteButton />
      </VideoPlayerControls>
    </VideoPlayer>
  )
}

describe("VideoPlayer", () => {
  it("plays, pauses and shows time once metadata loads", async () => {
    const user = userEvent.setup()
    const { container } = render(<Player />)
    fireEvent.loadedMetadata(container.querySelector("video")!)
    expect(screen.getByText("0:00 / 1:30")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Play" }))
    expect(screen.getByRole("group", { name: "Clip" })).toHaveAttribute(
      "data-state",
      "playing"
    )
    await user.click(screen.getByRole("button", { name: "Pause" }))
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument()
  })

  it("supports keyboard shortcuts on the focused player", async () => {
    const user = userEvent.setup()
    const onTimeUpdate = vi.fn()
    const { container } = render(<Player onTimeUpdate={onTimeUpdate} />)
    fireEvent.loadedMetadata(container.querySelector("video")!)
    screen.getByRole("group", { name: "Clip" }).focus()
    await user.keyboard("{ArrowRight}{Shift>}{ArrowRight}{/Shift}l")
    expect(time).toBe(11)
    expect(onTimeUpdate).toHaveBeenLastCalledWith(11_000)
    expect(screen.getByText("0:11 / 1:30")).toBeInTheDocument()
    await user.keyboard("j")
    expect(time).toBe(6)
    await user.keyboard("{ArrowLeft}".repeat(10))
    expect(time).toBe(0)
  })

  it("supports controlled and uncontrolled mute", async () => {
    const user = userEvent.setup()
    const onMutedChange = vi.fn()
    const { rerender, container } = render(
      <Player muted={false} onMutedChange={onMutedChange} />
    )
    await user.click(screen.getByRole("button", { name: "Mute" }))
    expect(onMutedChange).toHaveBeenCalledWith(true)
    expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument()
    rerender(<Player muted onMutedChange={onMutedChange} />)
    expect(container.querySelector("video")!.muted).toBe(true)

    rerender(<Player key="uncontrolled" defaultMuted />)
    await user.click(screen.getByRole("button", { name: "Unmute" }))
    expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument()
  })

  it("shares state with siblings through the provider", async () => {
    const user = userEvent.setup()
    function JumpTo() {
      const { seek, currentMs } = useVideoPlayer()
      return <button onClick={() => seek(42_000)}>at {currentMs}</button>
    }
    const { container } = render(
      <VideoPlayerProvider>
        <Player />
        <JumpTo />
      </VideoPlayerProvider>
    )
    fireEvent.loadedMetadata(container.querySelector("video")!)
    await user.click(screen.getByRole("button", { name: "at 0" }))
    expect(screen.getByRole("button", { name: "at 42000" })).toBeInTheDocument()
    const slider = screen.getByRole("slider", { hidden: true })
    expect(slider).toHaveAttribute("aria-valuenow", "42")
    expect(
      document.getElementById(slider.getAttribute("aria-labelledby")!)
    ).toHaveTextContent("Seek")
  })
})

describe("playing a clip's parts back to back", () => {
  const parts = [
    { startMs: 60_000, endMs: 70_000 },
    { startMs: 10_000, endMs: 15_000 },
  ]

  function Probe() {
    const player = useVideoPlayer()
    return (
      <>
        <output data-testid="ms">{player.currentMs}</output>
        <output data-testid="length">{player.durationMs}</output>
        <button onClick={() => player.seek(72_000)}>Seek</button>
        <button onClick={player.sync}>Sync</button>
        <button onClick={player.play}>Play</button>
      </>
    )
  }

  function Joined() {
    return (
      <VideoPlayerProvider parts={parts}>
        <VideoPlayerVideo src="/clip.mp4" />
        <Probe />
      </VideoPlayerProvider>
    )
  }

  it("seeks to the place in the recording that the clip's timeline points at", async () => {
    render(<Joined />)
    await userEvent.click(screen.getByRole("button", { name: "Seek" }))
    expect(time).toBe(12)
    expect(screen.getByTestId("ms").textContent).toBe("72000")
  })

  it("jumps to the next part when one ends during playback", async () => {
    render(<Joined />)
    time = 69.99
    await userEvent.click(screen.getByRole("button", { name: "Play" }))
    await userEvent.click(screen.getByRole("button", { name: "Sync" }))
    expect(time).toBe(10)
    expect(screen.getByTestId("ms").textContent).toBe("70000")
  })

  it("stays on a part's last frame while paused", async () => {
    render(<Joined />)
    time = 69.99
    await userEvent.click(screen.getByRole("button", { name: "Sync" }))
    expect(time).toBe(69.99)
    expect(screen.getByTestId("ms").textContent).toBe("69990")
  })

  it("counts the recording after the last part as the rest of the timeline", async () => {
    render(<Joined />)
    await userEvent.click(screen.getByRole("button", { name: "Sync" }))
    expect(screen.getByTestId("length").textContent).toBe(
      String(75_000 + 90_000 - 15_000)
    )
  })
})

describe("playing parts from many files", () => {
  const shots = [
    { assetId: "a", startMs: 5_000, endMs: 8_000 },
    { assetId: "b", startMs: 0, endMs: 4_000 },
    { assetId: "a", startMs: 6_000, endMs: 9_000 },
  ]
  const sources = { a: "/a.mp4", b: "/b.mp4" }
  const media = new WeakMap<
    HTMLMediaElement,
    { time: number; paused: boolean }
  >()
  const state = (element: HTMLMediaElement) => {
    let entry = media.get(element)
    if (!entry) {
      entry = { time: 0, paused: true }
      media.set(element, entry)
    }
    return entry
  }

  beforeEach(() => {
    const proto = HTMLMediaElement.prototype
    vi.mocked(proto.play).mockImplementation(function (this: HTMLMediaElement) {
      state(this).paused = false
      this.dispatchEvent(new Event("play"))
      return Promise.resolve()
    })
    vi.mocked(proto.pause).mockImplementation(function (
      this: HTMLMediaElement
    ) {
      state(this).paused = true
      this.dispatchEvent(new Event("pause"))
    })
    Object.defineProperty(proto, "paused", {
      configurable: true,
      get(this: HTMLMediaElement) {
        return state(this).paused
      },
    })
    Object.defineProperty(proto, "currentTime", {
      configurable: true,
      get(this: HTMLMediaElement) {
        return state(this).time
      },
      set(this: HTMLMediaElement, value: number) {
        state(this).time = value
      },
    })
  })

  let player: ReturnType<typeof useVideoPlayer>

  function Probe() {
    const context = useVideoPlayer()
    useEffect(() => {
      player = context
    })
    return null
  }

  function renderPlayer(
    props: React.ComponentProps<typeof VideoPlayerProvider>
  ) {
    return render(
      <VideoPlayerProvider {...props}>
        <VideoPlayerVideo src="/clip.mp4" />
        <Probe />
      </VideoPlayerProvider>
    )
  }

  const activeVideo = () => player.activeVideo()!
  const idleVideo = () =>
    [...document.querySelectorAll("video")].find((v) => v !== activeVideo())!

  it("renders two elements and hides the idle one", () => {
    renderPlayer({ parts: shots, sources })
    expect(document.querySelectorAll("video")).toHaveLength(2)
    expect(activeVideo()).toBeVisible()
    expect(idleVideo()).not.toBeVisible()
    expect(player.videoRef.current).toBe(activeVideo())
  })

  it("starts on the first part of its file", () => {
    renderPlayer({ parts: shots, sources })
    expect(activeVideo().src).toMatch(/\/a\.mp4$/)
    expect(activeVideo().currentTime).toBe(5)
    expect(player.activePart()).toBe(0)
  })

  it("maps a seek to the right file and time", () => {
    renderPlayer({ parts: shots, sources })
    act(() => player.seek(3_500))
    expect(activeVideo().src).toMatch(/\/b\.mp4$/)
    expect(activeVideo().currentTime).toBeCloseTo(0.5)
    expect(player.currentMs).toBe(3_500)
    expect(idleVideo().src).toMatch(/\/a\.mp4$/)
    expect(idleVideo().currentTime).toBe(6)
  })

  it("preloads the next part in the idle element", () => {
    renderPlayer({ parts: shots, sources })
    expect(idleVideo().src).toMatch(/\/b\.mp4$/)
    expect(idleVideo().currentTime).toBe(0)
  })

  it("swaps elements at a cut while playing", () => {
    renderPlayer({ parts: shots, sources })
    const first = activeVideo()
    act(() => player.play())
    first.currentTime = 7.98
    act(() => player.sync())
    expect(activeVideo()).not.toBe(first)
    expect(activeVideo().src).toMatch(/\/b\.mp4$/)
    expect(activeVideo().paused).toBe(false)
    expect(first.paused).toBe(true)
    expect(player.paused).toBe(false)
    expect(player.currentMs).toBe(3_000)
    expect(player.activePart()).toBe(1)
    expect(player.videoRef.current).toBe(activeVideo())
    expect(first).not.toBeVisible()
    expect(first.src).toMatch(/\/a\.mp4$/)
    expect(first.currentTime).toBe(6)
  })

  it("cuts when a part's file ends before a tick lands near the cut", () => {
    renderPlayer({ parts: shots, sources })
    const first = activeVideo()
    act(() => player.play())
    first.currentTime = 8
    state(first).paused = true
    Object.defineProperty(first, "ended", { configurable: true, value: true })
    act(() => {
      fireEvent(first, new Event("ended"))
    })
    expect(activeVideo()).not.toBe(first)
    expect(activeVideo().src).toMatch(/\/b\.mp4$/)
    expect(activeVideo().paused).toBe(false)
    expect(player.activePart()).toBe(1)
    expect(player.paused).toBe(false)
  })

  it("stops at the end of the last part and plays again from the start", () => {
    renderPlayer({ parts: shots, sources })
    act(() => player.seek(9_000))
    act(() => player.play())
    activeVideo().currentTime = 9
    act(() => player.sync())
    expect(activeVideo().paused).toBe(true)
    expect(player.currentMs).toBe(10_000)

    act(() => player.play())
    expect(player.activePart()).toBe(0)
    expect(player.currentMs).toBe(0)
    expect(activeVideo().src).toMatch(/\/a\.mp4$/)
    expect(activeVideo().currentTime).toBe(5)
    expect(activeVideo().paused).toBe(false)
  })

  it("keeps the idle element hidden whatever the consumer passes", () => {
    render(
      <VideoPlayerProvider parts={shots} sources={sources}>
        <VideoPlayerVideo hidden={false} />
        <Probe />
      </VideoPlayerProvider>
    )
    expect(idleVideo()).not.toBeVisible()
  })

  it("reports the timeline length as the sum of the parts", () => {
    renderPlayer({ parts: shots, sources })
    expect(player.durationMs).toBe(10_000)
  })

  it("mutes both elements", () => {
    renderPlayer({ parts: shots, sources, muted: true })
    for (const video of document.querySelectorAll("video")) {
      expect(video.muted).toBe(true)
    }
  })

  it("seeks across 300 parts without walking them", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({
      assetId: `f${i}`,
      startMs: 0,
      endMs: 1_000,
    }))
    renderPlayer({
      parts: many,
      sources: Object.fromEntries(
        many.map((p) => [p.assetId, `/${p.assetId}.mp4`])
      ),
    })
    act(() => player.seek(250_500))
    expect(player.activePart()).toBe(250)
    expect(activeVideo().src).toMatch(/\/f250\.mp4$/)
    expect(activeVideo().currentTime).toBeCloseTo(0.5)
    expect(idleVideo().src).toMatch(/\/f251\.mp4$/)
  })
})
