import "server-only"

import { generateKeyPairSync, randomBytes } from "node:crypto"
import http from "node:http"
import type { AddressInfo, Socket } from "node:net"
import tls from "node:tls"
import forge from "node-forge"

import type { Logger } from "@/lib/logger"

import type { RelayRequest, RelayResponse } from "./schema"

export const RELAY_HOSTS = {
  withSubdomains: ["youtube.com", "googlevideo.com", "ytimg.com"],
  exact: ["youtubei.googleapis.com"],
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
])

export function isRelayHost(host: string) {
  const name = host.toLowerCase().replace(/\.$/, "")
  return (
    RELAY_HOSTS.exact.includes(name) ||
    RELAY_HOSTS.withSubdomains.some(
      (domain) => name === domain || name.endsWith(`.${domain}`)
    )
  )
}

type Options = {
  allowHost: (host: string) => boolean
  perform: (
    request: RelayRequest,
    signal: AbortSignal
  ) => Promise<RelayResponse>
  signal: AbortSignal
  logger?: Pick<Logger, "warn">
}

export async function startRelayProxy({
  allowHost,
  perform,
  signal,
  logger,
}: Options) {
  const certificates = leafCertificates()
  const sockets = new Set<Socket>()
  const tunnelHosts = new WeakMap<Socket, string>()

  const relay = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: string
  ) => {
    const aborted = new AbortController()
    res.on("close", () => {
      if (!res.writableFinished) aborted.abort()
    })
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const response = await perform(
        {
          method: req.method ?? "GET",
          url,
          headers: forwardable(req.headers),
          body: chunks.length ? Buffer.concat(chunks).toString("base64") : null,
        },
        AbortSignal.any([signal, aborted.signal])
      )
      const body = Buffer.from(response.body, "base64")
      res.writeHead(response.status, {
        ...Object.fromEntries(
          Object.entries(response.headers).filter(
            ([name]) =>
              !HOP_BY_HOP.has(name.toLowerCase()) &&
              name.toLowerCase() !== "content-encoding"
          )
        ),
        "content-length": body.length,
      })
      res.end(body)
    } catch (error) {
      logger?.warn(
        { err: error, host: URL.parse(url)?.host },
        "relayed request failed"
      )
      if (res.headersSent) res.destroy()
      else res.writeHead(502, { "content-length": 0 }).end()
    }
  }

  const tunnelled = http.createServer((req, res) => {
    const host = tunnelHosts.get(req.socket)
    const target = req.url ?? ""
    const url =
      target.startsWith("/") && !target.startsWith("//")
        ? URL.parse(target, `https://${host}`)
        : null
    if (!host || url?.protocol !== "https:" || url.hostname !== host) {
      return forbid(res)
    }
    void relay(req, res, url.href)
  })

  const server = http.createServer((req, res) => {
    const url = URL.parse(req.url ?? "")
    if (
      !url ||
      url.protocol !== "http:" ||
      url.port ||
      !allowHost(url.hostname)
    ) {
      return forbid(res)
    }
    void relay(req, res, url.href)
  })

  server.on("connection", (socket: Socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  server.on(
    "connect",
    (req: http.IncomingMessage, socket: Socket, head: Buffer) => {
      socket.on("error", () => socket.destroy())
      const target = URL.parse(`http://${req.url ?? ""}`)
      if (!target || target.port !== "443" || !allowHost(target.hostname)) {
        socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        return
      }
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      if (head.length) socket.unshift(head)
      const secure = new tls.TLSSocket(socket, {
        isServer: true,
        secureContext: certificates.contextFor(target.hostname),
      })
      secure.on("error", () => socket.destroy())
      tunnelHosts.set(secure, target.hostname)
      tunnelled.emit("connection", secure)
    }
  )

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })

  const { port } = server.address() as AddressInfo
  let closing: Promise<void> | undefined
  const onAbort = () => void close()
  const close = () => {
    closing ??= new Promise<void>((resolve) => {
      signal.removeEventListener("abort", onAbort)
      server.close(() => resolve())
      for (const socket of sockets) socket.destroy()
    })
    return closing
  }
  signal.addEventListener("abort", onAbort, { once: true })
  if (signal.aborted) await close()

  return { url: `http://127.0.0.1:${port}`, close }
}

function forbid(res: http.ServerResponse) {
  res.writeHead(403, { "content-length": 0 }).end()
}

function forwardable(headers: http.IncomingHttpHeaders) {
  const named = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
  )
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || named.has(name)) continue
    forwarded[name] = Array.isArray(value) ? value.join(", ") : value
  }
  return forwarded
}

function leafCertificates() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  })
  const signingKey = forge.pki.privateKeyFromPem(privateKey)
  const contexts = new Map<string, tls.SecureContext>()

  return {
    contextFor(host: string) {
      let context = contexts.get(host)
      if (!context) {
        const cert = forge.pki.createCertificate()
        cert.publicKey = forge.pki.publicKeyFromPem(publicKey)
        cert.serialNumber = `01${randomBytes(15).toString("hex")}`
        cert.validity.notBefore = new Date(Date.now() - 3_600_000)
        cert.validity.notAfter = new Date(Date.now() + 7 * 86_400_000)
        const subject = [{ name: "commonName", value: host }]
        cert.setSubject(subject)
        cert.setIssuer(subject)
        cert.setExtensions([
          { name: "subjectAltName", altNames: [{ type: 2, value: host }] },
        ])
        cert.sign(signingKey, forge.md.sha256.create())
        context = tls.createSecureContext({
          key: privateKey,
          cert: forge.pki.certificateToPem(cert),
        })
        contexts.set(host, context)
      }
      return context
    },
  }
}
