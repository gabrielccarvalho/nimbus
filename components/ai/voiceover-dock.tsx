"use client"

import { PauseIcon, PlayIcon } from "@phosphor-icons/react"
import { cn } from "cn"
import * as React from "react"

import { visibleShots } from "@/components/projects/shot-thumbs"
import { useClipHotkeys } from "@/components/projects/use-clip-hotkeys"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Timeline, TimelinePlayhead } from "@/components/ui/timeline"
import { TimelineBlock, TimelineTrack } from "@/components/ui/timeline-track"
import type { PageShot } from "@/features/ai/queries"
import type { VoicedScene } from "@/features/ai/schema"
import type { FootageLicence } from "@/features/footage/schema"
import { formatDuration } from "@/lib/format"
import { useMessages } from "@/lib/i18n/client"

import { needsReplacing, ShotThumb } from "./footage-inspector"
import { aiVideo } from "./messages"

const sceneAt = (scenes: VoicedScene[], ms: number) =>
  scenes.findLastIndex((scene) => scene.startMs <= ms)

export function VoiceoverDock({
  src,
  durationMs,
  scenes,
  shots,
  selected,
  onSelect,
}: {
  src: string
  durationMs: number
  scenes: VoicedScene[]
  shots?: readonly PageShot[]
  selected: number
  onSelect: (index: number) => void
}) {
  const messages = useMessages(aiVideo)
  const t = messages.dock
  const audioRef = React.useRef<HTMLAudioElement>(null)
  const [currentMs, setCurrentMs] = React.useState(0)
  const [paused, setPaused] = React.useState(true)
  // The scene the dock last selected itself, so that selection doesn't seek back.
  const reported = React.useRef(selected)

  const seek = (ms: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = ms / 1000
    setCurrentMs(ms)
  }
  const pick = (index: number, atMs = scenes[index]?.startMs) => {
    if (atMs === undefined) return
    reported.current = index
    seek(atMs)
    onSelect(index)
  }
  const toggle = () => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => {})
    else audio.pause()
  }

  useClipHotkeys({ " ": toggle })

  const follow = React.useEffectEvent((index: number) => {
    if (index === reported.current) return
    reported.current = index
    const scene = scenes[index]
    if (scene && audioRef.current?.paused !== false) seek(scene.startMs)
  })
  React.useEffect(() => follow(selected), [selected])

  const selectedScene = scenes[selected]?.sceneId
  const thumbs = shots
    ? visibleShots(
        shots.map((shot) => shot.startMs),
        shots.map((shot) => shot.endMs - shot.startMs),
        { startMs: 0, endMs: durationMs }
      )
    : new Set<number>()
  const flagged = (licence: FootageLicence) =>
    shots?.some((shot) => shot.chosen.origin.licence === licence) ?? false
  const cards = [
    flagged("title_card") && messages.footage.titleCard,
    flagged("designed_card") && messages.footage.designedCard,
  ].filter(Boolean)

  return (
    <section
      aria-label={t.region}
      data-slot="voiceover-dock"
      className="z-20 shrink-0 bg-sheet shadow-[inset_0_1px_0_var(--hair)] md:sticky md:bottom-0"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        hidden
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onTimeUpdate={(event) => {
          const ms = Math.round(event.currentTarget.currentTime * 1000)
          setCurrentMs(ms)
          const index = sceneAt(scenes, ms)
          if (index >= 0 && index !== reported.current) {
            reported.current = index
            onSelect(index)
          }
        }}
      />
      <div className="flex h-[46px] items-center gap-3 px-3.5 shadow-[inset_0_-1px_0_var(--hair)]">
        <Button
          variant="ghost"
          size="sm"
          aria-keyshortcuts="Space"
          onClick={toggle}
        >
          {paused ? (
            <PlayIcon weight="fill" data-icon="inline-start" aria-hidden />
          ) : (
            <PauseIcon weight="fill" data-icon="inline-start" aria-hidden />
          )}
          {paused ? t.play : t.pause}
          <Kbd aria-hidden>Space</Kbd>
        </Button>
        <span className="font-mono text-[13px] tabular-nums">
          {formatDuration(currentMs)}{" "}
          <span className="text-tertiary">/ {formatDuration(durationMs)}</span>
        </span>
      </div>
      <div className="flex items-end gap-4 px-3.5 py-3">
        <div className="flex w-20 shrink-0 flex-col gap-1.5">
          {shots && (
            <span className="flex h-12 items-center mono-label">
              {messages.footage.lane}
            </span>
          )}
          <span className="flex h-8 items-center mono-label">{t.label}</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <Timeline
            aria-label={t.region}
            durationMs={durationMs}
            value={currentMs}
            onValueChange={seek}
            className="h-[26px] overflow-visible rounded-none bg-transparent"
          >
            <span
              aria-hidden
              className="absolute top-[7px] left-0 font-mono text-[10.5px] leading-none text-tertiary tabular-nums"
            >
              0:00
            </span>
            <span
              aria-hidden
              className="absolute top-[7px] right-0 font-mono text-[10.5px] leading-none text-tertiary tabular-nums"
            >
              {formatDuration(durationMs)}
            </span>
            <TimelinePlayhead
              className={cn(
                "z-10 bg-amber",
                shots ? "-bottom-[86px]" : "-bottom-8"
              )}
            />
          </Timeline>
          {shots && (
            <TimelineTrack
              aria-label={messages.footage.lane}
              durationMs={durationMs}
              className="mb-1.5 h-12"
            >
              {shots.map((shot, index) => {
                const scene = scenes.findIndex(
                  (each) => each.sceneId === shot.sceneId
                )
                const card = needsReplacing(shot.chosen)
                return (
                  <TimelineBlock
                    key={shot.id}
                    aria-label={messages.footage.shot(index + 1)}
                    variant={card ? "tone" : "muted"}
                    tone={card ? "pink" : undefined}
                    resizable={false}
                    className="cursor-pointer active:cursor-pointer"
                    startMs={shot.startMs}
                    endMs={shot.endMs}
                    selected={shot.sceneId === selectedScene}
                    onSelect={() => {
                      if (scene >= 0) pick(scene, shot.startMs)
                    }}
                    onChange={() => {}}
                  >
                    {!card && thumbs.has(index) && (
                      <ShotThumb
                        media={shot.chosen}
                        className="absolute top-0.5 left-0.5 size-[calc(100%-4px)] rounded-[5px] object-cover opacity-55"
                      />
                    )}
                    <span className="pointer-events-none relative">
                      {index + 1}
                    </span>
                  </TimelineBlock>
                )
              })}
            </TimelineTrack>
          )}
          <TimelineTrack aria-label={t.label} durationMs={durationMs}>
            {scenes.map((scene, index) => (
              <TimelineBlock
                key={scene.sceneId}
                aria-label={messages.script.scene(index + 1)}
                variant="muted"
                resizable={false}
                className="cursor-pointer active:cursor-pointer"
                startMs={scene.startMs}
                endMs={scene.endMs}
                selected={index === selected}
                onSelect={() => pick(index)}
                onChange={() => {}}
              >
                {index + 1}
              </TimelineBlock>
            ))}
          </TimelineTrack>
        </div>
        <div className="flex shrink-0 flex-col gap-1.5 text-xs text-muted-foreground">
          {shots && (
            <span className="flex h-12 items-center gap-1.5">
              {cards.length > 0 && (
                <>
                  <i
                    aria-hidden
                    className="size-2.5 rounded-[3px] bg-pink/16 inset-ring-1 inset-ring-pink/55"
                  />
                  {cards.join(" · ")}
                </>
              )}
            </span>
          )}
          <span className="flex h-8 items-center gap-1.5">
            <i
              aria-hidden
              className="size-2.5 rounded-[3px] bg-white/5 inset-ring-1 inset-ring-hair"
            />
            {t.legend}
          </span>
        </div>
      </div>
    </section>
  )
}
