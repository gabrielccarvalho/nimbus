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
  GO_CAP_MESSAGE,
  setVoice,
  startAiVideo,
} from "@/features/ai/service"
import { VOICE_CONCURRENCY } from "@/features/ai/voiceover"
import type { AssetKind } from "@/features/projects/schema"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { cancelProject, retryProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import { transcriptRepository } from "@/features/transcription/repository"
import { FakeVoiceSynth } from "@/features/voice/fake"
import { silence } from "@/features/voice/timeline"
import { STOCK_VOICES } from "@/features/voice/voices"
import type { Db } from "@/lib/db"
import { account, aiVoiceovers, assets, projects, user } from "@/lib/db/schema"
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

const twelveScenes = () => Array.from({ length: 12 }, () => words(15))

const latestScript = async () =>
  (await aiRepository(db).latestScript(projectId))!

async function writeScript(narrations = twelveScenes()) {
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  await saveScript(
    db,
    projectId,
    scenesOf(narrations),
    (await latestScript()).version
  )
  return latestScript()
}

async function voiceToSourcing() {
  const script = await writeScript()
  await startAiVideo(db, projectId, script.version)
  await runJobs(db, ["voice"])
  return script
}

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

async function go(narrations = twelveScenes()) {
  const script = await writeScript(narrations)
  await startAiVideo(db, projectId, script.version)
  return script
}

describe("AI video voice", () => {
  it("voices every scene into one narration with word timings", async () => {
    const { id: scriptId } = await go()
    await runJobs(db, ["voice"])
    expect(await status()).toBe("sourcing")
    const voiceover = (await aiRepository(db).voiceoverFor(
      projectId,
      scriptId
    ))!
    expect(voiceover).toMatchObject({
      voice: "george",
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
    expect(asset!.storageKey).toMatch(
      /^projects\/[\w-]+\/media\/voiceover-\d+\.m4a$/
    )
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
    await setVoice(db, projectId, "alice")
    await saveAndGo(
      ["A one.", "B two.", "C three."].map((line) => `${line} ${words(50)}`)
    )
    await runJobs(db, ["voice"])
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceId: STOCK_VOICES.alice.elevenLabsId,
        previousText: expect.stringMatching(/^A one/),
        nextText: expect.stringMatching(/^C three/),
      })
    )
  })

  it("voices a brief saved with a retired voice in the default one", async () => {
    const synthesize = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    await db
      .update(projects)
      .set({ brief: { ...brief, voice: "elara" } as never })
      .where(eq(projects.id, projectId))
    const { id: scriptId } = await go()
    await runJobs(db, ["voice"])
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ voiceId: STOCK_VOICES.george.elevenLabsId })
    )
    expect(
      await aiRepository(db).voiceoverFor(projectId, scriptId)
    ).toMatchObject({ voice: "george" })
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

  it("moves on to finding footage and keeps the narration", async () => {
    const { id: scriptId } = await go()
    await runJobs(db, ["voice", "source"])
    expect(await status()).toBe("composing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
    expect(
      await aiRepository(db).voiceoverFor(projectId, scriptId)
    ).toBeDefined()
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
    const { id: scriptId } = await go()
    await runJobs(db, ["voice"])
    expect(await status()).toBe("awaiting_script")
    expect(
      await aiRepository(db).voiceoverFor(projectId, scriptId)
    ).toBeUndefined()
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
    const { id: firstId } = await go()
    await runJobs(db, ["voice"])
    const first = (await aiRepository(db).voiceoverFor(projectId, firstId))!
    const firstKey = (await assetRepository(db).get(first.assetId))!.storageKey
    await cancelProject(db, projectId)
    await backToAngles(db, projectId)
    const { id: secondId } = await go()
    await runJobs(db, ["voice"])
    expect(
      await aiRepository(db).voiceoverFor(projectId, secondId)
    ).toBeDefined()
    expect(
      await aiRepository(db).voiceoverFor(projectId, firstId)
    ).toBeUndefined()
    expect(await assetsOfKind(db, projectId, "voiceover")).toHaveLength(1)
    expect(await getStorage().stat(firstKey)).toBeNull()
  })

  it("cancels voicing back to the script and keeps the AI video for the next Go", async () => {
    const first = await writeScript()
    await startAiVideo(db, projectId, first.version)
    await cancelProject(db, projectId)
    expect(await status()).toBe("awaiting_script")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)

    await startAiVideo(db, projectId, first.version)
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)

    await cancelProject(db, projectId)
    const edited = await saveScript(
      db,
      projectId,
      scenesOf(lettered(12)),
      first.version
    )
    await startAiVideo(db, projectId, edited.version)
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
    const ai = aiRepository(db)
    expect((await ai.latestScript(projectId))!.usageEventId).not.toBeNull()
    expect((await ai.getScript(projectId, first.id))!.usageEventId).toBeNull()
  })

  it("resumes a cancelled sourcing without voicing again", async () => {
    const script = await voiceToSourcing()
    const before = await aiRepository(db).voiceoverFor(projectId, script.id)
    await cancelProject(db, projectId)
    const synth = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    await startAiVideo(db, projectId, script.version)
    await runJobs(db, ["voice"])
    expect(synth).not.toHaveBeenCalled()
    expect(await aiRepository(db).voiceoverFor(projectId, script.id)).toEqual(
      before
    )
    expect(await status()).toBe("sourcing")
  })

  it("voices again when the voice changed after a cancel", async () => {
    const script = await voiceToSourcing()
    await cancelProject(db, projectId)
    await setVoice(db, projectId, "alice")
    await startAiVideo(db, projectId, script.version)
    await runJobs(db, ["voice"])
    expect(
      (await aiRepository(db).voiceoverFor(projectId, script.id))!.voice
    ).toBe("alice")
  })

  it("refuses a fourth Go on one video", async () => {
    const variant = (take: number) =>
      scenesOf(Array.from({ length: 12 }, () => `${take} ${words(15)}`))
    await chooseAngle(db, projectId, 0)
    await runJobs(db, ["write_script"])
    for (let take = 0; take < 3; take++) {
      const saved = await saveScript(
        db,
        projectId,
        variant(take),
        (await latestScript()).version
      )
      await startAiVideo(db, projectId, saved.version)
      await cancelProject(db, projectId)
    }
    const saved = await saveScript(
      db,
      projectId,
      variant(3),
      (await latestScript()).version
    )
    await expect(
      startAiVideo(db, projectId, saved.version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "You've pressed Go 3 times on this video. Start a new video to make another.",
    })
    expect(await status()).toBe("awaiting_script")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("refuses a sourcing retry whose narration is missing", async () => {
    await voiceToSourcing()
    await db.delete(aiVoiceovers).where(eq(aiVoiceovers.projectId, projectId))
    await runJobs(db, ["source"])
    await expect(retryProject(db, projectId)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "The narration is missing for this script",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("counts a resumed Go towards the cap when the voice keeps changing", async () => {
    const script = await voiceToSourcing()
    for (const voice of ["alice", "george"] as const) {
      await cancelProject(db, projectId)
      await setVoice(db, projectId, voice)
      await startAiVideo(db, projectId, script.version)
      await runJobs(db, ["voice"])
    }
    await cancelProject(db, projectId)
    await setVoice(db, projectId, "alice")
    await expect(
      startAiVideo(db, projectId, script.version)
    ).rejects.toMatchObject({ code: "CONFLICT", message: GO_CAP_MESSAGE })
    expect(await status()).toBe("awaiting_script")
  })

  it("counts a Go cancelled mid-voicing towards the cap", async () => {
    const script = await writeScript()
    for (let take = 0; take < 3; take++) {
      await startAiVideo(db, projectId, script.version)
      await cancelProject(db, projectId)
    }
    await expect(
      startAiVideo(db, projectId, script.version)
    ).rejects.toMatchObject({ code: "CONFLICT", message: GO_CAP_MESSAGE })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("counts a refunded Go towards the cap", async () => {
    await writeScript()
    vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockRejectedValue(
      new AppError("EXTERNAL", "down", { retryable: false })
    )
    for (let take = 0; take < 3; take++) {
      await startAiVideo(db, projectId, (await latestScript()).version)
      await runJobs(db, ["voice"])
      await backToAngles(db, projectId)
      await chooseAngle(db, projectId, 0)
      await runJobs(db, ["write_script"])
      await saveScript(
        db,
        projectId,
        scenesOf(twelveScenes()),
        (await latestScript()).version
      )
    }
    await expect(
      startAiVideo(db, projectId, (await latestScript()).version)
    ).rejects.toMatchObject({ code: "CONFLICT", message: GO_CAP_MESSAGE })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("keeps an old voicing from landing after a cancel and a new Go", async () => {
    const real = FakeVoiceSynth.prototype.synthesize
    let raced = false
    vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockImplementation(
      async function (this: FakeVoiceSynth, request) {
        if (!raced && request.nextText === undefined) {
          raced = true
          await cancelProject(db, projectId)
          await saveScript(
            db,
            projectId,
            scenesOf(lettered(12)),
            (await latestScript()).version
          )
          await startAiVideo(db, projectId, (await latestScript()).version)
        }
        return real.call(this, request)
      }
    )
    const first = await go()
    await runJobs(db, ["voice"])
    const second = await latestScript()
    expect(second.id).not.toBe(first.id)
    expect(
      await aiRepository(db).voiceoverFor(projectId, first.id)
    ).toBeUndefined()
    expect(
      await aiRepository(db).voiceoverFor(projectId, second.id)
    ).toBeDefined()
    expect(await status()).toBe("sourcing")
  })
})
