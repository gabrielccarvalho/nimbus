import type { Scene } from "../ai/schema"
import type { FootageOrigin } from "./schema"

export type StillCandidate = {
  key: string
  previewUrl: string
  origin: FootageOrigin
}

export interface StillSource {
  readonly id: "photos" | "commons"
  /** At most `FOOTAGE.stillCandidates`; a failed search throws its `AppError`. */
  candidates(scene: Scene, signal: AbortSignal): Promise<StillCandidate[]>
  download(
    candidate: StillCandidate,
    file: string,
    signal: AbortSignal
  ): Promise<void>
  downloadPreview(
    candidate: StillCandidate,
    file: string,
    signal: AbortSignal
  ): Promise<void>
}
