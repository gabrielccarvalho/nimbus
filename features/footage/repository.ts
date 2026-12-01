import "server-only"

import { asc, eq, and } from "drizzle-orm"

import { newId, now, type Db } from "@/lib/db"
import { aiShots } from "@/lib/db/schema"

import type { ShotPick } from "./schema"

export type AiShot = typeof aiShots.$inferSelect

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
