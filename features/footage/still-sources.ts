import "server-only"

import { getEnv } from "@/lib/env"

import type { Scene } from "../ai/schema"
import {
  type CommonsLibrary,
  commonsUserAgent,
  WikimediaCommons,
} from "./commons"
import { FakeCommons } from "./fake-commons"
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

export function getCommonsLibrary(): CommonsLibrary | null {
  const env = getEnv()
  switch (env.COMMONS_LIBRARY) {
    case "fake":
      return new FakeCommons()
    case "off":
      return null
    case "wikimedia":
      return new WikimediaCommons(commonsUserAgent(env.COMMONS_CONTACT))
  }
}
