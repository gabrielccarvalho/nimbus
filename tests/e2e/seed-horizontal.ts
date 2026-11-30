import { eq } from "drizzle-orm"

import { closeDb, getDb } from "@/lib/db"
import { projects, user, workspaceMembers } from "@/lib/db/schema"

import { seedHorizontalClip } from "../utils/multi-source"
import { E2E_USER } from "./utils/user"

const db = getDb()
const [member] = await db
  .select({ workspaceId: workspaceMembers.workspaceId })
  .from(workspaceMembers)
  .innerJoin(user, eq(user.id, workspaceMembers.userId))
  .where(eq(user.email, E2E_USER.email))
const seeded = await seedHorizontalClip(db)
await db
  .update(projects)
  .set({ workspaceId: member!.workspaceId })
  .where(eq(projects.id, seeded.projectId))
await closeDb()
process.stdout.write(JSON.stringify(seeded))
