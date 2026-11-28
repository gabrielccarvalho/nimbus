import http from "node:http"
import net from "node:net"
import tls from "node:tls"
import { ProxyAgent, fetch } from "undici"
import { afterEach, describe, expect, it, vi } from "vitest"

import { isRelayHost, startRelayProxy } from "./proxy"
import type { RelayRequest, RelayResponse } from "./schema"

const controllers: AbortController[] = []

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.abort()
})

async function proxy(
  perform: (
    request: RelayRequest,
    signal: AbortSignal
  ) => Promise<RelayResponse> = async () => ({
    status: 200,
    headers: { "content-type": "text/plain" },
    body: Buffer.from("hello").toString("base64"),
  })
) {
  const controller = new AbortController()
  controllers.push(controller)
  const mock = vi.fn(perform)
  const logger = { warn: vi.fn() }
  const started = await startRelayProxy({
    allowHost: isRelayHost,
    perform: mock,
    signal: controller.signal,
    logger,
  })
  const agent = new ProxyAgent({
    uri: started.url,
    requestTls: { rejectUnauthorized: false },
  })
  return { ...started, perform: mock, agent, controller, logger }
}

function connectStatus(proxyUrl: string, target: string) {
  return new Promise<number>((resolve, reject) => {
    const { hostname, port } = new URL(proxyUrl)
    const request = http.request({
      host: hostname,
      port,
      method: "CONNECT",
      path: target,
    })
    request.on("connect", (response, socket) => {
      socket.destroy()
      resolve(response.statusCode ?? 0)
    })
    request.on("response", (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on("error", reject)
    request.end()
  })
}

function plainStatus(proxyUrl: string, target: string) {
  return new Promise<number>((resolve, reject) => {
    const { hostname, port } = new URL(proxyUrl)
    const request = http.request({ host: hostname, port, path: target })
    request.on("response", (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on("error", reject)
    request.end()
  })
}

function tunnelledStatus(proxyUrl: string, target: string) {
  return new Promise<number>((resolve, reject) => {
    const { hostname, port } = new URL(proxyUrl)
    const request = http.request({
      host: hostname,
      port,
      method: "CONNECT",
      path: "www.youtube.com:443",
    })
    request.on("connect", (_response, socket) => {
      const secure = tls.connect({
        socket,
        servername: "www.youtube.com",
        rejectUnauthorized: false,
      })
      let received = ""
      secure.on("data", (chunk: Buffer) => {
        received += chunk.toString()
        const status = /^HTTP\/1\.1 (\d{3})/.exec(received)
        if (status) {
          secure.destroy()
          resolve(Number(status[1]))
        }
      })
      secure.on("error", reject)
      secure.write(
        `GET ${target} HTTP/1.1\r\nHost: www.youtube.com\r\nConnection: close\r\n\r\n`
      )
    })
    request.on("error", reject)
    request.end()
  })
}

describe("isRelayHost", () => {
  it("matches the YouTube hosts and their subdomains", () => {
    expect(isRelayHost("youtube.com")).toBe(true)
    expect(isRelayHost("www.youtube.com")).toBe(true)
    expect(isRelayHost("rr1---sn-abc.googlevideo.com")).toBe(true)
    expect(isRelayHost("i.ytimg.com")).toBe(true)
    expect(isRelayHost("youtubei.googleapis.com")).toBe(true)
    expect(isRelayHost("WWW.YouTube.com.")).toBe(true)
  })

  it("refuses look-alikes", () => {
    expect(isRelayHost("evilyoutube.com")).toBe(false)
    expect(isRelayHost("youtube.com.evil.net")).toBe(false)
    expect(isRelayHost("googleapis.com")).toBe(false)
    expect(isRelayHost("foo.youtubei.googleapis.com")).toBe(false)
    expect(isRelayHost("169.254.169.254")).toBe(false)
  })
})

describe("startRelayProxy", () => {
  it("relays an https GET through perform", async () => {
    const { agent, perform } = await proxy()

    const response = await fetch("https://www.youtube.com/watch?v=x", {
      dispatcher: agent,
      headers: { "x-test": "1" },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/plain")
    expect(await response.text()).toBe("hello")
    expect(perform).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: "https://www.youtube.com/watch?v=x",
        body: null,
      }),
      expect.anything()
    )
    const [request] = perform.mock.calls[0]!
    expect(request.headers["x-test"]).toBe("1")
    expect(request.headers).not.toHaveProperty("connection")
    expect(request.headers).not.toHaveProperty("host")
  })

  it("relays a POST body", async () => {
    const { agent, perform } = await proxy(async (request) => ({
      status: 201,
      headers: {},
      body: request.body ?? "",
    }))

    const response = await fetch(
      "https://youtubei.googleapis.com/youtubei/v1/player",
      {
        dispatcher: agent,
        method: "POST",
        body: JSON.stringify({ videoId: "x" }),
      }
    )

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ videoId: "x" })
    const [request] = perform.mock.calls[0]!
    expect(request.method).toBe("POST")
    expect(Buffer.from(request.body!, "base64").toString()).toBe(
      '{"videoId":"x"}'
    )
  })

  it("refuses hosts outside the allowlist", async () => {
    const { url, agent, perform } = await proxy()

    await expect(
      fetch("https://169.254.169.254/", { dispatcher: agent })
    ).rejects.toThrow()
    expect(await connectStatus(url, "169.254.169.254:443")).toBe(403)
    expect(await connectStatus(url, "evilyoutube.com:443")).toBe(403)
    expect(await connectStatus(url, "youtube.com.evil.net:443")).toBe(403)
    expect(await connectStatus(url, "www.youtube.com:8443")).toBe(403)
    expect(await plainStatus(url, "http://169.254.169.254/latest")).toBe(403)
    expect(await plainStatus(url, "/relative")).toBe(403)
    expect(
      await tunnelledStatus(url, "http://169.254.169.254/latest/meta-data")
    ).toBe(403)
    expect(await tunnelledStatus(url, "//169.254.169.254/latest")).toBe(403)
    expect(perform).not.toHaveBeenCalled()
  })

  it("relays a plain http request to an allowed host", async () => {
    const { url, perform } = await proxy()

    expect(await plainStatus(url, "http://www.youtube.com/watch?v=x")).toBe(200)
    expect(perform).toHaveBeenCalledWith(
      expect.objectContaining({ url: "http://www.youtube.com/watch?v=x" }),
      expect.anything()
    )
  })

  it("drops content-encoding because the browser already decoded the body", async () => {
    const { agent } = await proxy(async () => ({
      status: 200,
      headers: { "Content-Encoding": "gzip" },
      body: Buffer.from("plain").toString("base64"),
    }))

    const response = await fetch("https://www.youtube.com/", {
      dispatcher: agent,
    })

    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("content-length")).toBe("5")
    expect(await response.text()).toBe("plain")
  })

  it("logs a failed perform and answers 502", async () => {
    const failure = new Error("relay timed out")
    const { agent, logger } = await proxy(async () => {
      throw failure
    })

    const response = await fetch("https://www.youtube.com/", {
      dispatcher: agent,
    })

    expect(response.status).toBe(502)
    expect(await response.text()).toBe("")
    expect(logger.warn).toHaveBeenCalledWith(
      { err: failure, host: "www.youtube.com" },
      "relayed request failed"
    )
  })

  it("closes and aborts in-flight requests when the signal aborts", async () => {
    let seen: AbortSignal | undefined
    const { url, agent, controller } = await proxy(
      (_request, signal) =>
        new Promise((_resolve, reject) => {
          seen = signal
          signal.addEventListener("abort", () => reject(signal.reason))
        })
    )

    const pending = fetch("https://www.youtube.com/", { dispatcher: agent })
    await vi.waitFor(() => expect(seen).toBeDefined())
    controller.abort()

    await expect(pending).rejects.toThrow()
    expect(seen?.aborted).toBe(true)
    await expect(connectStatus(url, "www.youtube.com:443")).rejects.toThrow()
  })

  it("survives a client that resets after a refused CONNECT", async () => {
    const { url } = await proxy()
    const { hostname, port } = new URL(url)

    const socket = net.connect(Number(port), hostname)
    await new Promise((resolve) => socket.once("connect", resolve))
    socket.write("CONNECT 169.254.169.254:443 HTTP/1.1\r\nHost: x\r\n\r\n")
    socket.resetAndDestroy()
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(await plainStatus(url, "http://www.youtube.com/")).toBe(200)
  })

  it("resolves close once its sockets are gone", async () => {
    const { url, agent, close } = await proxy()
    await fetch("https://www.youtube.com/", { dispatcher: agent })

    await close()

    await expect(plainStatus(url, "http://www.youtube.com/")).rejects.toThrow()
  })
})
