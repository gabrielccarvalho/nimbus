"use client"

import * as React from "react"

import { saveScriptAction } from "@/features/ai/actions"
import type { AiBrief, Scene } from "@/features/ai/schema"
import {
  mergeScenes,
  moveScene,
  removeScene,
  scriptMs,
  splitScene,
} from "@/features/ai/script"

const AUTOSAVE_MS = 800
const MERGE_MS = 500
const HISTORY_LIMIT = 50

export type ScenePatch = Partial<Omit<Scene, "id">>

export type ScriptSaveState = "saved" | "saving" | "unsaved" | { error: string }

type History = {
  present: Scene[]
  past: Scene[][]
  future: Scene[][]
  selected: number
  typing: { key: string; at: number } | null
}

type Action =
  | {
      type: "edit"
      apply: (scenes: Scene[]) => Scene[]
      selected?: number
      typing?: { key: string; at: number }
    }
  | { type: "select"; index: number }
  | { type: "undo" }
  | { type: "redo" }

const clamp = (index: number, scenes: Scene[]) =>
  Math.min(Math.max(index, 0), scenes.length - 1)

function reduce(state: History, action: Action): History {
  if (action.type === "select") {
    return { ...state, selected: clamp(action.index, state.present) }
  }
  if (action.type === "undo") {
    const previous = state.past.at(-1)
    if (!previous) return state
    return {
      present: previous,
      past: state.past.slice(0, -1),
      future: [state.present, ...state.future],
      selected: clamp(state.selected, previous),
      typing: null,
    }
  }
  if (action.type === "redo") {
    const [next, ...future] = state.future
    if (!next) return state
    return {
      present: next,
      past: [...state.past, state.present],
      future,
      selected: clamp(state.selected, next),
      typing: null,
    }
  }
  const present = action.apply(state.present)
  if (present === state.present) return state
  const typing = action.typing ?? null
  const burst =
    typing !== null &&
    state.typing?.key === typing.key &&
    typing.at - state.typing.at < MERGE_MS
  return {
    present,
    past: burst
      ? state.past
      : [...state.past, state.present].slice(-HISTORY_LIMIT),
    future: [],
    selected: clamp(action.selected ?? state.selected, present),
    typing,
  }
}

export function useScriptEdit({
  projectId,
  initial,
  version,
  language,
  editable,
}: {
  projectId: string
  initial: Scene[]
  version: number
  language: AiBrief["language"]
  editable: boolean
}) {
  const [history, dispatch] = React.useReducer(
    reduce,
    initial,
    (scenes): History => ({
      present: scenes,
      past: [],
      future: [],
      selected: 0,
      typing: null,
    })
  )
  const scenes = history.present
  const text = JSON.stringify(scenes)
  const [savedText, setSavedText] = React.useState(text)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [stale, setStale] = React.useState(false)
  const canEdit = editable && !stale
  const dirty = text !== savedText

  const latest = React.useRef(scenes)
  const saved = React.useRef(text)
  const savedVersion = React.useRef(version)
  const inFlight = React.useRef<Promise<boolean> | null>(null)
  const refused = React.useRef(false)
  React.useEffect(() => {
    latest.current = scenes
  })

  const persist = React.useCallback(async (): Promise<boolean> => {
    while (inFlight.current) await inFlight.current
    if (refused.current) return false
    const snapshot = latest.current
    const body = JSON.stringify(snapshot)
    if (body === saved.current) return true
    const run = (async () => {
      setSaving(true)
      const result = await saveScriptAction(
        projectId,
        snapshot,
        savedVersion.current
      )
      if (!result.ok) {
        // A conflict means another tab, Claude or Go moved the script on; a retry can't win.
        if (result.error.code === "CONFLICT") {
          refused.current = true
          setStale(true)
        }
        setError(result.error.message)
        return false
      }
      savedVersion.current = result.value.version
      saved.current = body
      setSavedText(body)
      setError(null)
      return true
    })()
    inFlight.current = run
    try {
      return await run
    } finally {
      inFlight.current = null
      setSaving(false)
    }
  }, [projectId])

  React.useEffect(() => {
    if (!dirty || !canEdit) return
    const timer = setTimeout(() => void persist(), AUTOSAVE_MS)
    return () => clearTimeout(timer)
  }, [text, dirty, canEdit, persist])

  React.useEffect(() => () => void persist(), [persist])

  const edit = React.useCallback(
    (action: Omit<Extract<Action, { type: "edit" }>, "type">) => {
      if (canEdit) dispatch({ type: "edit", ...action })
    },
    [canEdit]
  )

  const select = React.useCallback(
    (index: number) => dispatch({ type: "select", index }),
    []
  )
  const update = React.useCallback(
    (index: number, patch: ScenePatch) =>
      edit({
        apply: (current) =>
          current[index]
            ? current.with(index, { ...current[index], ...patch })
            : current,
        selected: index,
        typing: {
          key: `${index}:${Object.keys(patch).join(",")}`,
          at: Date.now(),
        },
      }),
    [edit]
  )
  const split = React.useCallback(
    (index: number, at: number) => {
      const id = crypto.randomUUID()
      edit({
        apply: (current) => splitScene(current, index, at, () => id),
        selected: index,
      })
    },
    [edit]
  )
  const merge = React.useCallback(
    (index: number) =>
      edit({
        apply: (current) => mergeScenes(current, index),
        selected: index,
      }),
    [edit]
  )
  const move = React.useCallback(
    (from: number, to: number) =>
      edit({ apply: (current) => moveScene(current, from, to), selected: to }),
    [edit]
  )
  const remove = React.useCallback(
    (index: number) =>
      edit({
        apply: (current) => removeScene(current, index),
        selected: index,
      }),
    [edit]
  )
  const undo = React.useCallback(() => {
    if (canEdit) dispatch({ type: "undo" })
  }, [canEdit])
  const redo = React.useCallback(() => {
    if (canEdit) dispatch({ type: "redo" })
  }, [canEdit])
  const flush = React.useCallback(
    async () => ((await persist()) ? savedVersion.current : null),
    [persist]
  )

  const saveState: ScriptSaveState = error
    ? { error }
    : saving
      ? "saving"
      : dirty
        ? "unsaved"
        : "saved"

  return {
    scenes,
    selected: history.selected,
    select,
    update,
    split,
    merge,
    move,
    remove,
    undo,
    redo,
    flush,
    saveState,
    stale,
    estimateMs: scriptMs(scenes, language),
  }
}
