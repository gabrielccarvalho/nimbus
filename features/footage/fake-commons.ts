import "server-only"

import { writeFile } from "node:fs/promises"

import type { CommonsFile, CommonsLibrary } from "./commons"
import { fakeJpeg } from "./fake-jpeg"

const NO_COMMONS = "nocommons"

function fakeFile(n: number): CommonsFile {
  return {
    pageId: 900_000 + n,
    title: `File:Fake lighthouse ${n}.jpg`,
    pageUrl: `https://commons.wikimedia.org/wiki/File:Fake_lighthouse_${n}.jpg`,
    previewUrl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fa/Fake_lighthouse_${n}.jpg/330px-Fake_lighthouse_${n}.jpg`,
    licence: {
      name: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0",
    },
    artist: {
      name: "Fake author",
      url: "https://commons.wikimedia.org/wiki/User:Fake_author",
    },
  }
}

export class FakeCommons implements CommonsLibrary {
  async search(term: string) {
    return term.includes(NO_COMMONS) ? [] : [1, 2].map(fakeFile)
  }

  async fileUrl(title: string) {
    const name = title.replace(/^File:/, "").replaceAll(" ", "_")
    return `https://upload.wikimedia.org/wikipedia/commons/f/fa/${name}`
  }

  async download(_fileUrl: string, file: string) {
    await writeFile(file, await fakeJpeg(1920, 1080))
  }
}
