/**
 * Role helpers — the canonical implementation lives in @furan/shared-types so
 * the dashboard and API share one source of truth (owner ⊇ admin ⊇ editor ⊇
 * guest). Re-exported here under the dashboard's `ViewerRole` name so existing
 * `@/lib/roles` importers keep resolving.
 */
export type { UserRole as ViewerRole } from "@furan/shared-types";
export { isAtLeastAdmin, isOwner, roleRank } from "@furan/shared-types";
/**
 * What someone may do in ONE project is their project role's, never the
 * global role's: `can(projectRole, "project:write")`. The global role decides
 * the admin pages and commands alone.
 */
export { can } from "@furan/shared-types";
export type { ProjectRole } from "@furan/shared-types";
