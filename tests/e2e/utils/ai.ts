import { Client } from "pg"

import type { ShotPick } from "../../../features/footage/schema"
import { shotTargets } from "../../../features/footage/timeline"

export async function draftShotCount(projectId: string) {
  const client = new Client({ connectionString: process.env.E2E_DATABASE_URL })
  await client.connect()
  try {
    const { rows } = await client.query<{
      id: string
      start_ms: number
      end_ms: number
      chosen: ShotPick
      duration_ms: number
    }>(
      `select s.id, s.start_ms, s.end_ms, s.chosen, v.duration_ms
       from ai_shots s
       join ai_voiceovers v on v.project_id = s.project_id and v.script_id = s.script_id
       where s.project_id = $1`,
      [projectId]
    )
    return shotTargets(
      rows.map((row) => ({
        id: row.id,
        startMs: row.start_ms,
        endMs: row.end_ms,
        chosen: row.chosen,
      })),
      rows[0]?.duration_ms ?? 0
    ).length
  } finally {
    await client.end()
  }
}
