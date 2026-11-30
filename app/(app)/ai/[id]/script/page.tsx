import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { aiVideo } from "@/components/ai/messages"
import { ScriptEditor } from "@/components/ai/script-editor"
import { getAiProject } from "@/features/ai/queries"
import { getMessages } from "@/lib/i18n/server"

export async function generateMetadata({
  params,
}: PageProps<"/ai/[id]/script">): Promise<Metadata> {
  const { id } = await params
  return {
    title:
      (await getAiProject(id))?.project.name ??
      (await getMessages(aiVideo)).notFound.title,
  }
}

export default async function AiScriptPage({
  params,
}: PageProps<"/ai/[id]/script">) {
  const { id } = await params
  const data = await getAiProject(id)
  if (!data) notFound()
  return <ScriptEditor data={data} />
}
