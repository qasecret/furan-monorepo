import { z } from "zod";

import { isAtLeastAdmin, type UserRole } from "./roles.js";

/**
 * Per-project access tiers. Hierarchy: owner ⊇ write ⊇ read.
 *
 * This module is the single place both apps ask "may this person do this?"
 * for project-scoped data. Gates call `can(effectiveProjectRole(...), permission)`
 * and never compare role strings themselves.
 */
export const projectRoleSchema = z.enum(["read", "write", "owner"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

const PROJECT_ROLE_RANK: Record<ProjectRole, number> = {
  read: 0,
  write: 1,
  owner: 2,
};

/** Numeric rank for hierarchy comparisons (owner highest). */
export function projectRoleRank(role: ProjectRole): number {
  return PROJECT_ROLE_RANK[role];
}

export type ProjectPermission =
  "project:read" | "project:write" | "project:configure";

const PERMISSIONS: Record<ProjectRole, readonly ProjectPermission[]> = {
  read: ["project:read"],
  write: ["project:read", "project:write"],
  owner: ["project:read", "project:write", "project:configure"],
};

/**
 * True when a member holding `role` may exercise `permission`. It fails
 * closed: no role (null or undefined), or one this version does not know (an
 * API answer is not checked against the type), means no permission.
 */
export function can(
  role: ProjectRole | null | undefined,
  permission: ProjectPermission,
): boolean {
  if (!role || !Object.hasOwn(PERMISSIONS, role)) return false;
  return PERMISSIONS[role].includes(permission);
}

/**
 * The project role a session actually holds on one project.
 *
 * - admin/owner: "owner" when `bypassesMembership` is set or any grant exists, else null.
 * - editor: exactly the grant (null when there is none).
 * - guest: capped at "read"; needs a grant.
 *
 * `bypassesMembership` never lifts an editor or guest.
 */
export function effectiveProjectRole(a: {
  globalRole: UserRole;
  grant: ProjectRole | null;
  bypassesMembership: boolean;
}): ProjectRole | null {
  if (isAtLeastAdmin(a.globalRole)) {
    return a.bypassesMembership || a.grant !== null ? "owner" : null;
  }
  if (a.globalRole === "editor") {
    return a.grant;
  }
  // guest (the only remaining tier)
  return a.grant === null ? null : "read";
}
