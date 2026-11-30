"use client"

import { ArrowClockwiseIcon, XIcon } from "@phosphor-icons/react"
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
import type { ResearchDetail } from "@/features/pipeline/detail"
import type { ProjectSnapshot } from "@/features/pipeline/snapshot"
import {
  AI_PIPELINE_STEPS,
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

function phaseText(detail: ResearchDetail, t: Messages) {
  if (detail.phase === "searching")
    return t.searching(detail.done, detail.total)
  return t[detail.phase]
}

export function AiProgress({
  snapshot,
  steps = AI_PIPELINE_STEPS,
}: {
  snapshot: ProjectSnapshot
  steps?: readonly AiPipelineStep[]
}) {
  const locale = useLocale()
  const t = aiVideo[locale].progress
  const shared = common[locale]
  const [pending, startTransition] = React.useTransition()
  const states = stepStates(snapshot.status, snapshot.failedStep, steps)
  const detail = snapshot.jobs.find(
    (job) => job.status === "running" && job.detail?.kind === "research"
  )?.detail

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

  return (
    <PipelineStepper aria-label={t.label} className="max-w-[640px]">
      {steps.map((step, index) => {
        const state = states[index]!
        return (
          <PipelineStep key={step.id} state={state}>
            <PipelineStepContent>
              <PipelineStepLabel>{t.steps[step.id]}</PipelineStepLabel>
              {state === "current" && detail?.kind === "research" && (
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
