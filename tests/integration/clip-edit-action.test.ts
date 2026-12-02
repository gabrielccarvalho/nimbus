import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { textOverlaySchema } from "@/features/captions/overlay"
import { updateClipAction } from "@/features/clips/actions"
import { clipRepository } from "@/features/clips/repository"
import { FILL_LAYOUT } from "@/features/layout/schema"
import { audioMixSchema, DEFAULT_AUDIO_MIX } from "@/features/music/schema"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { user } from "@/lib/db/schema"

import { createTestEnv, type TestEnv } from "../utils/test-env"

const signedIn: { user: { id: string; name: string } | null } = { user: null }

vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock("@/features/accounts/auth", () => ({
  getAuth: () => ({
    api: {
      getSession: async () =>
        signedIn.user && { user: signedIn.user, session: {} },
    },
  }),
}))

let env: TestEnv

beforeEach(async () => {
  env = await createTestEnv()
})
afterEach(() => env.cleanup())

async function seed() {
  const id = crypto.randomUUID()
  const owner = { id, name: "Owner", email: `${id}@example.com` }
  await env.db.insert(user).values(owner)
  const workspace = await accountRepository(env.db).createPersonalWorkspace(
    owner
  )
  const project = await projectRepository(env.db).create({
    name: "Stream",
    workspaceId: workspace.id,
    settings: defaultProjectSettings,
  })
  await assetRepository(env.db).create({
    projectId: project.id,
    kind: "source",
    storageKey: `projects/${project.id}/source.mp4`,
    mime: "video/mp4",
    durationMs: 60_000,
  })
  const [clip] = await clipRepository(env.db).addCandidates(project.id, [
    { startMs: 1_000, endMs: 20_000, title: "Clip" },
  ])
  signedIn.user = owner
  return { project, clip: clip! }
}

describe("updateClipAction", () => {
  it("returns the effects as stored, so the editor can show them", async () => {
    const { project, clip } = await seed()
    const result = await updateClipAction(project.id, clip.id, {
      startMs: 1_000,
      endMs: 20_000,
      title: "Clip",
      hook: "",
      captionOverrides: { pages: [] },
      layout: FILL_LAYOUT,
      version: 0,
      effects: {
        edited: true,
        events: [
          { kind: "focus", target: "game", startMs: 0, endMs: 2_000 },
          { kind: "shake", intensity: "light", startMs: 5_000, endMs: 5_500 },
        ],
      },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.effects).toEqual({
      edited: true,
      events: [
        {
          kind: "focus",
          target: "game",
          startMs: 1_000,
          endMs: 2_000,
          lane: 0,
        },
        {
          kind: "shake",
          intensity: "light",
          startMs: 5_000,
          endMs: 5_500,
          lane: 0,
        },
      ],
    })
  })

  it("rejects on-screen text over 80 characters and music louder than 0 dB", async () => {
    const { project, clip } = await seed()
    const base = {
      startMs: 1_000,
      endMs: 20_000,
      title: "Clip",
      hook: "",
      captionOverrides: { pages: [] },
      layout: FILL_LAYOUT,
      version: 0,
    }
    const textOverlay = {
      text: "a".repeat(81),
      position: "top",
      startMs: 0,
      endMs: 3000,
    }
    const audioMix = {
      ...DEFAULT_AUDIO_MIX,
      music: [{ trackId: "t1", startMs: 0, endMs: 5000, db: 3 }],
    }
    const cases = [
      {
        payload: { textOverlays: [textOverlay] },
        message:
          textOverlaySchema.safeParse(textOverlay).error?.issues[0]?.message,
      },
      {
        payload: { audioMix },
        message: audioMixSchema.safeParse(audioMix).error?.issues[0]?.message,
      },
    ]
    for (const { payload, message } of cases) {
      expect(message).toBeDefined()
      const result = await updateClipAction(project.id, clip.id, {
        ...base,
        ...payload,
      })
      expect(result).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", message },
      })
    }
    expect(await clipRepository(env.db).getOrThrow(clip.id)).toMatchObject({
      audioMix: null,
      textOverlays: [],
    })
  })
})

describe("updateClipAction versions", () => {
  const edit = {
    startMs: 1_000,
    endMs: 20_000,
    title: "Clip",
    hook: "",
    captionOverrides: { pages: [] },
    layout: FILL_LAYOUT,
  }

  it("saves back to back from the version each save returns", async () => {
    const { project, clip } = await seed()
    expect(clip.version).toBe(0)
    const first = await updateClipAction(project.id, clip.id, {
      ...edit,
      title: "One",
      version: 0,
    })
    expect(first).toMatchObject({ ok: true, value: { version: 1 } })
    const second = await updateClipAction(project.id, clip.id, {
      ...edit,
      title: "Two",
      version: 1,
    })
    expect(second).toMatchObject({ ok: true, value: { version: 2 } })
    expect(await clipRepository(env.db).get(clip.id)).toMatchObject({
      title: "Two",
      version: 2,
    })
  })

  it("refuses a save made from a version that changed since", async () => {
    const { project, clip } = await seed()
    await updateClipAction(project.id, clip.id, { ...edit, version: 0 })
    const stale = await updateClipAction(project.id, clip.id, {
      ...edit,
      title: "Stale",
      version: 0,
    })
    expect(stale).toEqual({
      ok: false,
      error: {
        code: "STALE",
        message:
          "This clip changed since you opened it. Reload to keep editing.",
      },
    })
    expect((await clipRepository(env.db).get(clip.id))?.title).toBe("Clip")
  })

  it("refuses a save that doesn't name its version", async () => {
    const { project, clip } = await seed()
    expect(await updateClipAction(project.id, clip.id, edit)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    })
  })

  it("keeps the version when only the status changes", async () => {
    const { project, clip } = await seed()
    await clipRepository(env.db).setStatus([clip.id], "approved")
    const saved = await updateClipAction(project.id, clip.id, {
      ...edit,
      version: 0,
    })
    expect(saved.ok).toBe(true)
  })
})
