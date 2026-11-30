"use client"

import * as React from "react"

import { useVideoPlayer } from "@/components/ui/video-player"
import {
  dbToGain,
  musicGainAt,
  type MusicPlan,
} from "@/features/music/envelope"

const MAX_DRIFT_S = 0.15
const GAIN_TIME_CONSTANT_S = 0.015

let context: AudioContext | null = null
const videoRoutes = new WeakMap<HTMLMediaElement, GainNode>()
const musicSources = new WeakMap<
  HTMLMediaElement,
  MediaElementAudioSourceNode
>()

function routeVideo(ctx: AudioContext, video: HTMLMediaElement, gain: number) {
  let node = videoRoutes.get(video)
  if (!node) {
    node = ctx.createGain()
    node.gain.value = gain
    ctx.createMediaElementSource(video).connect(node).connect(ctx.destination)
    videoRoutes.set(video, node)
  }
  return node
}

export type MusicVoice = { key: string; src: string; plan: MusicPlan }

export function MusicPreview({
  voices,
  clipStartMs,
  sourceDb,
  onUnavailable,
}: {
  voices: readonly MusicVoice[]
  clipStartMs: number
  sourceDb: number | null
  onUnavailable: () => void
}) {
  const { videoRef, videoRefs, multiSource } = useVideoPlayer()
  const [routes, setRoutes] = React.useState<GainNode[] | null>(null)
  const needed = voices.length > 0 || sourceDb !== 0
  const sourceGain = sourceDb === null ? 0 : dbToGain(sourceDb)
  const latestGain = React.useRef(sourceGain)
  const onUnavailableRef = React.useRef(onUnavailable)
  React.useEffect(() => {
    latestGain.current = sourceGain
    onUnavailableRef.current = onUnavailable
  })

  const videos = React.useCallback(
    () =>
      (multiSource
        ? videoRefs.map((ref) => ref.current)
        : [videoRef.current]
      ).filter((video) => video !== null),
    [multiSource, videoRef, videoRefs]
  )

  React.useEffect(() => {
    const elements = videos()
    if (!needed || elements.length === 0) return
    if (routes && elements.every((video) => videoRoutes.has(video))) return
    if (typeof window.AudioContext !== "function") {
      onUnavailableRef.current()
      return
    }
    let cancelled = false
    // The video only goes through Web Audio once the context runs: a
    // suspended context would silence it until the next user gesture.
    const connect = (ctx: AudioContext) => {
      if (cancelled || ctx.state !== "running") return
      try {
        setRoutes(
          elements.map((video) => routeVideo(ctx, video, latestGain.current))
        )
      } catch {
        onUnavailableRef.current()
      }
    }
    const start = () => {
      context ??= new AudioContext()
      const ctx = context
      if (ctx.state === "running") connect(ctx)
      else
        ctx.resume().then(
          () => connect(ctx),
          () => {}
        )
    }
    for (const video of elements) video.addEventListener("play", start)
    if (elements.some((video) => !video.paused)) start()
    return () => {
      cancelled = true
      for (const video of elements) video.removeEventListener("play", start)
    }
  }, [needed, routes, videos])

  React.useEffect(() => {
    const elements = videos()
    if (!routes) return
    const resume = () => {
      if (context && context.state !== "running")
        context.resume().catch(() => {})
    }
    for (const video of elements) video.addEventListener("play", resume)
    return () => {
      for (const video of elements) video.removeEventListener("play", resume)
    }
  }, [routes, videos])

  React.useEffect(() => {
    if (!routes || !context) return
    for (const route of routes) {
      route.gain.setValueAtTime(sourceGain, context.currentTime)
    }
  }, [routes, sourceGain])

  return voices.map((voice) => (
    <MusicVoicePlayer
      key={voice.key}
      src={voice.src}
      plan={voice.plan}
      clipStartMs={clipStartMs}
      routed={routes !== null}
      onUnavailable={onUnavailable}
    />
  ))
}

function MusicVoicePlayer({
  src,
  plan,
  clipStartMs,
  routed,
  onUnavailable,
}: {
  src: string
  plan: MusicPlan
  clipStartMs: number
  routed: boolean
  onUnavailable: () => void
}) {
  const { videoRef, activeIndex, paused, muted, now } = useVideoPlayer()
  const audioRef = React.useRef<HTMLAudioElement>(null)
  const [music, setMusic] = React.useState<GainNode | null>(null)
  const latest = React.useRef({ plan, clipStartMs })
  const onUnavailableRef = React.useRef(onUnavailable)
  React.useEffect(() => {
    latest.current = { plan, clipStartMs }
    onUnavailableRef.current = onUnavailable
  })

  React.useEffect(() => {
    const audio = audioRef.current
    if (!routed || !context || !audio) return
    const ctx = context
    // An element takes one source node for life, so a re-run effect reuses it.
    let input = musicSources.get(audio)
    if (!input) {
      try {
        input = ctx.createMediaElementSource(audio)
      } catch {
        onUnavailableRef.current()
        return
      }
      musicSources.set(audio, input)
    }
    const gain = ctx.createGain()
    gain.gain.value = 0
    input.connect(gain).connect(ctx.destination)
    setMusic(gain)
    return () => {
      input.disconnect()
      gain.disconnect()
      setMusic(null)
    }
  }, [routed])

  React.useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted
  }, [muted])

  React.useEffect(() => {
    const video = videoRef.current
    const audio = audioRef.current
    if (!video || !audio) return
    if (paused || !music || !context) {
      audio.pause()
      return
    }
    const ctx = context
    const sync = () => {
      const { plan, clipStartMs } = latest.current
      const t = now() - clipStartMs - plan.startMs
      const playing = videoRef.current ?? video
      if (
        playing.paused ||
        playing.readyState < playing.HAVE_FUTURE_DATA ||
        t < 0 ||
        t >= plan.lengthMs
      ) {
        if (!audio.paused) audio.pause()
      } else {
        const target = (plan.inMs + t) / 1000
        if (
          !audio.seeking &&
          Math.abs(audio.currentTime - target) > MAX_DRIFT_S
        ) {
          audio.currentTime = target
        }
        if (audio.paused) void audio.play().catch(() => {})
        music.gain.setTargetAtTime(
          musicGainAt(plan, t),
          ctx.currentTime,
          GAIN_TIME_CONSTANT_S
        )
      }
    }
    let frame = requestAnimationFrame(function tick() {
      sync()
      frame = requestAnimationFrame(tick)
    })
    video.addEventListener("waiting", sync)
    video.addEventListener("playing", sync)
    return () => {
      cancelAnimationFrame(frame)
      video.removeEventListener("waiting", sync)
      video.removeEventListener("playing", sync)
    }
  }, [paused, music, videoRef, activeIndex, now])

  return (
    <audio
      ref={audioRef}
      src={src}
      crossOrigin="anonymous"
      preload="auto"
      hidden
    />
  )
}
