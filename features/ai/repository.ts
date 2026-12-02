import "server-only"

import { and, desc, eq, isNotNull, sql } from "drizzle-orm"

import { newId, now, type Db } from "@/lib/db"
import { aiResearch, aiScripts, aiVoiceovers } from "@/lib/db/schema"
import { AppError } from "@/lib/errors"

import type { Angle, Outlier, Scene, ScriptOrigin } from "./schema"

export type AiResearch = typeof aiResearch.$inferSelect
export type AiScript = typeof aiScripts.$inferSelect
export type AiVoiceover = typeof aiVoiceovers.$inferSelect

export function aiRepository(db: Db) {
  async function latestScript(
    projectId: string
  ): Promise<AiScript | undefined> {
    const [row] = await db
      .select()
      .from(aiScripts)
      .where(eq(aiScripts.projectId, projectId))
      .orderBy(desc(aiScripts.version))
      .limit(1)
    return row
  }

  async function insertScript(
    projectId: string,
    input: { angleIndex: number; origin: ScriptOrigin; scenes: Scene[] }
  ): Promise<AiScript> {
    const [row] = await db
      .select({
        version: sql<number>`coalesce(max(${aiScripts.version}), 0)::int`,
      })
      .from(aiScripts)
      .where(eq(aiScripts.projectId, projectId))
    const [script] = await db
      .insert(aiScripts)
      .values({
        id: newId(),
        projectId,
        version: (row?.version ?? 0) + 1,
        ...input,
      })
      .returning()
    return script!
  }

  return {
    latestScript,

    async getResearch(projectId: string): Promise<AiResearch | undefined> {
      const [row] = await db
        .select()
        .from(aiResearch)
        .where(eq(aiResearch.projectId, projectId))
      return row
    },

    async saveResearch(
      projectId: string,
      data: { queries: string[]; outliers: Outlier[]; angles: Angle[] }
    ): Promise<AiResearch> {
      const [row] = await db
        .insert(aiResearch)
        .values({ id: newId(), projectId, ...data, runs: 1 })
        .onConflictDoUpdate({
          target: aiResearch.projectId,
          set: {
            ...data,
            runs: sql`${aiResearch.runs} + 1`,
            chosenAngle: null,
            updatedAt: now(),
          },
        })
        .returning()
      return row!
    },

    async chooseAngle(projectId: string, index: number) {
      await db
        .update(aiResearch)
        .set({ chosenAngle: index, updatedAt: now() })
        .where(eq(aiResearch.projectId, projectId))
    },

    async getScript(
      projectId: string,
      scriptId: string
    ): Promise<AiScript | undefined> {
      const [row] = await db
        .select()
        .from(aiScripts)
        .where(
          and(eq(aiScripts.id, scriptId), eq(aiScripts.projectId, projectId))
        )
      return row
    },

    addScript(
      projectId: string,
      input: { angleIndex: number; origin: "claude"; scenes: Scene[] }
    ) {
      return insertScript(projectId, input)
    },

    async saveEdit(projectId: string, scenes: Scene[]): Promise<AiScript> {
      const latest = await latestScript(projectId)
      if (!latest) throw new AppError("NOT_FOUND", "Script not found")
      if (latest.origin === "edit" && !latest.approvedAt) {
        const [row] = await db
          .update(aiScripts)
          .set({ scenes, version: latest.version + 1, updatedAt: now() })
          .where(eq(aiScripts.id, latest.id))
          .returning()
        return row!
      }
      return insertScript(projectId, {
        angleIndex: latest.angleIndex,
        origin: "edit",
        scenes,
      })
    },

    async countScripts(projectId: string, origin: "claude") {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiScripts)
        .where(
          and(eq(aiScripts.projectId, projectId), eq(aiScripts.origin, origin))
        )
      return row?.count ?? 0
    },

    async approve(scriptId: string, usageEventId: string | null) {
      await db
        .update(aiScripts)
        .set({ approvedAt: now(), usageEventId, updatedAt: now() })
        .where(eq(aiScripts.id, scriptId))
    },

    async chargedScript(projectId: string): Promise<AiScript | undefined> {
      const [row] = await db
        .select()
        .from(aiScripts)
        .where(
          and(
            eq(aiScripts.projectId, projectId),
            isNotNull(aiScripts.approvedAt)
          )
        )
        .orderBy(desc(aiScripts.version))
        .limit(1)
      return row?.usageEventId ? row : undefined
    },

    async moveCharge(fromScriptId: string, toScriptId: string) {
      const [from] = await db
        .select({ usageEventId: aiScripts.usageEventId })
        .from(aiScripts)
        .where(eq(aiScripts.id, fromScriptId))
      await db
        .update(aiScripts)
        .set({ usageEventId: null, updatedAt: now() })
        .where(eq(aiScripts.id, fromScriptId))
      await db
        .update(aiScripts)
        .set({
          approvedAt: now(),
          usageEventId: from?.usageEventId ?? null,
          updatedAt: now(),
        })
        .where(eq(aiScripts.id, toScriptId))
    },

    async clearCharge(scriptId: string) {
      await db
        .update(aiScripts)
        .set({ usageEventId: null, updatedAt: now() })
        .where(eq(aiScripts.id, scriptId))
    },

    async voiceoverFor(
      projectId: string,
      scriptId: string
    ): Promise<AiVoiceover | undefined> {
      const [row] = await db
        .select()
        .from(aiVoiceovers)
        .where(
          and(
            eq(aiVoiceovers.projectId, projectId),
            eq(aiVoiceovers.scriptId, scriptId)
          )
        )
      return row
    },

    // A new script starts the re-voice count again; the same script keeps it.
    async saveVoiceover(
      input: Omit<typeof aiVoiceovers.$inferInsert, "id" | "revoicedCharacters">
    ): Promise<{ previousAssetId: string | null }> {
      const [previous] = await db
        .select({ assetId: aiVoiceovers.assetId })
        .from(aiVoiceovers)
        .where(eq(aiVoiceovers.projectId, input.projectId))
        .for("update")
      await db
        .insert(aiVoiceovers)
        .values({ id: newId(), ...input })
        .onConflictDoUpdate({
          target: aiVoiceovers.projectId,
          set: {
            ...input,
            revoicedCharacters: sql`case when ${aiVoiceovers.scriptId} = ${input.scriptId} then ${aiVoiceovers.revoicedCharacters} else 0 end`,
            updatedAt: now(),
          },
        })
      return { previousAssetId: previous?.assetId ?? null }
    },

    async countRevoiced(projectId: string, characters: number) {
      await db
        .update(aiVoiceovers)
        .set({
          revoicedCharacters: sql`${aiVoiceovers.revoicedCharacters} + ${characters}`,
          updatedAt: now(),
        })
        .where(eq(aiVoiceovers.projectId, projectId))
    },

    async reviseNarration(
      scriptId: string,
      sceneId: string,
      narration: string
    ) {
      const [script] = await db
        .select({ scenes: aiScripts.scenes })
        .from(aiScripts)
        .where(eq(aiScripts.id, scriptId))
      if (!script) throw new AppError("NOT_FOUND", "Script not found")
      await db
        .update(aiScripts)
        .set({
          scenes: script.scenes.map((scene) =>
            scene.id === sceneId ? { ...scene, narration } : scene
          ),
          updatedAt: now(),
        })
        .where(eq(aiScripts.id, scriptId))
    },
  }
}
