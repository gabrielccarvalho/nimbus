"use client"

import type { Route } from "next"
import Link from "next/link"
import { useRouter } from "next/navigation"
import * as React from "react"

import {
  PageHeader,
  PageHeaderActions,
  PageHeaderContext,
  PageHeaderHeading,
  PageHeaderTitle,
} from "@/components/app-shell/page-header"
import { useSetPageShortcuts } from "@/components/app-shell/page-shortcuts"
import { useHotkey } from "@/components/app-shell/use-hotkey"
import { languageOptions } from "@/components/settings/languages"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Segmented, SegmentedItem } from "@/components/ui/segmented"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import {
  CLAUDE_KEY_MISSING_MESSAGE,
  usagePeriod,
} from "@/features/accounts/schema"
import { createAiProjectAction } from "@/features/ai/actions"
import { AI_LENGTHS } from "@/features/ai/schema"
import { useLocale, useMessages } from "@/lib/i18n/client"
import { translateError } from "@/lib/i18n/errors"

import { aiVideo } from "./messages"

type Length = (typeof AI_LENGTHS)[number]

export type NewAiVideoProps = {
  workspaceName: string
  defaults: { language: string }
  hasChannel: boolean
  writerAvailable: boolean
  plan: {
    aiVideos: number | null
    left: number | null
    maxMinutes: number | null
  }
}

export function NewAiVideo({
  workspaceName,
  defaults,
  hasChannel,
  writerAvailable,
  plan,
}: NewAiVideoProps) {
  const router = useRouter()
  const locale = useLocale()
  const t = useMessages(aiVideo).create
  const formRef = React.useRef<HTMLFormElement>(null)
  const [topic, setTopic] = React.useState("")
  const [angle, setAngle] = React.useState("")
  const [lengthMinutes, setLengthMinutes] = React.useState<Length>(
    AI_LENGTHS[0]
  )
  const [language, setLanguage] = React.useState(defaults.language)
  const [error, setError] = React.useState<string | null>(null)
  const [pending, startTransition] = React.useTransition()
  const languages = languageOptions(locale).filter((l) => l.value !== "auto")
  const noneLeft = plan.left === 0
  const blocked = !hasChannel || !writerAvailable || noneLeft

  useSetPageShortcuts(
    React.useMemo(() => [{ keys: ["⌘", "↵"], label: t.research }], [t])
  )
  useHotkey(
    "enter",
    () => {
      if (!blocked && !pending) formRef.current?.requestSubmit()
    },
    { meta: true }
  )

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    startTransition(async () => {
      const result = await createAiProjectAction({
        topic,
        angle,
        lengthMinutes,
        language,
      })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setError(null)
      router.push(`/ai/${result.value.projectId}/research` as Route)
    })
  }

  const resetsOn = new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(usagePeriod().end)

  return (
    <>
      <PageHeader>
        <PageHeaderHeading>
          <PageHeaderContext>{workspaceName}</PageHeaderContext>
          <PageHeaderTitle>{t.title}</PageHeaderTitle>
        </PageHeaderHeading>
        <PageHeaderActions>
          <Button
            type="submit"
            form="ai-brief"
            variant="primary"
            disabled={pending || blocked}
            aria-keyshortcuts="Meta+Enter"
          >
            {pending && <Spinner data-icon="inline-start" />}
            {t.research}
            <Kbd
              aria-hidden
              className="bg-black/8 text-primary-foreground/70 inset-ring-black/10"
            >
              ⌘↵
            </Kbd>
          </Button>
        </PageHeaderActions>
      </PageHeader>

      <div className="flex flex-1 flex-col min-[1180px]:flex-row">
        <section
          aria-label={t.brief}
          className="flex min-w-0 flex-1 flex-col gap-5 px-[max(20px,2.5vw)] pt-8 pb-18 max-md:pt-6"
        >
          {!hasChannel && (
            <Alert>
              <AlertDescription>
                {t.noChannel}{" "}
                <Link href="/settings/channels">{t.noChannelLink}</Link>.
              </AlertDescription>
            </Alert>
          )}
          {!writerAvailable && (
            <Alert>
              <AlertDescription>
                {translateError(CLAUDE_KEY_MISSING_MESSAGE, locale)}
              </AlertDescription>
            </Alert>
          )}
          {noneLeft && (
            <Alert>
              <AlertDescription>{t.noneLeft(resetsOn)}</AlertDescription>
            </Alert>
          )}

          <form
            id="ai-brief"
            ref={formRef}
            aria-label={t.brief}
            onSubmit={submit}
            className="grid w-full max-w-[640px] gap-6"
          >
            <Field>
              <FieldLabel htmlFor="ai-topic">{t.topic}</FieldLabel>
              <Input
                id="ai-topic"
                value={topic}
                placeholder={t.topicPlaceholder}
                maxLength={120}
                required
                onChange={(event) => setTopic(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="ai-angle">{t.angle}</FieldLabel>
              <Input
                id="ai-angle"
                value={angle}
                placeholder={t.anglePlaceholder}
                maxLength={200}
                onChange={(event) => setAngle(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel id="ai-length">{t.length}</FieldLabel>
              <Segmented
                aria-labelledby="ai-length"
                value={[String(lengthMinutes)]}
                onValueChange={(next) => {
                  const minutes = AI_LENGTHS.find((m) => String(m) === next[0])
                  if (minutes) setLengthMinutes(minutes)
                }}
              >
                {AI_LENGTHS.map((minutes) => (
                  <SegmentedItem
                    key={minutes}
                    value={String(minutes)}
                    disabled={
                      plan.maxMinutes !== null && minutes > plan.maxMinutes
                    }
                    className="font-mono tabular-nums"
                  >
                    {t.minutes(minutes)}
                  </SegmentedItem>
                ))}
              </Segmented>
              {plan.maxMinutes !== null && (
                <FieldDescription>{t.freeCap}</FieldDescription>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="ai-language">{t.language}</FieldLabel>
              <Select
                items={languages}
                value={language}
                onValueChange={(next) => next && setLanguage(next)}
              >
                <SelectTrigger id="ai-language" className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {languages.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </form>
        </section>

        <aside
          aria-label={t.next}
          className="flex shrink-0 flex-col shadow-[inset_0_1px_0_var(--hair)] min-[1180px]:w-[340px] min-[1180px]:shadow-[inset_1px_0_0_var(--hair)]"
        >
          <div className="grid gap-2 p-[22px]">
            <h2 className="mono-label">{t.next}</h2>
            <p className="text-sm text-muted-foreground">{t.nextBody}</p>
          </div>
          <p className="mt-auto px-[22px] py-3.5 text-[13px] text-tertiary shadow-[inset_0_1px_0_var(--hair)]">
            {plan.aiVideos === null || plan.left === null
              ? t.noLimit
              : t.left(plan.left, plan.aiVideos)}
          </p>
        </aside>
      </div>
    </>
  )
}
