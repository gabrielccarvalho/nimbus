import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  cancelDraftEditAction,
  revoiceSceneAction,
} from "@/features/ai/actions"
import { setClipStatusAction, updateClipAction } from "@/features/clips/actions"
import {
  fetchYouTubeMatchesAction,
  searchShotAgainAction,
} from "@/features/footage/actions"
import type { Clip } from "@/features/clips/repository"
import { detectWebcam } from "@/features/layout/detect-webcam"
import { gameplayBox, refitGameplay } from "@/features/layout/geometry"
import { FILL_LAYOUT, type LayoutInput } from "@/features/layout/schema"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import type { ProjectSettingsData } from "@/features/projects/queries"
import type { ProjectSettings } from "@/features/projects/schema"

import { ClipEditor } from "./clip-editor"
import { editorShortcuts } from "./clip-shortcuts"

const push = vi.fn()
const refresh = vi.fn()

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
}))

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  }),
}))

vi.mock("@/features/clips/actions", () => ({
  updateClipAction: vi.fn(),
  setClipStatusAction: vi.fn(),
  planClipEffectsAction: vi.fn(),
}))

vi.mock("@/features/footage/actions", () => ({
  fetchYouTubeMatchesAction: vi.fn(),
  searchShotAgainAction: vi.fn(),
}))

vi.mock("@/features/ai/actions", () => ({
  cancelDraftEditAction: vi.fn(),
  revoiceSceneAction: vi.fn(),
}))

vi.mock("@/features/render/actions", () => ({
  renderClipsAction: vi.fn(),
}))

vi.mock("@/features/layout/detect-webcam", () => ({
  detectWebcam: vi.fn(),
}))

vi.mock("@/features/projects/actions", () => ({
  updateProjectSettingsAction: vi.fn(),
}))

vi.mock("./use-project-events", () => ({
  useProjectEvents: (snapshot: ProjectSnapshot) => snapshot,
}))

const W = 1920
const H = 1080

const layout: LayoutInput = {
  webcamRect: { x: 0.7, y: 0.7, w: 0.25, h: 0.25 },
  gameplayRect: { x: 0, y: 0, w: 1, h: 1 },
  gameplayFocusX: 0.2,
  mode: "cam-top",
  camPosition: "top",
}

const clip = {
  id: "c1",
  projectId: "p1",
  title: "Clip",
  hook: "",
  reason: "",
  startMs: 10_000,
  endMs: 40_000,
  score: 0.8,
  status: "candidate",
  error: null,
  renderAssetId: null,
  captionOverrides: null,
  layout,
  effects: null,
  audioMix: null,
  textOverlays: [],
  version: 3,
} as unknown as Clip

const settings = {
  captionStyle: { presetId: "punch", overrides: {} },
  captionsEnabled: true,
  renderQuality: "standard",
} as unknown as ProjectSettings

const snapshot: ProjectSnapshot = {
  id: "p1",
  status: "ready_for_review",
  failedStep: null,
  error: null,
  awaitingManualSelection: false,
  revision: "1",
  jobs: [],
  clips: [{ id: "c1", status: "candidate" }],
}

async function add(...path: string[]) {
  await userEvent.click(screen.getByRole("button", { name: "Add" }))
  for (const name of path) {
    await userEvent.click(await screen.findByRole("menuitem", { name }))
  }
}

function editorProps(
  edit: Partial<Clip> = {},
  props: Partial<React.ComponentProps<typeof ClipEditor>> = {}
): React.ComponentProps<typeof ClipEditor> {
  return {
    projectId: "p1",
    projectName: "Friday stream",
    clip: { ...clip, ...edit },
    src: "/media/proxy.mp4",
    sourceDurationMs: 120_000,
    sourceWidth: W,
    sourceHeight: H,
    fps: 30,
    words: [],
    format: "vertical",
    partSources: [],
    settings,
    settingsData: {} as ProjectSettingsData,
    installedFonts: [],
    snapshot,
    publishing: {
      channel: null,
      defaults: { privacy: "public", tags: [], hashtags: "" },
      publications: {},
      publishesLeftToday: null,
    },
    siblings: { index: 0, count: 2, previousId: null, nextId: "c2" },
    musicTracks: [],
    trendingMusic: Promise.resolve({ status: "no_channel" }),
    loudness: null,
    narration: null,
    language: "en",
    ...props,
  }
}

type Saved = Awaited<ReturnType<typeof updateClipAction>>

function renderEditor(
  edit: Partial<Clip> = {},
  props: Partial<React.ComponentProps<typeof ClipEditor>> = {}
) {
  return render(<ClipEditor {...editorProps(edit, props)} />)
}

function setViewport(wide: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: wide,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
}

beforeEach(() => {
  vi.useRealTimers()
  setViewport(true)
  vi.mocked(updateClipAction)
    .mockReset()
    .mockResolvedValue({ ok: true, value: { effects: null, version: 4 } })
  vi.mocked(detectWebcam).mockReset()
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
})

describe("ClipEditor", () => {
  it("autosaves edits and reports failures", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: false,
      error: { code: "VALIDATION", message: "Title is too long" },
    } as never)
    renderEditor()
    expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
    await userEvent.type(screen.getByLabelText("Title"), "!")
    expect(screen.getByTestId("save-state")).toHaveTextContent("Saving…")
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent(
        "Failed: Title is too long"
      )
    )
    expect(updateClipAction).toHaveBeenCalledTimes(1)
  })

  it("shows the effects the server stored after a save", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: {
        version: 4,
        effects: {
          edited: false,
          events: [
            {
              kind: "shake",
              intensity: "light",
              startMs: 12_000,
              endMs: 12_500,
            },
          ],
        },
      },
    })
    renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
    )
    expect(
      within(
        screen.getByRole("group", { name: "Effects track 1" })
      ).getAllByRole("button")
    ).toHaveLength(1)
    await userEvent.click(screen.getByRole("button", { name: "Add" }))
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Effect" })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Reset effects to auto" })
    ).toBeInTheDocument()
    expect(updateClipAction).toHaveBeenCalledTimes(1)
  })

  it("keeps the added effect selected when the server reorders the effects", async () => {
    const zoom = (startMs: number) => ({
      kind: "zoom" as const,
      startMs,
      endMs: startMs + 1500,
      scale: 1.4,
      focus: { x: 0.5, y: 0.5 },
      lane: 0,
    })
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: {
        version: 4,
        effects: {
          edited: true,
          events: [zoom(10_000), zoom(20_000), zoom(30_000)],
        },
      },
    })
    renderEditor({
      effects: { edited: false, events: [zoom(20_000), zoom(30_000)] },
    })
    await add("Effect", "Zoom")
    const zoomTrack = screen.getByRole("group", { name: "Effects track 1" })
    const added = within(zoomTrack).getByRole("button", {
      name: "Zoom 1.4× at 0:00.0",
    })
    expect(added).toHaveAttribute("aria-pressed", "true")
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
    )
    expect(updateClipAction).toHaveBeenCalledTimes(1)
    expect(
      within(zoomTrack).getByRole("button", { pressed: true })
    ).toHaveAccessibleName("Zoom 1.4× at 0:00.0")
  })

  it("saves from the version each save returns", async () => {
    vi.mocked(updateClipAction)
      .mockResolvedValueOnce({ ok: true, value: { effects: null, version: 4 } })
      .mockResolvedValueOnce({ ok: true, value: { effects: null, version: 5 } })
    renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(1))
    await userEvent.type(screen.getByLabelText("Title"), "?")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(2))
    expect(
      vi.mocked(updateClipAction).mock.calls.map(([, , edit]) => edit)
    ).toMatchObject([
      { title: "Clip!", version: 3 },
      { title: "Clip!?", version: 4 },
    ])
  })

  it("stops and reloads when the clip changed since it opened", async () => {
    const message =
      "This clip changed since you opened it. Reload to keep editing."
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: false,
      error: { code: "STALE", message },
    })
    refresh.mockClear()
    renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
    expect(refresh).toHaveBeenCalled()
    expect(screen.getByLabelText("Title")).toHaveAttribute("readonly")
    expect(updateClipAction).toHaveBeenCalledTimes(1)
  })

  it("keeps editing after a conflict that isn't about the version", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: false,
      error: {
        code: "CONFLICT",
        message: "Wait for this clip to finish rendering",
      },
    })
    refresh.mockClear()
    renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent(
        "Failed: Wait for this clip to finish rendering"
      )
    )
    expect(screen.getByLabelText("Title")).not.toHaveAttribute("readonly")
    expect(refresh).not.toHaveBeenCalled()
  })

  it("sends one save at a time, each from the version the last returned", async () => {
    let finish: (value: Saved) => void = () => {}
    vi.mocked(updateClipAction)
      .mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve))
      )
      .mockResolvedValueOnce({ ok: true, value: { effects: null, version: 5 } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderEditor()
    await user.type(screen.getByLabelText("Title"), "!")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(1))
    await user.type(screen.getByLabelText("Title"), "?")
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    vi.useRealTimers()
    expect(updateClipAction).toHaveBeenCalledTimes(1)
    finish({ ok: true, value: { effects: null, version: 4 } })
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(2))
    expect(
      vi.mocked(updateClipAction).mock.calls.map(([, , edit]) => edit)
    ).toMatchObject([
      { title: "Clip!", version: 3 },
      { title: "Clip!?", version: 4 },
    ])
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
    )
  })

  it("flushes after the save in flight when the editor closes", async () => {
    let finish: (value: Saved) => void = () => {}
    vi.mocked(updateClipAction)
      .mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve))
      )
      .mockResolvedValueOnce({ ok: true, value: { effects: null, version: 5 } })
    const { unmount } = renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(1))
    await userEvent.type(screen.getByLabelText("Title"), "?")
    unmount()
    expect(updateClipAction).toHaveBeenCalledTimes(1)
    finish({ ok: true, value: { effects: null, version: 4 } })
    await waitFor(() => expect(updateClipAction).toHaveBeenCalledTimes(2))
    expect(vi.mocked(updateClipAction).mock.calls[1]![2]).toMatchObject({
      title: "Clip!?",
      version: 4,
    })
  })

  it("flushes an unsaved edit with its version when the editor closes", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null, version: 4 },
    })
    const { unmount } = renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    unmount()
    expect(updateClipAction).toHaveBeenCalledWith(
      "p1",
      "c1",
      expect.objectContaining({ title: "Clip!", version: 3 })
    )
  })

  it("links to the neighbouring clips", () => {
    renderEditor()
    expect(screen.getByRole("button", { name: "Previous clip" })).toBeDisabled()
    expect(screen.getByRole("link", { name: "Next clip" })).toHaveAttribute(
      "href",
      "/projects/p1/clips/c2"
    )
  })
})

describe("ClipEditor workspace", () => {
  const zoom = {
    kind: "zoom" as const,
    startMs: 12_000,
    endMs: 13_500,
    scale: 1.4,
    focus: { x: 0.5, y: 0.5 },
    lane: 0,
  }

  beforeEach(() => {
    vi.mocked(setClipStatusAction).mockReset()
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null },
    } as never)
  })

  it("names the project, the clip and its place among the others", () => {
    renderEditor()
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Clip")
    expect(screen.getByText(/Friday stream · Clip 1 of 2/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Back to clips" })).toHaveAttribute(
      "href",
      "/projects/p1/clips"
    )
  })

  it("edits an effect next to the timeline and leaves the inspector alone", async () => {
    renderEditor({ effects: { edited: true, events: [zoom] } })
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Zoom 1.4× at 0:02.0" })
    )
    expect(
      within(await screen.findByRole("group", { name: "Strength" })).getByRole(
        "slider",
        { hidden: true }
      )
    ).toHaveValue("1.4")
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
    expect(
      screen.queryByRole("tab", { name: "Effects" })
    ).not.toBeInTheDocument()
  })

  it("undoes and redoes an edit from the keyboard", async () => {
    renderEditor()
    await add("Text")
    const track = screen.getByRole("group", { name: "Text track 1" })
    expect(within(track).getAllByRole("button")).toHaveLength(1)
    fireEvent.keyDown(document.body, { key: "z", metaKey: true })
    expect(within(track).queryAllByRole("button")).toHaveLength(0)
    fireEvent.keyDown(document.body, {
      key: "z",
      metaKey: true,
      shiftKey: true,
    })
    expect(within(track).getAllByRole("button")).toHaveLength(1)
  })

  it("leaves typing alone when a shortcut key is pressed in a field", async () => {
    renderEditor()
    await userEvent.type(screen.getByLabelText("Title"), "ax")
    expect(screen.getByLabelText("Title")).toHaveValue("Clipax")
    expect(setClipStatusAction).not.toHaveBeenCalled()
  })

  it("approves and rejects from the keyboard", async () => {
    vi.mocked(setClipStatusAction).mockResolvedValue({ ok: true } as never)
    renderEditor()
    fireEvent.keyDown(document.body, { key: "a" })
    await waitFor(() =>
      expect(setClipStatusAction).toHaveBeenCalledWith("p1", "c1", "approved")
    )
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled()
    )
    fireEvent.keyDown(document.body, { key: "x" })
    await waitFor(() =>
      expect(setClipStatusAction).toHaveBeenCalledWith("p1", "c1", "rejected")
    )
  })

  it("moves to the neighbouring clips with the bracket keys", () => {
    push.mockClear()
    renderEditor()
    fireEvent.keyDown(document.body, { key: "[" })
    expect(push).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: "]" })
    expect(push).toHaveBeenCalledWith("/projects/p1/clips/c2")
  })

  it("clears the decision when the active choice is clicked again", async () => {
    vi.mocked(setClipStatusAction).mockResolvedValue({ ok: true } as never)
    renderEditor(
      { status: "approved" },
      {
        snapshot: { ...snapshot, clips: [{ id: "c1", status: "approved" }] },
      }
    )
    const approved = screen.getByRole("button", { name: "Approved" })
    expect(approved).toHaveAttribute("aria-pressed", "true")
    await userEvent.click(approved)
    await waitFor(() =>
      expect(setClipStatusAction).toHaveBeenCalledWith("p1", "c1", "candidate")
    )
  })

  it("says the render is out of date once the clip changes", async () => {
    renderEditor(
      { status: "rendered", renderAssetId: "a1" },
      {
        snapshot: { ...snapshot, clips: [{ id: "c1", status: "rendered" }] },
        render: {
          url: "/media/render.mp4",
          downloadUrl: "/media/render.mp4?download=clip.mp4",
          createdAt: new Date(),
          bytes: 41_000_000,
          width: 1080,
          height: 1920,
          durationMs: 30_000,
        },
      }
    )
    expect(screen.getByTestId("clip-status")).toHaveTextContent("Rendered")
    expect(screen.getByRole("button", { name: "Re-render" })).toBeEnabled()
    await userEvent.type(screen.getByLabelText("Title"), "!")
    expect(screen.getByTestId("clip-status")).toHaveTextContent(
      "Edited since last render"
    )
  })

  it("offers Render when the clip has never been rendered", () => {
    renderEditor()
    expect(screen.getByTestId("clip-status")).toHaveTextContent("Not rendered")
    expect(screen.getByRole("button", { name: "Render" })).toBeEnabled()
  })

  it("moves the inspector into a drawer on a narrow window", async () => {
    setViewport(false)
    renderEditor()
    expect(screen.queryByRole("tab")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Clip settings" }))
    const drawer = await screen.findByRole("dialog", { name: "Clip settings" })
    expect(within(drawer).getAllByRole("tab")).toHaveLength(3)
    expect(within(drawer).getByLabelText("Title")).toHaveValue("Clip")
  })

  it("resizes the timeline from its top edge and goes back on a double click", () => {
    renderEditor()
    const dock = document.querySelector<HTMLElement>("[data-slot=clip-dock]")!
    Object.defineProperty(dock.parentElement, "clientHeight", { value: 900 })
    dock.getBoundingClientRect = () => ({ height: 296 }) as DOMRect
    const edge = screen.getByRole("separator", { name: "Resize timeline" })
    fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientY: 600 })
    fireEvent.pointerMove(edge, { pointerId: 1, clientY: 500 })
    expect(dock.style.flex).toBe("0 0 396px")
    fireEvent.pointerMove(edge, { pointerId: 1, clientY: 0 })
    expect(dock.style.flex).toBe("0 0 540px")
    fireEvent.pointerUp(edge, { pointerId: 1 })
    fireEvent.doubleClick(edge)
    expect(dock.style.minHeight).toBe("296px")
  })

  it("marks what the Shorts interface covers", async () => {
    renderEditor()
    expect(screen.queryByTestId("safe-zones")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("switch", { name: "Safe zones" }))
    expect(screen.getByTestId("safe-zones")).toHaveTextContent(
      "Covered by Shorts UI"
    )
  })

  it("puts the crop boxes back where they were", async () => {
    renderEditor()
    const reset = screen.getByRole("button", { name: "Reset crop" })
    expect(reset).toBeDisabled()
    const webcam = screen.getByRole("group", { name: "Webcam region" })
    const before = webcam.style.left
    webcam.focus()
    await userEvent.keyboard("{ArrowLeft}")
    expect(webcam.style.left).not.toBe(before)
    await userEvent.click(reset)
    expect(webcam.style.left).toBe(before)
  })

  it("rewrites a caption from the timeline and keeps its timing", async () => {
    renderEditor({
      captionOverrides: {
        added: [{ startMs: 1000, endMs: 2500, text: "hello" }],
      },
    } as Partial<Clip>)
    await userEvent.click(screen.getByRole("tab", { name: "Captions" }))
    expect(
      screen.queryByRole("textbox", { name: /^Caption at / })
    ).not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole("button", { name: "Caption hello at 0:01.0" })
    )
    await userEvent.type(await screen.findByLabelText("Caption text"), " there")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({
      captionOverrides: {
        added: [{ startMs: 1000, endMs: 2500, text: "hello there" }],
      },
    })
  })
})

describe("ClipEditor audio and text", () => {
  beforeEach(() => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null },
    } as never)
  })

  it("keeps a single inspector next to one timeline under the video", () => {
    renderEditor()
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Details",
      "Captions",
      "Layout",
    ])
    const timeline = screen.getByRole("region", { name: "Timeline" })
    for (const name of [
      "Text track 1",
      "Captions track",
      "Effects track 1",
      "Video track",
    ]) {
      expect(within(timeline).getByRole("group", { name })).toBeInTheDocument()
    }
  })

  it("adds a text at the playhead and autosaves it", async () => {
    renderEditor({ hook: "Wait for the jump" })
    await add("Text")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({
      textOverlays: [
        {
          text: "Wait for the jump",
          position: "top",
          startMs: 0,
          endMs: 3000,
          lane: 0,
        },
      ],
    })
  })

  it("adds a written caption at the playhead", async () => {
    renderEditor()
    await add("Caption")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({
      captionOverrides: {
        added: [{ startMs: 0, endMs: 1500, text: "New caption" }],
      },
    })
  })

  it("adds a captions track placed apart from the first", async () => {
    renderEditor()
    await add("Track", "Captions track")
    expect(
      screen.getByRole("group", { name: "Captions track 2" })
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Captions 2 position")).toBeInTheDocument()
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    const lanes = (edit as { captionOverrides: { lanes: unknown[] } })
      .captionOverrides.lanes
    expect(lanes).toEqual([{ baseline: expect.any(Number), captions: [] }])
  })

  it("turns captions off for this clip only", async () => {
    renderEditor()
    expect(screen.getByLabelText("Caption position")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Hide captions" }))
    expect(screen.queryByLabelText("Caption position")).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Show captions" })
    ).toHaveAttribute("aria-pressed", "true")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({ captionOverrides: { enabled: false } })
  })

  it("mutes the original audio from its track", async () => {
    renderEditor()
    await userEvent.click(
      screen.getByRole("button", { name: "Mute original audio" })
    )
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({ audioMix: { sourceMuted: true, music: [] } })
  })

  it("keeps the music and text when only the title changes", async () => {
    const audioMix = {
      sourceDb: 2,
      sourceMuted: false,
      duck: false,
      music: [
        {
          trackId: "t1",
          startMs: 0,
          endMs: 10_000,
          inMs: 4_000,
          db: -12,
          fadeInMs: 500,
          fadeOutMs: 1_000,
          lane: 0,
        },
      ],
    }
    const textOverlays = [
      {
        text: "Watch this",
        position: "center" as const,
        startMs: 0,
        endMs: 5000,
        lane: 0,
      },
    ]
    renderEditor({ audioMix, textOverlays })
    await userEvent.type(screen.getByLabelText("Title"), "!")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect(edit).toMatchObject({ title: "Clip!", audioMix, textOverlays })
  })
})

describe("ClipEditor gameplay box", () => {
  it("saves a keyboard-moved gameplay box in the clip layout", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null, version: 4 },
    })
    renderEditor()
    const before = gameplayBox(layout, W, H)!
    const region = screen.getByRole("group", { name: "Gameplay region" })
    region.focus()
    await userEvent.keyboard("{ArrowRight}")

    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.getByTestId("save-state")).toHaveTextContent("Saved")
    )
    const [, , edit] = vi.mocked(updateClipAction).mock.calls[0]!
    const saved = (edit as { layout: LayoutInput }).layout
    expect(saved.gameplayFocusX).toBe(0.5)
    expect(saved.gameplayRect.x).toBeCloseTo(before.x + 0.005)
    expect(saved.gameplayRect.y).toBeCloseTo(before.y)
    expect(saved.gameplayRect.w).toBeCloseTo(before.w)
    expect(saved.webcamRect).toEqual(layout.webcamRect)
  })

  it("keeps the webcam region above the gameplay region", () => {
    renderEditor()
    const gameplay = screen.getByRole("group", { name: "Gameplay region" })
    const webcam = screen.getByRole("group", { name: "Webcam region" })
    expect(
      gameplay.compareDocumentPosition(webcam) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("refits the gameplay box when the mode changes", async () => {
    renderEditor()
    await userEvent.click(screen.getByRole("tab", { name: "Layout" }))
    await userEvent.click(screen.getByRole("button", { name: "Split" }))
    const region = screen.getByRole("group", { name: "Gameplay region" })
    const expected = gameplayBox(
      {
        ...layout,
        mode: "split-50",
        ...refitGameplay(layout, "split-50", W, H),
      },
      W,
      H
    )!
    const { left, top, width, height } = region.style
    expect(parseFloat(left)).toBeCloseTo(expected.x * 100)
    expect(parseFloat(top)).toBeCloseTo(expected.y * 100)
    expect(parseFloat(width)).toBeCloseTo(expected.w * 100)
    expect(parseFloat(height)).toBeCloseTo(expected.h * 100)
  })

  it("finds the webcam inside the clip the first time it opens", async () => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null, version: 4 },
    })
    vi.mocked(detectWebcam).mockResolvedValue({
      ...layout,
      webcamRect: { x: 0.02, y: 0.6, w: 0.3, h: 0.35 },
      confidence: 0.9,
      facesFound: 8,
      faceDetection: true,
    })
    renderEditor({
      layout: { ...layout, webcamRect: null, mode: "split-50" },
    })
    expect(detectWebcam).toHaveBeenCalledWith(
      "/media/proxy.mp4",
      expect.objectContaining({ range: { startMs: 10_000, endMs: 40_000 } })
    )
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls[0]!
    const saved = (edit as { layout: LayoutInput }).layout
    expect(saved.mode).toBe("split-50")
    expect(saved.webcamRect).toEqual({ x: 0.02, y: 0.6, w: 0.3, h: 0.35 })
  })

  it("leaves a clip with a marked webcam alone until asked", async () => {
    vi.mocked(detectWebcam).mockResolvedValue({
      ...layout,
      confidence: 0.9,
      facesFound: 8,
      faceDetection: true,
    })
    renderEditor()
    expect(detectWebcam).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole("tab", { name: "Layout" }))
    await userEvent.click(screen.getByRole("button", { name: "Find webcam" }))
    expect(detectWebcam).toHaveBeenCalledTimes(1)
  })
})

describe("ClipEditor for a horizontal clip", () => {
  const horizontalClip = {
    ...clip,
    format: "horizontal",
    startMs: 0,
    endMs: 9_000,
    parts: [
      { assetId: "a", startMs: 1_000, endMs: 6_000 },
      { assetId: "b", startMs: 0, endMs: 2_000 },
      { assetId: "a", startMs: 7_000, endMs: 9_000 },
    ],
    layout: FILL_LAYOUT,
  } as unknown as Clip
  const partSources = [
    {
      assetId: "a",
      url: "/media/a.mp4",
      width: 1920,
      height: 1080,
      durationMs: 10_000,
      name: "wide-16x9.mp4",
    },
    {
      assetId: "b",
      url: "/media/b.mp4",
      width: 1440,
      height: 1080,
      durationMs: 4_000,
      name: "gameplay-4x3.mp4",
    },
  ]
  const renderHorizontal = () =>
    renderEditor(horizontalClip, {
      format: "horizontal",
      partSources,
      src: undefined,
      sourceDurationMs: undefined,
      sourceWidth: undefined,
      sourceHeight: undefined,
    })

  beforeEach(() => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null },
    } as never)
  })

  it("plays an AI video's narration with the shots", () => {
    const { container } = renderEditor(horizontalClip, {
      format: "horizontal",
      partSources,
      narration: { url: "/media/voiceover-1.m4a", durationMs: 30_000 },
    })
    expect(container.querySelector("audio")).toHaveAttribute(
      "src",
      "/media/voiceover-1.m4a"
    )
  })

  it("shows a 16:9 stage and a Shots lane for a horizontal clip", async () => {
    renderHorizontal()
    expect(screen.getByTestId("clip-stage")).toHaveClass("aspect-video")
    expect(screen.getByRole("group", { name: "Shots" })).toBeInTheDocument()
    expect(screen.getAllByTestId("clip-part")).toHaveLength(3)
    expect(screen.getByText(/3 shots · 0:09/)).toBeInTheDocument()
    expect(screen.getAllByLabelText("Clip footage")).not.toHaveLength(0)
    expect(screen.queryByLabelText("Source video")).not.toBeInTheDocument()
    await add("Effect")
    expect(
      await screen.findByRole("menuitem", { name: "Zoom" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: /part/i })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Full cam" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Full game" })
    ).not.toBeInTheDocument()
  })

  it("leaves out the layout controls, which don't apply to a full frame", () => {
    renderHorizontal()
    expect(
      screen.queryByRole("tab", { name: "Layout" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("group", { name: "Webcam region" })
    ).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Safe zones")).not.toBeInTheDocument()
  })

  it("moves to the next shot with }", () => {
    renderHorizontal()
    fireEvent.keyDown(document.body, { key: "}" })
    const shot = screen.getByRole("region", { name: "Shot" })
    expect(shot).toHaveTextContent("gameplay-4x3.mp4")
    expect(shot).toHaveTextContent("In 0:00.0 · Out 0:02.0")
    fireEvent.keyDown(document.body, { key: "{", shiftKey: true })
    expect(screen.getByRole("region", { name: "Shot" })).toHaveTextContent(
      "wide-16x9.mp4"
    )
  })

  it("stops a trim at the end of the shot's file", async () => {
    renderHorizontal()
    const track = screen.getByRole("group", { name: "Shots" })
    track.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 48 }) as DOMRect
    const second = screen.getAllByTestId("clip-part")[1]!
    const end = second.querySelector<HTMLElement>("[data-edge=end]")!
    fireEvent.pointerDown(end, { button: 0, pointerId: 1, clientX: 700 })
    fireEvent.pointerMove(second, { pointerId: 1, clientX: 950 })
    fireEvent.pointerUp(second, { pointerId: 1 })
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    const [, , edit] = vi.mocked(updateClipAction).mock.calls.at(-1)!
    expect((edit as { parts: unknown[] }).parts[1]).toEqual({
      assetId: "b",
      startMs: 0,
      endMs: 4_000,
    })
  })

  it("never deletes the last shot", async () => {
    renderEditor(
      { ...horizontalClip, endMs: 5_000, parts: [horizontalClip.parts![0]!] },
      { format: "horizontal", partSources }
    )
    await userEvent.click(screen.getByTestId("clip-part"))
    expect(
      screen.getByRole("button", { name: "Delete selected (Delete)" })
    ).toBeDisabled()
  })
})

describe("ClipEditor for an AI draft", () => {
  const origin = (title: string) => ({
    tier: 4 as const,
    licence: "pexels" as const,
    sourceUrl: `https://www.pexels.com/video/${title}/`,
    title,
    channel: "Fake author",
    channelUrl: "https://www.pexels.com/@fake",
    sourceStartMs: 0,
  })
  const media = (assetId: string, startMs = 0, endMs = 3_000) => ({
    assetId,
    url: `/media/${assetId}.mp4`,
    kind: "footage" as const,
    startMs,
    endMs,
    origin: origin(assetId),
  })
  const file = (assetId: string) => ({
    assetId,
    url: `/media/${assetId}.mp4`,
    width: 1920,
    height: 1080,
    durationMs: 10_000,
    name: `${assetId}.mp4`,
  })
  const aiClip = {
    ...clip,
    format: "horizontal",
    startMs: 0,
    endMs: 9_000,
    parts: [
      { assetId: "a", shotId: "s1", startMs: 0, endMs: 3_000 },
      { assetId: "b", shotId: "s2", startMs: 0, endMs: 3_000 },
      { assetId: "c", shotId: "s3", startMs: 0, endMs: 3_000 },
    ],
    layout: FILL_LAYOUT,
  } as unknown as Clip
  const shot = (
    id: string,
    chosen: string,
    alternatives: string[],
    startMs: number
  ) => ({
    id,
    sceneId: "sc1",
    slot: 0,
    startMs,
    endMs: startMs + 3_000,
    youtubePending: id === "s2",
    edited: false,
    chosen: media(chosen),
    alternatives: alternatives.map((alt) => media(alt)),
  })
  const ai = {
    shots: [
      shot("s1", "a", [], 0),
      shot("s2", "b", ["alt-1", "alt-2"], 3_000),
      shot("s3", "c", [], 6_000),
    ],
    scenes: [
      {
        id: "sc1",
        narration: "GTA 6 ends with a twist.",
        startMs: 0,
        endMs: 4_000,
      },
      {
        id: "sc2",
        narration: "Nobody saw it coming.",
        startMs: 4_000,
        endMs: 9_000,
      },
    ],
    searchesLeft: 30,
    revoice: { usedCharacters: 0, capCharacters: 0 },
    revision: null,
  }
  const renderAi = (
    props: Partial<React.ComponentProps<typeof ClipEditor>> = {}
  ) =>
    renderEditor(aiClip, {
      format: "horizontal",
      partSources: ["a", "b", "c", "alt-1", "alt-2"].map(file),
      src: undefined,
      sourceDurationMs: undefined,
      sourceWidth: undefined,
      sourceHeight: undefined,
      narration: { url: "/media/voiceover-1.m4a", durationMs: 9_000 },
      ai,
      topic: "GTA 6",
      ...props,
    })
  const lastSavedParts = () =>
    (vi.mocked(updateClipAction).mock.calls.at(-1)![2] as { parts: unknown[] })
      .parts

  beforeEach(() => {
    vi.mocked(updateClipAction).mockResolvedValue({
      ok: true,
      value: { effects: null },
    } as never)
  })

  it("names the AI video and goes back to its script", () => {
    renderAi()
    expect(screen.getByText(/AI video · GTA 6/)).toBeInTheDocument()
    expect(
      screen.getByRole("link", { name: "Back to the script" })
    ).toHaveAttribute("href", "/ai/p1/script")
  })

  it("swaps the selected shot to its next alternative with W", async () => {
    const user = userEvent.setup()
    renderAi()
    await user.click(screen.getByRole("button", { name: /Shot 2 of 3/ }))
    await user.keyboard("w")
    await waitFor(() => expect(updateClipAction).toHaveBeenCalled())
    expect(lastSavedParts()[1]).toMatchObject({
      shotId: "s2",
      assetId: "alt-1",
    })
    await user.keyboard("w")
    await waitFor(() =>
      expect(lastSavedParts()[1]).toMatchObject({
        shotId: "s2",
        assetId: "alt-2",
      })
    )
    await user.keyboard("{Meta>}z{/Meta}")
    await waitFor(() =>
      expect(lastSavedParts()[1]).toMatchObject({ assetId: "alt-1" })
    )
  })

  it("lists W in the shortcuts for AI drafts only", () => {
    expect(
      editorShortcuts("en-US", "horizontal", { ai: true }).map((s) =>
        s.keys.join("")
      )
    ).toContain("W")
    expect(
      editorShortcuts("en-US", "horizontal", { ai: false }).map((s) =>
        s.keys.join("")
      )
    ).not.toContain("W")
  })

  it("shows the shot's source, licence and the YouTube pill", async () => {
    const user = userEvent.setup()
    renderAi()
    await user.click(screen.getByRole("button", { name: /Shot 2 of 3/ }))
    const section = screen.getByRole("region", { name: "Shot" })
    expect(within(section).getByRole("link", { name: "b" })).toHaveAttribute(
      "href",
      "https://www.pexels.com/video/b/"
    )
    expect(
      within(section).getAllByText("Pexels licence: free to use")
    ).toHaveLength(3)
    expect(within(section).getByText("Better match on YouTube")).toBeVisible()
    expect(within(section).getByText("Alternatives")).toBeVisible()
    const uses = within(section).getAllByRole("button", { name: /Use this/ })
    expect(uses).toHaveLength(2)
    expect(uses[0]).toHaveAttribute("aria-keyshortcuts", "W")
    expect(within(uses[0]!).getByText("W")).toBeInTheDocument()
    await user.click(uses[1]!)
    await waitFor(() =>
      expect(lastSavedParts()[1]).toMatchObject({ assetId: "alt-2" })
    )
  })

  it("searches a shot again and fetches YouTube matches", async () => {
    vi.mocked(searchShotAgainAction).mockResolvedValue({
      ok: true,
      value: undefined,
    })
    vi.mocked(fetchYouTubeMatchesAction).mockResolvedValue({
      ok: true,
      value: undefined,
    })
    const user = userEvent.setup()
    renderAi()
    await user.click(screen.getByRole("button", { name: /Shot 1 of 3/ }))
    const section = screen.getByRole("region", { name: "Shot" })
    expect(within(section).getByText("30 searches left")).toBeVisible()
    await user.click(
      within(section).getByRole("button", { name: "Search again" })
    )
    expect(searchShotAgainAction).toHaveBeenCalledWith("p1", "s1")
    const fetch = () =>
      screen.getByRole("button", { name: "Fetch YouTube matches" })
    await waitFor(() => expect(fetch()).toBeEnabled())
    await user.click(fetch())
    expect(fetchYouTubeMatchesAction).toHaveBeenCalledWith("p1")
    expect(refresh).toHaveBeenCalled()
  })

  it("locks the editor while footage is updating and reloads when it ends", async () => {
    const job = {
      id: "j1",
      type: "refind_footage" as const,
      status: "running" as const,
      progress: 40,
      attempts: 1,
      error: null,
      clipId: null,
      startedAt: null,
      finishedAt: null,
      detail: null,
    }
    const updating = {
      ai,
      snapshot: { ...snapshot, jobs: [job] },
    }
    const user = userEvent.setup()
    const { rerender } = renderAi(updating)
    expect(screen.getByText("Updating footage · 40%")).toBeVisible()
    expect(screen.getByLabelText("Title")).toHaveAttribute("readonly")
    await user.click(screen.getByRole("button", { name: /Shot 2 of 3/ }))
    const section = screen.getByRole("region", { name: "Shot" })
    for (const name of [/Use this/, /Search again/, /Fetch YouTube/]) {
      for (const button of within(section).getAllByRole("button", { name })) {
        expect(button).toBeDisabled()
      }
    }
    await user.keyboard("w")
    await user.keyboard("a")
    expect(updateClipAction).not.toHaveBeenCalled()
    expect(setClipStatusAction).not.toHaveBeenCalled()
    vi.mocked(cancelDraftEditAction).mockResolvedValue({
      ok: true,
      value: undefined,
    })
    await user.click(screen.getByRole("button", { name: "Cancel update" }))
    expect(cancelDraftEditAction).toHaveBeenCalledWith("p1")
    refresh.mockClear()

    rerender(
      <ClipEditor
        {...editorProps(aiClip, {
          format: "horizontal",
          partSources: ["a", "b", "c", "alt-1", "alt-2"].map(file),
          src: undefined,
          sourceDurationMs: undefined,
          sourceWidth: undefined,
          sourceHeight: undefined,
          narration: { url: "/media/voiceover-1.m4a", durationMs: 9_000 },
          topic: "GTA 6",
          ai: updating.ai,
          snapshot: {
            ...snapshot,
            jobs: [
              {
                ...job,
                status: "succeeded",
                progress: 100,
                detail: { kind: "refind", outcome: "no_browser" },
              },
            ],
          },
        })}
      />
    )
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(toast.info).toHaveBeenCalledWith(
      "Open Nimbus in a browser with the Nimbus extension, then fetch again."
    )
  })

  it.each([
    [
      "a failed update with its error",
      { status: "failed" as const, error: "Shot not found" },
      "error",
      "Shot not found",
    ],
    [
      "a search that found nothing new",
      {
        status: "succeeded" as const,
        detail: { kind: "refind" as const, outcome: "no_matches" as const },
      },
      "info",
      "No new footage turned up. The shots keep what they had.",
    ],
  ] as const)("says when it ends with %s", async (_, end, kind, message) => {
    const job = {
      id: "j1",
      type: "refind_footage" as const,
      status: "running" as const,
      progress: 40,
      attempts: 1,
      error: null,
      clipId: null,
      startedAt: null,
      finishedAt: null,
      detail: null,
    }
    const props = (jobs: (typeof job | Record<string, unknown>)[]) =>
      editorProps(aiClip, {
        format: "horizontal",
        partSources: ["a", "b", "c", "alt-1", "alt-2"].map(file),
        src: undefined,
        sourceDurationMs: undefined,
        sourceWidth: undefined,
        sourceHeight: undefined,
        narration: { url: "/media/voiceover-1.m4a", durationMs: 9_000 },
        topic: "GTA 6",
        ai,
        snapshot: { ...snapshot, jobs: jobs as never },
      })
    vi.mocked(toast.error).mockClear()
    vi.mocked(toast.info).mockClear()
    const { rerender } = render(<ClipEditor {...props([job])} />)
    rerender(<ClipEditor {...props([{ ...job, ...end, progress: 100 }])} />)
    await waitFor(() =>
      expect(kind === "error" ? toast.error : toast.info).toHaveBeenCalledWith(
        message
      )
    )
  })

  it("shows the scenes on a Voice lane and seeks to one on click", async () => {
    const user = userEvent.setup()
    renderAi()
    const lane = screen.getByRole("group", { name: "Voice" })
    expect(
      within(lane)
        .getAllByRole("button")
        .map((block) => block.textContent)
    ).toEqual(["Scene 1", "Scene 2"])
    await user.click(within(lane).getByRole("button", { name: "Scene 2" }))
    expect(screen.getByTestId("timeline-playhead")).toHaveTextContent("0:04")
    expect(
      within(screen.getByRole("region", { name: "Scene" })).getByLabelText(
        "Narration"
      )
    ).toHaveValue("Nobody saw it coming.")
  })

  it("re-voices the selected scene within the characters left", async () => {
    vi.mocked(revoiceSceneAction).mockResolvedValue({
      ok: true,
      value: undefined,
    })
    const user = userEvent.setup()
    renderAi({
      ai: { ...ai, revoice: { usedCharacters: 10, capCharacters: 30 } },
    })
    const lane = screen.getByRole("group", { name: "Voice" })
    await user.click(within(lane).getByRole("button", { name: "Scene 2" }))
    const section = screen.getByRole("region", { name: "Scene" })
    const field = within(section).getByLabelText("Narration")
    const revoice = within(section).getByRole("button", { name: "Re-voice" })
    expect(
      within(section).getByText("20 of 30 characters left to re-voice")
    ).toBeVisible()
    expect(revoice).toBeDisabled()
    expect(
      within(section).getByText("Change the narration to re-voice it.")
    ).toBeVisible()

    await user.clear(field)
    expect(
      within(section).getByText("Write the narration first.")
    ).toBeVisible()
    await user.type(field, "Nobody saw that twist coming at all.")
    expect(revoice).toBeDisabled()
    expect(
      within(section).getByText("That's more than the 20 characters left.")
    ).toBeVisible()

    await user.clear(field)
    await user.type(field, "Nobody saw it.")
    expect(revoice).toBeEnabled()
    await user.click(revoice)
    expect(revoiceSceneAction).toHaveBeenCalledWith(
      "p1",
      "sc2",
      "Nobody saw it."
    )
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it("locks the narration while a scene is re-voiced", async () => {
    const user = userEvent.setup()
    renderAi({
      ai: { ...ai, revoice: { usedCharacters: 0, capCharacters: 30 } },
      snapshot: {
        ...snapshot,
        jobs: [
          {
            id: "j1",
            type: "revoice" as const,
            status: "running" as const,
            progress: 60,
            attempts: 1,
            error: null,
            clipId: null,
            startedAt: null,
            finishedAt: null,
            detail: null,
          },
        ],
      },
    })
    expect(screen.getByText("Re-voicing · 60%")).toBeVisible()
    const lane = screen.getByRole("group", { name: "Voice" })
    await user.click(within(lane).getByRole("button", { name: "Scene 1" }))
    const section = screen.getByRole("region", { name: "Scene" })
    expect(within(section).getByLabelText("Narration")).toHaveAttribute(
      "readonly"
    )
    expect(
      within(section).getByRole("button", { name: "Re-voice" })
    ).toBeDisabled()
  })
})
