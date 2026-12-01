"use client"

import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { ArrowClockwiseIcon } from "@phosphor-icons/react"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { useSetPageShortcuts } from "@/components/app-shell/page-shortcuts"
import { useHotkey } from "@/components/app-shell/use-hotkey"
import { useProjectEvents } from "@/components/projects/use-project-events"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import { StatusPill } from "@/components/ui/status-pill"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { chooseAngleAction, researchAgainAction } from "@/features/ai/actions"
import type { AiProjectPage } from "@/features/ai/queries"
import { aiPageFor, type Angle, type Outlier } from "@/features/ai/schema"
import type { ProjectStatus } from "@/features/projects/schema"
import { useLocale, useMessages } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"

import { AiProgress } from "./ai-progress"
import { AiProjectHeader } from "./ai-project-header"
import { aiVideo } from "./messages"

const ANGLE_KEYS = ["1", "2", "3"] as const
const DAY_MS = 86_400_000

const RESEARCH_AGAIN_FROM: readonly ProjectStatus[] = [
  "awaiting_angle",
  "failed",
  "cancelled",
]

const youtubeUrl = (videoId: string) =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`

function formatAge(publishedAt: string, now: number, locale: Locale) {
  const days = Math.max(0, Math.floor((now - Date.parse(publishedAt)) / DAY_MS))
  const [value, unit] =
    days < 60
      ? [days, "day"]
      : days < 730
        ? [Math.floor(days / 30), "month"]
        : [Math.floor(days / 365), "year"]
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "narrow",
  }).format(value)
}

export function ResearchView({ data }: { data: AiProjectPage }) {
  const { research, freeRerunsLeft } = data
  const snapshot = useProjectEvents(data.snapshot)
  const project = {
    ...data.project,
    status: snapshot.status,
    failedStep: snapshot.failedStep,
  }
  const router = useRouter()
  const locale = useLocale()
  const t = useMessages(aiVideo).research
  const [picked, setPicked] = React.useState<number | null>(null)
  const [pending, startTransition] = React.useTransition()
  const run = research ? `${research.id}:${research.runs}` : null
  const [pickedRun, setPickedRun] = React.useState(run)
  if (pickedRun !== run) {
    setPickedRun(run)
    setPicked(null)
  }

  const { status, failedStep } = snapshot
  const angles = research?.angles ?? []
  const locked = aiPageFor(status, failedStep) !== "research"
  const chosen = research?.chosenAngle ?? null
  const fallback = chosen ?? (angles.length > 0 ? 0 : null)
  const selected = locked
    ? chosen
    : picked !== null && picked < angles.length
      ? picked
      : fallback
  const angle = selected === null ? undefined : angles[selected]
  const showProgress =
    research === null ||
    status === "researching" ||
    ((status === "failed" || status === "cancelled") &&
      failedStep === "researching")
  const showAngles = research !== null && status !== "researching"
  const canWrite =
    status === "awaiting_angle" && angle !== undefined && !pending
  const canResearchAgain = RESEARCH_AGAIN_FROM.includes(status) && !pending

  useSetPageShortcuts(
    React.useMemo(
      () => [
        { keys: ANGLE_KEYS, label: t.selectAngle },
        { keys: ["⌘", "↵"], label: t.write },
      ],
      [t]
    )
  )

  const pick = (index: number) => {
    if (!locked && showAngles && angles[index]) setPicked(index)
  }
  useHotkey("1", () => pick(0))
  useHotkey("2", () => pick(1))
  useHotkey("3", () => pick(2))

  const write = () => {
    if (!canWrite || selected === null) return
    startTransition(async () => {
      const result = await chooseAngleAction(project.id, selected)
      if (!result.ok) {
        toast.error(result.error.message)
        return
      }
      router.push(`/ai/${project.id}/script`)
    })
  }
  useHotkey("enter", write, { meta: true })

  const researchAgain = () =>
    startTransition(async () => {
      const result = await researchAgainAction(project.id)
      if (!result.ok) toast.error(result.error.message)
    })

  return (
    <>
      <AiProjectHeader
        project={project}
        tab="research"
        hasScript={data.script !== null}
        actions={
          <Button disabled={!canResearchAgain} onClick={researchAgain}>
            <ArrowClockwiseIcon data-icon="inline-start" aria-hidden />
            {t.again}
          </Button>
        }
        primary={
          <Button
            variant="primary"
            disabled={!canWrite}
            onClick={write}
            aria-keyshortcuts="Meta+Enter"
          >
            {pending && <Spinner data-icon="inline-start" />}
            {t.write}
            <Kbd
              aria-hidden
              className="bg-black/8 text-primary-foreground/70 inset-ring-black/10"
            >
              ⌘↵
            </Kbd>
          </Button>
        }
      />

      <div className="flex flex-1 flex-col min-[1180px]:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-8 px-[max(20px,2.5vw)] pt-8 pb-18 max-md:pt-6">
          {showProgress && (
            <AiProgress snapshot={snapshot} hasAngles={angles.length > 0} />
          )}
          {showAngles && (
            <>
              <RadioGroup
                aria-label={t.angles}
                value={selected}
                readOnly={locked}
                onValueChange={(value) => pick(value as number)}
                className="grid gap-3 md:grid-cols-3"
              >
                {angles.map((item, index) => (
                  <AngleCard
                    key={index}
                    angle={item}
                    index={index}
                    locked={locked}
                    chosen={locked && chosen === index}
                  />
                ))}
              </RadioGroup>
              <OutliersTable outliers={research.outliers} locale={locale} />
            </>
          )}
        </div>

        {showAngles && angle && selected !== null && (
          <section
            aria-label={t.selected(selected + 1)}
            className="flex shrink-0 flex-col shadow-[inset_0_1px_0_var(--hair)] min-[1180px]:w-[340px] min-[1180px]:shadow-[inset_1px_0_0_var(--hair)]"
          >
            <div className="grid gap-5 p-[22px]">
              <div className="grid gap-1.5">
                <h2 className="mono-label">{t.selected(selected + 1)}</h2>
                <p className="text-[15px] font-semibold tracking-[-0.015em]">
                  {angle.title}
                </p>
              </div>
              <InspectorSection title={t.hook}>
                <p>{angle.hook}</p>
              </InspectorSection>
              <InspectorSection title={t.structure}>
                <ol className="grid list-decimal gap-1 ps-5">
                  {angle.structure.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              </InspectorSection>
              <InspectorSection title={t.why}>
                <p>{angle.why}</p>
              </InspectorSection>
              <InspectorSection title={t.evidence}>
                <ul className="grid gap-1">
                  {angle.evidence.map((videoId) => {
                    const video = research.outliers.find(
                      (outlier) => outlier.videoId === videoId
                    )
                    return video ? <li key={videoId}>{video.title}</li> : null
                  })}
                </ul>
              </InspectorSection>
            </div>
            <p className="mt-auto px-[22px] py-3.5 text-[13px] text-tertiary shadow-[inset_0_1px_0_var(--hair)]">
              {freeRerunsLeft > 0 ? t.freeReruns(freeRerunsLeft) : t.paidRerun}
            </p>
          </section>
        )}
      </div>
    </>
  )
}

function AngleCard({
  angle,
  index,
  locked,
  chosen,
}: {
  angle: Angle
  index: number
  locked: boolean
  chosen: boolean
}) {
  const t = useMessages(aiVideo).research
  return (
    <Radio.Root
      value={index}
      className="grid cursor-pointer content-start gap-2.5 rounded-[14px] bg-graphite p-[18px] inset-ring-1 inset-ring-hair outline-none focus-visible:focus-ring data-readonly:cursor-default data-checked:inset-ring-2 data-checked:inset-ring-foreground"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="mono-label">{t.angle(index + 1)}</span>
        {chosen ? (
          <StatusPill tone="mint">{t.chosen}</StatusPill>
        ) : (
          !locked && <Kbd aria-hidden>{ANGLE_KEYS[index]}</Kbd>
        )}
      </span>
      <span className="text-[15px] leading-snug font-semibold tracking-[-0.015em]">
        {angle.title}
      </span>
      <span className="text-sm text-muted-foreground">{angle.hook}</span>
    </Radio.Root>
  )
}

function InspectorSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5 text-sm text-muted-foreground">
      <h3 className="text-[13px] font-medium text-foreground">{title}</h3>
      {children}
    </div>
  )
}

function OutliersTable({
  outliers,
  locale,
}: {
  outliers: readonly Outlier[]
  locale: Locale
}) {
  const t = useMessages(aiVideo).research
  const [now] = React.useState(() => Date.now())
  const views = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  })
  const ratio = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  return (
    <section aria-labelledby="ai-outliers" className="grid gap-3">
      <h2 id="ai-outliers" className="mono-label">
        {t.outliers}
      </h2>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t.video}</TableHead>
            <TableHead>{t.channel}</TableHead>
            <TableHead className="text-end">{t.views}</TableHead>
            <TableHead className="text-end">{t.times}</TableHead>
            <TableHead className="text-end">{t.age}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {outliers.map((outlier) => (
            <TableRow key={outlier.videoId}>
              <TableCell className="max-w-[360px] truncate">
                <a
                  href={youtubeUrl(outlier.videoId)}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  {outlier.title}
                </a>
              </TableCell>
              <TableCell className="max-w-[200px] truncate text-muted-foreground">
                {outlier.channelTitle}
              </TableCell>
              <TableCell className="text-end font-mono tabular-nums">
                {views.format(outlier.views)}
              </TableCell>
              <TableCell
                className={
                  outlier.outlier
                    ? "text-end font-mono tabular-nums"
                    : "text-end font-mono text-tertiary tabular-nums"
                }
                title={outlier.outlier ? undefined : t.below}
              >
                {ratio.format(outlier.score)}×
              </TableCell>
              <TableCell className="text-end font-mono text-muted-foreground tabular-nums">
                {formatAge(outlier.publishedAt, now, locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  )
}
