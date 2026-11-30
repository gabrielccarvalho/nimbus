"use client"

import { TrashIcon } from "@phosphor-icons/react"
import type { Route } from "next"
import Link from "next/link"

import {
  PageHeader,
  PageHeaderActions,
  PageHeaderBack,
  PageHeaderContext,
  PageHeaderDivider,
  PageHeaderHeading,
  PageHeaderState,
  PageHeaderTitle,
  PageHeaderTitleLine,
} from "@/components/app-shell/page-header"
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog"
import { projectSignal } from "@/components/projects/status-badge"
import { Button } from "@/components/ui/button"
import { SegmentedLink, SegmentedNav } from "@/components/ui/segmented"
import { StatusPill } from "@/components/ui/status-pill"
import type { AiProject } from "@/features/ai/service"
import { useLocale } from "@/lib/i18n/client"

import { aiVideo } from "./messages"

export function AiProjectHeader({
  project,
  tab,
  hasScript,
  state,
  actions,
  primary,
}: {
  project: AiProject
  tab: "research" | "script"
  hasScript: boolean
  state?: React.ReactNode
  actions: React.ReactNode
  primary: React.ReactNode
}) {
  const locale = useLocale()
  const t = aiVideo[locale].header
  const signal = projectSignal(project, locale)

  return (
    <PageHeader>
      <PageHeaderBack href="/" label={t.back} />
      <PageHeaderHeading>
        <PageHeaderContext>
          {t.context(project.brief.topic, project.brief.lengthMinutes)}
        </PageHeaderContext>
        <PageHeaderTitleLine>
          <PageHeaderTitle>{project.name}</PageHeaderTitle>
          <PageHeaderState className="self-center">
            <StatusPill tone={signal.tone} data-testid="project-status">
              {signal.label}
            </StatusPill>
            {state}
          </PageHeaderState>
        </PageHeaderTitleLine>
      </PageHeaderHeading>
      <SegmentedNav aria-label={t.sections} className="shrink-0">
        <SegmentedLink
          current={tab === "research"}
          render={<Link href={`/ai/${project.id}/research`} />}
        >
          {t.research}
        </SegmentedLink>
        {hasScript ? (
          <SegmentedLink
            current={tab === "script"}
            render={<Link href={`/ai/${project.id}/script` as Route} />}
          >
            {t.script}
          </SegmentedLink>
        ) : (
          <SegmentedLink
            aria-disabled
            className="pointer-events-none opacity-50"
            render={<span />}
          >
            {t.script}
          </SegmentedLink>
        )}
      </SegmentedNav>
      <PageHeaderDivider />
      <PageHeaderActions>
        {actions}
        <DeleteProjectDialog
          projectId={project.id}
          projectName={project.name}
          redirectTo="/"
          trigger={
            <Button variant="ghost" size="icon" aria-label={t.delete}>
              <TrashIcon aria-hidden />
            </Button>
          }
        />
        {primary}
      </PageHeaderActions>
    </PageHeader>
  )
}
