import { asc, eq } from "drizzle-orm";

import type { DB } from "./client.js";
import type { ProjectRole } from "./schema/enums.js";
import { projectAccess } from "./schema/project_access.js";

export interface ProjectGrant {
  projectId: string;
  role: ProjectRole;
  grantedAt: Date;
}

/**
 * Every project a user can reach, with their effective role on it, oldest
 * grant first. A grant may be direct or through a group; the highest role wins.
 */
export async function listProjectGrants(
  db: Pick<DB, "select">,
  userId: string,
): Promise<ProjectGrant[]> {
  return db
    .select({
      projectId: projectAccess.projectId,
      role: projectAccess.role,
      grantedAt: projectAccess.grantedAt,
    })
    .from(projectAccess)
    .where(eq(projectAccess.userId, userId))
    .orderBy(asc(projectAccess.grantedAt), asc(projectAccess.projectId));
}
