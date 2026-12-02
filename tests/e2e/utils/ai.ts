import { Client } from "pg"

export async function draftPartCount(projectId: string) {
  const client = new Client({ connectionString: process.env.E2E_DATABASE_URL })
  await client.connect()
  try {
    const { rows } = await client.query<{ count: number }>(
      `select jsonb_array_length(parts) as count
       from clips
       where project_id = $1 and format = 'horizontal'`,
      [projectId]
    )
    return rows[0]?.count ?? 0
  } finally {
    await client.end()
  }
}
