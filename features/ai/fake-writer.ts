import { AppError } from "@/lib/errors"

import { AI_MAX_SCENES, type AiBrief, type Angle, type Outlier } from "./schema"
import { targetUnits } from "./script"
import type { AiWriter } from "./writer"

const WORDS_PER_SCENE = 12

export class FakeWriter implements AiWriter {
  readonly id = "fake"

  async queries(brief: AiBrief) {
    return [`${brief.topic} explained`, `${brief.topic} theory`]
  }

  async angles({ brief, outliers }: { brief: AiBrief; outliers: Outlier[] }) {
    if (outliers.length === 0) {
      throw new AppError("VALIDATION", "No videos to draw angles from")
    }
    return [0, 1, 2].map((i): Angle => {
      const outlier = outliers[i % outliers.length]!
      return {
        title: `${brief.topic}: ${outlier.title}`.slice(0, 70),
        hook: `What ${outlier.channelTitle} found about ${brief.topic}`.slice(
          0,
          200
        ),
        structure: ["The question", "The evidence", "The answer"],
        why: `It draws on a video with ×${outlier.score.toFixed(1)} its channel's usual views.`,
        evidence: [outlier.videoId],
      }
    })
  }

  async script({ brief }: Parameters<AiWriter["script"]>[0]) {
    const { count } = targetUnits(brief.lengthMinutes, brief.language)
    const scenes = Math.min(
      AI_MAX_SCENES,
      Math.max(1, Math.round(count / WORDS_PER_SCENE))
    )
    return Array.from({ length: scenes }, (_, i) => ({
      narration: `Scene ${i + 1} narration keeps the story moving with one more clear beat`,
      visual: `Gameplay of ${brief.topic}`,
      searchTerms: [brief.topic.slice(0, 60)],
    }))
  }
}
