import { and, eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod } from "@/features/accounts/schema"
import { aiRepository } from "@/features/ai/repository"
import type { Scene } from "@/features/ai/schema"
import {
  backToAngles,
  chooseAngle,
  createAiProject,
  saveScript,
  setVoice,
  startAiVideo,
} from "@/features/ai/service"
import { VOICE_CONCURRENCY } from "@/features/ai/voiceover"
import type { AssetKind } from "@/features/projects/schema"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { cancelProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import { transcriptRepository } from "@/features/transcription/repository"
import { FakeVoiceSynth } from "@/features/voice/fake"
import { silence } from "@/features/voice/timeline"
import { STOCK_VOICES } from "@/features/voice/voices"
import type { Db } from "@/lib/db"
import { account, assets, user } from "@/lib/db/schema"
import { AppError } from "@/lib/errors"
import { getStorage } from "@/lib/storage"

import { runJobs } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))

let env: TestEnv
let db: Db
let workspaceId: string
let projectId: string

const brief = { topic: "GTA 6 lore", lengthMinutes: 5, language: "en" }

async function seed() {
  const userId = crypto.randomUUID()
  await db
    .insert(user)
    .values({ id: userId, name: "Ada", email: `${userId}@example.com` })
  const workspace = await accountRepository(db).createPersonalWorkspace({
    id: userId,
    name: "Ada",
    email: `${userId}@example.com`,
  })
  const accountId = crypto.randomUUID()
  await db.insert(account).values({
    id: accountId,
    accountId: "g-1",
    providerId: "google",
    userId,
    accessToken: "token",
    refreshToken: "refresh",
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
  })
  await publishingRepository(db).upsertChannel({
    workspaceId: workspace.id,
    accountId,
    channelId: "UC-mine",
    title: "My Channel",
  })
  return { workspaceId: workspace.id, userId }
}

beforeEach(async () => {
  env = await createTestEnv({
    DOWNLOADER: "fake",
    YOUTUBE_CLIENT: "fake",
    AI_WRITER: "fake",
    VOICE_SYNTH: "fake",
  })
  db = env.db
  const ctx = await seed()
  workspaceId = ctx.workspaceId
  ;({ projectId } = await createAiProject(db, brief, ctx))
  await runJobs(db, ["research"])
})
afterEach(() => {
  vi.restoreAllMocks()
  env.cleanup()
})

async function aiVideosThisMonth(db: Db, workspaceId: string) {
  const { start, end } = usagePeriod()
  const totals = await accountRepository(db).usageTotals(
    workspaceId,
    start,
    end
  )
  return totals.aiVideos
}

function assetsOfKind(db: Db, projectId: string, kind: AssetKind) {
  return db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, kind)))
}

const status = async () =>
  (await projectRepository(db).getOrThrow(projectId)).status

const words = (count: number) =>
  Array.from({ length: count }, () => "word").join(" ")

const scenesOf = (narrations: string[]): Scene[] =>
  narrations.map((narration, i) => ({
    id: `s${i}`,
    narration,
    visual: "Gameplay",
    searchTerms: ["gta 6"],
  }))

const lettered = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${String.fromCharCode(65 + i)} ${words(15)}`
  )

async function saveAndGo(narrations: string[]) {
  const latest = (await aiRepository(db).latestScript(projectId))!
  const { version } = await saveScript(
    db,
    projectId,
    scenesOf(narrations),
    latest.version
  )
  await startAiVideo(db, projectId, version)
}

async function go(narrations = Array.from({ length: 12 }, () => words(15))) {
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  await saveAndGo(narrations)
}

describe("AI video voice", () => {
  it("voices every scene into one narration with word timings", async () => {
    await go()
    await runJobs(db, ["voice"])
    expect(await status()).toBe("sourcing")
    const voiceover = (await aiRepository(db).getVoiceover(projectId))!
    expect(voiceover).toMatchObject({
      voice: "darian",
      durationMs: 75_300,
      characters: 12 * 74,
    })
    expect(voiceover.scenes[1]).toEqual({
      sceneId: "s1",
      startMs: 6_300,
      endMs: 12_300,
    })
    const [asset] = await assetsOfKind(db, projectId, "voiceover")
    expect(asset).toMatchObject({
      mime: "audio/mp4",
      durationMs: 75_300,
      id: voiceover.assetId,
    })
    expect(await getStorage().stat(asset!.storageKey)).not.toBeNull()
    const transcript = (await transcriptRepository(db).get(projectId))!
    expect(transcript.words).toHaveLength(180)
    expect(transcript.words[15]!.startMs).toBe(6_300)
    expect(transcript.language).toBe("en")
  })

  it("asks for the brief's voice with each scene's neighbours", async () => {
    const synthesize = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    await chooseAngle(db, projectId, 0)
    await runJobs(db, ["write_script"])
    await setVoice(db, projectId, "elara")
    await saveAndGo(
      ["A one.", "B two.", "C three."].map((line) => `${line} ${words(50)}`)
    )
    await runJobs(db, ["voice"])
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceId: STOCK_VOICES.elara.elevenLabsId,
        previousText: expect.stringMatching(/^A one/),
        nextText: expect.stringMatching(/^C three/),
      })
    )
  })

  it("voices three scenes at a time", async () => {
    const real = FakeVoiceSynth.prototype.synthesize
    let running = 0
    let most = 0
    vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
      async function (this: FakeVoiceSynth, request) {
        most = Math.max(most, ++running)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running--
        return real.call(this, request)
      }
    )
    await go()
    await runJobs(db, ["voice"])
    expect(most).toBe(VOICE_CONCURRENCY)
    expect(await status()).toBe("sourcing")
  })

  it("moves on to the footage stub, which gives the AI video back and keeps the narration", async () => {
    await go()
    await runJobs(db, ["voice", "source"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "sourcing",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
    expect(await aiRepository(db).getVoiceover(projectId)).toBeDefined()
  })

  it("names the scene ElevenLabs couldn't voice, and gives the AI video back", async () => {
    vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
      async (request) => {
        if (request.text.startsWith("C"))
          throw new AppError(
            "VALIDATION",
            "ElevenLabs couldn't voice this text"
          )
        return { pcm: silence(1_000), alignment: null }
      }
    )
    await go(lettered(12))
    await runJobs(db, ["voice"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "voicing",
      error: "ElevenLabs couldn't voice scene 3",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("saves nothing when a cancel lands as voicing ends", async () => {
    const real = FakeVoiceSynth.prototype.synthesize
    vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
      async function (this: FakeVoiceSynth, request) {
        if (request.nextText === undefined) await cancelProject(db, projectId)
        return real.call(this, request)
      }
    )
    await go()
    await runJobs(db, ["voice"])
    expect(await status()).toBe("cancelled")
    expect(await aiRepository(db).getVoiceover(projectId)).toBeUndefined()
    expect(await assetsOfKind(db, projectId, "voiceover")).toEqual([])
    expect(await transcriptRepository(db).get(projectId)).toBeUndefined()
    expect(
      (await getStorage().list(`projects/${projectId}/`)).filter((k) =>
        k.endsWith(".m4a")
      )
    ).toEqual([])
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("replaces the narration when a new script is voiced", async () => {
    await go()
    await runJobs(db, ["voice", "source"])
    const first = (await aiRepository(db).getVoiceover(projectId))!
    const firstKey = (await assetRepository(db).get(first.assetId))!.storageKey
    await backToAngles(db, projectId)
    await go()
    await runJobs(db, ["voice"])
    const second = (await aiRepository(db).getVoiceover(projectId))!
    expect(second.scriptId).toBe(
      (await aiRepository(db).latestScript(projectId))!.id
    )
    expect(await assetsOfKind(db, projectId, "voiceover")).toHaveLength(1)
    expect(await getStorage().stat(firstKey)).toBeNull()
  })
})
