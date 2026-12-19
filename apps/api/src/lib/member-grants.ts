import type { ProjectRole, UserRole } from "@furan/shared-types";
import { TRPCError } from "@trpc/server";

import { isAtLeastAdmin } from "./roles.js";

/**
 * The role to store for a project grant. A guest is view-only whatever was
 * asked for, so their grant is always `read`. Every path that writes a
 * `project_members.role` on request goes through this; PATCH /users/:id sets
 * the grants of someone made a guest to `read` itself.
 */
export function storedGrantRole(
  targetGlobalRole: UserRole,
  requested: ProjectRole,
): ProjectRole {
  return targetGlobalRole === "guest" ? "read" : requested;
}

/**
 * A project owner who is not an admin may not add, re-role or remove an admin
 * or an owner: that would let a project's owner reach into the people who
 * govern the whole install. Throws FORBIDDEN `admin_grant_protected`.
 */
export function assertMayChangeGrantOf(
  actorGlobalRole: UserRole,
  targetGlobalRole: UserRole,
): void {
  if (!isAtLeastAdmin(actorGlobalRole) && isAtLeastAdmin(targetGlobalRole)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "admin_grant_protected",
    });
  }
}
