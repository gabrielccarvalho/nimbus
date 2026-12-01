import "server-only"

import type { Db } from "@/lib/db"

import { speakerTranscriptWords } from "../captions/speaker"
import { assetRepository, type Asset } from "../projects/repository"
import { transcriptRepository } from "../transcription/repository"
import type { Word } from "../transcription/schema"
import { aiRepository, type AiScript, type AiVoiceover } from "./repository"

export async function narrationFor(
  db: Db,
  projectId: string
): Promise<{
  scriptId: string
  script: AiScript
  voiceover: AiVoiceover
  asset: Asset
  words: Word[]
} | null> {
  const ai = aiRepository(db)
  const script = await ai.latestScript(projectId)
  if (!script?.approvedAt) return null
  const voiceover = await ai.voiceoverFor(projectId, script.id)
  if (!voiceover) return null
  const asset = await assetRepository(db).get(voiceover.assetId)
  if (asset?.projectId !== projectId) return null
  return {
    scriptId: script.id,
    script,
    voiceover,
    asset,
    words: speakerTranscriptWords(
      await transcriptRepository(db).get(projectId)
    ),
  }
}
