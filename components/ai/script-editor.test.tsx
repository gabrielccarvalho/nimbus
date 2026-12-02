import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  backToAnglesAction,
  backToScriptAction,
  saveScriptAction,
  startAiVideoAction,
} from "@/features/ai/actions"
import type { AiProjectPage } from "@/features/ai/queries"
import type { Scene } from "@/features/ai/schema"
import { chooseShotAction } from "@/features/footage/actions"
import type { ComposeDetail, SourcingDetail } from "@/features/pipeline/detail"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"

import { ScriptEditor } from "./script-editor"

const push = vi.fn()
const replace = vi.fn()
const refresh = vi.fn()

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh }),
  usePathname: () => "/ai/p1/script",
}))
vi.mock("@/components/projects/use-project-events", () => ({
  useProjectEvents: (snapshot: ProjectSnapshot) => snapshot,
}))
vi.mock("@/features/ai/actions", () => ({
  backToAnglesAction: vi.fn(),
  backToScriptAction: vi.fn(),
  saveScriptAction: vi.fn(),
  setVoiceAction: vi.fn(),
  startAiVideoAction: vi.fn(),
}))
vi.mock("@/features/footage/actions", () => ({ chooseShotAction: vi.fn() }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/features/projects/actions", () => ({
  cancelProjectAction: vi.fn(),
  deleteProjectAction: vi.fn(),
  retryProjectAction: vi.fn(),
}))

const save = vi.mocked(saveScriptAction)
const start = vi.mocked(startAiVideoAction)
const back = vi.mocked(backToAnglesAction)
const backToScript = vi.mocked(backToScriptAction)

const words = (n: number, word: string) => Array(n).fill(word).join(" ")

const scenes: Scene[] = Array.from({ length: 25 }, (_, i) => ({
  id: `s${i + 1}`,
  narration: words(30, `w${i + 1}`),
  visual: `Visual ${i + 1}`,
  searchTerms: ["gta 6", "trailer"],
}))

function page(
  status: ProjectSnapshot["status"],
  overrides: {
    scenes?: Scene[]
    failedStep?: ProjectSnapshot["failedStep"]
    error?: string | null
    aiVideosLeft?: number | null
    goMaxMinutes?: number
    jobs?: ProjectSnapshot["jobs"]
    voiceAvailable?: boolean
    voiceover?: AiProjectPage["voiceover"]
    shots?: AiProjectPage["shots"]
    shotsEditable?: boolean
    draftClipId?: string | null
  } = {}
): AiProjectPage {
  const snapshot: ProjectSnapshot = {
    id: "p1",
    status,
    failedStep: overrides.failedStep ?? null,
    error: overrides.error ?? null,
    awaitingManualSelection: false,
    revision: "1",
    jobs: overrides.jobs ?? [],
    clips: [],
  }
  return {
    project: {
      id: "p1",
      name: "GTA 6 ending",
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
      status,
      failedStep: snapshot.failedStep,
      error: snapshot.error,
      createdAt: new Date("2026-11-30T00:00:00Z"),
    },
    research: null,
    script: {
      id: "sc1",
      projectId: "p1",
      version: 3,
      angleIndex: 0,
      origin: "claude",
      scenes: overrides.scenes ?? scenes,
      chargeEventId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    snapshot,
    aiVideosLeft:
      overrides.aiVideosLeft === undefined ? 4 : overrides.aiVideosLeft,
    goMaxMinutes: overrides.goMaxMinutes ?? 20,
    freeRerunsLeft: 2,
    voiceAvailable: overrides.voiceAvailable ?? true,
    voiceover: overrides.voiceover ?? null,
    shots: overrides.shots ?? null,
    shotsEditable: overrides.shotsEditable ?? false,
    draftClipId: overrides.draftClipId ?? null,
  } as unknown as AiProjectPage
}

const awaitingScript = page("awaiting_script")

const media = (assetId: string, tier: 1 | 4, title: string) => ({
  assetId,
  url: `/api/media/${assetId}.mp4`,
  kind: "footage" as const,
  startMs: 0,
  endMs: 6_000,
  origin: {
    tier,
    licence: tier === 1 ? ("own" as const) : ("pexels" as const),
    sourceUrl: null,
    title,
    channel: null,
    channelUrl: null,
    sourceStartMs: 0,
  },
})
const shot = (id: string, sceneId: string, startMs: number) => ({
  id,
  sceneId,
  slot: 0,
  startMs,
  endMs: startMs + 6_000,
  youtubePending: false,
  edited: false,
  chosen: media(`${id}-a`, 4, `Stock ${id}`),
  alternatives: [media(`${id}-b`, 1, `Mine ${id}`)],
})
const footageVoiceover = {
  url: "/api/media/p1/voiceover.m4a",
  durationMs: 12_000,
  voice: "george" as const,
  scenes: [
    { sceneId: "s1", startMs: 0, endMs: 6_000 },
    { sceneId: "s2", startMs: 6_000, endMs: 12_000 },
  ],
}

function setViewport(wide: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: wide,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
}

describe("ScriptEditor", () => {
  const user = userEvent.setup()

  beforeEach(() => {
    setViewport(true)
    save.mockReset()
    save.mockResolvedValue({
      ok: true,
      value: { version: 4, savedAt: "2026-11-30T00:00:00.000Z" },
    })
    start.mockReset()
    start.mockResolvedValue({ ok: true, value: undefined })
    back.mockReset()
    back.mockResolvedValue({ ok: true, value: undefined })
    push.mockReset()
    replace.mockReset()
    refresh.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it("lists every scene with its fields and estimate", () => {
    render(<ScriptEditor data={awaitingScript} />)
    const list = screen.getByRole("list", { name: "Scenes" })
    expect(within(list).getAllByRole("listitem")).toHaveLength(25)
    const first = within(list).getAllByRole("listitem")[0]!
    expect(first).toHaveTextContent("Scene 1")
    expect(first).toHaveTextContent("0:12")
    expect(within(first).getByLabelText("Visual")).toHaveValue("Visual 1")
    expect(within(first).getByLabelText("Search terms")).toHaveValue(
      "gta 6, trailer"
    )
    expect(
      within(first).getByLabelText("On-screen text (optional)")
    ).toHaveValue("")
  })

  it("splits a scene at the cursor with ⌥S", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    const field = screen.getAllByLabelText("Narration")[0]!
    await user.click(field)
    ;(field as HTMLTextAreaElement).setSelectionRange(8, 8)
    await user.keyboard("{Alt>}s{/Alt}")
    expect(screen.getAllByLabelText("Narration")).toHaveLength(
      awaitingScript.script!.scenes.length + 1
    )
  })

  it("merges, moves and deletes the selected scene from the keyboard", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    await user.click(screen.getByText("Scene 2"))
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
    expect(screen.getAllByLabelText("Visual")[0]).toHaveValue("Visual 2")
    await user.keyboard("{Alt>}m{/Alt}")
    expect(screen.getAllByLabelText("Visual")[0]).toHaveValue(
      "Visual 2 Visual 1"
    )
    await user.keyboard("{Alt>}{Backspace}{/Alt}")
    expect(screen.getAllByLabelText("Narration")).toHaveLength(23)
    await user.keyboard("{Meta>}z{/Meta}")
    expect(screen.getAllByLabelText("Narration")).toHaveLength(24)
  })

  it("leaves ⌥⌫, ⌥↑ and ⌘Z to the field being typed in", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    const field = screen.getAllByLabelText("Narration")[1]!
    await user.click(field)
    await user.keyboard("{Alt>}{Backspace}{/Alt}")
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
    await user.keyboard("{Meta>}z{/Meta}")
    expect(screen.getAllByLabelText("Narration")).toHaveLength(25)
    expect(screen.getAllByLabelText("Visual")[1]).toHaveValue("Visual 2")
  })

  it("keeps the edits and their history when a save brings a new script row", async () => {
    const { rerender } = render(<ScriptEditor data={awaitingScript} />)
    await user.type(screen.getAllByLabelText("Visual")[0]!, "!")
    const saved = page("awaiting_script")
    saved.script = {
      ...saved.script!,
      id: "sc2",
      origin: "edit",
      version: 4,
      scenes: [{ ...scenes[0]!, visual: "Visual 1!" }, ...scenes.slice(1)],
    }
    rerender(<ScriptEditor data={saved} />)
    expect(screen.getAllByLabelText("Visual")[0]).toHaveValue("Visual 1!")
    await user.click(screen.getByText("Scene 3"))
    await user.keyboard("{Meta>}z{/Meta}")
    expect(screen.getAllByLabelText("Visual")[0]).toHaveValue("Visual 1")
  })

  it("starts over when Claude writes a new script", () => {
    const { rerender } = render(<ScriptEditor data={awaitingScript} />)
    const rewritten = page("awaiting_script", {
      scenes: [{ ...scenes[0]!, id: "n1", visual: "New visual" }],
    })
    rewritten.script = { ...rewritten.script!, id: "sc9", version: 5 }
    rerender(<ScriptEditor data={rewritten} />)
    expect(screen.getAllByLabelText("Visual")).toHaveLength(1)
    expect(screen.getByLabelText("Visual")).toHaveValue("New visual")
  })

  it("locks the fields while Go runs", async () => {
    let finish!: (value: { ok: true; value: undefined }) => void
    start.mockReturnValue(new Promise((done) => (finish = done)))
    render(<ScriptEditor data={awaitingScript} />)
    await user.click(screen.getByRole("button", { name: /Go/ }))
    expect(screen.getAllByLabelText("Narration")[0]).toHaveAttribute("readonly")
    await act(async () => finish({ ok: true, value: undefined }))
  })

  it("says so when Go can't reach the server", async () => {
    start.mockRejectedValue(new TypeError("Failed to fetch"))
    render(<ScriptEditor data={awaitingScript} />)
    await user.click(screen.getByRole("button", { name: /Go/ }))
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Go/ })).toBeEnabled()
    )
    expect(refresh).not.toHaveBeenCalled()
  })

  it("shows the length against the target", () => {
    render(<ScriptEditor data={awaitingScript} />)
    expect(screen.getByRole("region", { name: "Length" })).toHaveTextContent(
      "5:00 of 5:00"
    )
    expect(screen.getByText("On target")).toBeInTheDocument()
    expect(screen.getByText("25 scenes")).toBeInTheDocument()
  })

  it("says how far over the target a script runs", () => {
    render(
      <ScriptEditor
        data={page("awaiting_script", {
          scenes: [
            ...scenes,
            { ...scenes[0]!, id: "x", narration: words(150, "x") },
          ],
        })}
      />
    )
    expect(screen.getByRole("region", { name: "Length" })).toHaveTextContent(
      "6:00 of 5:00"
    )
    expect(screen.getByText("1:00 over")).toBeInTheDocument()
  })

  it("blocks Go while a scene has no narration", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    const go = screen.getByRole("button", { name: /Go/ })
    expect(go).toBeEnabled()
    await user.clear(screen.getAllByLabelText("Narration")[0]!)
    expect(go).toBeDisabled()
    expect(screen.getByText("Every scene needs narration")).toBeInTheDocument()
  })

  it("shows the plan's limit before Go", () => {
    render(
      <ScriptEditor
        data={page("awaiting_script", {
          goMaxMinutes: 5.5,
          scenes: [
            ...scenes,
            { ...scenes[0]!, id: "x", narration: words(150, "x") },
          ],
        })}
      />
    )
    expect(screen.getByRole("button", { name: /Go/ })).toBeDisabled()
    expect(
      screen.getByText(
        "The script runs about 6 min. Keep it between 1 and 5.5 minutes."
      )
    ).toBeInTheDocument()
  })

  it("says what Go costs", () => {
    render(<ScriptEditor data={awaitingScript} />)
    expect(
      screen.getByText(
        "Go uses one of your 4 AI videos left this month. Voice, footage and the edit then run on their own."
      )
    ).toBeInTheDocument()
  })

  it("saves the pending edit, then goes with the version it returned", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    await user.type(screen.getAllByLabelText("Visual")[0]!, "!")
    expect(screen.getByTestId("save-state")).toHaveTextContent("Saving…")
    await user.click(screen.getByRole("button", { name: /Go/ }))
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]![2]).toBe(3)
    expect(start).toHaveBeenCalledWith("p1", 4)
    expect(refresh).toHaveBeenCalled()
  })

  it("goes with ⌘↵", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    await user.click(screen.getAllByLabelText("Narration")[0]!)
    await user.keyboard("{Meta>}{Enter}{/Meta}")
    expect(start).toHaveBeenCalledWith("p1", 3)
  })

  it("offers a reload once another tab changed the script", async () => {
    save.mockResolvedValue({
      ok: false,
      error: {
        code: "CONFLICT",
        message:
          "This script changed since you opened it. Reload to see the latest.",
      },
    })
    render(<ScriptEditor data={awaitingScript} />)
    await user.type(screen.getAllByLabelText("Visual")[0]!, "!")
    await user.click(screen.getByRole("button", { name: /Go/ }))
    expect(start).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument()
    expect(screen.getAllByLabelText("Narration")[0]).toHaveAttribute("readonly")
  })

  it("disables merge when the result would be too long", async () => {
    const long = words(150, "abc")
    render(
      <ScriptEditor
        data={page("awaiting_script", {
          scenes: [
            { ...scenes[0]!, narration: long },
            { ...scenes[1]!, narration: long },
            ...scenes.slice(2),
          ],
        })}
      />
    )
    await user.click(screen.getAllByLabelText("Narration")[0]!)
    expect(
      screen.getByRole("button", { name: /Merge with next/ })
    ).toBeDisabled()
    expect(
      screen.getByText(
        "Too long to merge: the narration would pass 600 characters"
      )
    ).toBeInTheDocument()
  })

  it("goes back to the angles", async () => {
    render(<ScriptEditor data={awaitingScript} />)
    await user.click(screen.getByRole("button", { name: "Change angle" }))
    expect(back).toHaveBeenCalledWith("p1")
    expect(push).toHaveBeenCalledWith("/ai/p1/research")
  })

  it("locks the fields after Go", () => {
    render(<ScriptEditor data={page("voicing")} />)
    for (const field of screen.getAllByLabelText("Narration")) {
      expect(field).toHaveAttribute("readonly")
    }
    expect(screen.getByRole("button", { name: /Go/ })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Change angle" })).toBeDisabled()
  })

  it("says which scene is being voiced", () => {
    render(
      <ScriptEditor
        data={page("voicing", {
          jobs: [
            {
              id: "j1",
              type: "voice",
              status: "running",
              progress: 40,
              attempts: 1,
              error: null,
              clipId: null,
              startedAt: new Date().toISOString(),
              finishedAt: null,
              detail: { kind: "voice", done: 4, total: 12 },
            },
          ],
        })}
      />
    )
    expect(screen.getByText("Voicing scene 4 of 12")).toBeInTheDocument()
  })

  it("says where footage is being looked for", () => {
    const sourcing = (detail: SourcingDetail) =>
      page("sourcing", {
        jobs: [
          {
            id: "j1",
            type: "source",
            status: "running",
            progress: 70,
            attempts: 1,
            error: null,
            clipId: null,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            detail,
          },
        ],
      })
    const { rerender } = render(
      <ScriptEditor
        data={sourcing({ kind: "source", phase: "stock", done: 3, total: 12 })}
      />
    )
    expect(
      screen.getByText("Searching stock footage · 3 of 12")
    ).toBeInTheDocument()
    rerender(
      <ScriptEditor
        data={sourcing({ kind: "source", phase: "saving", done: 0, total: 0 })}
      />
    )
    expect(screen.getByText("Saving the footage")).toBeInTheDocument()
    rerender(
      <ScriptEditor
        data={sourcing({ kind: "source", phase: "stills", done: 1, total: 4 })}
      />
    )
    expect(
      screen.getByText("Searching stock photos · 1 of 4")
    ).toBeInTheDocument()
  })

  it("says what composing is doing", () => {
    const composing = (detail: ComposeDetail) =>
      page("composing", {
        jobs: [
          {
            id: "j1",
            type: "compose",
            status: "running",
            progress: 40,
            attempts: 1,
            error: null,
            clipId: null,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            detail,
          },
        ],
      })
    const { rerender } = render(
      <ScriptEditor
        data={composing({
          kind: "compose",
          phase: "stills",
          done: 2,
          total: 5,
        })}
      />
    )
    expect(screen.getByText("Preparing cards · 2 of 5")).toBeInTheDocument()
    rerender(
      <ScriptEditor
        data={composing({
          kind: "compose",
          phase: "assembling",
          done: 0,
          total: 0,
        })}
      />
    )
    expect(screen.queryByText(/Preparing cards/)).toBeNull()
    expect(
      screen.getByRole("list", { name: "Research progress" }).textContent
    ).toContain("Assembling the video")
  })

  it("goes back to the script after composing fails", async () => {
    backToScript.mockResolvedValue({ ok: true, value: undefined })
    const { rerender } = render(
      <ScriptEditor
        data={page("failed", {
          failedStep: "composing",
          error:
            "No footage was found for this script. Go again from the script.",
        })}
      />
    )
    await user.click(screen.getByRole("button", { name: "Back to the script" }))
    expect(backToScript).toHaveBeenCalledWith("p1")
    expect(refresh).toHaveBeenCalled()
    rerender(
      <ScriptEditor
        data={page("failed", { failedStep: "sourcing", error: "Down" })}
      />
    )
    expect(
      screen.queryByRole("button", { name: "Back to the script" })
    ).toBeNull()
  })

  it("shows why finding footage failed, with Retry, above the scenes", () => {
    render(
      <ScriptEditor
        data={page("failed", {
          failedStep: "sourcing",
          error: "The narration is missing for this script",
        })}
      />
    )
    expect(
      screen.getByText("The narration is missing for this script")
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument()
    expect(screen.getAllByLabelText("Narration")[0]).toHaveAttribute("readonly")
  })

  it("goes back to the angles after the script fails", async () => {
    render(
      <ScriptEditor
        data={
          {
            ...page("failed", {
              failedStep: "scripting",
              error: "Claude is overloaded",
            }),
            script: null,
            research: { angles: [{ title: "Angle 1" }] },
          } as unknown as AiProjectPage
        }
      />
    )
    await user.click(screen.getByRole("button", { name: "Back to the angles" }))
    expect(back).toHaveBeenCalledWith("p1")
    expect(push).toHaveBeenCalledWith("/ai/p1/research")
  })

  it("shows the progress while Claude writes", () => {
    render(<ScriptEditor data={page("scripting")} />)
    expect(screen.queryByRole("list", { name: "Scenes" })).toBeNull()
    expect(screen.getByText("Write the script")).toBeInTheDocument()
  })

  it("puts the inspector in a sheet on narrow screens", async () => {
    setViewport(false)
    render(<ScriptEditor data={awaitingScript} />)
    expect(screen.queryByRole("region", { name: "Length" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "Script details" }))
    expect(
      await screen.findByRole("region", { name: "Length" })
    ).toBeInTheDocument()
  })

  it("autosaves after a pause", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const typing = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<ScriptEditor data={awaitingScript} />)
    await typing.type(screen.getAllByLabelText("Visual")[0]!, "!")
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledWith(
      "p1",
      expect.arrayContaining([
        expect.objectContaining({ visual: "Visual 1!" }),
      ]),
      3
    )
    expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
  })

  it("picks the voice before Go and locks it once Go runs", () => {
    const picker = () =>
      screen.getByRole("combobox", { name: "Narration voice" })
    const { unmount } = render(<ScriptEditor data={awaitingScript} />)
    expect(picker()).toBeEnabled()
    expect(picker()).toHaveTextContent("George")
    expect(
      screen.getByText("Used for every scene. Change it before Go.")
    ).toBeInTheDocument()
    unmount()

    const voicing = render(<ScriptEditor data={page("voicing")} />)
    expect(picker()).toBeDisabled()
    voicing.unmount()

    render(
      <ScriptEditor
        data={page("failed", { failedStep: "voicing", error: "Quota" })}
      />
    )
    expect(picker()).toBeEnabled()
  })

  it("turns Go off and says why when the server can't voice", () => {
    render(
      <ScriptEditor data={page("awaiting_script", { voiceAvailable: false })} />
    )
    expect(
      screen.getByText(
        "Voicing isn't available on this server yet, so Go is off. Your script is saved."
      )
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Go/ })).toBeDisabled()
  })

  it("shows the voiceover dock only for the script on screen", async () => {
    const voiceover = {
      url: "/api/media/p1/voiceover.m4a",
      durationMs: 12_300,
      voice: "george" as const,
      scenes: [
        { sceneId: "s1", startMs: 0, endMs: 6_000 },
        { sceneId: "s2", startMs: 6_300, endMs: 12_300 },
      ],
    }
    const { unmount } = render(<ScriptEditor data={page("sourcing")} />)
    expect(screen.queryByRole("region", { name: "Voiceover" })).toBeNull()
    unmount()

    render(<ScriptEditor data={page("sourcing", { voiceover })} />)
    const dock = screen.getByRole("region", { name: "Voiceover" })
    await user.click(within(dock).getByRole("button", { name: /Scene 2/ }))
    const rows = within(screen.getByRole("list", { name: "Scenes" }))
    expect(rows.getAllByRole("listitem")[1]).toHaveAttribute("data-selected")
  })

  it("shows the selected scene's footage and puts a refused swap back", async () => {
    const choose = vi.mocked(chooseShotAction)
    choose.mockResolvedValue({
      ok: false,
      error: {
        code: "CONFLICT",
        message: "Footage can only change once it's found",
      },
    })
    render(
      <ScriptEditor
        data={page("failed", {
          failedStep: "composing",
          voiceover: footageVoiceover,
          shots: [shot("x", "s1", 0), shot("y", "s2", 6_000)],
          shotsEditable: true,
        })}
      />
    )
    const footage = screen.getByRole("region", { name: "Footage" })
    expect(within(footage).getByText("Stock x")).toBeVisible()
    expect(within(footage).queryByText("Stock y")).toBeNull()

    const dock = screen.getByRole("region", { name: "Voiceover" })
    await user.click(within(dock).getByRole("button", { name: "Shot 2" }))
    const chosen = () =>
      screen
        .getByRole("region", { name: "Footage" })
        .querySelector("[data-slot=shot-chosen]")!
    expect(within(chosen() as HTMLElement).getByText("Stock y")).toBeVisible()

    await user.click(screen.getByRole("button", { name: "Use this" }))
    expect(choose).toHaveBeenCalledWith("p1", "y", "y-b")
    expect(toast.error).toHaveBeenCalledWith(
      "Footage can only change once it's found"
    )
    expect(within(chosen() as HTMLElement).getByText("Stock y")).toBeVisible()
  })

  it("sends you to the draft once composing ends", () => {
    const { rerender } = render(<ScriptEditor data={page("composing")} />)
    rerender(
      <ScriptEditor data={page("ready_for_review", { draftClipId: "c1" })} />
    )
    expect(replace).toHaveBeenCalledWith("/projects/p1/clips/c1")
  })

  it("follows a Go from another tab once the draft's clip arrives", () => {
    const { rerender } = render(<ScriptEditor data={awaitingScript} />)
    rerender(<ScriptEditor data={page("sourcing")} />)
    rerender(<ScriptEditor data={page("ready_for_review")} />)
    expect(replace).not.toHaveBeenCalled()
    rerender(
      <ScriptEditor data={page("ready_for_review", { draftClipId: "c1" })} />
    )
    expect(replace).toHaveBeenCalledWith("/projects/p1/clips/c1")
  })

  it("stays on the script when a draft lands without a Go seen here", () => {
    const { rerender } = render(<ScriptEditor data={awaitingScript} />)
    rerender(
      <ScriptEditor data={page("ready_for_review", { draftClipId: "c1" })} />
    )
    expect(replace).not.toHaveBeenCalled()
  })

  it("stays on the script when you come back to a draft", async () => {
    render(
      <ScriptEditor
        data={page("ready_for_review", {
          draftClipId: "c1",
          voiceover: footageVoiceover,
          shots: [shot("x", "s1", 0)],
        })}
      />
    )
    expect(replace).not.toHaveBeenCalled()
    expect(
      screen.getByRole("button", { name: /Review the draft/ })
    ).toHaveAttribute("href", "/projects/p1/clips/c1")
    expect(screen.queryByRole("button", { name: /Go/ })).toBeNull()
    expect(screen.getByText("Change footage in the editor.")).toBeVisible()
    await user.keyboard("{Meta>}{Enter}{/Meta}")
    expect(push).toHaveBeenCalledWith("/projects/p1/clips/c1")
    expect(start).not.toHaveBeenCalled()
  })
})
