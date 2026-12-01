import "server-only"

import type { ShotJudge } from "./judge"
import { framesToRange } from "./sheets"

export class FakeShotJudge implements ShotJudge {
  readonly id = "fake"

  async judge({ title, sheet, scenes }: Parameters<ShotJudge["judge"]>[0]) {
    if (title.includes("nomatch")) return []
    const range = framesToRange(
      sheet.frames,
      0,
      Math.min(5, sheet.frames.length - 1),
      sheet
    )
    if (!range) return []
    return scenes.map((scene) => ({
      sceneId: scene.sceneId,
      ...range,
      score: 0.7,
    }))
  }

  async choosePhotos({ scenes }: Parameters<ShotJudge["choosePhotos"]>[0]) {
    return scenes.flatMap((scene) =>
      scene.visual.includes("noimage") || scene.tiles.length === 0
        ? []
        : scene.tiles.slice(0, 2).map((tile, i) => ({
            sceneId: scene.sceneId,
            tile,
            score: [0.7, 0.65][i]!,
          }))
    )
  }
}
