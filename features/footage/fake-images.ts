import "server-only"

import { AppError } from "@/lib/errors"

import { fakeJpeg } from "./fake-jpeg"
import type { ImageGenerator } from "./images"

export class FakeImageGenerator implements ImageGenerator {
  readonly id = "fake"

  async generate(prompt: string) {
    if (prompt.includes("fail")) {
      throw new AppError("EXTERNAL", "The image generator failed")
    }
    return fakeJpeg(1536, 1024)
  }
}
