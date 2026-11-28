import "server-only"

import { getEnv } from "@/lib/env"

export function relaysYouTube() {
  const env = getEnv()
  return env.STORAGE_BACKEND === "s3" && env.YOUTUBE_VIA_EXTENSION !== "never"
}
