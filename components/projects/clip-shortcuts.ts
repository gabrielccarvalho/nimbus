import type { Shortcut } from "@/components/app-shell/sidebar-account"
import type { ClipFormat } from "@/features/clips/schema"
import { common } from "@/lib/i18n/common"
import type { Locale } from "@/lib/i18n/config"

import { editor } from "./messages/editor"

export function editorShortcuts(
  locale: Locale,
  format: ClipFormat,
  { ai }: { ai: boolean } = { ai: false }
): readonly Shortcut[] {
  const t = editor[locale].shortcuts
  const c = common[locale]
  return [
    { keys: ["Space"], label: t.playPause },
    { keys: ["←", "→"], label: t.stepFrame },
    { keys: ["⇧", "←", "→"], label: t.stepSecond },
    { keys: ["I"], label: t.startAtPlayhead },
    { keys: ["O"], label: t.endAtPlayhead },
    { keys: ["S"], label: t.split },
    { keys: ["Delete"], label: t.remove },
    { keys: ["A"], label: c.approve },
    { keys: ["X"], label: c.reject },
    { keys: ["["], label: t.previousClip },
    { keys: ["]"], label: t.nextClip },
    ...(format === "horizontal"
      ? [
          { keys: ["{"], label: t.previousShot },
          { keys: ["}"], label: t.nextShot },
        ]
      : []),
    ...(ai ? [{ keys: ["W"], label: t.swapShot }] : []),
    { keys: ["⌘", "Z"], label: t.undo },
    { keys: ["⇧", "⌘", "Z"], label: t.redo },
  ]
}
