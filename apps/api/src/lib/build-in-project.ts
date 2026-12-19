import { and, builds, type DB, eq } from "@furan/db";

/**
 * True when the build exists and belongs to the project. The membership gate
 * only covers the project id a request names, so a route that also takes a
 * build id must check it here before writing to that build.
 */
export async function buildInProject(
  db: Pick<DB, "select">,
  buildId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: builds.id })
    .from(builds)
    .where(and(eq(builds.id, buildId), eq(builds.projectId, projectId)))
    .limit(1);
  return rows.length > 0;
}
