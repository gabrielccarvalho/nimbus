"use client"

import {
  ArrowArcLeftIcon,
  ArrowClockwiseIcon,
  XIcon,
} from "@phosphor-icons/react"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import {
  PipelineStep,
  PipelineStepContent,
  PipelineStepDescription,
  PipelineStepLabel,
  PipelineStepper,
} from "@/components/projects/pipeline-stepper"
import { Button } from "@/components/ui/button"
import { backToAnglesAction, backToScriptAction } from "@/features/ai/actions"
import type {
  ComposeDetail,
  ResearchDetail,
  SourcingDetail,
  VoiceDetail,
} from "@/features/pipeline/detail"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import {
  AI_PIPELINE_STEPS,
  backToScriptAllowed,
  isRunning,
  stepStates,
  type AiPipelineStep,
} from "@/features/pipeline/state-machine"
import {
  cancelProjectAction,
  retryProjectAction,
} from "@/features/projects/actions"
import { useLocale } from "@/lib/i18n/client"
import { common } from "@/lib/i18n/common"
import { translateError } from "@/lib/i18n/errors"

import { aiVideo } from "./messages"

type Messages = (typeof aiVideo)["en-US"]["progress"]

type Detail = ResearchDetail | VoiceDetail | SourcingDetail | ComposeDetail

function phaseText(detail: Detail, t: Messages) {
  if (detail.kind === "voice") return t.voicing(detail.done, detail.total)
  const count =
    detail.kind !== "research" && detail.total
      ? t.count(detail.done, detail.total)
      : ""
  if (detail.kind === "source") {
    const phase = detail.phase === "stills" ? "photos" : detail.phase
    return `${t.sourcing[phase]}${count}`
  }
  if (detail.kind === "compose") return `${t.composing[detail.phase]}${count}`
  if (detail.phase === "searching")
    return t.searching(detail.done, detail.total)
  return t[detail.phase]
}

export function AiProgress({
  snapshot,
  steps = AI_PIPELINE_STEPS,
  hasAngles = false,
}: {
  snapshot: ProjectSnapshot
  steps?: readonly AiPipelineStep[]
  hasAngles?: boolean
}) {
  const router = useRouter()
  const locale = useLocale()
  const t = aiVideo[locale].progress
  const shared = common[locale]
  const [pending, startTransition] = React.useTransition()
  const states = stepStates(snapshot.status, snapshot.failedStep, steps)
  const detail = snapshot.jobs
    .map((job) => (job.status === "running" ? job.detail : null))
    .find(
      (detail): detail is Detail =>
        detail?.kind === "research" ||
        detail?.kind === "voice" ||
        detail?.kind === "source" ||
        detail?.kind === "compose"
    )

  const cancel = () =>
    startTransition(async () => {
      const result = await cancelProjectAction(snapshot.id)
      if (result.ok) toast.success(t.cancelled)
      else toast.error(result.error.message)
    })
  const retry = () =>
    startTransition(async () => {
      const result = await retryProjectAction(snapshot.id)
      if (result.ok) toast.success(t.retrying)
      else toast.error(result.error.message)
    })
  const backToAngles = () =>
    startTransition(async () => {
      const result = await backToAnglesAction(snapshot.id)
      if (!result.ok) {
        toast.error(result.error.message)
        return
      }
      router.push(`/ai/${snapshot.id}/research`)
    })
  const backToScript = () =>
    startTransition(async () => {
      const result = await backToScriptAction(snapshot.id)
      if (!result.ok) {
        toast.error(result.error.message)
        return
      }
      router.refresh()
    })

  return (
    <PipelineStepper aria-label={t.label} className="max-w-[640px]">
      {steps.map((step, index) => {
        const state = states[index]!
        return (
          <PipelineStep key={step.id} state={state}>
            <PipelineStepContent>
              <PipelineStepLabel>{t.steps[step.id]}</PipelineStepLabel>
              {state === "current" && detail && (
                <PipelineStepDescription>
                  {phaseText(detail, t)}
                </PipelineStepDescription>
              )}
              {state === "current" && snapshot.status === "cancelled" && (
                <PipelineStepDescription>{t.cancelled}</PipelineStepDescription>
              )}
              {state === "failed" && (
                <PipelineStepDescription className="break-words text-pink">
                  {snapshot.error
                    ? translateError(snapshot.error, locale)
                    : t.unknownError}
                </PipelineStepDescription>
              )}
            </PipelineStepContent>
            {state === "current" && isRunning(snapshot.status) && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={cancel}
              >
                <XIcon data-icon="inline-start" aria-hidden />
                {shared.cancel}
              </Button>
            )}
            {state === "failed" && hasAngles && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={backToAngles}
              >
                <ArrowArcLeftIcon data-icon="inline-start" aria-hidden />
                {t.backToAngles}
              </Button>
            )}
            {state === "failed" &&
              backToScriptAllowed(snapshot.status, snapshot.failedStep) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={backToScript}
                >
                  <ArrowArcLeftIcon data-icon="inline-start" aria-hidden />
                  {t.backToScript}
                </Button>
              )}
            {state === "failed" && (
              <Button size="sm" disabled={pending} onClick={retry}>
                <ArrowClockwiseIcon data-icon="inline-start" aria-hidden />
                {shared.retry}
              </Button>
            )}
          </PipelineStep>
        )
      })}
    </PipelineStepper>
  )
}
