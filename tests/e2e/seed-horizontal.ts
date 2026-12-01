import { eq } from "drizzle-orm"

import { closeDb, getDb } from "@/lib/db"
import { clips, projects, user, workspaceMembers } from "@/lib/db/schema"

import { seedHorizontalClip } from "../utils/multi-source"
import { E2E_USER } from "./utils/user"

const db = getDb()
const [member] = await db
  .select({ workspaceId: workspaceMembers.workspaceId })
  .from(workspaceMembers)
  .innerJoin(user, eq(user.id, workspaceMembers.userId))
  .where(eq(user.email, E2E_USER.email))
if (!member) throw new Error("The e2e user has no workspace")
const seeded = await seedHorizontalClip(db)
await db
  .update(projects)
  .set({
    workspaceId: member.workspaceId,
    ...(process.argv.includes("--ai") && {
      kind: "ai",
      brief: { topic: "GTA 6", lengthMinutes: 5, language: "en" },
    }),
  })
  .where(eq(projects.id, seeded.projectId))
await db
  .update(clips)
  .set({ status: "candidate" })
  .where(eq(clips.id, seeded.clipId))
await closeDb()
process.stdout.write(JSON.stringify(seeded))
