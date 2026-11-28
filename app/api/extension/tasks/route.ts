import { MAX_TASKS, pollRelayTasks } from "@/features/relay/poll"
import { verifyRelayToken } from "@/features/relay/token"
import { AppError } from "@/lib/errors"
import { errorResponse } from "@/lib/http/responses"

export async function GET(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)
    if (!token) throw new AppError("UNAUTHORIZED", "Sign in to Nimbus again")
    const { userId } = verifyRelayToken(token[1]!)
    const asked = Number(new URL(request.url).searchParams.get("limit") ?? NaN)
    const limit = Number.isInteger(asked)
      ? Math.min(Math.max(asked, 1), MAX_TASKS)
      : MAX_TASKS
    const answer = await pollRelayTasks(userId, request.signal, { limit })
    return Response.json(answer, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return errorResponse(error, { route: "extension-tasks" })
  }
}
