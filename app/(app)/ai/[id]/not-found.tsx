import { FolderDashedIcon } from "@phosphor-icons/react/ssr"
import Link from "next/link"

import { aiVideo } from "@/components/ai/messages"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { getMessages } from "@/lib/i18n/server"

export default async function AiProjectNotFound() {
  const t = (await getMessages(aiVideo)).notFound
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FolderDashedIcon />
        </EmptyMedia>
        <EmptyTitle>{t.title}</EmptyTitle>
        <EmptyDescription>{t.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link href="/" />}>{t.action}</Button>
      </EmptyContent>
    </Empty>
  )
}
