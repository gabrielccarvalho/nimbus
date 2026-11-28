import { describe, expect, it } from "vitest"

import { signRelayToken, verifyRelayToken } from "./token"

describe("relay tokens", () => {
  it("round-trips the user", () => {
    expect(verifyRelayToken(signRelayToken("u1", 1_000), 2_000)).toEqual({
      userId: "u1",
    })
  })

  it("rejects an expired token", () => {
    const token = signRelayToken("u1", 1_000)
    expect(() => verifyRelayToken(token, 1_000 + 12 * 3_600_000 + 1)).toThrow(
      "Sign in to Nimbus again"
    )
  })

  it("rejects a tampered payload", () => {
    const [, signature] = signRelayToken("u1", 1_000).split(".")
    const forged = Buffer.from(
      JSON.stringify({ userId: "u2", exp: 10 ** 15 })
    ).toString("base64url")
    expect(() => verifyRelayToken(`${forged}.${signature}`, 2_000)).toThrow(
      "Sign in to Nimbus again"
    )
  })
})
