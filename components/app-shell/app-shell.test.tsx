import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { editorShortcuts } from "@/components/projects/clip-shortcuts"
import { projectSignal } from "@/components/projects/status-badge"
import { TooltipProvider } from "@/components/ui/tooltip"

import { AppSidebar } from "./app-sidebar"
import { PageShortcutsProvider, useSetPageShortcuts } from "./page-shortcuts"

const push = vi.fn()
let pathname = "/projects/p1/clips"

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push }),
}))

describe("projectSignal", () => {
  it("marks what needs you in amber", () => {
    expect(
      projectSignal({ status: "selecting", awaitingManualSelection: true })
    ).toMatchObject({
      tone: "amber",
      label: "Needs you",
      detail: "Paste highlights",
      needsYou: true,
    })
  })

  it("counts clips to review and names the failed step", () => {
    expect(
      projectSignal({ status: "ready_for_review", reviewCount: 9 })
    ).toMatchObject({ tone: "mint", label: "9 to review" })
    expect(
      projectSignal({ status: "failed", failedStep: "downloading" })
    ).toMatchObject({ tone: "pink", label: "Downloading failed" })
    expect(projectSignal({ status: "transcribing" }).tone).toBe("lav")
    expect(projectSignal({ status: "done" }).tone).toBe("sky")
  })
})

describe("AppSidebar", () => {
  afterEach(() => {
    pathname = "/projects/p1/clips"
  })

  const recent = [
    {
      id: "p1",
      name: "Ranked",
      status: "selecting" as const,
      awaitingManualSelection: true,
    },
  ]
  const shell = {
    recent,
    projectCount: 4,
    account: {
      name: "Gabe",
      email: "g@example.com",
      initials: "G",
      image: null,
    },
    workspace: {
      name: "Gabe's studio",
      initials: "GS",
      image: null,
      planName: "Free",
    },
  }

  it("lists recent projects with their status and marks the current one", () => {
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    const link = screen.getByRole("link", { name: /Ranked/ })
    expect(link).toHaveAttribute("aria-current", "page")
    expect(link).toHaveTextContent("Needs you · paste highlights")
    expect(screen.getByRole("link", { name: /Projects/ })).toHaveTextContent(
      "4"
    )
  })

  it("lists Projects, AI video, Analytics and Channels in that order", () => {
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    const nav = screen.getByRole("navigation", { name: "Sections" })
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent)
    ).toEqual(["Projects4", "AI video", "Analytics", "Channels"])
  })

  it("links AI video in the sidebar", () => {
    pathname = "/ai/new"
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    expect(screen.getByRole("link", { name: "AI video" })).toHaveAttribute(
      "href",
      "/ai/new"
    )
    expect(screen.getByRole("link", { name: "AI video" })).toHaveAttribute(
      "aria-current",
      "page"
    )
  })

  it("collapses to a rail and remembers it in a cookie", async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Collapse sidebar" })
    )
    expect(
      screen.getByRole("complementary", { name: "Main navigation" })
    ).toHaveAttribute("data-state", "collapsed")
    expect(document.cookie).toContain("sidebar_state=false")
  })

  it("shows the workspace, render minutes and the account", () => {
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    expect(
      screen.getByRole("button", { name: /Gabe's studio/ })
    ).toHaveTextContent("Personal · Free plan")
    expect(screen.queryByText("Render minutes")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /g@example.com/ })).toBeVisible()
  })

  it("lists a page's own shortcuts before the app's", async () => {
    render(
      <TooltipProvider>
        <AppSidebar
          {...shell}
          shortcuts={[{ keys: ["S"], label: "Split at the playhead" }]}
        />
      </TooltipProvider>
    )
    await userEvent.keyboard("?")
    const dialog = await screen.findByRole("dialog", {
      name: "Keyboard shortcuts",
    })
    expect(
      within(dialog)
        .getAllByRole("term")
        .map((term) => term.textContent)
        .slice(0, 2)
    ).toEqual(["Split at the playhead", "Search recordings and clips"])
  })

  it.each([
    ["vertical", false],
    ["horizontal", true],
  ] as const)(
    "lists the shot keys only for a %s clip",
    async (format, listed) => {
      const shortcuts = editorShortcuts("en-US", format)
      function Page() {
        useSetPageShortcuts(shortcuts)
        return null
      }
      render(
        <TooltipProvider>
          <PageShortcutsProvider>
            <AppSidebar {...shell} />
            <Page />
          </PageShortcutsProvider>
        </TooltipProvider>
      )
      await userEvent.keyboard("?")
      const dialog = await screen.findByRole("dialog", {
        name: "Keyboard shortcuts",
      })
      expect(within(dialog).getByText("Next clip")).toBeVisible()
      expect(Boolean(within(dialog).queryByText("Next shot"))).toBe(listed)
      expect(Boolean(within(dialog).queryByText("Previous shot"))).toBe(listed)
    }
  )

  it("has the search button, icon-only when collapsed", async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    const search = screen.getByRole("button", { name: "Search" })
    expect(search).toHaveAttribute("aria-keyshortcuts", "Meta+K")
    await userEvent.click(
      screen.getByRole("button", { name: "Collapse sidebar" })
    )
    expect(
      within(screen.getByRole("button", { name: "Search" })).getByText("Search")
    ).toHaveClass("md:sr-only")
  })

  it("opens a new project with N", async () => {
    render(
      <TooltipProvider>
        <AppSidebar {...shell} />
      </TooltipProvider>
    )
    await userEvent.keyboard("n")
    expect(push).toHaveBeenCalledWith("/#import")
  })
})
