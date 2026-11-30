"use client"

import * as React from "react"
import { toast } from "sonner"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { setVoiceAction } from "@/features/ai/actions"
import type { AiBrief } from "@/features/ai/schema"
import { STOCK_VOICES, voicesFor, type VoiceKey } from "@/features/voice/voices"
import { useMessages } from "@/lib/i18n/client"

import { aiVideo } from "./messages"

export function VoicePicker({
  projectId,
  language,
  value,
  disabled,
}: {
  projectId: string
  language: AiBrief["language"]
  value: VoiceKey
  disabled: boolean
}) {
  const t = useMessages(aiVideo).script
  const [voice, setVoice] = React.useState(value)
  const [shown, setShown] = React.useState(value)
  if (shown !== value) {
    setShown(value)
    setVoice(value)
  }
  const items = voicesFor(language).map((key) => ({
    value: key,
    label: `${STOCK_VOICES[key].name} · ${t.voices[key]}`,
  }))

  const change = async (next: VoiceKey) => {
    const previous = voice
    setVoice(next)
    const result = await setVoiceAction(projectId, next).catch(() => null)
    if (!result?.ok) {
      setVoice(previous)
      toast.error(result?.error.message ?? t.offline)
    }
  }

  return (
    <Select
      items={items}
      value={voice}
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== voice) void change(next)
      }}
    >
      <SelectTrigger aria-label={t.voiceLabel} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
