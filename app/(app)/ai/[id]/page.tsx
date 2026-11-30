import type { Route } from "next"
import { notFound, redirect, RedirectType } from "next/navigation"

import { getAiProject } from "@/features/ai/queries"
import { aiPageFor } from "@/features/ai/schema"

export default async function AiProjectPage({ params }: PageProps<"/ai/[id]">) {
  const { id } = await params
  const data = await getAiProject(id)
  if (!data) notFound()
  const { status, failedStep } = data.project
  redirect(
    `/ai/${id}/${aiPageFor(status, failedStep)}` as Route,
    RedirectType.replace
  )
}
