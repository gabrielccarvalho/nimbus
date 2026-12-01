import { http, HttpResponse } from "msw"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import { type AppError, isRetryable } from "@/lib/errors"
import { server } from "@/tests/utils/msw"

import { OPENAI_URL, OpenAiImages } from "./openai-images"

const endpoint = `${OPENAI_URL}/v1/images/generations`
const waits: number[] = []
const generator = () =>
  new OpenAiImages("sk-secret", "gpt-image-2.6-flare", OPENAI_URL, (ms) => {
    waits.push(ms)
    return Promise.resolve()
  })
const image = () =>
  HttpResponse.json({
    data: [{ b64_json: Buffer.from("jpg").toString("base64") }],
  })

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => {
  server.resetHandlers()
  waits.length = 0
})
afterAll(() => server.close())

async function failure(promise: Promise<unknown>) {
  return (await promise.then(
    () => null,
    (error: unknown) => error
  )) as AppError
}

describe("OpenAiImages", () => {
  it("asks for one landscape JPEG and decodes it", async () => {
    server.use(
      http.post(endpoint, async ({ request }) => {
        expect(request.headers.get("authorization")).toBe("Bearer sk-secret")
        expect(await request.json()).toEqual({
          model: "gpt-image-2.6-flare",
          prompt: "p",
          n: 1,
          size: "1536x1024",
          quality: "medium",
          output_format: "jpeg",
        })
        return image()
      })
    )
    expect((await generator().generate("p")).toString()).toBe("jpg")
  })

  it("answers a moderation refusal as VALIDATION", async () => {
    server.use(
      http.post(endpoint, () =>
        HttpResponse.json(
          { error: { code: "moderation_blocked", message: "no" } },
          { status: 400 }
        )
      )
    )
    const error = await failure(generator().generate("p"))
    expect(error.code).toBe("VALIDATION")
  })

  it("answers a refused key as UNAUTHORIZED without echoing it", async () => {
    server.use(
      http.post(endpoint, () => new HttpResponse(null, { status: 401 }))
    )
    const error = await failure(generator().generate("p"))
    expect(error.code).toBe("UNAUTHORIZED")
    expect(JSON.stringify([error.message, error.details])).not.toContain(
      "sk-secret"
    )
  })

  it("answers any other failure as EXTERNAL", async () => {
    server.use(
      http.post(endpoint, () => new HttpResponse(null, { status: 400 }))
    )
    const error = await failure(generator().generate("p"))
    expect(error.code).toBe("EXTERNAL")
    expect(isRetryable(error)).toBe(false)
  })

  it("answers a reply without an image as EXTERNAL", async () => {
    server.use(http.post(endpoint, () => HttpResponse.json({ data: [{}] })))
    const error = await failure(generator().generate("p"))
    expect(error.code).toBe("EXTERNAL")
  })

  it("waits out one 429 by Retry-After and retries once", async () => {
    let calls = 0
    server.use(
      http.post(endpoint, () => {
        calls++
        return calls === 1
          ? new HttpResponse(null, {
              status: 429,
              headers: { "retry-after": "3" },
            })
          : image()
      })
    )
    expect((await generator().generate("p")).toString()).toBe("jpg")
    expect(waits).toEqual([3000])
  })

  it("gives up after a second 429", async () => {
    server.use(
      http.post(endpoint, () => new HttpResponse(null, { status: 429 }))
    )
    const error = await failure(generator().generate("p"))
    expect(error.code).toBe("EXTERNAL")
    expect(isRetryable(error)).toBe(true)
  })

  it("answers an aborted signal as CANCELLED", async () => {
    server.use(http.post(endpoint, () => image()))
    const controller = new AbortController()
    controller.abort()
    const error = await failure(generator().generate("p", controller.signal))
    expect(error.code).toBe("CANCELLED")
  })
})
