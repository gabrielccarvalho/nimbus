"use client"

import {
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  SidebarSimpleIcon,
  XIcon,
} from "@phosphor-icons/react"
import type { Route } from "next"
import Link from "next/link"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import {
  PageHeader,
  PageHeaderBack,
  PageHeaderContext,
  PageHeaderDivider,
  PageHeaderHeading,
  PageHeaderState,
  PageHeaderTitle,
  PageHeaderTitleLine,
} from "@/components/app-shell/page-header"
import { useSetPageShortcuts } from "@/components/app-shell/page-shortcuts"
import { useWide } from "@/components/app-shell/use-wide"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  CropRegion,
  CropRegionEditor,
} from "@/components/ui/crop-region-editor"
import { Kbd } from "@/components/ui/kbd"
import { Segmented, SegmentedItem } from "@/components/ui/segmented"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { StatusPill } from "@/components/ui/status-pill"
import { Switch } from "@/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  VideoPlayerProvider,
  VideoPlayerVideo,
} from "@/components/ui/video-player"
import {
  cancelDraftEditAction,
  revoiceSceneAction,
} from "@/features/ai/actions"
import type { PageShotMedia } from "@/features/ai/queries"
import { overlaysInClip } from "@/features/captions/overlay"
import {
  buildCaptionPages,
  captionLanes,
  captionsInClip,
  wordsInRange,
} from "@/features/captions/pages"
import {
  captionBaseline,
  placeCaption,
  resolveCaptionStyle,
  type CaptionFontId,
} from "@/features/captions/styles"
import {
  planClipEffectsAction,
  setClipStatusAction,
  updateClipAction,
} from "@/features/clips/actions"
import {
  CLIP_PART_MIN_MS,
  clipParts,
  type ClipPart,
  partsDuration,
  partsRange,
  remapItems,
  resizeParts,
  sourceRanges,
  timelineItems,
} from "@/features/clips/parts"
import type { Clip } from "@/features/clips/repository"
import {
  CLIP_MAX_EDIT_MS,
  CLIP_MAX_EDIT_MS_HORIZONTAL,
  CLIP_MIN_EDIT_MS,
  type ClipFormat,
} from "@/features/clips/schema"
import {
  fetchYouTubeMatchesAction,
  searchShotAgainAction,
} from "@/features/footage/actions"
import { swapPart } from "@/features/footage/timeline"
import { isDraftEditJob } from "@/features/jobs/schema"
import { detectWebcam } from "@/features/layout/detect-webcam"
import { FRAMES, withDetection } from "@/features/layout/geometry"
import {
  FILL_LAYOUT,
  needsWebcam,
  renderableLayout,
  usesWebcam,
  type LayoutInput,
} from "@/features/layout/schema"
import { planAudio, VOICE_TRACK_ID } from "@/features/music/envelope"
import {
  DEFAULT_AUDIO_MIX,
  musicInClip,
  type MusicTrackSummary,
  type TrendingMusic,
} from "@/features/music/schema"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import { classifyAspect } from "@/features/pipeline/steps/probe-parse"
import type {
  ClipEditorAi,
  PartSource,
  ProjectSettingsData,
  SourceLoudness,
} from "@/features/projects/queries"
import type { ProjectSettings } from "@/features/projects/schema"
import { renderClipsAction } from "@/features/render/actions"
import type { Word } from "@/features/transcription/schema"
import { formatDuration, formatTimestamp } from "@/lib/format"
import { useLocale, useMessages } from "@/lib/i18n/client"
import { common } from "@/lib/i18n/common"
import { translateError } from "@/lib/i18n/errors"
import { cn } from "@/lib/utils"

import { ClipEffectsPreview } from "./clip-effects"
import { ClipExportMenu, type ClipRender } from "./clip-export-menu"
import {
  CaptionsPanel,
  ClipInspector,
  DetailsPanel,
  INSPECTOR_TABS,
  LayoutPanel,
  SceneSection,
  ShotSection,
  type InspectorTab,
  type ShotPicks,
} from "./clip-inspector"
import { ClipTimeline, type TimelineSelection } from "./clip-timeline"
import { editorShortcuts } from "./clip-shortcuts"
import { ClipPlayback, ClipTransport, useClipTransport } from "./clip-transport"
import { IconAction } from "./icon-action"
import { DEFAULT_WEBCAM, GameplayRegion, withLayoutMode } from "./layout-fields"
import { editor as messages } from "./messages/editor"
import { MusicPreview } from "./music-preview"
import type { PublishingState } from "./publish-dialog"
import { initialClipEdit, useClipEdit } from "./use-clip-edit"
import { useClipHotkeys } from "./use-clip-hotkeys"
import { useClipStatus } from "./use-clip-status"
import { useProjectEvents } from "./use-project-events"

const AUTOSAVE_MS = 600
const MUSIC_POLL_MS = 3000
const DEFAULT_FPS = 30
const PANE_HEIGHT = "min(100cqh - 32px, 452px)"
const HEADER_PX = 60
const STAGE_MAX_PX = 568
const STAGE_MIN_PX = 300
const DOCK_PX = 296
const DOCK_MIN_PX = 160
const DOCK_STEP_PX = 24
const BADGE =
  "pointer-events-none absolute rounded-[7px] bg-night/72 px-[7px] py-[5px] text-[11px] leading-none font-semibold whitespace-nowrap backdrop-blur-sm"
const HATCH =
  "bg-[repeating-linear-gradient(135deg,rgb(255_143_192/0.22)_0_6px,transparent_6px_12px)]"
const SHOT_TABS = INSPECTOR_TABS.filter((tab) => tab !== "layout")

type ClipEditorProps = {
  projectId: string
  projectName: string
  clip: Clip
  format: ClipFormat
  partSources: readonly PartSource[]
  src?: string
  sourceDurationMs?: number
  sourceWidth?: number
  sourceHeight?: number
  fps: number | null
  words: Word[]
  settings: ProjectSettings
  settingsData: ProjectSettingsData
  installedFonts: readonly CaptionFontId[]
  render?: ClipRender
  snapshot: ProjectSnapshot
  publishing: PublishingState
  siblings: {
    index: number
    count: number
    previousId: string | null
    nextId: string | null
  }
  musicTracks: MusicTrackSummary[]
  trendingMusic: Promise<TrendingMusic>
  loudness: SourceLoudness | null
  narration: { url: string; durationMs: number } | null
  language: string | null
  ai?: ClipEditorAi | null
  topic?: string | null
}

export function ClipEditor(props: ClipEditorProps) {
  const [staleAt, setStaleAt] = React.useState<number | null>(null)
  const [loads, setLoads] = React.useState(0)
  if (staleAt !== null && props.clip.version > staleAt) {
    setStaleAt(null)
    setLoads(loads + 1)
  }
  return (
    <LoadedClipEditor
      key={loads}
      {...props}
      stale={staleAt !== null}
      onStale={setStaleAt}
    />
  )
}

type Reload = { stale: boolean; onStale: (version: number) => void }

function LoadedClipEditor(props: ClipEditorProps & Reload) {
  const editor = useClipEdit(() => initialClipEdit(props.clip, props.settings))
  return (
    <VideoPlayerProvider
      parts={editor.edit.parts}
      sources={
        props.format === "horizontal"
          ? Object.fromEntries(
              props.partSources.map((source) => [source.assetId, source.url])
            )
          : undefined
      }
    >
      <Editor {...props} editor={editor} />
    </VideoPlayerProvider>
  )
}

function Editor({
  projectId,
  projectName,
  clip,
  format,
  partSources,
  src = "",
  sourceDurationMs = 0,
  sourceWidth = FRAMES[format].width,
  sourceHeight = FRAMES[format].height,
  fps,
  words,
  settings,
  settingsData,
  installedFonts,
  render,
  snapshot: initialSnapshot,
  publishing,
  siblings,
  musicTracks,
  trendingMusic,
  loudness,
  narration,
  language,
  ai = null,
  topic = null,
  stale,
  onStale,
  editor: { edit, patch, undo, redo },
}: ClipEditorProps & Reload & { editor: ReturnType<typeof useClipEdit> }) {
  const router = useRouter()
  const t = useMessages(messages)
  const c = useMessages(common)
  const locale = useLocale()
  useSetPageShortcuts(
    React.useMemo(
      () => editorShortcuts(locale, format, { ai: ai !== null }),
      [locale, format, ai]
    )
  )
  const snapshot = useProjectEvents(initialSnapshot)
  const [pending, startTransition] = React.useTransition()
  const [planning, startPlanning] = React.useTransition()
  const {
    startMs,
    endMs,
    parts,
    title,
    hook,
    styleRef,
    captionsOverride,
    layout,
    effects,
    audioMix,
    textOverlays,
    captions,
  } = edit
  const captionsEnabled = captionsOverride ?? settings.captionsEnabled
  const horizontal = format === "horizontal"
  const fileOf = (part: ClipPart) =>
    partSources.find((source) => source.assetId === part.assetId)
  const fileMs = (assetId: string) =>
    partSources.find((source) => source.assetId === assetId)?.durationMs ?? 0
  const [detecting, setDetecting] = React.useState(
    () => !horizontal && needsWebcam(clip.layout)
  )
  const [cropBase, setCropBase] = React.useState(clip.layout)
  const hasWebcam = usesWebcam(layout.mode)
  const [previewUnavailable, setPreviewUnavailable] = React.useState(false)
  const [selection, setSelection] = React.useState<TimelineSelection | null>(
    null
  )
  const [tab, setTab] = React.useState<InspectorTab>("details")
  const [drawer, setDrawer] = React.useState(false)
  const [dockHeight, setDockHeight] = React.useState<number | null>(null)
  const dockRef = React.useRef<HTMLDivElement>(null)
  const dockDrag = React.useRef<{ y: number; height: number } | null>(null)
  const resizeDock = (height: number) => {
    const room = dockRef.current?.parentElement?.clientHeight
    if (!room) return
    setDockHeight(
      Math.round(
        Math.min(
          Math.max(height, DOCK_MIN_PX),
          Math.max(DOCK_MIN_PX, room - HEADER_PX - STAGE_MIN_PX)
        )
      )
    )
  }
  const [loop, setLoop] = React.useState(true)
  const [safeZones, setSafeZones] = React.useState(false)
  const wide = useWide()
  const safeId = React.useId()
  const selectedEffect = selection?.type === "effect" ? selection.index : null
  const transport = useClipTransport(startMs, endMs)

  const editLayout = (next: Partial<LayoutInput>) =>
    patch((current) => ({ layout: { ...current.layout, ...next } }))
  const layoutRef = React.useRef(layout)
  const toasts = t.toasts
  React.useEffect(() => {
    layoutRef.current = layout
  })
  const findWebcam = React.useCallback(
    (range: { startMs: number; endMs: number }, signal?: AbortSignal) =>
      detectWebcam(src, { range, signal }).then(
        (result) => {
          const found = withDetection(
            layoutRef.current,
            result,
            sourceWidth,
            sourceHeight
          )
          patch(
            (current) => ({
              layout: withDetection(
                current.layout,
                result,
                sourceWidth,
                sourceHeight
              ),
            }),
            "rebase"
          )
          setCropBase(found)
          setDetecting(false)
          if (usesWebcam(result.mode)) {
            toast.success(
              toasts.webcamFound(Math.round(result.confidence * 100))
            )
          } else {
            toast.info(toasts.webcamMissing)
          }
        },
        (error: unknown) => {
          if (signal?.aborted) return
          setDetecting(false)
          toast.error(
            error instanceof Error ? error.message : toasts.webcamFailed
          )
        }
      ),
    [src, sourceWidth, sourceHeight, patch, toasts]
  )
  const [autoDetect] = React.useState(
    () => !horizontal && needsWebcam(clip.layout)
  )
  const [firstPart] = React.useState(() => clipParts(clip)[0]!)
  React.useEffect(() => {
    if (!autoDetect) return
    const controller = new AbortController()
    void findWebcam(firstPart, controller.signal)
    return () => controller.abort()
  }, [autoDetect, findWebcam, firstPart])

  const cropChanged =
    JSON.stringify([
      layout.webcamRect,
      layout.gameplayRect,
      layout.gameplayFocusX,
    ]) !==
    JSON.stringify([
      cropBase.webcamRect,
      cropBase.gameplayRect,
      cropBase.gameplayFocusX,
    ])
  const resetCrop = () =>
    editLayout({
      webcamRect: cropBase.webcamRect,
      gameplayRect: cropBase.gameplayRect,
      gameplayFocusX: cropBase.gameplayFocusX,
      ...(cropBase.mode === layout.mode
        ? {}
        : withLayoutMode(cropBase, layout.mode, sourceWidth, sourceHeight)),
    })

  const style = resolveCaptionStyle(styleRef)
  const durationMs = endMs - startMs
  const clipWords = React.useMemo(
    () =>
      wordsInRange(
        horizontal ? words : timelineItems(words, parts),
        startMs,
        endMs
      ),
    [horizontal, words, parts, startMs, endMs]
  )
  const basePages = React.useMemo(
    () =>
      buildCaptionPages(clipWords, durationMs, {
        maxWordsPerPage: style.maxWordsPerPage,
        maxCharsPerLine: style.maxCharsPerLine,
      }),
    [clipWords, durationMs, style.maxWordsPerPage, style.maxCharsPerLine]
  )
  const readyTracks = React.useMemo(
    () =>
      new Map(
        musicTracks.flatMap((track) =>
          track.status === "ready" ? [[track.id, track] as const] : []
        )
      ),
    [musicTracks]
  )
  const musicProcessing = musicTracks.some((t) => t.status === "processing")

  React.useEffect(() => {
    if (!musicProcessing) return
    const timer = setInterval(() => router.refresh(), MUSIC_POLL_MS)
    return () => clearInterval(timer)
  }, [musicProcessing, router])
  const audioPlan = React.useMemo(
    () => planAudio(audioMix, readyTracks, durationMs, clipWords, narration),
    [audioMix, readyTracks, durationMs, clipWords, narration]
  )
  const voices = [
    ...(audioPlan?.music ?? []).flatMap((plan, index) => {
      const track = readyTracks.get(plan.trackId)
      return track
        ? [{ key: `${index}:${plan.trackId}`, src: track.url, plan }]
        : []
    }),
    ...(narration && audioPlan?.voice
      ? [{ key: VOICE_TRACK_ID, src: narration.url, plan: audioPlan.voice }]
      : []),
  ]
  const frame = FRAMES[format]
  const output = horizontal ? FILL_LAYOUT : renderableLayout(layout)
  const baseline = captionBaseline(style, output, frame)
  const captionsNearTop = captionsEnabled && baseline < 0.4
  const overrides = Object.entries(captions.pageEdits).map(
    ([index, value]) => ({
      index: Number(index),
      ...value,
    })
  )
  const lanes = captionLanes(
    basePages,
    {
      pages: overrides,
      offsetMs: captions.offsetMs,
      added: captions.added,
      lanes: captions.lanes,
    },
    durationMs,
    null,
    { maxCharsPerLine: style.maxCharsPerLine, maxLines: 2 }
  )
  const spokenPages = lanes[0]!.pages

  const clipStatus =
    snapshot.clips.find((c) => c.id === clip.id)?.status ?? clip.status
  const renderJob = snapshot.jobs.find(
    (job) =>
      job.type === "render_clip" &&
      job.clipId === clip.id &&
      (job.status === "running" || job.status === "queued")
  )
  const rendering = clipStatus === "rendering"
  const draftJob = ai
    ? snapshot.jobs.find(
        (job) =>
          isDraftEditJob(job.type) &&
          (job.status === "queued" || job.status === "running")
      )
    : undefined
  const [watchedJob, setWatchedJob] = React.useState(draftJob?.id ?? null)
  if (draftJob && draftJob.id !== watchedJob) setWatchedJob(draftJob.id)
  // Once the job ends, the clip it changed loads in a fresh editor; until then
  // nothing here may save over it.
  const reloading = !draftJob && watchedJob !== null
  const updating = draftJob !== undefined || reloading || stale
  const ended = reloading
    ? snapshot.jobs.find((job) => job.id === watchedJob)
    : undefined
  const failure = ended?.status === "failed" ? (ended.error ?? "") : null
  const outcome = ended?.detail?.kind === "refind" ? ended.detail.outcome : null
  React.useEffect(() => {
    if (!reloading) return
    if (failure !== null) {
      toast.error(
        failure ? translateError(failure, locale) : toasts.updateFailed
      )
    } else if (outcome) {
      toast.info(toasts.refind[outcome])
    }
    router.refresh()
  }, [reloading, failure, outcome, locale, router, toasts])
  const cancelUpdate = () =>
    startTransition(async () => {
      const result = await cancelDraftEditAction(projectId)
      if (!result.ok) toast.error(result.error.message)
    })
  const status = useClipStatus(projectId, {
    ...clip,
    status: clipStatus,
  })

  const fitted = (current: typeof edit, next: readonly ClipPart[]) => {
    const range = partsRange(next)
    const length = range.endMs - range.startMs
    return {
      ...range,
      parts: next.map((part) => ({ ...part })),
      captions: {
        ...current.captions,
        pageEdits: {},
        added: captionsInClip(current.captions.added, length),
        lanes: current.captions.lanes.map((lane) => ({
          ...lane,
          captions: captionsInClip(lane.captions, length),
        })),
      },
      textOverlays: overlaysInClip(current.textOverlays, length),
      audioMix: musicInClip(current.audioMix, length),
    }
  }
  const trim = (nextStart: number, nextEnd: number) => {
    if (horizontal) {
      changeParts(
        sourceRanges(parts, { startMs: nextStart, endMs: nextEnd })
          .map((part) => ({
            ...part,
            endMs: Math.min(part.endMs, fileOf(part)?.durationMs ?? part.endMs),
          }))
          .filter((part) => part.endMs - part.startMs >= CLIP_PART_MIN_MS)
      )
      return
    }
    setSelection(null)
    patch((current) =>
      fitted(
        current,
        resizeParts(
          current.parts,
          { startMs: nextStart, endMs: nextEnd },
          sourceDurationMs
        )
      )
    )
  }
  const changeParts = (next: readonly ClipPart[]) => {
    const length = partsDuration(next)
    const maxMs = horizontal ? CLIP_MAX_EDIT_MS_HORIZONTAL : CLIP_MAX_EDIT_MS
    if (length < CLIP_MIN_EDIT_MS || length > maxMs) {
      toast.error(toasts.clipLength(CLIP_MIN_EDIT_MS / 1000, maxMs / 60_000))
      return
    }
    setSelection(null)
    patch((current) => ({
      ...fitted(current, next),
      effects: current.effects && {
        ...current.effects,
        // A horizontal clip's effects are already on its own timeline.
        events: horizontal
          ? current.effects.events.flatMap((event) =>
              event.startMs < length
                ? [{ ...event, endMs: Math.min(event.endMs, length) }]
                : []
            )
          : remapItems(current.effects.events, current.parts, next),
      },
    }))
  }
  const last = parts.at(-1)!
  const timelineEndMs =
    endMs +
    (horizontal ? (fileOf(last)?.durationMs ?? last.endMs) : sourceDurationMs) -
    last.endMs
  const savedParts = parts.length > 1 || horizontal ? parts : null

  const payload = {
    startMs,
    endMs,
    parts: savedParts,
    title,
    hook,
    captionOverrides: {
      enabled: captionsOverride,
      offsetMs: captions.offsetMs || undefined,
      pages: overrides,
      added: captions.added,
      lanes: captions.lanes,
      style: styleRef,
    },
    layout,
    effects,
    audioMix,
    textOverlays,
  }
  const serialized = JSON.stringify(payload)
  const [saved, setSaved] = React.useState(serialized)
  const [saving, setSaving] = React.useState(false)
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const dirty = serialized !== saved
  const latest = React.useRef(payload)
  const version = React.useRef(clip.version)
  const inFlight = React.useRef<Promise<unknown> | null>(null)
  const lastSaved = React.useRef(serialized)
  const refused = React.useRef(false)
  const unsaved = React.useRef(false)
  React.useEffect(() => {
    latest.current = payload
    unsaved.current = dirty && !rendering && !updating
  })

  const save = React.useCallback(async () => {
    if (refused.current) return false
    const snapshot = latest.current
    const text = JSON.stringify(snapshot)
    if (text === lastSaved.current) return true
    setSaving(true)
    const result = await updateClipAction(projectId, clip.id, {
      ...snapshot,
      version: version.current,
    })
    setSaving(false)
    if (!result.ok) {
      setSaveError(result.error.message)
      if (result.error.code === "STALE") {
        refused.current = true
        onStale(version.current)
        toast.error(result.error.message)
        router.refresh()
      }
      return false
    }
    version.current = result.value.version
    lastSaved.current = text
    setSaveError(null)
    const stored = result.value.effects
    const untouched =
      JSON.stringify(latest.current.effects) ===
      JSON.stringify(snapshot.effects)
    if (
      untouched &&
      JSON.stringify(stored) !== JSON.stringify(snapshot.effects)
    ) {
      patch({ effects: stored }, "skip")
      setSelection((current) => {
        if (current?.type !== "effect") return current
        const effect = snapshot.effects?.events[current.index]
        if (!effect || !stored) return null
        const found = stored.events.findIndex(
          (event) =>
            event.kind === effect.kind &&
            event.startMs === effect.startMs &&
            (event.lane ?? 0) === (effect.lane ?? 0)
        )
        return found === -1 ? null : { type: "effect", index: found }
      })
      setSaved(JSON.stringify({ ...snapshot, effects: stored }))
    } else {
      setSaved(text)
    }
    return true
  }, [projectId, clip.id, patch, onStale, router])

  const persist = React.useCallback(async () => {
    // One save at a time: the next one needs the version this one returns.
    while (inFlight.current) await Promise.allSettled([inFlight.current])
    const run = save()
    inFlight.current = run
    try {
      return await run
    } finally {
      if (inFlight.current === run) inFlight.current = null
    }
  }, [save])

  React.useEffect(() => {
    if (!dirty || rendering || updating) return
    const timer = setTimeout(() => void persist(), AUTOSAVE_MS)
    return () => clearTimeout(timer)
  }, [serialized, dirty, rendering, updating, persist])

  const flush = React.useRef(persist)
  React.useEffect(() => {
    flush.current = persist
  })
  React.useEffect(
    () => () => {
      if (unsaved.current) void flush.current().catch(() => {})
    },
    []
  )

  const renderNow = () =>
    startTransition(async () => {
      if (dirty && !(await persist())) return
      if (clipStatus === "candidate" || clipStatus === "rejected") {
        const approved = await setClipStatusAction(
          projectId,
          clip.id,
          "approved"
        )
        if (!approved.ok) {
          toast.error(approved.error.message)
          return
        }
      }
      const rendered = await renderClipsAction(projectId, [clip.id])
      if (!rendered.ok) toast.error(rendered.error.message)
      else toast.success(toasts.renderingStarted)
      router.refresh()
    })

  const planEffects = () =>
    startPlanning(async () => {
      const planned = await planClipEffectsAction(projectId, clip.id, {
        startMs,
        endMs,
        parts: savedParts,
        layout,
      })
      if (!planned.ok) {
        toast.error(planned.error.message)
        return
      }
      setSelection(null)
      patch({ effects: planned.value })
    })

  const saveState = saveError
    ? t.saveState.failed
    : saving || (dirty && !rendering && !updating)
      ? c.saving
      : dirty
        ? t.saveState.unsaved
        : c.saved

  const approved = ["approved", "rendering", "rendered"].includes(clipStatus)
  const rejected = clipStatus === "rejected"
  const locked =
    status.pending || rendering || updating || clipStatus === "rendered"
  const decide = (next: "approved" | "rejected") => {
    if (locked) return
    status.setStatus(
      (next === "approved" ? approved : rejected) ? "candidate" : next
    )
  }
  const busy = pending || rendering || updating
  const backHref = ai
    ? (`/ai/${projectId}/script` as const)
    : (`/projects/${projectId}/clips` as const)
  const clipHref = (id: string) => `/projects/${projectId}/clips/${id}` as Route
  const frameMs = 1000 / (fps && fps > 0 ? fps : DEFAULT_FPS)
  const aspect = classifyAspect(sourceWidth, sourceHeight)
  const ratio = sourceWidth / sourceHeight

  const travel = (id: string | null) => {
    if (id) router.push(clipHref(id))
  }
  const timeTravel = (step: () => void) => {
    if (busy) return
    setSelection(null)
    step()
  }
  const shotIndex =
    horizontal && selection?.type === "part" ? selection.index : -1
  const selectedShot = parts[shotIndex]
  const picksFor = (part: ClipPart): ShotPicks | undefined => {
    const shot = ai?.shots.find((each) => each.id === part.shotId)
    if (!shot) return undefined
    const options = [shot.chosen, ...shot.alternatives]
    const at = options.findIndex((media) => media.assetId === part.assetId)
    return {
      current: options[at] ?? null,
      alternatives:
        at < 0 ? options : [...options.slice(at + 1), ...options.slice(0, at)],
      youtubePending: shot.youtubePending,
    }
  }
  const picks = selectedShot && picksFor(selectedShot)
  const swapShot = (index: number, media: PageShotMedia) => {
    const shotId = parts[index]?.shotId
    if (busy || !shotId) return
    const next = swapPart(parts, index, media, fileMs)
    if (!next) {
      toast.error(toasts.cantSwap)
      return
    }
    changeParts(next)
    setSelection({
      type: "part",
      index:
        next[index]?.shotId === shotId
          ? index
          : next.findIndex((part) => part.shotId === shotId),
    })
  }
  const requestUpdate = (
    request: () => ReturnType<typeof fetchYouTubeMatchesAction>
  ) => {
    startTransition(async () => {
      if (dirty && !(await persist())) return
      const result = await request()
      if (!result.ok) toast.error(result.error.message)
      router.refresh()
    })
  }
  const selectedScene =
    selection?.type === "scene" ? ai?.scenes[selection.index] : undefined

  useClipHotkeys({
    ...(ai && {
      w: () => {
        const next = picks?.alternatives[0]
        if (next) swapShot(shotIndex, next)
      },
    }),
    " ": transport.toggle,
    arrowleft: () => transport.step(-frameMs),
    arrowright: () => transport.step(frameMs),
    "shift+arrowleft": () => transport.step(-1000),
    "shift+arrowright": () => transport.step(1000),
    a: () => decide("approved"),
    x: () => decide("rejected"),
    "[": () => travel(siblings.previousId),
    "]": () => travel(siblings.nextId),
    "mod+z": () => timeTravel(undo),
    "mod+shift+z": () => timeTravel(redo),
  })

  const inspector = (
    <div className="flex min-h-0 flex-1 flex-col">
      {selectedShot && (
        <ShotSection
          index={shotIndex}
          count={parts.length}
          file={fileOf(selectedShot)?.name ?? ""}
          part={selectedShot}
          picks={picks}
          canUse={(media) => fileMs(media.assetId) >= CLIP_PART_MIN_MS}
          onUse={busy ? undefined : (media) => swapShot(shotIndex, media)}
          search={
            ai && selectedShot.shotId
              ? {
                  left: ai.searchesLeft,
                  disabled: busy,
                  onSearchAgain: () =>
                    requestUpdate(() =>
                      searchShotAgainAction(projectId, selectedShot.shotId)
                    ),
                  onFetchYouTube: ai.shots.some(
                    (shot) => shot.youtubePending && !shot.edited
                  )
                    ? () =>
                        requestUpdate(() =>
                          fetchYouTubeMatchesAction(projectId)
                        )
                    : undefined,
                }
              : undefined
          }
        />
      )}
      {selection?.type === "scene" && selectedScene && ai && (
        <SceneSection
          key={selectedScene.id}
          index={selection.index}
          count={ai.scenes.length}
          scene={selectedScene}
          revoice={{
            leftCharacters: Math.max(
              0,
              ai.revoice.capCharacters - ai.revoice.usedCharacters
            ),
            capCharacters: ai.revoice.capCharacters,
            disabled: busy,
            onRevoice: (narration) =>
              requestUpdate(() =>
                revoiceSceneAction(projectId, selectedScene.id, narration)
              ),
          }}
        />
      )}
      <ClipInspector
        tab={tab}
        onTabChange={setTab}
        tabs={horizontal ? SHOT_TABS : INSPECTOR_TABS}
      >
        <DetailsPanel
          title={title}
          onTitleChange={(next) => patch({ title: next })}
          hook={hook}
          onHookChange={(next) => patch({ hook: next })}
          score={clip.score}
          reason={clip.reason}
          publication={publishing.publications[clip.id]}
          readOnly={updating}
        />
        <CaptionsPanel
          style={style}
          styleRef={styleRef}
          onStyleRefChange={(next) => patch({ styleRef: next })}
          installedFonts={installedFonts}
          enabled={captionsEnabled}
          onEnabledChange={(checked) => {
            if (selection?.type === "caption") setSelection(null)
            patch({
              captionsOverride:
                checked === settings.captionsEnabled ? undefined : checked,
            })
          }}
          captions={captions}
          onCaptionsChange={(next) => {
            if (
              selection?.type === "caption" &&
              Object.keys(captions.pageEdits).length > 0 &&
              Object.keys(next.pageEdits).length === 0
            )
              setSelection(null)
            patch({ captions: next })
          }}
          disabled={busy}
        />
        {!horizontal && (
          <LayoutPanel
            layout={layout}
            hasWebcam={hasWebcam}
            detecting={detecting}
            onFindWebcam={() => {
              setDetecting(true)
              void findWebcam(parts[0]!)
            }}
            onModeChange={(mode) =>
              editLayout(
                withLayoutMode(layout, mode, sourceWidth, sourceHeight)
              )
            }
            onCamPositionChange={(camPosition) => editLayout({ camPosition })}
          />
        )}
      </ClipInspector>
    </div>
  )

  return (
    <>
      <ClipPlayback startMs={startMs} endMs={endMs} loop={loop} />
      <MusicPreview
        voices={voices}
        clipStartMs={startMs}
        sourceDb={audioPlan ? audioPlan.sourceDb : 0}
        onUnavailable={() => setPreviewUnavailable(true)}
      />
      <div data-slot="clip-editor" className="flex min-h-0 flex-1 flex-col">
        <PageHeader>
          <PageHeaderBack
            href={backHref as Route}
            label={ai ? t.header.backToScript : t.header.backToClips}
          />
          <PageHeaderHeading>
            <PageHeaderContext>
              {ai && topic ? t.header.aiContext(topic) : projectName}
              {!ai &&
                siblings.index >= 0 &&
                ` · ${t.header.clipOf(siblings.index + 1, siblings.count)}`}{" "}
              ·{" "}
              <span className="font-mono tabular-nums">
                {horizontal
                  ? t.header.shots(parts.length, formatDuration(durationMs))
                  : parts.length > 1
                    ? t.header.parts(parts.length, formatDuration(durationMs))
                    : `${formatTimestamp(startMs)} → ${formatTimestamp(endMs)}`}
              </span>
            </PageHeaderContext>
            <PageHeaderTitleLine>
              <PageHeaderTitle>{title || clip.title}</PageHeaderTitle>
              <PageHeaderState className="gap-1">
                <span aria-hidden>·</span>
                <span
                  data-testid="save-state"
                  role="status"
                  title={saveError ?? undefined}
                  className={saveError ? "text-pink" : undefined}
                >
                  {saveState}
                  {saveError && <span className="sr-only">: {saveError}</span>}
                </span>
                {draftJob && isDraftEditJob(draftJob.type) && (
                  <>
                    <StatusPill tone="lav" className="ms-1">
                      {t.header.updating[draftJob.type](draftJob.progress)}
                    </StatusPill>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={pending}
                      onClick={cancelUpdate}
                    >
                      {t.header.cancelUpdate}
                    </Button>
                  </>
                )}
              </PageHeaderState>
            </PageHeaderTitleLine>
          </PageHeaderHeading>
          <div className="flex shrink-0 items-center gap-0.5">
            <SiblingLink
              href={siblings.previousId ? clipHref(siblings.previousId) : null}
              label={t.header.previousClip}
              shortcut="["
            >
              <CaretLeftIcon aria-hidden />
            </SiblingLink>
            {siblings.index >= 0 && (
              <span className="min-w-11 text-center font-mono text-[13px] text-muted-foreground tabular-nums">
                {siblings.index + 1} / {siblings.count}
              </span>
            )}
            <SiblingLink
              href={siblings.nextId ? clipHref(siblings.nextId) : null}
              label={t.header.nextClip}
              shortcut="]"
            >
              <CaretRightIcon aria-hidden />
            </SiblingLink>
          </div>
          <PageHeaderDivider />
          <Segmented
            aria-label={t.header.decision}
            className="shrink-0"
            value={approved ? ["approved"] : rejected ? ["rejected"] : []}
            disabled={locked}
            onValueChange={(next) =>
              status.setStatus(
                next[0] === "approved" || next[0] === "rejected"
                  ? next[0]
                  : "candidate"
              )
            }
          >
            <SegmentedItem
              value="rejected"
              className="aria-pressed:bg-pink/14 aria-pressed:text-pink aria-pressed:inset-ring-pink/40"
            >
              <XIcon aria-hidden />
              {rejected ? t.header.rejected : c.reject}
            </SegmentedItem>
            <SegmentedItem
              value="approved"
              className="aria-pressed:bg-mint/18 aria-pressed:text-mint aria-pressed:inset-ring-mint/50"
            >
              <CheckIcon aria-hidden />
              {approved ? t.header.approved : c.approve}
            </SegmentedItem>
          </Segmented>
          <ClipExportMenu
            clip={{ ...clip, format, status: clipStatus, audioMix }}
            render={render}
            renderJob={renderJob}
            outdated={Boolean(render) && (dirty || clipStatus !== "rendered")}
            busy={pending || updating}
            durationMs={durationMs}
            quality={settings.renderQuality}
            onRender={renderNow}
            publishing={publishing}
            settingsData={settingsData}
          />
          {!wide && (
            <IconAction
              label={t.header.clipSettings}
              side="bottom"
              aria-expanded={drawer}
              onClick={() => setDrawer(true)}
            >
              <SidebarSimpleIcon mirrored aria-hidden />
            </IconAction>
          )}
        </PageHeader>

        <div
          className="flex min-h-0"
          style={{
            flex: dockHeight === null ? `0 1 ${STAGE_MAX_PX}px` : "1 1 0",
          }}
        >
          <section
            aria-label={t.stage.preview}
            className="flex min-w-0 flex-1 flex-col gap-3 px-[18px] pt-4 pb-3"
          >
            <div className="[container-type:size] flex min-h-0 flex-1 justify-center gap-4">
              {!horizontal && (
                <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
                  <div className="flex h-6 w-full items-center gap-2.5">
                    <span className="mono-label whitespace-nowrap text-tertiary">
                      {t.stage.source}
                      {aspect === "other" ? "" : ` · ${aspect}`}
                    </span>
                    <span className="flex-1" />
                    {hasWebcam && (
                      <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
                        <i className="size-2.5 rounded-[3px] inset-ring-2 inset-ring-lav" />
                        {t.stage.webcam}
                      </span>
                    )}
                    {layout.mode !== "no-cam-blur-fill" && (
                      <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
                        <i className="size-2.5 rounded-[3px] outline-[1.5px] -outline-offset-[1.5px] outline-white/60 outline-dashed" />
                        {t.stage.gameplay}
                      </span>
                    )}
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="ms-1 h-auto px-0 text-[12.5px]"
                      disabled={detecting || !cropChanged}
                      onClick={resetCrop}
                    >
                      {t.stage.resetCrop}
                    </Button>
                  </div>
                  <div
                    className="flex w-full items-center justify-center"
                    style={{ height: PANE_HEIGHT }}
                  >
                    <CropRegionEditor
                      value={layout.webcamRect ?? DEFAULT_WEBCAM}
                      onValueChange={(webcamRect) => editLayout({ webcamRect })}
                      disabled={detecting}
                      className="overflow-hidden rounded-[14px] bg-black"
                      style={{
                        aspectRatio: `${sourceWidth} / ${sourceHeight}`,
                        width: `min(100%, ${PANE_HEIGHT} * ${ratio})`,
                      }}
                    >
                      <VideoPlayerVideo
                        src={src}
                        aria-label={t.stage.sourceVideo}
                        className="size-full"
                      />
                      <GameplayRegion
                        layout={layout}
                        width={sourceWidth}
                        height={sourceHeight}
                        onLayoutChange={editLayout}
                      >
                        <span className={cn(BADGE, "top-2 left-2")}>
                          {t.stage.gameplay}
                        </span>
                      </GameplayRegion>
                      {hasWebcam && (
                        <CropRegion
                          aria-label={t.stage.webcamRegion}
                          variant="ring"
                        >
                          <span className={cn(BADGE, "top-2 left-2 text-lav")}>
                            {t.stage.webcam}
                          </span>
                        </CropRegion>
                      )}
                    </CropRegionEditor>
                  </div>
                </div>
              )}

              <div
                className={cn(
                  "flex shrink-0 flex-col items-center gap-2",
                  horizontal && "min-w-0 flex-1"
                )}
              >
                <div className="flex h-6 w-full items-center gap-3">
                  <span className="mono-label whitespace-nowrap text-tertiary">
                    {`${t.stage.output} · ${horizontal ? "16:9" : "9:16"}`}
                  </span>
                  <span className="flex-1" />
                  {!horizontal && (
                    <>
                      <label
                        htmlFor={safeId}
                        className="cursor-pointer text-xs whitespace-nowrap text-muted-foreground"
                      >
                        {t.stage.safeZones}
                      </label>
                      <Switch
                        id={safeId}
                        size="sm"
                        checked={safeZones}
                        onCheckedChange={setSafeZones}
                      />
                    </>
                  )}
                </div>
                {horizontal && (
                  <VideoPlayerVideo
                    aria-label={t.stage.shotsVideo}
                    className="sr-only"
                  />
                )}
                <ClipEffectsPreview
                  data-testid="clip-stage"
                  frame={frame}
                  layout={output}
                  source={{ width: sourceWidth, height: sourceHeight }}
                  effects={effects}
                  selected={selectedEffect}
                  onEffectsChange={(next) => patch({ effects: next })}
                  lanes={lanes}
                  startMs={startMs}
                  captionStyle={style}
                  captionsEnabled={captionsEnabled}
                  language={language}
                  overlays={textOverlays}
                  className={cn(
                    "mx-0 rounded-[18px] shadow-[0_30px_70px_-30px_rgb(0_0_0/0.9)]",
                    horizontal
                      ? "aspect-video max-w-full"
                      : "aspect-[9/16] w-auto max-w-none"
                  )}
                  previewClassName="size-full rounded-[18px] inset-ring-1 inset-ring-white/10"
                  style={
                    horizontal
                      ? { width: `min(100%, ${PANE_HEIGHT} * 16 / 9)` }
                      : { height: PANE_HEIGHT }
                  }
                  onBaselineChange={(lane, next) => {
                    if (lane === 0) {
                      patch((current) => ({
                        styleRef: placeCaption(current.styleRef, next),
                      }))
                      return
                    }
                    patch((current) => ({
                      captions: {
                        ...current.captions,
                        lanes: current.captions.lanes.map((item, i) =>
                          i === lane - 1 ? { ...item, baseline: next } : item
                        ),
                      },
                    }))
                  }}
                >
                  {safeZones && (
                    <div
                      aria-hidden
                      data-testid="safe-zones"
                      className="pointer-events-none absolute inset-0 overflow-hidden rounded-[18px]"
                    >
                      <span
                        className={cn(
                          HATCH,
                          "absolute inset-x-0 bottom-0 h-[22%] shadow-[inset_0_1px_0_rgb(255_143_192/0.7)]"
                        )}
                      />
                      <span
                        className={cn(
                          HATCH,
                          "absolute top-[40%] right-0 bottom-[22%] w-[16%] shadow-[inset_1px_0_0_rgb(255_143_192/0.7)]"
                        )}
                      />
                      <span className={cn(BADGE, "bottom-2 left-2 text-pink")}>
                        {t.stage.shortsCover}
                      </span>
                    </div>
                  )}
                </ClipEffectsPreview>
              </div>
            </div>
            <ClipTransport
              startMs={startMs}
              endMs={endMs}
              loop={loop}
              onLoopChange={setLoop}
            />
          </section>

          {wide ? (
            <aside
              aria-label={t.header.clipSettings}
              className="flex w-[340px] shrink-0 flex-col shadow-[inset_1px_0_0_var(--hair)]"
            >
              {inspector}
            </aside>
          ) : (
            <Sheet open={drawer} onOpenChange={setDrawer}>
              <SheetContent
                side="right"
                className="w-[340px] max-w-full gap-0 bg-night pt-10 data-[side=right]:sm:max-w-[340px]"
              >
                <SheetTitle className="sr-only">
                  {t.header.clipSettings}
                </SheetTitle>
                {inspector}
              </SheetContent>
            </Sheet>
          )}
        </div>

        <div
          ref={dockRef}
          data-slot="clip-dock"
          className="relative flex min-h-0 flex-col"
          style={
            dockHeight === null
              ? { flex: `1 1 ${DOCK_PX}px`, minHeight: DOCK_PX }
              : { flex: `0 0 ${dockHeight}px` }
          }
        >
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t.stage.resizeTimeline}
            aria-valuemin={DOCK_MIN_PX}
            aria-valuenow={dockHeight ?? DOCK_PX}
            aria-valuetext={
              dockHeight === null
                ? t.stage.fillsSpace
                : t.stage.pixels(dockHeight)
            }
            tabIndex={0}
            className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize touch-none outline-none after:absolute after:inset-x-0 after:top-[3px] after:h-0.5 after:bg-lav after:opacity-0 after:transition-opacity after:duration-200 hover:after:opacity-100 focus-visible:after:opacity-100 active:after:opacity-100"
            onPointerDown={(event) => {
              const dock = dockRef.current
              if (event.button !== 0 || !dock) return
              event.currentTarget.setPointerCapture?.(event.pointerId)
              dockDrag.current = {
                y: event.clientY,
                height: dock.getBoundingClientRect().height,
              }
            }}
            onPointerMove={(event) => {
              const drag = dockDrag.current
              if (drag) resizeDock(drag.height + drag.y - event.clientY)
            }}
            onPointerUp={() => {
              dockDrag.current = null
            }}
            onPointerCancel={() => {
              dockDrag.current = null
            }}
            onDoubleClick={() => setDockHeight(null)}
            onKeyDown={(event) => {
              const dock = dockRef.current
              if (!dock) return
              const height = dock.getBoundingClientRect().height
              if (event.key === "ArrowUp") resizeDock(height + DOCK_STEP_PX)
              else if (event.key === "ArrowDown")
                resizeDock(height - DOCK_STEP_PX)
              else return
              event.preventDefault()
            }}
          />
          <ClipTimeline
            format={format}
            partSources={partSources}
            scenes={ai?.scenes}
            parts={parts}
            onPartsChange={changeParts}
            recordingMs={sourceDurationMs}
            src={src}
            sourceDurationMs={timelineEndMs}
            startMs={startMs}
            endMs={endMs}
            onTrim={trim}
            hasWebcam={hasWebcam && Boolean(layout.webcamRect)}
            effects={effects}
            onEffectsChange={(next) => patch({ effects: next })}
            onPlanEffects={planEffects}
            planning={planning}
            spokenPages={spokenPages}
            captions={captions}
            onCaptionsChange={(next) => patch({ captions: next })}
            captionsEnabled={captionsEnabled}
            onCaptionsEnabledChange={(checked) =>
              patch({
                captionsOverride:
                  checked === settings.captionsEnabled ? undefined : checked,
              })
            }
            captionBaseline={baseline}
            textOverlays={textOverlays}
            onTextOverlaysChange={(next) => patch({ textOverlays: next })}
            hook={hook}
            title={title}
            captionsNearTop={captionsNearTop}
            audioMix={audioMix ?? DEFAULT_AUDIO_MIX}
            onAudioMixChange={(next) => patch({ audioMix: next })}
            tracks={musicTracks}
            trending={trendingMusic}
            loudness={loudness}
            previewUnavailable={previewUnavailable}
            selection={selection}
            onSelectionChange={setSelection}
            disabled={busy}
          />
        </div>
      </div>
    </>
  )
}

function SiblingLink({
  href,
  label,
  shortcut,
  children,
}: {
  href: Route | null
  label: string
  shortcut: string
  children: React.ReactNode
}) {
  if (!href) {
    return (
      <Button size="icon-sm" variant="ghost" aria-label={label} disabled>
        {children}
      </Button>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={href}
            aria-label={label}
            className={buttonVariants({ size: "icon-sm", variant: "ghost" })}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        <Kbd>{shortcut}</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}
