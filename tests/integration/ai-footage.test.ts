import { readFile } from "node:fs/promises"
import path from "node:path"

import { and, eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { accountRepository } from "@/features/accounts/repository"
import { usagePeriod } from "@/features/accounts/schema"
import { aiRepository } from "@/features/ai/repository"
import type { Scene } from "@/features/ai/schema"
import {
  aiProjectOrThrow,
  chooseAngle,
  createAiProject,
  saveScript,
  startAiVideo,
} from "@/features/ai/service"
import { partsDuration } from "@/features/clips/parts"
import { clipRepository } from "@/features/clips/repository"
import { getDownloader } from "@/features/downloads"
import { FakeDownloader } from "@/features/downloads/fake"
import { createBudget } from "@/features/footage/budget"
import { FOOTAGE } from "@/features/footage/config"
import { FakeShotJudge } from "@/features/footage/fake-judge"
import { chooseShotAction } from "@/features/footage/actions"
import { FakeStockLibrary } from "@/features/footage/fake-stock"
import type { ShotJudge } from "@/features/footage/judge"
import { ownMediaSource } from "@/features/footage/own-source"
import { shotSlots } from "@/features/footage/plan"
import { footageRepository } from "@/features/footage/repository"
import type { ShotPick } from "@/features/footage/schema"
import { chooseShot } from "@/features/footage/service"
import type { FootageSource, MatchInput } from "@/features/footage/sources"
import { sourceFootage } from "@/features/footage/sourcing"
import { stockSource } from "@/features/footage/stock-source"
import { youtubeSource } from "@/features/footage/youtube-source"
import { jobQueue } from "@/features/jobs/queue"
import {
  assetRepository,
  projectRepository,
} from "@/features/projects/repository"
import { defaultProjectSettings } from "@/features/projects/schema"
import type { ProjectKind, ProjectStatus } from "@/features/projects/schema"
import { cancelProject, retryProject } from "@/features/projects/service"
import { publishingRepository } from "@/features/publishing/repository"
import { relayRepository } from "@/features/relay/repository"
import {
  RELAY_TIMING,
  RELAY_UNAVAILABLE,
  relayUnavailable,
} from "@/features/relay/session"
import { transcriptRepository } from "@/features/transcription/repository"
import { FakeVoiceSynth } from "@/features/voice/fake"
import type { Db } from "@/lib/db"
import {
  account,
  aiShots,
  aiVoiceovers,
  assets as assetsTable,
  jobs,
  projects,
  relayTasks,
  user,
} from "@/lib/db/schema"
import { resetEnvCache } from "@/lib/env"
import { AppError } from "@/lib/errors"
import { getStorage, storageKeys } from "@/lib/storage"

import { fixtures } from "../../scripts/make-fixtures"
import { runJobs } from "../utils/pipeline"
import { writeYtDlpStub } from "../utils/relay-fakes"
import { createTestEnv, type TestEnv } from "../utils/test-env"
import { testViewer } from "../utils/viewer"

vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
const fonts = vi.hoisted(() => ({ installed: vi.fn() }))
vi.mock("@/features/render/fonts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/render/fonts")>()
  fonts.installed.mockImplementation(actual.scriptFontInstalled)
  return { ...actual, scriptFontInstalled: fonts.installed }
})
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

async function aiVideosThisMonth() {
  const { start, end } = usagePeriod()
  const totals = await accountRepository(db).usageTotals(
    workspaceId,
    start,
    end
  )
  return totals.aiVideos
}

const status = async () =>
  (await projectRepository(db).getOrThrow(projectId)).status

async function goAndHoldAt(step: "composing") {
  await chooseAngle(db, projectId, 0)
  await runJobs(db, ["write_script"])
  const script = (await aiRepository(db).latestScript(projectId))!
  await startAiVideo(db, projectId, script.version)
  await runJobs(db, ["voice"])
  await db.delete(jobs).where(eq(jobs.projectId, projectId))
  await projectRepository(db).transition(projectId, step)
  return script
}

const pick = (assetId: string): ShotPick => ({
  assetId,
  startMs: 0,
  endMs: 3_000,
})

const shot = (sceneId: string, slot: number) => ({
  sceneId,
  slot,
  startMs: slot * 3_000,
  endMs: slot * 3_000 + 3_000,
  chosen: pick("a1"),
  alternatives: [pick("a2")],
  youtubePending: false,
})

describe("AI video composing", () => {
  it("fails composing without footage and gives the AI video back", async () => {
    const script = await goAndHoldAt("composing")
    await jobQueue(db).enqueue({ type: "compose", projectId })
    await runJobs(db, ["compose"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "composing",
      error: "No footage was found for this script. Go again from the script.",
    })
    expect(await aiVideosThisMonth()).toBe(0)
    await expect(
      saveScript(db, projectId, script.scenes, script.version)
    ).rejects.toMatchObject({
      message: "This script was voiced and can't change now",
    })
  })

  it("charges again when composing is retried, without voicing or sourcing", async () => {
    await goAndHoldAt("composing")
    await jobQueue(db).enqueue({ type: "compose", projectId })
    await runJobs(db, ["compose"])
    await retryProject(db, projectId)
    expect(await status()).toBe("composing")
    expect(await aiVideosThisMonth()).toBe(1)
    const queued = await db
      .select({ type: jobs.type })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "queued")))
    expect(queued).toEqual([{ type: "compose" }])
  })

  it("replaces a project's shots", async () => {
    const script = await goAndHoldAt("composing")
    const shots = footageRepository(db)
    await shots.replaceShots(projectId, script.id, [
      shot("s1", 0),
      shot("s1", 1),
    ])
    await shots.replaceShots(projectId, script.id, [shot("s2", 0)])
    expect(
      (await shots.shotsFor(projectId, script.id)).map((row) => row.sceneId)
    ).toEqual(["s2"])
  })

  it("swaps a shot's pick and lists the assets in use", async () => {
    const script = await goAndHoldAt("composing")
    const shots = footageRepository(db)
    await shots.replaceShots(projectId, script.id, [shot("s1", 0)])
    const [row] = await shots.shotsFor(projectId, script.id)
    expect(row!.editedAt).toBeNull()
    await shots.swap(row!.id, pick("a2"), [pick("a1")])
    expect(await shots.getShot(projectId, row!.id)).toMatchObject({
      chosen: pick("a2"),
      alternatives: [pick("a1")],
    })
    expect((await shots.getShot(projectId, row!.id))!.editedAt).not.toBeNull()
    expect(await shots.assetIdsInUse(projectId)).toEqual(new Set(["a2", "a1"]))
  })
})

const WORD_MS = 500
const SPEECH_MS = 4_000

async function seedRecording({
  workspaceId,
  file,
  words,
  name = "My stream",
  status = "ready_for_review",
  kind = "stream",
  transcript = true,
}: {
  workspaceId: string
  file: string
  words: string
  name?: string
  status?: ProjectStatus
  kind?: ProjectKind
  transcript?: boolean
}) {
  const project = await projectRepository(db).create({
    workspaceId,
    name,
    settings: defaultProjectSettings,
  })
  await db
    .update(projects)
    .set({ status, kind })
    .where(eq(projects.id, project.id))
  const storageKey = storageKeys.source(project.id, "mp4")
  const data = await readFile(file)
  await getStorage().writeBuffer(storageKey, data)
  const source = await assetRepository(db).create({
    projectId: project.id,
    kind: "source",
    storageKey,
    mime: "video/mp4",
    bytes: data.length,
    durationMs: 20_000,
    width: 1920,
    height: 1080,
  })
  await projectRepository(db).setSourceAsset(project.id, source.id)
  if (transcript) {
    const list = words.split(" ").map((text, i) => ({
      text,
      startMs: SPEECH_MS + i * WORD_MS,
      endMs: SPEECH_MS + (i + 1) * WORD_MS,
      confidence: 1,
    }))
    await transcriptRepository(db).save(project.id, {
      language: "en",
      languageSource: "detected",
      words: list,
      segments: [
        {
          text: words,
          startMs: list[0]!.startMs,
          endMs: list.at(-1)!.endMs,
          firstWord: 0,
          lastWord: list.length - 1,
        },
      ],
      partial: null,
    })
  }
  return project.id
}

function scene(id: string, searchTerms: string[]): Scene {
  return { id, narration: "The heist begins", visual: "A heist", searchTerms }
}

const signal = new AbortController().signal

async function input(
  overrides: Partial<Omit<MatchInput, "project">> & {
    project?: string
  } = {}
): Promise<MatchInput> {
  const { project = projectId, ...rest } = overrides
  return {
    project: await aiProjectOrThrow(db, project),
    scenes: [scene("a", ["heist"])],
    scratch: env.scratchDir,
    signal,
    judge: new FakeShotJudge(),
    vision: createBudget(15),
    onProgress: vi.fn(),
    ...rest,
  }
}

describe("tier 1, the workspace's own recordings", () => {
  it("matches the workspace's own recording and copies the chosen seconds", async () => {
    const recording = await seedRecording({
      workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
    })
    const source = ownMediaSource(db)
    const { matches } = await source.matches(
      await input({
        scenes: [scene("a", ["heist"])],
        judge: new FakeShotJudge(),
        vision: createBudget(15),
      })
    )
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      key: `own:${recording}:2000`,
      sourceKey: recording,
      tier: 1,
      sceneId: "a",
      startMs: 2_000,
      endMs: 5_250,
      score: 0.7,
      origin: {
        tier: 1,
        licence: "own",
        sourceUrl: null,
        title: "My stream",
        channel: null,
        channelUrl: null,
        sourceStartMs: null,
      },
    })

    const fetched = await source.fetch({
      match: matches[0]!,
      windows: [{ startMs: 3_000, endMs: 5_000 }],
      projectId,
      scratch: env.scratchDir,
      signal,
    })
    expect(fetched).toHaveLength(1)
    const { asset, offsetMs } = fetched![0]!
    expect(offsetMs).toBe(1_000)
    expect(asset.storageKey.startsWith(`projects/${projectId}/media/`)).toBe(
      true
    )
    expect(asset.durationMs).toBeGreaterThan(5_950)
    expect(asset.durationMs).toBeLessThan(6_050)
    expect(asset.origin).toMatchObject({
      tier: 1,
      licence: "own",
      title: "My stream",
      sourceStartMs: 1_000,
    })
    expect(await getStorage().stat(asset.storageKey)).not.toBeNull()
  })

  it("doesn't search other workspaces' recordings or AI projects", async () => {
    const other = await seed()
    const foreign = await seedRecording({
      workspaceId: other.workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
    })
    for (const status of ["failed", "transcribing"] as const) {
      await seedRecording({
        workspaceId,
        file: fixtures.wide,
        words: "the heist starts now",
        status,
      })
    }
    await seedRecording({
      workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
      transcript: false,
    })
    await seedRecording({
      workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
      kind: "ai",
    })
    const source = ownMediaSource(db)
    const judge = new FakeShotJudge()
    const calls = vi.spyOn(judge, "judge")
    expect(await source.matches(await input({ judge }))).toEqual({
      matches: [],
      skipped: false,
    })
    expect(calls).not.toHaveBeenCalled()

    const { matches: theirs } = await source.matches(
      await input({
        project: (await createAiProject(db, brief, other)).projectId,
      })
    )
    expect(theirs.map((match) => match.sourceKey)).toEqual([foreign])
    expect(
      await source.fetch({
        match: theirs[0]!,
        windows: [{ startMs: 3_000, endMs: 5_000 }],
        projectId,
        scratch: env.scratchDir,
        signal,
      })
    ).toBeNull()
  })

  it("returns no matches without a judge", async () => {
    await seedRecording({
      workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
    })
    expect(
      await ownMediaSource(db).matches(await input({ judge: null }))
    ).toEqual({ matches: [], skipped: false })
  })

  it("stops judging when the vision budget runs out", async () => {
    for (const name of ["One", "Two"]) {
      await seedRecording({
        workspaceId,
        file: fixtures.wide,
        words: "the heist starts now",
        name,
      })
    }
    const vision = createBudget(1)
    const { matches } = await ownMediaSource(db).matches(
      await input({ vision })
    )
    expect(vision.used).toBe(1)
    expect(matches.map((match) => match.origin.title)).toEqual(["Two"])
  })

  it("falls back when the judge fails and stops when it's cancelled", async () => {
    await seedRecording({
      workspaceId,
      file: fixtures.wide,
      words: "the heist starts now",
    })
    const failing: ShotJudge = {
      id: "fake",
      judge: () => Promise.reject(new Error("socket hang up")),
      choosePhotos: () => Promise.reject(new Error("socket hang up")),
    }
    expect(
      await ownMediaSource(db).matches(await input({ judge: failing }))
    ).toEqual({ matches: [], skipped: false })

    const cancelled: ShotJudge = {
      id: "fake",
      judge: () =>
        Promise.reject(
          new AppError("CANCELLED", "Footage judging was cancelled")
        ),
      choosePhotos: () =>
        Promise.reject(
          new AppError("CANCELLED", "Footage judging was cancelled")
        ),
    }
    await expect(
      ownMediaSource(db).matches(await input({ judge: cancelled }))
    ).rejects.toMatchObject({ code: "CANCELLED" })
  })
})

describe("tiers 2 and 3, Creative Commons and official YouTube", () => {
  const scenes = [scene("a", ["footage"]), scene("b", ["official footage"])]

  class Downloader extends FakeDownloader {
    listings: string[] = []
    detailed: string[] = []
    sections: { videoId: string; startMs: number; endMs: number }[] = []

    constructor(
      private readonly fail: {
        listing?: number
        details?: string
        license?: string
        section?: boolean
      } = {}
    ) {
      super(fixtures.wide)
    }

    override async listing(url: string) {
      this.listings.push(url)
      if (this.fail.listing === this.listings.length) throw relayUnavailable()
      return super.listing(url)
    }

    override async details(videoId: string) {
      this.detailed.push(videoId)
      if (this.fail.details === videoId) throw relayUnavailable()
      const details = await super.details(videoId)
      return this.fail.license === videoId
        ? { ...details, license: null }
        : details
    }

    override async downloadSection(
      section: Parameters<FakeDownloader["downloadSection"]>[0]
    ) {
      const { videoId, startMs, endMs } = section
      this.sections.push({ videoId, startMs, endMs })
      if (this.fail.section) throw relayUnavailable()
      return super.downloadSection(section)
    }
  }

  it("finds Creative Commons and official matches on storyboards and fetches only those seconds", async () => {
    const downloader = new Downloader()
    const source = youtubeSource(downloader, { relayed: false })
    const vision = createBudget(40)
    const { matches, skipped } = await source.matches(
      await input({ scenes, judge: new FakeShotJudge(), vision })
    )
    expect(skipped).toBe(false)
    expect(downloader.listings).toEqual([
      "https://www.youtube.com/results?search_query=GTA%206%20lore&sp=EgIwAQ%253D%253D",
      "https://www.youtube.com/results?search_query=footage&sp=EgIwAQ%253D%253D",
      "https://www.youtube.com/results?search_query=official%20footage&sp=EgIwAQ%253D%253D",
      "https://www.youtube.com/@RockstarGames/search?query=GTA%206%20lore",
      "https://www.youtube.com/@RockstarGames/search?query=footage",
    ])
    expect(downloader.detailed[0]).toBe("yt-cc-1")
    expect(vision.used).toBe(5)
    expect(matches.find((m) => m.key === "yt:yt-cc-1")).toMatchObject({
      tier: 2,
      sourceKey: "yt-cc-1",
      origin: {
        licence: "cc_by",
        sourceUrl: "https://www.youtube.com/watch?v=yt-cc-1",
        title: "Fake footage yt-cc-1",
        channel: "Fake Creator",
        channelUrl: "https://www.youtube.com/channel/UC-yt-cc-1",
      },
    })
    expect(matches.find((m) => m.key === "yt:yt-official-1")).toMatchObject({
      tier: 3,
      origin: {
        licence: "official",
        channel: "Rockstar Games",
        channelUrl: "https://www.youtube.com/channel/UC-yt-official-1",
      },
    })
    expect(
      matches.filter((m) => m.key === "yt:yt-cc-1").map((m) => m.sceneId)
    ).toEqual(["a", "b"])

    const match = matches.find((m) => m.key === "yt:yt-cc-1")!
    const fetched = await source.fetch({
      match,
      windows: [
        { startMs: 1_000, endMs: 4_000 },
        { startMs: 8_000, endMs: 12_000 },
      ],
      projectId,
      scratch: env.scratchDir,
      signal,
    })
    expect(downloader.sections).toEqual([
      { videoId: "yt-cc-1", startMs: 0, endMs: 6_000 },
      { videoId: "yt-cc-1", startMs: 6_000, endMs: 14_000 },
    ])
    expect(fetched).toHaveLength(2)
    expect(fetched![1]).toMatchObject({
      offsetMs: 6_000,
      asset: {
        kind: "footage",
        durationMs: expect.closeTo(8_000, -3) as number,
        origin: { licence: "cc_by", sourceStartMs: 6_000 },
      },
    })
  })

  it("drops a CC-filtered hit whose own licence isn't Creative Commons", async () => {
    const downloader = new Downloader({ license: "yt-cc-2" })
    const vision = createBudget(40)
    const { matches } = await youtubeSource(downloader, {
      relayed: false,
    }).matches(await input({ scenes, vision }))
    expect(downloader.detailed).toContain("yt-cc-2")
    expect(matches.some((m) => m.key === "yt:yt-cc-2")).toBe(false)
    expect(vision.used).toBe(4)
  })

  it("stops judging when the vision budget runs out", async () => {
    const vision = createBudget(1)
    const { matches } = await youtubeSource(new Downloader(), {
      relayed: false,
    }).matches(await input({ scenes, vision }))
    expect(vision.used).toBe(1)
    expect(new Set(matches.map((m) => m.key))).toEqual(new Set(["yt:yt-cc-1"]))
  })

  it("skips both tiers when the relay doesn't answer the first search", async () => {
    const downloader = new Downloader({ listing: 1 })
    expect(
      await youtubeSource(downloader, { relayed: true }).matches(
        await input({ scenes })
      )
    ).toEqual({ matches: [], skipped: true })
    expect(downloader.listings).toHaveLength(1)
  })

  it("gives the relay 20 seconds and no more on the hosted app", async () => {
    const stub = path.join(env.scratchDir, "yt-dlp")
    await writeYtDlpStub(stub)
    vi.stubEnv("CALLS", path.join(env.scratchDir, "calls.txt"))
    Object.assign(process.env, {
      DOWNLOADER: "yt-dlp",
      YTDLP_PATH: stub,
      STORAGE_BACKEND: "s3",
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "nimbus",
      S3_ACCESS_KEY_ID: "key",
      S3_SECRET_ACCESS_KEY: "secret",
      YOUTUBE_VIA_EXTENSION: "always",
    })
    resetEnvCache()
    const project = await aiProjectOrThrow(db, projectId)
    const [job] = await jobQueue(db).listForProject(projectId)
    const downloader = getDownloader({
      relayUserId: project.importedBy,
      jobId: job!.id,
      firstPickupMs: FOOTAGE.relayProbeMs,
    })
    const listing = vi.spyOn(downloader, "listing")
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      let settled = false
      const found = youtubeSource(downloader, { relayed: true })
        .matches(await input({ scenes }))
        .finally(() => (settled = true))
      await vi.waitUntil(
        async () =>
          (
            await db
              .select()
              .from(relayTasks)
              .where(eq(relayTasks.jobId, job!.id))
          ).length > 0,
        { timeout: 10_000, interval: 20 }
      )
      vi.setSystemTime(Date.now() + FOOTAGE.relayProbeMs - 1_000)
      await new Promise((resolve) =>
        setTimeout(resolve, 3 * RELAY_TIMING.pollMs)
      )
      expect(settled).toBe(false)
      vi.setSystemTime(Date.now() + 5_000)
      expect(await found).toEqual({ matches: [], skipped: true })
      expect(listing).toHaveBeenCalledTimes(1)
      await expect(listing.mock.results[0]!.value).rejects.toThrow(
        RELAY_UNAVAILABLE
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it("stops and gives up its matches when the relay goes away later", async () => {
    const downloader = new Downloader({ details: "yt-cc-2" })
    expect(
      await youtubeSource(downloader, { relayed: true }).matches(
        await input({ scenes })
      )
    ).toEqual({ matches: [], skipped: true })
    expect(downloader.detailed).toEqual(["yt-cc-1", "yt-cc-2"])
  })

  it("returns no matches without a judge", async () => {
    const downloader = new Downloader()
    expect(
      await youtubeSource(downloader, { relayed: false }).matches(
        await input({ scenes, judge: null })
      )
    ).toEqual({ matches: [], skipped: false })
    expect(downloader.listings).toEqual([])
  })

  it("declines a window it can't fetch and seconds it wasn't asked for", async () => {
    const downloader = new Downloader({ section: true })
    const source = youtubeSource(downloader, { relayed: true })
    const { matches } = await source.matches(await input({ scenes }))
    const match = matches.find((m) => m.key === "yt:yt-cc-1")!
    const fetch = (startMs: number, endMs: number) =>
      source.fetch({
        match,
        windows: [{ startMs, endMs }],
        projectId,
        scratch: env.scratchDir,
        signal,
      })
    expect(await fetch(0, 30_000)).toBeNull()
    expect(downloader.sections).toEqual([])
    expect(await fetch(1_000, 4_000)).toBeNull()
    expect(downloader.sections).toHaveLength(1)
    expect(
      await source.fetch({
        match: { ...match, key: "yt:elsewhere", sourceKey: "elsewhere" },
        windows: [{ startMs: 1_000, endMs: 4_000 }],
        projectId,
        scratch: env.scratchDir,
        signal,
      })
    ).toBeNull()
  })
})

describe("sourcing an AI video", () => {
  function setEnv(vars: Record<string, string | undefined>) {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    resetEnvCache()
  }

  async function goAndVoice(topic?: string) {
    if (topic) {
      const project = await aiProjectOrThrow(db, projectId)
      await db
        .update(projects)
        .set({ brief: { ...project.brief, topic } })
        .where(eq(projects.id, projectId))
    }
    await chooseAngle(db, projectId, 0)
    await runJobs(db, ["write_script"])
    const script = (await aiRepository(db).latestScript(projectId))!
    await startAiVideo(db, projectId, script.version)
    await runJobs(db, ["voice"])
    return script
  }

  const licenceOf = async (shots: { chosen: ShotPick }[]) => {
    const assets = await assetRepository(db).listForProject(projectId)
    return shots.map(
      (shot) =>
        assets.find((a) => a.id === shot.chosen.assetId)!.origin!.licence
    )
  }

  const mediaFiles = async () =>
    (await getStorage().list(`projects/${projectId}/media`)).filter(
      (key) => !key.includes("voiceover")
    )

  it("never waits for the browser: skips YouTube and marks the shots pending", async () => {
    const script = await goAndVoice()
    const offline = {
      id: "youtube",
      matches: async () => ({ matches: [], skipped: true }),
      fetch: async () => [],
    } satisfies FootageSource
    const started = Date.now()
    const sourced = await sourceFootage({
      project: await aiProjectOrThrow(db, projectId),
      scenes: script.scenes,
      voiceover: (await aiRepository(db).voiceoverFor(projectId, script.id))!,
      sources: [
        ownMediaSource(db),
        offline,
        stockSource(new FakeStockLibrary(fixtures.wide)),
      ],
      stills: [],
      judge: new FakeShotJudge(),
      cards: null,
      scratch: env.scratchDir,
      signal,
      report: vi.fn(),
    })
    expect(Date.now() - started).toBeLessThan(60_000)
    expect(sourced.shots.length).toBeGreaterThan(0)
    expect(sourced.shots.every((shot) => shot.youtubePending)).toBe(true)
  })

  it("sources YouTube footage in the job and deletes its relay tasks when it ends", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const { id: scriptId } = await goAndVoice()
    const listing = FakeDownloader.prototype.listing
    vi.spyOn(FakeDownloader.prototype, "listing").mockImplementation(
      async function (this: FakeDownloader, url) {
        const job = (await jobQueue(db).listForProject(projectId)).find(
          (candidate) => candidate.type === "source"
        )!
        const project = await aiProjectOrThrow(db, projectId)
        await relayRepository(db).create({
          jobId: job.id,
          userId: project.importedBy!,
          kind: "fetch",
          request: { url, method: "GET", headers: {}, body: null },
        })
        return listing.call(this, url)
      }
    )
    await runJobs(db, ["source"])
    expect(await status()).toBe("composing")
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const chosen = shots.map(
      (shot) => assets.find((a) => a.id === shot.chosen.assetId)!.origin!
    )
    expect(chosen.some((origin) => origin.licence === "cc_by")).toBe(true)
    expect(shots.some((shot) => shot.youtubePending)).toBe(false)
    expect(await db.select().from(relayTasks)).toEqual([])
  })

  it("fills every slot from YouTube, stock and stills, then composes the draft", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const { id: scriptId } = await goAndVoice()
    await runJobs(db, ["source", "compose"])
    expect(await status()).toBe("ready_for_review")
    const voiced = (await aiRepository(db).voiceoverFor(projectId, scriptId))!
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(shots).toHaveLength(
      shotSlots(voiced.scenes, voiced.durationMs).length
    )
    const assets = new Map(
      (await assetRepository(db).listForProject(projectId)).map((a) => [
        a.id,
        a,
      ])
    )
    const licences = await licenceOf(shots)
    expect(licences).toContain("cc_by")
    expect(licences).toContain("pixabay")
    for (const shot of shots) {
      expect(assets.get(shot.chosen.assetId)!.kind).toBe("footage")
      expect(shot.chosen.endMs - shot.chosen.startMs).toBe(
        shot.endMs - shot.startMs
      )
      for (const alt of shot.alternatives)
        expect(assets.has(alt.assetId)).toBe(true)
    }
    const footage = [...assets.values()].filter((a) => a.kind === "footage")
    expect(footage[0]).toMatchObject({ mime: "video/mp4" })
    expect(footage.some((asset) => asset.audioTracks?.length)).toBe(true)
    const cards = new Set(["designed_card", "title_card"])
    for (const asset of footage.filter((a) => !cards.has(a.origin!.licence))) {
      expect(asset.origin?.sourceKey).toMatch(
        /^(fake:|fake-photo:|commons:|yt-)/
      )
    }
    expect((await mediaFiles()).sort()).toEqual(
      [...assets.values()]
        .filter((a) => a.kind !== "voiceover")
        .map((a) => a.storageKey)
        .sort()
    )
    const [clip] = await clipRepository(db).listForProject(projectId)
    expect(clip).toMatchObject({ format: "horizontal", status: "candidate" })
    expect(partsDuration(clip!.parts!)).toBeGreaterThanOrEqual(
      voiced.durationMs
    )
    expect(await aiVideosThisMonth()).toBe(1)
  })

  it("sources a scene with no stock video from a stock photo", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const { id: scriptId } = await goAndVoice("nostock lore")
    await runJobs(db, ["source"])
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const photos = shots
      .map((shot) => assets.find((a) => a.id === shot.chosen.assetId)!)
      .filter(
        (asset) =>
          asset.origin?.tier === 5 && asset.origin.licence === "pixabay"
      )
    expect(photos.length).toBeGreaterThan(0)
    for (const photo of photos) {
      expect(photo).toMatchObject({
        kind: "footage",
        mime: "video/mp4",
        width: 1920,
        height: 1080,
        origin: {
          tier: 5,
          licence: "pixabay",
          sourceUrl: expect.stringMatching(/^https:\/\/pixabay\.com\/photos\//),
          channel: "Fake author",
        },
      })
    }
    expect(
      shots.every(
        (shot) =>
          shot.chosen.endMs - shot.chosen.startMs === shot.endMs - shot.startMs
      )
    ).toBe(true)
  })

  it("falls to the judge's second photo when the first can't be downloaded", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const { id: scriptId } = await goAndVoice("nostock lore")
    const download = FakeStockLibrary.prototype.download
    const spy = vi
      .spyOn(FakeStockLibrary.prototype, "download")
      .mockImplementation(async function (this: FakeStockLibrary, ...args) {
        if (args[0].endsWith("/get/fake-photo-1.jpg")) {
          throw new AppError("EXTERNAL", "This file couldn't be downloaded")
        }
        return download.apply(this, args)
      })
    await runJobs(db, ["source"])
    expect(
      spy.mock.calls.some(([url]) => url.endsWith("/get/fake-photo-1.jpg"))
    ).toBe(true)
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const photoPages = shots.flatMap((shot) => {
      const origin = assets.find((a) => a.id === shot.chosen.assetId)!.origin!
      return origin.tier === 5 && origin.licence === "pixabay"
        ? [origin.sourceUrl]
        : []
    })
    expect(photoPages.length).toBeGreaterThan(0)
    expect(new Set(photoPages)).toEqual(
      new Set(["https://pixabay.com/photos/fake-photo-2/"])
    )
  })

  it("falls to Commons when no stock photo fits", async () => {
    const { id: scriptId } = await goAndVoice("nostock nophoto")
    await runJobs(db, ["source"])
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const images = shots
      .map((shot) => assets.find((a) => a.id === shot.chosen.assetId)!)
      .filter((asset) => asset.origin?.licence === "commons")
    expect(images.length).toBeGreaterThan(0)
    for (const image of images) {
      expect(image).toMatchObject({
        mime: "video/mp4",
        origin: {
          tier: 5,
          licence: "commons",
          sourceUrl: expect.stringMatching(
            /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/
          ),
          title: expect.stringMatching(/^Fake lighthouse \d\.jpg$/),
          channel: "Fake author",
          channelUrl: "https://commons.wikimedia.org/wiki/User:Fake_author",
          sourceKey: expect.stringMatching(/^commons:\d+$/),
          licenceName: "CC BY 4.0",
          licenceUrl: "https://creativecommons.org/licenses/by/4.0",
        },
      })
    }
  })

  it("designs a card when no image fits", async () => {
    const { id: scriptId } = await goAndVoice("nostock nophoto nocommons")
    await runJobs(db, ["source"])
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const assets = await assetRepository(db).listForProject(projectId)
    const cards = shots
      .map((shot) => assets.find((a) => a.id === shot.chosen.assetId)!)
      .filter((asset) => asset.origin?.licence === "designed_card")
    expect(cards.length).toBeGreaterThan(0)
    for (const card of cards) {
      expect(card).toMatchObject({
        kind: "still",
        mime: "image/jpeg",
        width: 1920,
        height: 1080,
        origin: {
          tier: 5,
          licence: "designed_card",
          card: {
            kind: "icon",
            icon: "lightning",
            title: "Fake card",
            subtitle: null,
          },
        },
      })
    }
  })

  it("gives a title card when no card is designed", async () => {
    const { id: scriptId } = await goAndVoice(
      "nostock nophoto nocommons nocard"
    )
    await runJobs(db, ["source"])
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(new Set(await licenceOf(shots))).toEqual(new Set(["title_card"]))
  })

  it("ends in title cards without a stock library, Commons or Claude", async () => {
    setEnv({
      STOCK_FOOTAGE: "pixabay",
      PIXABAY_API_KEY: undefined,
      COMMONS_LIBRARY: "off",
      CARD_DESIGNER: "anthropic",
      ANTHROPIC_API_KEY: undefined,
    })
    const { id: scriptId } = await goAndVoice()
    await runJobs(db, ["source"])
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    expect(new Set(await licenceOf(shots))).toEqual(new Set(["title_card"]))
    expect(await status()).toBe("composing")
    expect(await aiVideosThisMonth()).toBe(1)
  })

  it("saves nothing and removes its files when cancelled while fetching", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const { id: scriptId } = await goAndVoice()
    const download = FakeStockLibrary.prototype.download
    vi.spyOn(FakeStockLibrary.prototype, "download").mockImplementationOnce(
      async function (this: FakeStockLibrary, ...args) {
        await cancelProject(db, projectId)
        return download.apply(this, args)
      }
    )
    await runJobs(db, ["source"])
    expect(await status()).toBe("awaiting_script")
    expect(await footageRepository(db).shotsFor(projectId, scriptId)).toEqual(
      []
    )
    expect(
      (await assetRepository(db).listForProject(projectId)).map((a) => a.kind)
    ).toEqual(["voiceover"])
    expect(await mediaFiles()).toEqual([])
    expect(await aiVideosThisMonth()).toBe(1)
  })

  it("sourcing again replaces the footage and doesn't voice again", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const script = await goAndVoice()
    await runJobs(db, ["source"])
    const first = await footageRepository(db).shotsFor(projectId, script.id)
    const firstFiles = await mediaFiles()
    await cancelProject(db, projectId)
    const synth = vi.spyOn(FakeVoiceSynth.prototype, "synthesize")
    await startAiVideo(db, projectId, script.version)
    await runJobs(db, ["voice", "source"])
    expect(synth).not.toHaveBeenCalled()
    expect(await status()).toBe("composing")
    const second = await footageRepository(db).shotsFor(projectId, script.id)
    expect(second).toHaveLength(first.length)
    expect(second.map((shot) => shot.id)).not.toContain(first[0]!.id)
    const files = await mediaFiles()
    expect(files.filter((key) => firstFiles.includes(key))).toEqual([])
    const assets = await assetRepository(db).listForProject(projectId)
    expect(
      assets.filter((a) => a.kind === "footage" || a.kind === "still")
    ).toHaveLength(files.length)
    expect(await footageRepository(db).assetIdsInUse(projectId)).toEqual(
      new Set(
        assets
          .filter((a) => a.kind === "footage" || a.kind === "still")
          .map((a) => a.id)
      )
    )
  })

  async function sourcedToComposingFailure() {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const script = await goAndVoice()
    await runJobs(db, ["source"])
    await projectRepository(db).markFailed(projectId, "Down", "composing")
    return script.id
  }

  it("swaps a shot for one of its alternatives", async () => {
    const scriptId = await sourcedToComposingFailure()
    const [shot] = await footageRepository(db).shotsFor(projectId, scriptId)
    const alt = shot!.alternatives[0]!
    await chooseShot(db, projectId, shot!.id, alt.assetId)
    const after = await footageRepository(db).getShot(projectId, shot!.id)
    expect(after!.chosen).toEqual(alt)
    expect(after!.alternatives).toContainEqual(shot!.chosen)
    expect(after!.alternatives).toHaveLength(shot!.alternatives.length)
    expect(after!.editedAt).not.toBeNull()
    await expect(
      chooseShot(db, projectId, shot!.id, "elsewhere")
    ).rejects.toMatchObject({ message: "Pick one of this shot's alternatives" })
    await expect(
      chooseShot(db, projectId, "elsewhere", alt.assetId)
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "Shot not found" })
  })

  it("refuses a swap that would take more than 15% of the video from one source", async () => {
    const scriptId = await sourcedToComposingFailure()
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const [shot, ...others] = shots
    const alt = shot!.alternatives[0]!
    for (const other of others) {
      await db
        .update(aiShots)
        .set({
          chosen: {
            assetId: alt.assetId,
            startMs: 0,
            endMs: other.endMs - other.startMs,
          },
        })
        .where(eq(aiShots.id, other.id))
    }
    await expect(
      chooseShot(db, projectId, shot!.id, alt.assetId)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "At most 15% of the video can come from one source",
    })
    expect(
      (await footageRepository(db).getShot(projectId, shot!.id))!.chosen
    ).toEqual(shot!.chosen)
  })

  it("counts one source's share by its key, whatever its link says", async () => {
    const scriptId = await sourcedToComposingFailure()
    const shots = await footageRepository(db).shotsFor(projectId, scriptId)
    const [shot, ...others] = shots
    const alt = shot!.alternatives[0]!
    const other = (await assetRepository(db).listForProject(projectId)).find(
      (asset) => asset.kind === "footage" && asset.id !== alt.assetId
    )!
    for (const [assetId, sourceUrl] of [
      [other.id, "https://www.youtube.com/watch?v=shared"],
      [alt.assetId, "https://www.youtube.com/watch?v=shared&t=30"],
    ] as const) {
      const asset = (await assetRepository(db).get(assetId))!
      await db
        .update(assetsTable)
        .set({
          kind: "footage",
          origin: { ...asset.origin!, sourceUrl, sourceKey: "shared" },
        })
        .where(eq(assetsTable.id, assetId))
    }
    for (const rest of others) {
      await db
        .update(aiShots)
        .set({
          chosen: {
            assetId: other.id,
            startMs: 0,
            endMs: rest.endMs - rest.startMs,
          },
        })
        .where(eq(aiShots.id, rest.id))
    }
    await expect(
      chooseShot(db, projectId, shot!.id, alt.assetId)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "At most 15% of the video can come from one source",
    })
  })

  it("refuses a swap while footage is being found", async () => {
    setEnv({ FAKE_DOWNLOAD_FILE: fixtures.wide })
    const script = await goAndVoice()
    await runJobs(db, ["source"])
    expect(await status()).toBe("composing")
    const [shot] = await footageRepository(db).shotsFor(projectId, script.id)
    await expect(
      chooseShot(db, projectId, shot!.id, shot!.alternatives[0]!.assetId)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Footage can only change once it's found",
    })
  })

  it("answers NOT_FOUND for another workspace's shot through the action", async () => {
    const scriptId = await sourcedToComposingFailure()
    const [shot] = await footageRepository(db).shotsFor(projectId, scriptId)
    const alt = shot!.alternatives[0]!
    const other = await seed()
    testViewer.workspaceId = other.workspaceId
    expect(
      await chooseShotAction(projectId, shot!.id, alt.assetId)
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } })
    const theirs = await createAiProject(db, brief, other)
    expect(
      await chooseShotAction(theirs.projectId, shot!.id, alt.assetId)
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } })
    testViewer.workspaceId = workspaceId
    expect(
      await chooseShotAction(projectId, shot!.id, alt.assetId)
    ).toMatchObject({ ok: true })
    expect(
      (await footageRepository(db).getShot(projectId, shot!.id))!.chosen
    ).toEqual(alt)
  })

  it("fails without a retry when the latest script has no narration", async () => {
    await goAndVoice()
    await db.delete(aiVoiceovers).where(eq(aiVoiceovers.projectId, projectId))
    await runJobs(db, ["source"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "sourcing",
      error: "The narration is missing for this script",
    })
    const [source] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "source")))
    expect(source).toMatchObject({ status: "failed", attempts: 1 })
    expect(await aiVideosThisMonth()).toBe(0)
  })

  it("fails without a retry and gives the AI video back when a Japanese brief's font is missing", async () => {
    await goAndVoice()
    const project = await aiProjectOrThrow(db, projectId)
    await db
      .update(projects)
      .set({ brief: { ...project.brief, language: "ja" } })
      .where(eq(projects.id, projectId))
    fonts.installed.mockReturnValueOnce(false)
    await runJobs(db, ["source"])
    expect(fonts.installed).toHaveBeenCalledWith("ja")
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "sourcing",
      error:
        "This video needs the Japanese, Korean or Chinese caption font. Run pnpm fonts:cjk on the server.",
    })
    const [source] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "source")))
    expect(source).toMatchObject({ status: "failed", attempts: 1 })
    expect(await aiVideosThisMonth()).toBe(0)
    expect(await mediaFiles()).toEqual([])
    expect(
      (await assetRepository(db).listForProject(projectId)).filter(
        (asset) => asset.kind === "footage" || asset.kind === "still"
      )
    ).toEqual([])
  })

  it("runs once on a local fault, so only a person's retry starts fresh budgets", async () => {
    await goAndVoice("fail")
    vi.spyOn(getStorage(), "putFile").mockRejectedValue(new Error("disk full"))
    await runJobs(db, ["source"])
    expect(await projectRepository(db).getOrThrow(projectId)).toMatchObject({
      status: "failed",
      failedStep: "sourcing",
    })
    const sourceJobs = () =>
      db
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, projectId), eq(jobs.type, "source")))
    expect(await sourceJobs()).toMatchObject([
      { status: "failed", attempts: 1, maxAttempts: 1 },
    ])
    expect(await aiVideosThisMonth()).toBe(0)

    await retryProject(db, projectId)
    expect(
      (await sourceJobs()).find((job) => job.status === "queued")
    ).toMatchObject({ maxAttempts: 1 })
  })
})
