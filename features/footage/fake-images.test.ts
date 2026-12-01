import { describe, expect, it } from "vitest"

import { FakeImageGenerator } from "./fake-images"
import { fakeJpeg } from "./fake-jpeg"

describe("FakeImageGenerator", () => {
  it("returns a cached JPEG per size", async () => {
    const jpeg = await new FakeImageGenerator().generate("a sunset")
    expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8")
    expect(await fakeJpeg(1536, 1024)).toBe(jpeg)
  })

  it("fails on a prompt that asks for it", async () => {
    await expect(
      new FakeImageGenerator().generate("fail")
    ).rejects.toMatchObject({ code: "EXTERNAL" })
  })
})
