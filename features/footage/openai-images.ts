import "server-only"

import { setTimeout as sleep } from "node:timers/promises"

import { z } from "zod"

import { AppError } from "@/lib/errors"
import { retryAfterMs } from "@/lib/retry-after"

import type { ImageGenerator } from "./images"

export const OPENAI_URL = "https://api.openai.com"

const GENERATE_TIMEOUT_MS = 120_000
const RATE_LIMIT_WAIT_MS = 2_000
const MAX_RETRY_AFTER_MS = 10_000

const UNAVAILABLE_MESSAGE =
  "OpenAI didn't answer. Generated stills are skipped for now."
const CANCELLED_MESSAGE = "Image generation was cancelled"

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>

const defaultWait: Wait = (ms, signal) => sleep(ms, undefined, { signal })

const generated = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1) })).min(1),
})

async function failure(response: Response) {
  const details = { status: response.status, images: "openai" }
  if (response.status === 401 || response.status === 403) {
    return new AppError(
      "UNAUTHORIZED",
      "OpenAI refused the server's key. Generated stills are skipped.",
      { details }
    )
  }
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown }
  } | null
  if (response.status === 400 && body?.error?.code === "moderation_blocked") {
    return new AppError("VALIDATION", "The image was refused", { details })
  }
  if (response.status === 429 || response.status >= 500) {
    return new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
      details,
      retryable: true,
    })
  }
  return new AppError("EXTERNAL", "OpenAI refused the image request", {
    details,
    retryable: false,
  })
}

// Request shape and model id come from OpenAI's docs: verify before the first real run (B6).
export class OpenAiImages implements ImageGenerator {
  readonly id = "openai"

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly url = OPENAI_URL,
    private readonly wait: Wait = defaultWait
  ) {}

  async generate(prompt: string, signal?: AbortSignal) {
    let response = await this.send(prompt, signal)
    if (response.status === 429) {
      await response.body?.cancel()
      try {
        await this.wait(
          retryAfterMs(response, RATE_LIMIT_WAIT_MS, MAX_RETRY_AFTER_MS),
          signal
        )
      } catch (cause) {
        if (signal?.aborted) {
          throw new AppError("CANCELLED", CANCELLED_MESSAGE)
        }
        throw cause
      }
      response = await this.send(prompt, signal)
    }
    if (!response.ok) throw await failure(response)
    const body = generated.safeParse(await response.json().catch(() => null))
    const image = body.data?.data[0]
    if (!image) {
      throw new AppError("EXTERNAL", "OpenAI sent no image", {
        details: { status: response.status, images: "openai" },
        retryable: false,
      })
    }
    return Buffer.from(image.b64_json, "base64")
  }

  private async send(prompt: string, signal: AbortSignal | undefined) {
    const timeout = AbortSignal.timeout(GENERATE_TIMEOUT_MS)
    try {
      return await fetch(new URL("/v1/images/generations", this.url), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          prompt,
          n: 1,
          size: "1536x1024",
          quality: "medium",
          output_format: "jpeg",
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (cause) {
      if (signal?.aborted) {
        throw new AppError("CANCELLED", CANCELLED_MESSAGE)
      }
      throw new AppError("EXTERNAL", UNAVAILABLE_MESSAGE, {
        cause,
        details: { images: "openai" },
        retryable: true,
      })
    }
  }
}
