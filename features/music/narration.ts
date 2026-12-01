import { COMPOSE } from "../ai/compose-config"
import { MIN_MUSIC_MS, type AudioMix, type MusicClip } from "./schema"

const MAX_COPIES = 8

export function narrationMusic(
  track: { id: string; durationMs: number } | null,
  durationMs: number
): AudioMix {
  const music: MusicClip[] = []
  if (track && track.durationMs >= COMPOSE.musicMinTrackMs) {
    for (let k = 0; k < MAX_COPIES; k++) {
      const startMs = k * track.durationMs
      const endMs = Math.min(startMs + track.durationMs, durationMs)
      if (endMs - startMs < MIN_MUSIC_MS) break
      music.push({
        trackId: track.id,
        startMs,
        endMs,
        inMs: 0,
        db: COMPOSE.musicDb,
        fadeInMs: k === 0 ? COMPOSE.musicFadeInMs : 0,
        fadeOutMs: 0,
        lane: 0,
      })
    }
    const last = music.at(-1)
    if (last) last.fadeOutMs = COMPOSE.musicFadeOutMs
  }
  return { sourceDb: 0, sourceMuted: true, duck: true, music }
}
