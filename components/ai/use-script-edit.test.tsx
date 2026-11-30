import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { saveScriptAction } from "@/features/ai/actions"
import type { Scene } from "@/features/ai/schema"

import { useScriptEdit } from "./use-script-edit"

vi.mock("@/features/ai/actions", () => ({
  saveScriptAction: vi.fn(),
}))

const save = vi.mocked(saveScriptAction)

const scene = (n: number, narration = `Scene ${n} says something`): Scene => ({
  id: `s${n}`,
  narration,
  visual: `Visual ${n}`,
  searchTerms: [`term ${n}`],
})

const args = {
  projectId: "p1",
  initial: [scene(1), scene(2), scene(3)],
  version: 1,
  language: "en" as const,
  editable: true,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const saved = (version: number) => ({
  ok: true as const,
  value: { version, savedAt: "2026-11-30T00:00:00.000Z" },
})

describe("useScriptEdit", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    save.mockReset()
    save.mockResolvedValue(saved(2))
  })
  afterEach(() => vi.useRealTimers())

  it("autosaves edits and undoes them", async () => {
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "new line" }))
    expect(result.current.saveState).toBe("unsaved")
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(saveScriptAction).toHaveBeenCalledWith(
      "p1",
      [
        expect.objectContaining({ narration: "new line" }),
        args.initial[1],
        args.initial[2],
      ],
      1
    )
    expect(result.current.saveState).toBe("saved")
    act(() => result.current.undo())
    expect(result.current.scenes[0]!.narration).toBe(args.initial[0]!.narration)
    act(() => result.current.redo())
    expect(result.current.scenes[0]!.narration).toBe("new line")
  })

  it("waits 800 ms after the last change", async () => {
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "a" }))
    await act(() => vi.advanceTimersByTimeAsync(500))
    act(() => result.current.update(0, { narration: "ab" }))
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(save).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("keeps one save in flight and sends the version the last one returned", async () => {
    const first = deferred<ReturnType<typeof saved>>()
    save.mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved(2))
    const { result } = renderHook(() => useScriptEdit(args))

    act(() => result.current.update(0, { narration: "first" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(result.current.saveState).toBe("saving")
    act(() => result.current.update(0, { narration: "second" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledTimes(1)

    await act(async () => first.resolve(saved(2)))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1]![1]).toEqual([
      expect.objectContaining({ narration: "second" }),
      args.initial[1],
      args.initial[2],
    ])
    expect(save.mock.calls[1]![2]).toBe(2)
    expect(result.current.saveState).toBe("saved")
  })

  it("flushes a pending save and returns its version", async () => {
    save.mockResolvedValueOnce(saved(4))
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(1, { visual: "Changed" }))
    let version: number | null = null
    await act(async () => {
      version = await result.current.flush()
    })
    expect(version).toBe(4)
    expect(save).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("stops saving after a conflict", async () => {
    save.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "CONFLICT",
        message:
          "This script changed since you opened it. Reload to see the latest.",
      },
    })
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "mine" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(result.current.saveState).toEqual({
      error:
        "This script changed since you opened it. Reload to see the latest.",
      retryable: false,
    })
    expect(result.current.stale).toBe(true)
    act(() => result.current.update(0, { narration: "mine again" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledTimes(1)
    expect(result.current.scenes[0]!.narration).toBe("mine")
  })

  it("saves again after a refused edit is fixed", async () => {
    save.mockResolvedValueOnce({
      ok: false,
      error: { code: "VALIDATION", message: "Scene 1 needs a visual" },
    })
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { visual: "" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(result.current.saveState).toEqual({
      error: "Scene 1 needs a visual",
      retryable: false,
    })
    act(() => result.current.update(0, { visual: "Back" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1]![2]).toBe(1)
    expect(result.current.saveState).toBe("saved")
  })

  it("retries a save that failed for another reason, three times", async () => {
    save.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    save.mockResolvedValueOnce({
      ok: false,
      error: { code: "INTERNAL", message: "Something went wrong" },
    })
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "offline" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(result.current.saveState).toEqual({
      error: "Couldn't reach Nimbus. Check your connection and try again.",
      retryable: true,
    })
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(save).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(save).toHaveBeenCalledTimes(3)
    expect(result.current.saveState).toBe("saved")
  })

  it("stops retrying after three tries until the next change", async () => {
    save.mockRejectedValue(new TypeError("Failed to fetch"))
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "offline" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    for (let i = 0; i < 5; i++) {
      await act(() => vi.advanceTimersByTimeAsync(3000))
    }
    expect(save).toHaveBeenCalledTimes(4)
    save.mockResolvedValue(saved(2))
    act(() => result.current.update(0, { narration: "online" }))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(save).toHaveBeenCalledTimes(5)
    expect(result.current.saveState).toBe("saved")
  })

  it("records nothing for an edit that changes nothing", () => {
    const { result } = renderHook(() => useScriptEdit(args))
    act(() =>
      result.current.update(0, {
        searchTerms: [...args.initial[0]!.searchTerms],
      })
    )
    expect(result.current.saveState).toBe("saved")
    act(() => result.current.update(1, { narration: "changed" }))
    act(() => result.current.undo())
    expect(result.current.scenes).toEqual(args.initial)
  })

  it("splits, merges, moves and removes scenes and follows the selection", () => {
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.split(0, 6))
    expect(result.current.scenes.map((s) => s.narration)).toEqual([
      "Scene",
      "1 says something",
      "Scene 2 says something",
      "Scene 3 says something",
    ])
    act(() => result.current.merge(0))
    expect(result.current.scenes).toHaveLength(3)
    act(() => result.current.move(0, 2))
    expect(result.current.selected).toBe(2)
    expect(result.current.scenes[2]!.id).toBe("s1")
    act(() => result.current.remove(2))
    expect(result.current.scenes).toHaveLength(2)
    expect(result.current.selected).toBe(1)
  })

  it("keeps 50 undo steps", () => {
    const { result } = renderHook(() => useScriptEdit(args))
    for (let i = 0; i < 60; i++) {
      act(() => result.current.update(i % 3, { narration: `n${i}` }))
    }
    for (let i = 0; i < 60; i++) act(() => result.current.undo())
    expect(result.current.scenes.map((s) => s.narration)).toEqual([
      "n9",
      "n7",
      "n8",
    ])
  })

  it("makes one undo step of a burst of typing in one field", () => {
    const { result } = renderHook(() => useScriptEdit(args))
    act(() => result.current.update(0, { narration: "a" }))
    act(() => result.current.update(0, { narration: "ab" }))
    act(() => result.current.undo())
    expect(result.current.scenes[0]!.narration).toBe(args.initial[0]!.narration)
  })

  it("changes nothing when it isn't editable", async () => {
    const { result } = renderHook(() =>
      useScriptEdit({ ...args, editable: false })
    )
    act(() => result.current.update(0, { narration: "nope" }))
    act(() => result.current.remove(0))
    await act(() => vi.advanceTimersByTimeAsync(800))
    expect(result.current.scenes).toEqual(args.initial)
    expect(save).not.toHaveBeenCalled()
  })
})
