import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createAiProjectAction } from "@/features/ai/actions"

import { NewAiVideo } from "./new-ai-video"

const push = vi.fn()

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))
vi.mock("@/features/ai/actions", () => ({ createAiProjectAction: vi.fn() }))

const create = vi.mocked(createAiProjectAction)

const ready = {
  workspaceName: "Gabe's studio",
  defaults: { language: "en" },
  hasChannel: true,
  writerAvailable: true,
  plan: { aiVideos: 4, left: 2, maxMinutes: null },
}

describe("NewAiVideo", () => {
  beforeEach(() => {
    push.mockReset()
    create.mockReset()
  })

  it("sends the brief and opens the research", async () => {
    const user = userEvent.setup()
    create.mockResolvedValue({ ok: true, value: { projectId: "p1" } })
    render(<NewAiVideo {...ready} />)
    await user.type(screen.getByLabelText("Topic"), "GTA 6")
    await user.click(screen.getByRole("button", { name: "10 min" }))
    await user.click(screen.getByRole("button", { name: /Research/ }))
    expect(create).toHaveBeenCalledWith({
      topic: "GTA 6",
      angle: "",
      lengthMinutes: 10,
      language: "en",
    })
    expect(push).toHaveBeenCalledWith("/ai/p1/research")
  })

  it("sends the brief with ⌘↵ from the topic", async () => {
    const user = userEvent.setup()
    create.mockResolvedValue({ ok: true, value: { projectId: "p1" } })
    render(<NewAiVideo {...ready} />)
    await user.type(screen.getByLabelText("Topic"), "GTA 6")
    await user.keyboard("{Meta>}{Enter}{/Meta}")
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("shows why the brief was refused under the form", async () => {
    const user = userEvent.setup()
    create.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message: "Your plan's AI videos are short" },
    })
    render(<NewAiVideo {...ready} />)
    await user.type(screen.getByLabelText("Topic"), "GTA 6")
    await user.click(screen.getByRole("button", { name: /Research/ }))
    expect(
      await screen.findByText("Your plan's AI videos are short")
    ).toBeVisible()
    expect(push).not.toHaveBeenCalled()
  })

  it("caps Free at 5 minutes", () => {
    render(
      <NewAiVideo {...ready} plan={{ aiVideos: 1, left: 1, maxMinutes: 5 }} />
    )
    expect(screen.getByRole("button", { name: "5 min" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "10 min" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "15 min" })).toBeDisabled()
    expect(
      screen.getByText("Free videos are up to 5 minutes.")
    ).toBeInTheDocument()
  })

  it("asks for a channel first", () => {
    render(<NewAiVideo {...ready} hasChannel={false} />)
    expect(screen.getByRole("button", { name: /Research/ })).toBeDisabled()
    expect(
      screen.getByRole("link", { name: /Connected channels/ })
    ).toHaveAttribute("href", "/settings/channels")
  })

  it("says when Claude isn't set up", () => {
    render(<NewAiVideo {...ready} writerAvailable={false} />)
    expect(screen.getByRole("button", { name: /Research/ })).toBeDisabled()
    expect(
      screen.getByText("Claude isn't set up on this server.")
    ).toBeInTheDocument()
  })

  it("says when the month's AI videos are used and counts what's left", () => {
    const { rerender } = render(<NewAiVideo {...ready} />)
    expect(
      screen.getByText("2 of 4 AI videos left this month")
    ).toBeInTheDocument()
    rerender(
      <NewAiVideo
        {...ready}
        plan={{ aiVideos: 4, left: 0, maxMinutes: null }}
      />
    )
    expect(screen.getByRole("button", { name: /Research/ })).toBeDisabled()
    expect(
      screen.getByText(/You've used this month's AI videos/)
    ).toBeInTheDocument()
    rerender(
      <NewAiVideo
        {...ready}
        plan={{ aiVideos: null, left: null, maxMinutes: null }}
      />
    )
    expect(screen.getByText("No limit on AI videos")).toBeInTheDocument()
  })
})
