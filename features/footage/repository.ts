import "server-only"

import { asc, eq, and, desc, gt, inArray, isNull, lte, ne } from "drizzle-orm"

import { newId, now, type Db } from "@/lib/db"
import {
  aiShots,
  assets,
  projects,
  providerCache,
  transcripts,
} from "@/lib/db/schema"

import type { Asset } from "../projects/repository"
import type { ProjectStatus } from "../projects/schema"
import type { Segment } from "../transcription/schema"
import type { ShotPick } from "./schema"
import { remapPick, type PickRemap } from "./timeline"

export type AiShot = typeof aiShots.$inferSelect

export type OwnRecording = {
  projectId: string
  name: string
  source: Asset
  proxy: Asset | null
  segments: Segment[]
}

const FINISHED: ProjectStatus[] = ["ready_for_review", "rendering", "done"]

export type NewShot = {
  sceneId: string
  slot: number
  startMs: number
  endMs: number
  chosen: ShotPick
  alternatives: ShotPick[]
  youtubePending: boolean
}

export function footageRepository(db: Db) {
  return {
    async replaceShots(
      projectId: string,
      scriptId: string,
      shots: NewShot[]
    ): Promise<void> {
      await db.delete(aiShots).where(eq(aiShots.projectId, projectId))
      if (shots.length === 0) return
      await db
        .insert(aiShots)
        .values(
          shots.map((shot) => ({ id: newId(), projectId, scriptId, ...shot }))
        )
    },

    async shotsFor(projectId: string, scriptId: string): Promise<AiShot[]> {
      return db
        .select()
        .from(aiShots)
        .where(
          and(eq(aiShots.projectId, projectId), eq(aiShots.scriptId, scriptId))
        )
        .orderBy(asc(aiShots.startMs), asc(aiShots.slot))
    },

    async getShot(
      projectId: string,
      shotId: string
    ): Promise<AiShot | undefined> {
      const [row] = await db
        .select()
        .from(aiShots)
        .where(and(eq(aiShots.projectId, projectId), eq(aiShots.id, shotId)))
      return row
    },

    async shotsIn(
      projectId: string,
      ids: readonly string[]
    ): Promise<AiShot[]> {
      if (ids.length === 0) return []
      return db
        .select()
        .from(aiShots)
        .where(
          and(eq(aiShots.projectId, projectId), inArray(aiShots.id, [...ids]))
        )
    },

    async markEdited(shotId: string): Promise<void> {
      await db
        .update(aiShots)
        .set({ editedAt: now(), updatedAt: now() })
        .where(eq(aiShots.id, shotId))
    },

    async swap(
      shotId: string,
      chosen: ShotPick,
      alternatives: ShotPick[]
    ): Promise<void> {
      await db
        .update(aiShots)
        .set({ chosen, alternatives, editedAt: now(), updatedAt: now() })
        .where(eq(aiShots.id, shotId))
    },

    async refound(
      shotId: string,
      patch: Partial<Pick<AiShot, "chosen" | "alternatives" | "youtubePending">>
    ): Promise<void> {
      await db
        .update(aiShots)
        .set({ ...patch, updatedAt: now() })
        .where(eq(aiShots.id, shotId))
    },

    async moveSpan(
      shotId: string,
      span: Pick<AiShot, "startMs" | "endMs">
    ): Promise<void> {
      await db
        .update(aiShots)
        .set({ ...span, updatedAt: now() })
        .where(eq(aiShots.id, shotId))
    },

    async waitingForYouTube(projectId: string): Promise<AiShot[]> {
      return db
        .select()
        .from(aiShots)
        .where(
          and(
            eq(aiShots.projectId, projectId),
            eq(aiShots.youtubePending, true),
            isNull(aiShots.editedAt)
          )
        )
        .orderBy(asc(aiShots.startMs), asc(aiShots.slot))
    },

    async remapPicks(
      projectId: string,
      scriptId: string,
      map: PickRemap
    ): Promise<void> {
      const uses = (pick: ShotPick) => map.has(pick.assetId)
      const shots = await db
        .select()
        .from(aiShots)
        .where(
          and(eq(aiShots.projectId, projectId), eq(aiShots.scriptId, scriptId))
        )
      for (const shot of shots) {
        if (!uses(shot.chosen) && !shot.alternatives.some(uses)) continue
        await db
          .update(aiShots)
          .set({
            chosen: remapPick(shot.chosen, map),
            alternatives: shot.alternatives.map((pick) => remapPick(pick, map)),
            updatedAt: now(),
          })
          .where(eq(aiShots.id, shot.id))
      }
    },

    async ownRecordings(
      workspaceId: string,
      exceptProjectId: string,
      limit: number
    ): Promise<OwnRecording[]> {
      const rows = await db
        .select({
          projectId: projects.id,
          name: projects.name,
          source: assets,
          segments: transcripts.segments,
        })
        .from(projects)
        .innerJoin(
          assets,
          and(
            eq(assets.id, projects.sourceAssetId),
            eq(assets.projectId, projects.id)
          )
        )
        .innerJoin(transcripts, eq(transcripts.projectId, projects.id))
        .where(
          and(
            eq(projects.workspaceId, workspaceId),
            eq(projects.kind, "stream"),
            inArray(projects.status, FINISHED),
            ne(projects.id, exceptProjectId)
          )
        )
        .orderBy(desc(projects.createdAt), desc(projects.id))
        .limit(limit)
      if (rows.length === 0) return []
      const proxies = await db
        .select()
        .from(assets)
        .where(
          and(
            inArray(
              assets.projectId,
              rows.map((row) => row.projectId)
            ),
            eq(assets.kind, "proxy")
          )
        )
        .orderBy(desc(assets.createdAt))
      return rows.map((row) => ({
        ...row,
        proxy: proxies.find((p) => p.projectId === row.projectId) ?? null,
      }))
    },

    async assetIdsInUse(projectId: string): Promise<Set<string>> {
      const rows = await db
        .select({ chosen: aiShots.chosen, alternatives: aiShots.alternatives })
        .from(aiShots)
        .where(eq(aiShots.projectId, projectId))
      return new Set(
        rows.flatMap((row) =>
          [row.chosen, ...row.alternatives].map((pick) => pick.assetId)
        )
      )
    },
  }
}

export function providerCacheRepository(db: Db) {
  return {
    async get(key: string): Promise<unknown | undefined> {
      const [row] = await db
        .select({ body: providerCache.body })
        .from(providerCache)
        .where(
          and(eq(providerCache.key, key), gt(providerCache.expiresAt, now()))
        )
      return row?.body
    },

    async put(row: {
      key: string
      provider: string
      body: unknown
      expiresAt: Date
    }): Promise<void> {
      await db
        .insert(providerCache)
        .values(row)
        .onConflictDoUpdate({
          target: providerCache.key,
          set: { body: row.body, expiresAt: row.expiresAt },
        })
    },

    async deleteExpired(at: Date): Promise<number> {
      const rows = await db
        .delete(providerCache)
        .where(lte(providerCache.expiresAt, at))
        .returning({ key: providerCache.key })
      return rows.length
    },
  }
}
