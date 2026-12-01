import { notFound, redirect, RedirectType } from "next/navigation"

import { getAiProject } from "@/features/ai/queries"
import { aiPageFor } from "@/features/ai/schema"

export default async function AiProjectPage({ params }: PageProps<"/ai/[id]">) {
  const { id } = await params
  const data = await getAiProject(id)
  if (!data) notFound()
  const { status, failedStep } = data.project
  const page = aiPageFor(status, failedStep)
  if (page !== "draft") redirect(`/ai/${id}/${page}`, RedirectType.replace)
  redirect(
    data.draftClipId
      ? `/projects/${id}/clips/${data.draftClipId}`
      : `/ai/${id}/script`,
    RedirectType.replace
  )
}
