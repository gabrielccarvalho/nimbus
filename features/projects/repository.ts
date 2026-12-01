import "server-only"

import { and, desc, eq, inArray, sql } from "drizzle-orm"

import { newId, now, withTransaction, type Db } from "@/lib/db"
import { assets, clips, jobs, projects } from "@/lib/db/schema"
import { AppError } from "@/lib/errors"

import type { AiBrief } from "../ai/schema"
import type { AudiencePoint } from "../analysis/schema"
import {
  assertTransition,
  isRunning,
  type RunningStatus,
} from "../pipeline/state-machine"
import type { ProjectKind, ProjectSettings, ProjectStatus } from "./schema"

export type Project = typeof projects.$inferSelect
export type Asset = typeof assets.$inferSelect
export type NewAsset = Omit<typeof assets.$inferInsert, "id"> & { id?: string }

export type ProjectListItem = Project & {
  clipCount: number
  reviewCount: number
  clipRanges: { startMs: number; endMs: number }[]
  durationMs: number | null
  width: number | null
  height: number | null
  bytes: number | null
  thumbnailKey: string | null
  progress: number | null
}

export function projectRepository(db: Db) {
  async function get(id: string): Promise<Project | undefined> {
    const [row] = await db.select().from(projects).where(eq(projects.id, id))
    return row
  }

  async function getOrThrow(id: string): Promise<Project> {
    const project = await get(id)
    if (!project) throw new AppError("NOT_FOUND", "Project not found")
    return project
  }

  return {
    get,
    getOrThrow,

    async create(input: {
      id?: string
      workspaceId?: string | null
      name: string
      settings: ProjectSettings
      sourceUrl?: string
      importedBy?: string | null
      kind?: ProjectKind
      brief?: AiBrief
    }): Promise<Project> {
      const kind = input.kind ?? "stream"
      const [row] = await db
        .insert(projects)
        .values({
          id: input.id ?? newId(),
          workspaceId: input.workspaceId ?? null,
          name: input.name,
          kind,
          brief: input.brief ?? null,
          status:
            kind === "ai"
              ? "researching"
              : input.sourceUrl
                ? "downloading"
                : "uploaded",
          sourceUrl: input.sourceUrl ?? null,
          importedBy: input.importedBy ?? null,
          settings: input.settings,
        })
        .returning()
      return row!
    },

    async list({
      limit = 100,
      workspaceId,
    }: { limit?: number; workspaceId?: string } = {}): Promise<
      ProjectListItem[]
    > {
      const rows = await db
        .select()
        .from(projects)
        .where(workspaceId ? eq(projects.workspaceId, workspaceId) : undefined)
        .orderBy(desc(projects.createdAt))
        .limit(limit)
      if (rows.length === 0) return []
      const ids = rows.map((r) => r.id)
      const ranges = await db
        .select({
          projectId: clips.projectId,
          startMs: clips.startMs,
          endMs: clips.endMs,
          status: clips.status,
        })
        .from(clips)
        .where(
          and(inArray(clips.projectId, ids), sql`${clips.status} != 'rejected'`)
        )
        .orderBy(clips.startMs)
      const media = await db
        .select({
          projectId: assets.projectId,
          kind: assets.kind,
          storageKey: assets.storageKey,
          durationMs: assets.durationMs,
          width: assets.width,
          height: assets.height,
          bytes: assets.bytes,
        })
        .from(assets)
        .where(
          and(
            inArray(assets.projectId, ids),
            inArray(assets.kind, ["source", "thumbnail"])
          )
        )
      const running = await db
        .select({ projectId: jobs.projectId, progress: jobs.progress })
        .from(jobs)
        .where(and(inArray(jobs.projectId, ids), eq(jobs.status, "running")))
      return rows.map((row) => {
        const own = media.filter((m) => m.projectId === row.id)
        const source = own.find((m) => m.kind === "source")
        const ownClips = ranges.filter((r) => r.projectId === row.id)
        const clipRanges = ownClips.map(({ startMs, endMs }) => ({
          startMs,
          endMs,
        }))
        return {
          ...row,
          clipCount: clipRanges.length,
          reviewCount: ownClips.filter((c) => c.status === "candidate").length,
          clipRanges,
          durationMs: source?.durationMs ?? null,
          width: source?.width ?? null,
          height: source?.height ?? null,
          bytes: source?.bytes ?? null,
          thumbnailKey:
            own.find((m) => m.kind === "thumbnail")?.storageKey ?? null,
          progress:
            running.find((j) => j.projectId === row.id)?.progress ?? null,
        }
      })
    },

    async count(workspaceId: string) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(eq(projects.workspaceId, workspaceId))
      return row?.count ?? 0
    },

    async downloadingUrls(importedBy: string) {
      const rows = await db
        .select({ sourceUrl: projects.sourceUrl })
        .from(projects)
        .where(
          and(
            eq(projects.importedBy, importedBy),
            eq(projects.status, "downloading")
          )
        )
      return rows.flatMap((row) => (row.sourceUrl ? [row.sourceUrl] : []))
    },

    async researchingFor(userId: string) {
      const [row] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.importedBy, userId),
            eq(projects.kind, "ai"),
            eq(projects.status, "researching")
          )
        )
        .limit(1)
      return row !== undefined
    },

    async searchIndex(workspaceId: string, { limit = 500 } = {}) {
      const [projectRows, clipRows] = await Promise.all([
        db
          .select({
            id: projects.id,
            name: projects.name,
            status: projects.status,
            failedStep: projects.failedStep,
            awaitingManualSelection: projects.awaitingManualSelection,
          })
          .from(projects)
          .where(eq(projects.workspaceId, workspaceId))
          .orderBy(desc(projects.createdAt))
          .limit(limit),
        db
          .select({
            id: clips.id,
            projectId: clips.projectId,
            projectName: projects.name,
            title: clips.title,
            status: clips.status,
            startMs: clips.startMs,
          })
          .from(clips)
          .innerJoin(projects, eq(projects.id, clips.projectId))
          .where(
            and(
              eq(projects.workspaceId, workspaceId),
              sql`${clips.status} != 'rejected'`
            )
          )
          .orderBy(desc(clips.score))
          .limit(limit),
      ])
      return { projects: projectRows, clips: clipRows }
    },

    async rename(id: string, name: string) {
      await db
        .update(projects)
        .set({ name, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async setSourceLanguage(id: string, language: string) {
      await db
        .update(projects)
        .set({ sourceLanguage: language, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async setAudienceHeatmap(id: string, heatmap: AudiencePoint[]) {
      await db
        .update(projects)
        .set({ audienceHeatmap: heatmap, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async updateSettings(id: string, settings: ProjectSettings) {
      await db
        .update(projects)
        .set({ settings, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async setSourceAsset(id: string, assetId: string) {
      await db
        .update(projects)
        .set({ sourceAssetId: assetId, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async setAwaitingManualSelection(id: string, value: boolean) {
      await db
        .update(projects)
        .set({ awaitingManualSelection: value, updatedAt: now() })
        .where(eq(projects.id, id))
    },

    async lock(id: string): Promise<Project> {
      const [row] = await db
        .select()
        .from(projects)
        .where(eq(projects.id, id))
        .for("update")
      if (!row) throw new AppError("NOT_FOUND", "Project not found")
      return row
    },

    async updateBrief(id: string, brief: AiBrief): Promise<void> {
      await db.update(projects).set({ brief }).where(eq(projects.id, id))
    },

    async countGo(id: string): Promise<void> {
      await db
        .update(projects)
        .set({ aiGoes: sql`${projects.aiGoes} + 1` })
        .where(eq(projects.id, id))
    },

    async countSearch(id: string): Promise<void> {
      await db
        .update(projects)
        .set({ aiSearches: sql`${projects.aiSearches} + 1` })
        .where(eq(projects.id, id))
    },

    transition(id: string, to: ProjectStatus): Promise<Project> {
      return withTransaction(db, async (tx) => {
        const [current] = await tx
          .select()
          .from(projects)
          .where(eq(projects.id, id))
          .for("update")
        if (!current) throw new AppError("NOT_FOUND", "Project not found")
        assertTransition(current.status, to, current.kind)
        const [row] = await tx
          .update(projects)
          .set({
            status: to,
            error: null,
            failedStep: to === "cancelled" ? current.status : null,
            updatedAt: now(),
          })
          .where(eq(projects.id, id))
          .returning()
        return row!
      })
    },

    async markFailed(
      id: string,
      message: string,
      step?: RunningStatus
    ): Promise<Project | undefined> {
      const current = await get(id)
      if (!current || !isRunning(current.status)) return undefined
      if (step && current.status !== step) return undefined
      const [row] = await db
        .update(projects)
        .set({
          status: "failed",
          failedStep: current.status,
          error: message,
          updatedAt: now(),
        })
        .where(and(eq(projects.id, id), eq(projects.status, current.status)))
        .returning()
      return row
    },

    async resumeFailed(id: string, to: ProjectStatus): Promise<Project> {
      const [row] = await db
        .update(projects)
        .set({ status: to, error: null, failedStep: null, updatedAt: now() })
        .where(and(eq(projects.id, id), eq(projects.status, "failed")))
        .returning()
      if (row) return row
      const current = await getOrThrow(id)
      throw new AppError(
        "INVALID_TRANSITION",
        `Only failed projects can be retried (status is ${current.status})`
      )
    },

    async delete(id: string) {
      await db.delete(projects).where(eq(projects.id, id))
    },
  }
}

export function assetRepository(db: Db) {
  return {
    async create(input: NewAsset): Promise<Asset> {
      const [row] = await db
        .insert(assets)
        .values({ ...input, id: input.id ?? newId() })
        .returning()
      return row!
    },

    async get(id: string): Promise<Asset | undefined> {
      const [row] = await db.select().from(assets).where(eq(assets.id, id))
      return row
    },

    listForProject(projectId: string): Promise<Asset[]> {
      return db.select().from(assets).where(eq(assets.projectId, projectId))
    },

    async findByKind(
      projectId: string,
      kind: Asset["kind"]
    ): Promise<Asset | undefined> {
      const [row] = await db
        .select()
        .from(assets)
        .where(and(eq(assets.projectId, projectId), eq(assets.kind, kind)))
        .orderBy(desc(assets.createdAt))
        .limit(1)
      return row
    },

    async update(
      id: string,
      patch: Partial<Omit<typeof assets.$inferInsert, "id" | "projectId">>
    ) {
      await db
        .update(assets)
        .set({ ...patch, updatedAt: now() })
        .where(eq(assets.id, id))
    },

    async delete(id: string) {
      await db.delete(assets).where(eq(assets.id, id))
    },

    async allStorageKeys(): Promise<string[]> {
      const rows = await db.select({ key: assets.storageKey }).from(assets)
      return rows.map((r) => r.key)
    },
  }
}
