import "server-only"

import { createHmac, timingSafeEqual } from "node:crypto"

import { getEnv } from "@/lib/env"
import { AppError } from "@/lib/errors"

type RelayClaim = { userId: string; exp: number }

const TTL_MS = 12 * 60 * 60 * 1000

const unauthorized = () =>
  new AppError("UNAUTHORIZED", "Sign in to Nimbus again")

function sign(payload: string) {
  return createHmac("sha256", getEnv().NIMBUS_SECRET_KEY)
    .update("relay.")
    .update(payload)
    .digest()
}

export function signRelayToken(userId: string, now = Date.now()) {
  const claim: RelayClaim = { userId, exp: now + TTL_MS }
  const payload = Buffer.from(JSON.stringify(claim)).toString("base64url")
  return `${payload}.${sign(payload).toString("base64url")}`
}

export function verifyRelayToken(token: string, now = Date.now()) {
  const [payload, signature, ...rest] = token.split(".")
  if (!payload || !signature || rest.length > 0) throw unauthorized()
  const expected = sign(payload)
  const given = Buffer.from(signature, "base64url")
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw unauthorized()
  }
  const claim = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8")
  ) as RelayClaim
  if (typeof claim.userId !== "string" || !(claim.exp >= now)) {
    throw unauthorized()
  }
  return { userId: claim.userId }
}
