import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { aiVideo } from "@/components/ai/messages"
import { ResearchView } from "@/components/ai/research-view"
import { getAiProject } from "@/features/ai/queries"
import { getMessages } from "@/lib/i18n/server"

export async function generateMetadata({
  params,
}: PageProps<"/ai/[id]/research">): Promise<Metadata> {
  const { id } = await params
  return {
    title:
      (await getAiProject(id))?.project.name ??
      (await getMessages(aiVideo)).notFound.title,
  }
}

export default async function AiResearchPage({
  params,
}: PageProps<"/ai/[id]/research">) {
  const { id } = await params
  const data = await getAiProject(id)
  if (!data) notFound()
  return <ResearchView data={data} />
}
