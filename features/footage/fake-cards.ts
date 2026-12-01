import "server-only"

import type { CardDesigner } from "./card-designer"
import type { CardLayout } from "./cards"

const NO_CARD = "nocard"

export class FakeCardDesigner implements CardDesigner {
  readonly id = "fake"

  async design({ scenes }: Parameters<CardDesigner["design"]>[0]) {
    return new Map<string, CardLayout>(
      scenes
        .filter((scene) => !scene.visual.includes(NO_CARD))
        .map((scene) => [
          scene.sceneId,
          {
            kind: "icon",
            icon: "lightning",
            title: "Fake card",
            subtitle: null,
          },
        ])
    )
  }
}
