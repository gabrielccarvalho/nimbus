import { clipRepository } from "@/features/clips/repository"
import type { ClipEdit } from "@/features/clips/schema"
import { updateClip } from "@/features/clips/service"
import type { Db } from "@/lib/db"

// Saves from the clip's current version, as the editor does right after loading it.
export async function saveClip(
  db: Db,
  projectId: string,
  clipId: string,
  edit: Omit<ClipEdit, "version">
) {
  const clip = await clipRepository(db).get(clipId)
  return updateClip(db, projectId, clipId, {
    ...edit,
    version: clip?.version ?? 0,
  })
}
