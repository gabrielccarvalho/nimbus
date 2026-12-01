import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { PageShot, PageShotMedia } from "@/features/ai/queries"

import { FootageInspector, swapShot } from "./footage-inspector"

vi.mock("@/features/footage/actions", () => ({ chooseShotAction: vi.fn() }))

const pexels: PageShotMedia = {
  assetId: "a1",
  url: "/api/media/a1.mp4",
  kind: "footage",
  startMs: 2_000,
  endMs: 8_000,
  origin: {
    tier: 4,
    licence: "pexels",
    sourceUrl: "https://www.pexels.com/video/fake-1/",
    title: null,
    channel: "Fake author",
    channelUrl: "https://www.pexels.com/@fake",
    sourceStartMs: 0,
  },
}

const own: PageShotMedia = {
  assetId: "a2",
  url: "/api/media/a2.mp4",
  kind: "footage",
  startMs: 2_000,
  endMs: 8_000,
  origin: {
    tier: 1,
    licence: "own",
    sourceUrl: null,
    title: "My stream",
    channel: null,
    channelUrl: null,
    sourceStartMs: 40_000,
  },
}

const card: PageShotMedia = {
  assetId: "a3",
  url: "/api/media/a3.jpg",
  kind: "still",
  startMs: 0,
  endMs: 6_000,
  origin: {
    tier: 5,
    licence: "title_card",
    sourceUrl: null,
    title: null,
    channel: null,
    channelUrl: null,
    sourceStartMs: null,
  },
}

const pexelsShot: PageShot = {
  id: "shot-1",
  sceneId: "s1",
  slot: 0,
  startMs: 0,
  endMs: 6_000,
  youtubePending: false,
  edited: false,
  chosen: pexels,
  alternatives: [own],
}

describe("FootageInspector", () => {
  it("shows the source, its tier and licence, and swaps on Use this", async () => {
    const onChoose = vi.fn()
    render(
      <FootageInspector shots={[pexelsShot]} editable onChoose={onChoose} />
    )
    const region = screen.getByRole("region", { name: "Footage" })
    expect(region).toBeVisible()
    expect(screen.getByText("Stock")).toBeVisible()
    expect(screen.getByText("Pexels licence: free to use")).toBeVisible()
    expect(screen.getByRole("link", { name: /Fake author/ })).toHaveAttribute(
      "href",
      "https://www.pexels.com/@fake"
    )
    expect(screen.getByRole("link", { name: /pexels\.com/ })).toHaveAttribute(
      "href",
      "https://www.pexels.com/video/fake-1/"
    )
    expect(screen.getByText("Your video")).toHaveAttribute("data-tone", "mint")
    expect(screen.getByText("My stream")).toBeVisible()
    expect(
      region.querySelector("[data-slot=shot-chosen] video")
    ).toHaveAttribute("src", "/api/media/a1.mp4#t=2")
    await userEvent.click(
      screen.getAllByRole("button", { name: "Use this" })[0]!
    )
    expect(onChoose).toHaveBeenCalledWith(
      pexelsShot.id,
      pexelsShot.alternatives[0]!.assetId
    )
  })

  it("flags a title card in pink and disables Use this when not editable", () => {
    render(
      <FootageInspector
        shots={[{ ...pexelsShot, chosen: card, alternatives: [pexels] }]}
        editable={false}
        onChoose={vi.fn()}
      />
    )
    expect(screen.getByText("Title card")).toHaveAttribute("data-tone", "pink")
    expect(
      screen.getByText("No footage matched. Replace it before you approve.")
    ).toHaveClass("text-pink")
    expect(
      document.querySelector("[data-slot=shot-chosen] img")
    ).toHaveAttribute("src", "/api/media/a3.jpg")
    const use = screen.getByRole("button", { name: "Use this" })
    expect(use).toBeDisabled()
    expect(
      screen.getByText("Footage can change once it's found.")
    ).toBeVisible()
    expect(use).toHaveAccessibleDescription(
      expect.stringContaining("Footage can change once it's found.")
    )
  })

  it("shows a source whose stored link doesn't parse, without the link", () => {
    render(
      <FootageInspector
        shots={[
          {
            ...pexelsShot,
            chosen: {
              ...pexels,
              origin: { ...pexels.origin, sourceUrl: "not a url" },
            },
          },
        ]}
        editable
        onChoose={vi.fn()}
      />
    )
    expect(screen.getByText("Stock")).toBeVisible()
    expect(screen.queryByRole("link", { name: /not a url/ })).toBeNull()
    expect(screen.getByRole("link", { name: /Fake author/ })).toBeVisible()
  })

  it("marks a shot whose YouTube footage is pending, without an action", () => {
    render(
      <FootageInspector
        shots={[{ ...pexelsShot, youtubePending: true, alternatives: [] }]}
        editable
        onChoose={vi.fn()}
      />
    )
    expect(screen.getByText("YouTube footage pending")).toHaveAttribute(
      "data-tone",
      "neutral"
    )
    expect(
      screen.getByText(
        "YouTube footage for this shot couldn't be fetched while sourcing."
      )
    ).toBeVisible()
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("shows no pending mark on a shot without one", () => {
    render(
      <FootageInspector shots={[pexelsShot]} editable onChoose={vi.fn()} />
    )
    expect(screen.queryByText("YouTube footage pending")).toBeNull()
  })
})

describe("swapShot", () => {
  it("puts the picked alternative in place and the old pick among the alternatives", () => {
    const [swapped] = swapShot([pexelsShot], "shot-1", "a2")
    expect(swapped).toMatchObject({
      chosen: own,
      alternatives: [pexels],
      edited: true,
    })
    expect(swapShot([pexelsShot], "shot-1", "nope")).toEqual([pexelsShot])
  })
})
