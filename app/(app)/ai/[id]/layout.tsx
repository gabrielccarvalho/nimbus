import { notFound } from "next/navigation"

import { getAiProject } from "@/features/ai/queries"

export default async function AiProjectLayout({
  children,
  params,
}: LayoutProps<"/ai/[id]">) {
  const { id } = await params
  if (!(await getAiProject(id))) notFound()
  return children
}
