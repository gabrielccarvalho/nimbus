import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  backToAnglesAction,
  chooseAngleAction,
  researchAgainAction,
} from "@/features/ai/actions"
import type { AiProjectPage } from "@/features/ai/queries"
import type { Angle, Outlier } from "@/features/ai/schema"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import { retryProjectAction } from "@/features/projects/actions"

import { ResearchView } from "./research-view"

const push = vi.fn()

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
  usePathname: () => "/ai/p1/research",
}))
vi.mock("@/components/projects/use-project-events", () => ({
  useProjectEvents: (snapshot: ProjectSnapshot) => snapshot,
}))
vi.mock("@/features/ai/actions", () => ({
  backToAnglesAction: vi.fn(),
  chooseAngleAction: vi.fn(),
  researchAgainAction: vi.fn(),
}))
vi.mock("@/features/projects/actions", () => ({
  cancelProjectAction: vi.fn(),
  deleteProjectAction: vi.fn(),
  retryProjectAction: vi.fn(),
}))

const choose = vi.mocked(chooseAngleAction)
const again = vi.mocked(researchAgainAction)
const back = vi.mocked(backToAnglesAction)
const retry = vi.mocked(retryProjectAction)

function outlier(videoId: string, overrides: Partial<Outlier> = {}): Outlier {
  return {
    videoId,
    title: `Video ${videoId}`,
    description: "",
    channelId: `c-${videoId}`,
    channelTitle: `Channel ${videoId}`,
    views: 1_200_000,
    publishedAt: "2026-10-01T00:00:00Z",
    durationMs: 900_000,
    channelMedian: 100_000,
    score: 12,
    outlier: true,
    opening: null,
    ...overrides,
  }
}

function angle(n: number, evidence: string[]): Angle {
  return {
    title: `Angle title ${n}`,
    hook: `The hook of angle ${n}`,
    structure: ["Open", "Middle", "Close"],
    why: `Why angle ${n} works`,
    evidence,
  }
}

function snapshot(
  status: ProjectSnapshot["status"],
  overrides: Partial<ProjectSnapshot> = {}
): ProjectSnapshot {
  return {
    id: "p1",
    status,
    failedStep: null,
    error: null,
    awaitingManualSelection: false,
    revision: "1",
    jobs: [],
    clips: [],
    ...overrides,
  }
}

const outliers = [
  outlier("vid1"),
  outlier("vid2", { title: "Second video" }),
  outlier("vid3", { outlier: false, score: 1.4 }),
]

function page(
  status: ProjectSnapshot["status"],
  overrides: Partial<ProjectSnapshot> = {},
  withResearch = true
) {
  const snap = snapshot(status, overrides)
  return {
    project: {
      id: "p1",
      name: "GTA 6 ending",
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 10, language: "en" },
      status: snap.status,
      failedStep: snap.failedStep,
      error: snap.error,
      createdAt: new Date("2026-11-30T00:00:00Z"),
    },
    research: withResearch
      ? {
          id: "r1",
          projectId: "p1",
          queries: ["GTA 6"],
          outliers,
          angles: [
            angle(1, ["vid1"]),
            angle(2, ["vid2", "vid1"]),
            angle(3, ["vid3"]),
          ],
          chosenAngle: null,
          runs: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      : null,
    script: null,
    snapshot: snap,
    aiVideosLeft: 3,
    freeRerunsLeft: 2,
  } as unknown as AiProjectPage & {
    research: NonNullable<AiProjectPage["research"]>
  }
}

const awaitingAngle = page("awaiting_angle")
const researching = page(
  "researching",
  {
    jobs: [
      {
        id: "j1",
        type: "research",
        status: "running",
        progress: 20,
        attempts: 1,
        error: null,
        clipId: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        detail: { kind: "research", phase: "searching", done: 2, total: 4 },
      },
    ],
  },
  false
)

describe("ResearchView", () => {
  beforeEach(() => {
    push.mockReset()
    choose.mockReset()
    again.mockReset()
    back.mockReset()
    retry.mockReset()
  })

  it("picks an angle with 2 and writes the script", async () => {
    const user = userEvent.setup()
    choose.mockResolvedValue({ ok: true, value: undefined })
    render(<ResearchView data={awaitingAngle} />)
    await user.keyboard("2")
    expect(screen.getByRole("radio", { name: /Angle 2/ })).toBeChecked()
    expect(screen.getByRole("region", { name: /Selected/ })).toHaveTextContent(
      awaitingAngle.research.angles[1]!.hook
    )
    expect(screen.getByRole("region", { name: /Selected/ })).toHaveTextContent(
      "Second video"
    )
    await user.click(screen.getByRole("button", { name: /Write the script/ }))
    expect(choose).toHaveBeenCalledWith("p1", 1)
    expect(push).toHaveBeenCalledWith("/ai/p1/script")
  })

  it("writes the script with ⌘↵", async () => {
    const user = userEvent.setup()
    choose.mockResolvedValue({ ok: true, value: undefined })
    render(<ResearchView data={awaitingAngle} />)
    await user.keyboard("3")
    await user.keyboard("{Meta>}{Enter}{/Meta}")
    expect(choose).toHaveBeenCalledWith("p1", 2)
  })

  it("shows progress while researching", () => {
    render(<ResearchView data={researching} />)
    expect(screen.getByText("Searching YouTube · 2 of 4")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: /Write the script/ })
    ).toBeDisabled()
    expect(
      screen.getByRole("button", { name: /Research again/ })
    ).toBeDisabled()
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled()
  })

  it("offers retry after a failed research", async () => {
    const user = userEvent.setup()
    retry.mockResolvedValue({ ok: true, value: undefined })
    render(
      <ResearchView
        data={page(
          "failed",
          { failedStep: "researching", error: "yt-dlp exited with code 1" },
          false
        )}
      />
    )
    expect(screen.getByText("yt-dlp exited with code 1")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Research again/ })).toBeEnabled()
    expect(
      screen.queryByRole("button", { name: /Back to the angles/ })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /Retry/ }))
    expect(retry).toHaveBeenCalledWith("p1")
  })

  it("goes back to the last angles after a failed re-run", async () => {
    const user = userEvent.setup()
    back.mockResolvedValue({ ok: true, value: undefined })
    render(
      <ResearchView
        data={page("failed", {
          failedStep: "researching",
          error: "yt-dlp exited with code 1",
        })}
      />
    )
    await user.click(screen.getByRole("button", { name: /Back to the angles/ }))
    expect(back).toHaveBeenCalledWith("p1")
    expect(push).toHaveBeenCalledWith("/ai/p1/research")
  })

  it("researches again", async () => {
    const user = userEvent.setup()
    again.mockResolvedValue({ ok: true, value: undefined })
    render(<ResearchView data={awaitingAngle} />)
    expect(screen.getByText("2 free re-runs left")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /Research again/ }))
    expect(again).toHaveBeenCalledWith("p1")
  })

  it("links each outlier to YouTube", () => {
    render(<ResearchView data={awaitingAngle} />)
    const table = screen.getByRole("table")
    const link = screen.getAllByRole("link", { name: "Video vid1" })[0]!
    expect(table).toContainElement(link)
    expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=vid1")
    expect(link).toHaveAttribute("rel", "noreferrer")
    expect(screen.getByTitle("Below the outlier mark")).toBeInTheDocument()
  })

  it("locks the chosen angle once the script is being written", async () => {
    const user = userEvent.setup()
    const data = page("scripting")
    data.research.chosenAngle = 1
    render(<ResearchView data={data} />)
    const chosen = screen.getByRole("radio", { name: /Angle 2/ })
    expect(chosen).toBeChecked()
    expect(chosen).toHaveTextContent("Chosen")
    await user.keyboard("1")
    expect(chosen).toBeChecked()
    expect(
      screen.getByRole("button", { name: /Write the script/ })
    ).toBeDisabled()
  })

  it("starts from the first angle again after a new research run", async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ResearchView data={awaitingAngle} />)
    await user.keyboard("3")
    expect(screen.getByRole("radio", { name: /Angle 3/ })).toBeChecked()
    const next = page("awaiting_angle")
    next.research.runs = 2
    rerender(<ResearchView data={next} />)
    expect(screen.getByRole("radio", { name: /Angle 1/ })).toBeChecked()
  })

  it("says the research was cancelled", () => {
    render(
      <ResearchView
        data={page("cancelled", { failedStep: "researching" }, false)}
      />
    )
    expect(
      within(screen.getByRole("list", { name: "Research progress" })).getByText(
        "Cancelled"
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()
  })
})
