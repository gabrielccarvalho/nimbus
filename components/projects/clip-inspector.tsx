"use client"

import {
  ArrowCounterClockwiseIcon,
  MagicWandIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  MinusIcon,
  PlusIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react"
import * as React from "react"

import { ShotOrigin, ShotThumb } from "@/components/ai/footage-inspector"
import { Button } from "@/components/ui/button"
import { DotMeter } from "@/components/ui/dot-meter"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { Segmented, SegmentedItem } from "@/components/ui/segmented"
import { Spinner } from "@/components/ui/spinner"
import { StatusPill } from "@/components/ui/status-pill"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import type { PageShotMedia } from "@/features/ai/queries"
import { AI_NARRATION_MAX } from "@/features/ai/schema"
import {
  CAPTION_FONTS,
  type CaptionFontId,
  type CaptionStyle,
} from "@/features/captions/styles"
import { CAPTION_MAX_OFFSET_MS } from "@/features/clips/schema"
import {
  layoutModeSchema,
  type CamPosition,
  type LayoutInput,
  type LayoutMode,
} from "@/features/layout/schema"
import type { ProjectSettings } from "@/features/projects/schema"
import { narrationCharacters } from "@/features/voice/timeline"
import type { CaptionState } from "@/features/timeline/captions"
import { formatTimestamp } from "@/lib/format"
import { useMessages } from "@/lib/i18n/client"
import { common } from "@/lib/i18n/common"
import { cn } from "@/lib/utils"

import { CaptionStyleFields } from "./caption-style-fields"
import { ClipStats } from "./clip-stats"
import { CamPositionField, LAYOUT_MODES } from "./layout-fields"
import { editor } from "./messages/editor"
import type { PublicationState } from "./publish-dialog"

export const INSPECTOR_TABS = ["details", "captions", "layout"] as const

export type InspectorTab = (typeof INSPECTOR_TABS)[number]

const TITLE_MAX = 100
const HOOK_MAX = 200
const OFFSET_STEP_MS = 100
const HELP = "text-[13px] text-tertiary"
const FIELD_LABEL = "text-[13.5px]"
const INSET = "rounded-[14px] bg-graphite-2"

export function ClipInspector({
  tab,
  onTabChange,
  tabs = INSPECTOR_TABS,
  children,
}: {
  tab: InspectorTab
  onTabChange: (tab: InspectorTab) => void
  tabs?: readonly InspectorTab[]
  children: React.ReactNode
}) {
  const t = useMessages(editor).inspector
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        const found = tabs.find((item) => item === next)
        if (found) onTabChange(found)
      }}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="shrink-0 px-3.5 pt-3.5 pb-3">
        <TabsList aria-label={t.label} className="flex w-full flex-nowrap">
          {tabs.map((item) => (
            <TabsTrigger
              key={item}
              value={item}
              className="flex-1 px-1.5 text-[13.5px]"
            >
              {t.tabs[item]}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-4">
        {children}
      </div>
    </Tabs>
  )
}

export type ShotPicks = {
  current: PageShotMedia | null
  alternatives: readonly PageShotMedia[]
  youtubePending: boolean
}

const PICK = "grid grid-cols-[96px_minmax(0,1fr)] gap-3"
const PICK_THUMB = "aspect-video w-full rounded-lg bg-graphite-2 object-cover"

export function ShotSection({
  index,
  count,
  file,
  part,
  picks,
  canUse,
  onUse,
  search,
}: {
  index: number
  count: number
  file: string
  part: { startMs: number; endMs: number }
  picks?: ShotPicks
  canUse?: (media: PageShotMedia) => boolean
  onUse?: (media: PageShotMedia) => void
  search?: {
    left: number
    disabled: boolean
    onSearchAgain: () => void
    onFetchYouTube?: () => void
  }
}) {
  const id = React.useId()
  const t = useMessages(editor).inspector.shot
  return (
    <section
      aria-labelledby={`${id}-label`}
      data-keeps-selection
      className={cn(
        "grid shrink-0 gap-1 px-4 pt-3.5 pb-3 shadow-[inset_0_-1px_0_var(--hair)]",
        picks && "max-h-[55%] content-start overflow-y-auto overscroll-contain"
      )}
    >
      <span className="mono-label text-tertiary">
        <span id={`${id}-label`}>{t.label}</span> ·{" "}
        {t.position(index + 1, count)}
      </span>
      {picks?.current ? (
        <div data-slot="shot-current" className={cn(PICK, "mt-1")}>
          <ShotThumb media={picks.current} className={PICK_THUMB} />
          <ShotOrigin media={picks.current} />
        </div>
      ) : (
        <b className="truncate text-sm font-semibold" title={file}>
          {file}
        </b>
      )}
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {t.inOut(formatTimestamp(part.startMs), formatTimestamp(part.endMs))} ·{" "}
        {t.seconds((part.endMs - part.startMs) / 1000)}
      </span>
      {picks?.youtubePending && (
        <StatusPill tone="neutral" className="mt-1 w-fit">
          {t.betterMatch}
        </StatusPill>
      )}
      {picks && picks.alternatives.length > 0 && (
        <div className="mt-3 grid gap-2">
          <h3 className="mono-label">{t.alternatives}</h3>
          <ul className="grid gap-3">
            {picks.alternatives.map((media, i) => {
              const origin = `${id}-${media.assetId}`
              return (
                <li key={media.assetId} className={PICK}>
                  <ShotThumb media={media} className={PICK_THUMB} />
                  <div className="grid content-start gap-1.5">
                    <ShotOrigin media={media} id={origin} />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-fit"
                      aria-describedby={origin}
                      aria-keyshortcuts={i === 0 ? "W" : undefined}
                      disabled={!onUse || canUse?.(media) === false}
                      onClick={() => onUse?.(media)}
                    >
                      {t.use}
                      {i === 0 && <Kbd aria-hidden>W</Kbd>}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {search && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={search.disabled || search.left === 0}
            onClick={search.onSearchAgain}
          >
            <MagnifyingGlassIcon aria-hidden />
            {t.searchAgain}
          </Button>
          {search.onFetchYouTube && (
            <Button
              size="sm"
              disabled={search.disabled || search.left === 0}
              onClick={search.onFetchYouTube}
            >
              <YoutubeLogoIcon aria-hidden />
              {t.fetchYouTube}
            </Button>
          )}
          <span className="font-mono text-xs text-tertiary tabular-nums">
            {t.searchesLeft(search.left)}
          </span>
        </div>
      )}
    </section>
  )
}

export function SceneSection({
  index,
  count,
  scene,
  revoice,
}: {
  index: number
  count: number
  scene: { narration: string; startMs: number; endMs: number }
  revoice: {
    leftCharacters: number
    capCharacters: number
    disabled: boolean
    onRevoice: (narration: string) => void
  }
}) {
  const id = React.useId()
  const t = useMessages(editor).inspector.scene
  const [text, setText] = React.useState(scene.narration)
  const narration = text.trim()
  const reason =
    narration === scene.narration
      ? t.unchanged
      : !narration
        ? t.empty
        : narrationCharacters(narration) > revoice.leftCharacters
          ? t.overCap(revoice.leftCharacters)
          : null
  return (
    <section
      aria-labelledby={`${id}-label`}
      data-keeps-selection
      className="grid shrink-0 gap-1 px-4 pt-3.5 pb-3 shadow-[inset_0_-1px_0_var(--hair)]"
    >
      <span className="mono-label text-tertiary">
        <span id={`${id}-label`}>{t.label}</span> ·{" "}
        {t.position(index + 1, count)}
      </span>
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {formatTimestamp(scene.startMs)} → {formatTimestamp(scene.endMs)}
      </span>
      <div className="mt-2 grid gap-2">
        <Label htmlFor={`${id}-narration`} className={FIELD_LABEL}>
          {t.narration}
        </Label>
        <Textarea
          id={`${id}-narration`}
          value={text}
          rows={4}
          maxLength={AI_NARRATION_MAX}
          readOnly={revoice.disabled}
          aria-describedby={`${id}-left`}
          onChange={(event) => setText(event.target.value)}
          className="min-h-24 rounded-xl border-0 bg-graphite-2 px-3.5 py-2.5 text-sm inset-ring-1 inset-ring-hair transition-shadow duration-200 focus-visible:ring-3 focus-visible:ring-lav/16 focus-visible:inset-ring-lav dark:bg-graphite-2"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={revoice.disabled || reason !== null}
            aria-describedby={reason ? `${id}-reason` : undefined}
            onClick={() => revoice.onRevoice(narration)}
          >
            <MicrophoneIcon aria-hidden />
            {t.revoice}
          </Button>
          <span
            id={`${id}-left`}
            className="font-mono text-xs text-tertiary tabular-nums"
          >
            {t.left(revoice.leftCharacters, revoice.capCharacters)}
          </span>
        </div>
        {reason && (
          <p id={`${id}-reason`} className={HELP}>
            {reason}
          </p>
        )}
      </div>
    </section>
  )
}

export function DetailsPanel({
  title,
  onTitleChange,
  hook,
  onHookChange,
  score,
  reason,
  publication,
  readOnly,
}: {
  title: string
  onTitleChange: (title: string) => void
  hook: string
  onHookChange: (hook: string) => void
  score: number
  reason: string | null
  publication?: PublicationState
  readOnly?: boolean
}) {
  const id = React.useId()
  const t = useMessages(editor).inspector.details
  return (
    <TabsContent value="details" className="grid gap-[18px]">
      <div className="grid gap-2">
        <div className="flex items-center justify-between">
          <Label htmlFor={`${id}-title`} className={FIELD_LABEL}>
            {t.title}
          </Label>
          <span className="font-mono text-xs text-tertiary tabular-nums">
            {title.length} / {TITLE_MAX}
          </span>
        </div>
        <Input
          id={`${id}-title`}
          value={title}
          maxLength={TITLE_MAX}
          required
          readOnly={readOnly}
          aria-describedby={`${id}-title-help`}
          onChange={(event) => onTitleChange(event.target.value)}
        />
        <p id={`${id}-title-help`} className={HELP}>
          {t.titleHelp}
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-hook`} className={FIELD_LABEL}>
          {t.hook}
        </Label>
        <Textarea
          id={`${id}-hook`}
          value={hook}
          rows={2}
          maxLength={HOOK_MAX}
          readOnly={readOnly}
          aria-describedby={`${id}-hook-help`}
          onChange={(event) => onHookChange(event.target.value)}
          className="min-h-16 rounded-xl border-0 bg-graphite-2 px-3.5 py-2.5 text-[15px] tracking-[-0.011em] inset-ring-1 inset-ring-hair transition-shadow duration-200 placeholder:text-tertiary focus-visible:ring-3 focus-visible:ring-lav/16 focus-visible:inset-ring-lav md:text-[15px] dark:bg-graphite-2"
        />
        <p id={`${id}-hook-help`} className={HELP}>
          {t.hookHelp}
        </p>
      </div>
      {(reason || score > 0) && (
        <div className={cn(INSET, "grid gap-2 p-3.5")}>
          <div className="flex items-center gap-2.5">
            <DotMeter
              value={Math.round(score * 10)}
              aria-label={t.score}
              tone="mint"
            />
            <b className="text-[13px] font-semibold">{t.why}</b>
            <span className="ms-auto font-mono text-xs text-tertiary tabular-nums">
              {t.scoreValue(score)}
            </span>
          </div>
          {reason && <p className={HELP}>{reason}</p>}
        </div>
      )}
      {publication &&
        (publication.status === "published" ||
          publication.status === "removed") && (
          <ClipStats publication={publication} />
        )}
    </TabsContent>
  )
}

export function CaptionsPanel({
  style,
  styleRef,
  onStyleRefChange,
  installedFonts,
  enabled,
  onEnabledChange,
  captions,
  onCaptionsChange,
  disabled = false,
}: {
  style: CaptionStyle
  styleRef: ProjectSettings["captionStyle"]
  onStyleRefChange: (ref: ProjectSettings["captionStyle"]) => void
  installedFonts: readonly CaptionFontId[]
  enabled: boolean
  onEnabledChange: (enabled: boolean) => void
  captions: CaptionState
  onCaptionsChange: (captions: CaptionState) => void
  disabled?: boolean
}) {
  const id = React.useId()
  const t = useMessages(editor).inspector.captions
  const c = useMessages(common)
  const [editingStyle, setEditingStyle] = React.useState(false)
  const styleNames: Record<string, string> = t.styles
  const offsetSign =
    captions.offsetMs > 0 ? "+" : captions.offsetMs < 0 ? "−" : ""
  const edited =
    captions.offsetMs !== 0 || Object.keys(captions.pageEdits).length > 0
  const shift = (delta: number) =>
    onCaptionsChange({
      ...captions,
      offsetMs: Math.min(
        CAPTION_MAX_OFFSET_MS,
        Math.max(-CAPTION_MAX_OFFSET_MS, captions.offsetMs + delta)
      ),
    })

  return (
    <TabsContent value="captions" className="grid gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[13px] text-muted-foreground">
          {styleNames[style.id] ?? style.label} ·{" "}
          {CAPTION_FONTS[style.font].label} · {t.words(style.maxWordsPerPage)}
        </span>
        <Button
          type="button"
          variant="link"
          size="xs"
          aria-expanded={editingStyle}
          aria-controls={`${id}-style`}
          className="h-auto px-0 text-[12.5px]"
          onClick={() => setEditingStyle(!editingStyle)}
        >
          {editingStyle ? c.done : t.editStyle}
        </Button>
      </div>
      <div id={`${id}-style`} hidden={!editingStyle} className="grid gap-4">
        {editingStyle && (
          <CaptionStyleFields
            value={styleRef}
            onValueChange={onStyleRefChange}
            installedFonts={installedFonts}
            disabled={!enabled || disabled}
          />
        )}
      </div>
      <div className={cn(INSET, "grid gap-3 px-3.5 py-3")}>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={`${id}-enabled`} className={FIELD_LABEL}>
            {t.show}
          </Label>
          <Switch
            id={`${id}-enabled`}
            checked={enabled}
            disabled={disabled}
            onCheckedChange={onEnabledChange}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <span id={`${id}-timing`} className="text-[13.5px] font-medium">
            {t.timing}
          </span>
          <div
            role="group"
            aria-labelledby={`${id}-timing`}
            className="flex items-center gap-1"
          >
            <Button
              type="button"
              size="icon-xs"
              aria-label={t.earlier}
              disabled={
                disabled ||
                !enabled ||
                captions.offsetMs <= -CAPTION_MAX_OFFSET_MS
              }
              onClick={() => shift(-OFFSET_STEP_MS)}
            >
              <MinusIcon aria-hidden />
            </Button>
            <output
              aria-live="polite"
              className="w-14 text-center font-mono text-xs tabular-nums"
            >
              {t.offset(offsetSign, Math.abs(captions.offsetMs) / 1000)}
            </output>
            <Button
              type="button"
              size="icon-xs"
              aria-label={t.later}
              disabled={
                disabled ||
                !enabled ||
                captions.offsetMs >= CAPTION_MAX_OFFSET_MS
              }
              onClick={() => shift(OFFSET_STEP_MS)}
            >
              <PlusIcon aria-hidden />
            </Button>
          </div>
        </div>
        {edited && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto justify-self-start px-0 text-[12.5px]"
            disabled={disabled}
            onClick={() =>
              onCaptionsChange({ ...captions, pageEdits: {}, offsetMs: 0 })
            }
          >
            <ArrowCounterClockwiseIcon data-icon="inline-start" aria-hidden />
            {t.resetSpoken}
          </Button>
        )}
      </div>
      <p className={HELP}>{enabled ? t.help : t.off}</p>
    </TabsContent>
  )
}

export function LayoutPanel({
  layout,
  hasWebcam,
  detecting,
  onFindWebcam,
  onModeChange,
  onCamPositionChange,
}: {
  layout: LayoutInput
  hasWebcam: boolean
  detecting: boolean
  onFindWebcam: () => void
  onModeChange: (mode: LayoutMode) => void
  onCamPositionChange: (position: CamPosition) => void
}) {
  const id = React.useId()
  const t = useMessages(editor).inspector.layout
  return (
    <TabsContent value="layout" className="grid gap-[18px]">
      <div className={cn(INSET, "grid gap-3 px-3.5 py-3")}>
        <p className={HELP} aria-live="polite">
          {detecting
            ? t.detecting
            : hasWebcam
              ? t.withWebcam
              : layout.mode === "no-cam-fill"
                ? t.fill
                : t.fit}
        </p>
        <Button
          type="button"
          size="sm"
          className="justify-self-start"
          disabled={detecting}
          onClick={onFindWebcam}
        >
          {detecting ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <MagicWandIcon data-icon="inline-start" aria-hidden />
          )}
          {t.findWebcam}
        </Button>
      </div>
      <div className="grid gap-2">
        <span id={`${id}-mode`} className="text-[13.5px] font-medium">
          {t.mode}
        </span>
        <Segmented
          aria-labelledby={`${id}-mode`}
          layout="fill"
          value={[layout.mode]}
          disabled={detecting}
          onValueChange={(next) => {
            const parsed = layoutModeSchema.safeParse(next[0])
            if (parsed.success) onModeChange(parsed.data)
          }}
        >
          {LAYOUT_MODES.map((item) => (
            <SegmentedItem key={item.value} value={item.value}>
              {t.modes[item.value]}
            </SegmentedItem>
          ))}
        </Segmented>
        <p className={HELP}>{t.modeHelp[layout.mode]}</p>
      </div>
      {hasWebcam && (
        <CamPositionField
          value={layout.camPosition ?? "top"}
          onValueChange={onCamPositionChange}
        />
      )}
    </TabsContent>
  )
}
