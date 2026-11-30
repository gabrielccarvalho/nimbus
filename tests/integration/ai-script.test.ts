import { and, eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod } from "@/features/accounts/schema"
import {
  backToAnglesAction,
  chooseAngleAction,
  saveScriptAction,
  setVoiceAction,
  startAiVideoAction,
} from "@/features/ai/actions"
import { FakeWriter } from "@/features/ai/fake-writer"
import { aiRepository } from "@/features/ai/repository"
import type { Scene } from "@/features/ai/schema"
import { lengthVerdict, mergeScenes, scriptMs } from "@/features/ai/script"
import {
  backToAngles,
  chooseAngle,
  createAiProject,
  saveScript,
  setVoice,
  startAiVideo,
} from "@/features/ai/service"
import { jobQueue } from "@/features/jobs/queue"
import { onJobFinalFailure } from "@/features/pipeline/handlers"
import { projectRepository } from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import { cancelProject, retryProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import { FakeVoiceSynth } from "@/features/voice/fake"
import type { Db } from "@/lib/db"
import { account, aiScripts, jobs, user, workspaces } from "@/lib/db/schema"
import { AppError } from "@/lib/errors"
import { resetEnvCache } from "@/lib/env"

import { runJobs, testWorker } from "../utils/pipeline"
import { createTestEnv, type TestEnv } from "../utils/test-env"
import { testViewer } from "../utils/viewer"

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
vi.mock(
  "@/features/accounts/session",
  async () => (await import("../utils/viewer")).sessionMock
)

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
  })
  db = env.db
  const ctx = await seed()
  workspaceId = ctx.workspaceId
  ;({ projectId } = await createAiProject(db, brief, ctx))
  await runJobs(db, ["research"])
})
afterEach(() => {
  vi.restoreAllMocks()
  testViewer.workspaceId = null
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

async function writeScript(index = 0) {
  await chooseAngle(db, projectId, index)
  await runJobs(db, ["write_script"])
  return (await aiRepository(db).latestScript(projectId))!
}

const VOICE_DOWN = "ElevenLabs didn't answer. Retry in a few minutes."

function failVoicing() {
  vi.spyOn(FakeVoiceSynth.prototype, "synthesize").mockRejectedValue(
    new AppError("EXTERNAL", VOICE_DOWN, { retryable: false })
  )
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

describe("AI video script", () => {
  it("writes a script from the picked angle", async () => {
    const script = vi.spyOn(FakeWriter.prototype, "script")
    await chooseAngle(db, projectId, 1)
    expect(await status()).toBe("scripting")
    await runJobs(db, ["write_script"])
    const research = await aiRepository(db).getResearch(projectId)
    const written = await aiRepository(db).latestScript(projectId)
    expect(await status()).toBe("awaiting_script")
    expect(research!.chosenAngle).toBe(1)
    expect(script.mock.calls[0]![0]).toMatchObject({
      angle: research!.angles[1],
      outliers: research!.outliers.filter((outlier) =>
        research!.angles[1]!.evidence.includes(outlier.videoId)
      ),
    })
    expect(written).toMatchObject({
      origin: "claude",
      angleIndex: 1,
      version: 1,
    })
    expect(new Set(written!.scenes.map((scene) => scene.id)).size).toBe(
      written!.scenes.length
    )
    expect(lengthVerdict(scriptMs(written!.scenes, "en"), 5 * 60_000)).toBe(
      "on_target"
    )
  })

  it("refuses an angle that isn't on the list", async () => {
    for (const index of [3, -1, 1.5]) {
      await expect(chooseAngle(db, projectId, index)).rejects.toMatchObject({
        code: "VALIDATION",
        message: "Pick an angle first",
      })
    }
    expect(await status()).toBe("awaiting_angle")
  })

  it("collapses a burst of edits into one row with a new version each save", async () => {
    const written = await writeScript()
    const edited = [
      { ...written.scenes[0]!, narration: "A new opening line" },
      ...written.scenes.slice(1),
    ]
    const first = await saveScript(db, projectId, edited, written.version)
    const second = await saveScript(
      db,
      projectId,
      edited.slice(1),
      first.version
    )
    expect(first.version).toBe(2)
    expect(second.version).toBe(3)
    expect(Number.isNaN(Date.parse(second.savedAt))).toBe(false)
    const latest = await aiRepository(db).latestScript(projectId)
    expect(latest).toMatchObject({ origin: "edit", version: 3 })
    expect(latest!.scenes).toHaveLength(written.scenes.length - 1)
    const rows = await db
      .select({ origin: aiScripts.origin })
      .from(aiScripts)
      .where(eq(aiScripts.projectId, projectId))
    expect(rows.map((row) => row.origin).sort()).toEqual(["claude", "edit"])
  })

  it("refuses the second of two saves from the same version", async () => {
    const written = await writeScript()
    const { version } = await saveScript(
      db,
      projectId,
      written.scenes.slice(1),
      written.version
    )
    await saveScript(db, projectId, written.scenes.slice(2), version)
    await expect(
      saveScript(db, projectId, written.scenes.slice(3), version)
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(
      (await aiRepository(db).latestScript(projectId))!.scenes
    ).toHaveLength(written.scenes.length - 2)
  })

  it("says which scene a merge made too long", async () => {
    const written = await writeScript()
    const long = scenesOf([words(70), words(70)])
    const { version } = await saveScript(db, projectId, long, written.version)
    await expect(
      saveScript(db, projectId, mergeScenes(long, 0), version)
    ).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Scene 1's narration is over 600 characters. Split the scene.",
    })
    testViewer.workspaceId = workspaceId
    const visual = written.scenes.map((scene) => ({
      ...scene,
      visual: "v".repeat(301),
    }))
    expect(await saveScriptAction(projectId, visual, version)).toMatchObject({
      ok: false,
      error: {
        code: "VALIDATION",
        message: "Scene 1's visual is over 300 characters. Shorten it.",
      },
    })
  })

  it("refuses a save from a tab that missed a newer version", async () => {
    const first = await writeScript()
    await backToAngles(db, projectId)
    const second = await writeScript(1)
    await expect(
      saveScript(db, projectId, first.scenes, first.version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "This script changed since you opened it. Reload to see the latest.",
    })
    expect(await aiRepository(db).latestScript(projectId)).toMatchObject({
      id: second.id,
      origin: "claude",
    })
  })

  it("refuses Go on a version the viewer didn't see", async () => {
    const written = await writeScript()
    await saveScript(db, projectId, written.scenes.slice(1), written.version)
    await expect(
      startAiVideo(db, projectId, written.version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "This script changed since you opened it. Reload to see the latest.",
    })
    expect(await status()).toBe("awaiting_script")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("refuses Go on an edit another tab saved over", async () => {
    const written = await writeScript()
    const { version } = await saveScript(
      db,
      projectId,
      written.scenes.slice(1),
      written.version
    )
    await saveScript(db, projectId, written.scenes.slice(2), version)
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(await status()).toBe("awaiting_script")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("goes after a burst of edits on the version it saved", async () => {
    const written = await writeScript()
    let version = written.version
    for (const count of [3, 2, 1]) {
      ;({ version } = await saveScript(
        db,
        projectId,
        written.scenes.slice(count),
        version
      ))
    }
    await startAiVideo(db, projectId, version)
    expect(await status()).toBe("voicing")
    expect(await aiRepository(db).chargedScript(projectId)).toMatchObject({
      version: 4,
      origin: "edit",
    })
  })

  it("says why the script can't change in each state", async () => {
    const { scenes, version } = await writeScript()
    await backToAngles(db, projectId)
    await expect(
      saveScript(db, projectId, scenes, version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This video is back at the angles. Pick one to write a script.",
    })
    await chooseAngle(db, projectId, 0)
    await expect(
      saveScript(db, projectId, scenes, version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Claude is writing a new script. Wait for it to finish.",
    })
  })

  it("names the scene for every field over its limit", async () => {
    const { version } = await writeScript()
    const [scene] = scenesOf(["One line"])
    const cases: [Partial<Scene>, string][] = [
      [
        { onScreenText: "t".repeat(81) },
        "Scene 2's on-screen text is over 80 characters. Shorten it.",
      ],
      [
        { searchTerms: ["a", "b", "c", "d", "e", "f"] },
        "Scene 2 has more than 5 search terms",
      ],
      [
        { searchTerms: ["t".repeat(61)] },
        "Scene 2 has a search term over 60 characters",
      ],
      [{ visual: "" }, "Scene 2 needs a visual"],
      [{ searchTerms: [] }, "Scene 2 needs a search term"],
    ]
    for (const [change, message] of cases) {
      await expect(
        saveScript(db, projectId, [scene, { ...scene!, ...change }], version)
      ).rejects.toMatchObject({ code: "VALIDATION", message })
    }
  })

  it("charges one AI video on Go and enqueues voicing", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    expect(await status()).toBe("voicing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("gives the AI video back when voicing fails, and charges again on retry", async () => {
    failVoicing()
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await runJobs(db, ["voice"])
    const failed = await projectRepository(db).getOrThrow(projectId)
    expect(failed).toMatchObject({ status: "failed", failedStep: "voicing" })
    expect(failed.error).toBe(VOICE_DOWN)
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
    await retryProject(db, projectId)
    expect(await status()).toBe("voicing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
    await runJobs(db, ["voice"])
    expect(await status()).toBe("failed")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("re-checks the plan's cap when voicing is retried", async () => {
    failVoicing()
    await db
      .update(workspaces)
      .set({ plan: "creator" })
      .where(eq(workspaces.id, workspaceId))
    const written = await writeScript()
    const { version } = await saveScript(
      db,
      projectId,
      scenesOf(Array.from({ length: 10 }, () => words(100))),
      written.version
    )
    await startAiVideo(db, projectId, version)
    await runJobs(db, ["voice"])
    expect((await projectRepository(db).getOrThrow(projectId)).error).toBe(
      VOICE_DOWN
    )
    await db
      .update(workspaces)
      .set({ plan: "free" })
      .where(eq(workspaces.id, workspaceId))
    await expect(retryProject(db, projectId)).rejects.toMatchObject({
      code: "VALIDATION",
      message:
        "The script runs about 6.7 min. Keep it between 1 and 5.5 minutes.",
    })
    expect(await status()).toBe("failed")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("charges again when sourcing is retried", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await db.delete(jobs).where(eq(jobs.projectId, projectId))
    await projectRepository(db).transition(projectId, "sourcing")
    await jobQueue(db).enqueue({ type: "source", projectId })
    await runJobs(db, ["source"])
    expect(await status()).toBe("failed")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
    await retryProject(db, projectId)
    expect(await status()).toBe("sourcing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
    const queued = await db
      .select({ type: jobs.type })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "queued")))
    expect(queued).toEqual([{ type: "source" }])
    expect(
      await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
    ).toEqual([])
  })

  it("retries sourcing without voicing on the server", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await db.delete(jobs).where(eq(jobs.projectId, projectId))
    await projectRepository(db).transition(projectId, "sourcing")
    await jobQueue(db).enqueue({ type: "source", projectId })
    await runJobs(db, ["source"])
    process.env.VOICE_SYNTH = "elevenlabs"
    delete process.env.ELEVENLABS_API_KEY
    resetEnvCache()
    await retryProject(db, projectId)
    expect(await status()).toBe("sourcing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("refuses a voicing retry without voicing on the server, and charges nothing", async () => {
    failVoicing()
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await runJobs(db, ["voice"])
    process.env.VOICE_SYNTH = "elevenlabs"
    delete process.env.ELEVENLABS_API_KEY
    resetEnvCache()
    await expect(retryProject(db, projectId)).rejects.toMatchObject({
      code: "DEPENDENCY_MISSING",
      message: "Voicing isn't available on this server yet",
    })
    expect(await status()).toBe("failed")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("keeps the AI video when voicing fails after a cancel", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    const [voice] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
    await cancelProject(db, projectId)
    await onJobFinalFailure(db, voice!, new AppError("EXTERNAL", "boom"))
    expect(await status()).toBe("cancelled")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("gives the AI video back when the voicing worker died on its last attempt", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await db
      .update(jobs)
      .set({
        status: "running",
        attempts: 3,
        leasedUntil: new Date(Date.now() - 60_000),
      })
      .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
    await testWorker(db).recover()
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "voicing",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("doesn't fail a project that moved past the job's step", async () => {
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    const [voice] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "voice")))
    await projectRepository(db).transition(projectId, "sourcing")
    await onJobFinalFailure(db, voice!, new AppError("EXTERNAL", "boom"))
    expect(await status()).toBe("sourcing")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(1)
  })

  it("fails sourcing at once and gives the AI video back", async () => {
    const written = await writeScript()
    const { version } = written
    await startAiVideo(db, projectId, version)
    await db.delete(jobs).where(eq(jobs.projectId, projectId))
    await projectRepository(db).transition(projectId, "sourcing")
    await jobQueue(db).enqueue({ type: "source", projectId })
    await runJobs(db, ["source"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "sourcing",
      error:
        "Finding footage isn't built yet. Your voiceover is saved and this AI video wasn't counted.",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
    await expect(
      saveScript(db, projectId, written.scenes, version)
    ).rejects.toMatchObject({
      message: "This script was voiced and can't change now",
    })
  })

  it("keeps the approved script after Go", async () => {
    const { scenes, version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await expect(
      saveScript(db, projectId, scenes, version)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This script was sent to voicing and can't change now",
    })
  })

  it("refuses a script past Free's 5-minute cap", async () => {
    const written = await writeScript()
    const { version } = await saveScript(
      db,
      projectId,
      scenesOf(Array.from({ length: 10 }, () => words(100))),
      written.version
    )
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      code: "VALIDATION",
      message:
        "The script runs about 6.7 min. Keep it between 1 and 5.5 minutes.",
    })
    expect(await status()).toBe("awaiting_script")
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("refuses a scene without narration on Go", async () => {
    const written = await writeScript()
    const { version } = await saveScript(
      db,
      projectId,
      [
        ...written.scenes,
        { ...written.scenes[0]!, id: "empty", narration: "" },
      ],
      written.version
    )
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Every scene needs narration",
    })
  })

  it("stops after five scripts for one video", async () => {
    for (let i = 0; i < 5; i++) {
      await writeScript(i % 3)
      await backToAngles(db, projectId)
      expect(await status()).toBe("awaiting_angle")
    }
    await expect(chooseAngle(db, projectId, 0)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "You've written 5 scripts for this video. Edit this one or start a new video.",
    })
    expect(await status()).toBe("awaiting_angle")
  })

  it("goes back to the angles only from the script", async () => {
    await expect(backToAngles(db, projectId)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
    await chooseAngle(db, projectId, 0)
    await expect(backToAngles(db, projectId)).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    })
    expect(await status()).toBe("scripting")
  })

  it("goes back to the angles for free after the script fails", async () => {
    vi.spyOn(FakeWriter.prototype, "script").mockRejectedValue(
      new AppError("EXTERNAL", "Claude is down", { retryable: false })
    )
    await chooseAngle(db, projectId, 0)
    await runJobs(db, ["write_script"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "scripting",
    })
    testViewer.workspaceId = workspaceId
    expect(await backToAnglesAction(projectId)).toMatchObject({ ok: true })
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "awaiting_angle",
      failedStep: null,
      error: null,
    })
    vi.restoreAllMocks()
    await writeScript(1)
    expect(await status()).toBe("awaiting_script")
  })

  it("cancelling the script returns to the angles", async () => {
    await chooseAngle(db, projectId, 0)
    await cancelProject(db, projectId)
    expect(await status()).toBe("awaiting_angle")
  })

  it("answers NOT_FOUND for another workspace's project", async () => {
    await writeScript()
    testViewer.workspaceId = crypto.randomUUID()
    for (const result of [
      await chooseAngleAction(projectId, 0),
      await backToAnglesAction(projectId),
      await saveScriptAction(projectId, [], 1),
      await startAiVideoAction(projectId, 1),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } })
    }
    expect(await status()).toBe("awaiting_script")
  })

  it("saves the voice before Go and refuses one off the list", async () => {
    await writeScript()
    await setVoice(db, projectId, "elara")
    expect(
      (await projectRepository(db).getOrThrow(projectId)).brief?.voice
    ).toBe("elara")
    await expect(setVoice(db, projectId, "rachel")).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Pick one of the listed voices",
    })
  })

  it("keeps the voice after Go, and lets it change after voicing fails", async () => {
    failVoicing()
    const { version } = await writeScript()
    await startAiVideo(db, projectId, version)
    await expect(setVoice(db, projectId, "elara")).rejects.toMatchObject({
      code: "CONFLICT",
      message: "The voice can only change before Go or after voicing fails",
    })
    await runJobs(db, ["voice"])
    expect((await projectRepository(db).getOrThrow(projectId)).error).toBe(
      VOICE_DOWN
    )
    await setVoice(db, projectId, "elara")
  })

  it("refuses Go without voicing on the server, and charges nothing", async () => {
    process.env.VOICE_SYNTH = "elevenlabs"
    delete process.env.ELEVENLABS_API_KEY
    resetEnvCache()
    const { version } = await writeScript()
    await expect(startAiVideo(db, projectId, version)).rejects.toMatchObject({
      code: "DEPENDENCY_MISSING",
      message: "Voicing isn't available on this server yet",
    })
    expect(await aiVideosThisMonth(db, workspaceId)).toBe(0)
  })

  it("answers NOT_FOUND when another workspace sets the voice", async () => {
    await writeScript()
    testViewer.workspaceId = crypto.randomUUID()
    expect(await setVoiceAction(projectId, "elara")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    })
  })

  it("answers NOT_FOUND for a recording's project", async () => {
    const stream = await projectRepository(db).create({
      workspaceId,
      name: "Stream",
      settings: defaultProjectSettings,
    })
    testViewer.workspaceId = workspaceId
    for (const result of [
      await chooseAngleAction(stream.id, 0),
      await backToAnglesAction(stream.id),
      await saveScriptAction(stream.id, scenesOf(["One line"]), 1),
      await startAiVideoAction(stream.id, 1),
    ]) {
      expect(result).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND", message: "AI video not found" },
      })
    }
  })

  it("runs the script steps through the actions", async () => {
    testViewer.workspaceId = workspaceId
    expect(await chooseAngleAction(projectId, 2)).toMatchObject({ ok: true })
    await runJobs(db, ["write_script"])
    const saved = await saveScriptAction(
      projectId,
      scenesOf([words(100), words(100)]),
      1
    )
    expect(saved).toMatchObject({ ok: true, value: { version: 2 } })
    expect(await saveScriptAction(projectId, [], "2")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", message: "Invalid script version" },
    })
    expect(await startAiVideoAction(projectId, 2)).toMatchObject({ ok: true })
    expect(await status()).toBe("voicing")
    expect(
      (await aiRepository(db).latestScript(projectId))!.usageEventId
    ).not.toBeNull()
  })
})
