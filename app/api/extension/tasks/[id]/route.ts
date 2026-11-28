import { z } from "zod"

import { relayRepository } from "@/features/relay/repository"
import { verifyRelayToken } from "@/features/relay/token"
import { getDb } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { errorResponse } from "@/lib/http/responses"

const response = z.object({
  status: z.number().int(),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
})

const transfer = z.object({
  parts: z.array(
    z.object({ partNumber: z.number().int().positive(), etag: z.string() })
  ),
})

const outcome = z.union([
  z.object({ result: z.union([response, transfer]) }),
  z.object({ error: z.string().max(1000) }),
])

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/extension/tasks/[id]">
) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)
    if (!token) throw new AppError("UNAUTHORIZED", "Sign in to Nimbus again")
    const { userId } = verifyRelayToken(token[1]!)
    const body = outcome.safeParse(await request.json().catch(() => null))
    if (!body.success) throw new AppError("VALIDATION", "Invalid request")
    const { id } = await ctx.params
    const finished = await relayRepository(getDb()).finish(
      id,
      userId,
      body.data
    )
    if (!finished) throw new AppError("NOT_FOUND", "Not found")
    return new Response(null, { status: 204 })
  } catch (error) {
    return errorResponse(error, { route: "extension-tasks" })
  }
}
