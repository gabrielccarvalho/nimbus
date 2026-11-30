import type { Metadata } from "next"

import { aiVideo } from "@/components/ai/messages"
import { NewAiVideo } from "@/components/ai/new-ai-video"
import { getNewAiVideoPage } from "@/features/ai/queries"
import { getMessages } from "@/lib/i18n/server"

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getMessages(aiVideo)).create.title }
}

export default async function NewAiVideoPage() {
  return <NewAiVideo {...await getNewAiVideoPage()} />
}
