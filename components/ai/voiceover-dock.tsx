"use client"

import { PauseIcon, PlayIcon } from "@phosphor-icons/react"
import * as React from "react"

import { useClipHotkeys } from "@/components/projects/use-clip-hotkeys"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Timeline, TimelinePlayhead } from "@/components/ui/timeline"
import { TimelineBlock, TimelineTrack } from "@/components/ui/timeline-track"
import type { VoicedScene } from "@/features/ai/schema"
import { formatDuration } from "@/lib/format"
import { useMessages } from "@/lib/i18n/client"

import { aiVideo } from "./messages"

const sceneAt = (scenes: VoicedScene[], ms: number) =>
  scenes.findLastIndex((scene) => scene.startMs <= ms)

export function VoiceoverDock({
  src,
  durationMs,
  scenes,
  selected,
  onSelect,
}: {
  src: string
  durationMs: number
  scenes: VoicedScene[]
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
  const pick = (index: number) => {
    const scene = scenes[index]
    if (!scene) return
    reported.current = index
    seek(scene.startMs)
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
        <span className="w-20 shrink-0 pb-2 mono-label">{t.label}</span>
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
            <TimelinePlayhead className="-bottom-8 z-10 bg-amber" />
          </Timeline>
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
        <span className="flex shrink-0 items-center gap-1.5 pb-2 text-xs text-muted-foreground">
          <i
            aria-hidden
            className="size-2.5 rounded-[3px] bg-white/5 inset-ring-1 inset-ring-hair"
          />
          {t.legend}
        </span>
      </div>
    </section>
  )
}
