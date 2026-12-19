import { pgView, uuid, timestamp } from "drizzle-orm/pg-core";

import { projectRoleEnum } from "./enums.js";

// One row per (user, project) the user can reach, directly or through a group,
// with the highest role from any grant and the earliest grant time. Created by
// migration 0048 (drizzle does not generate views, hence `.existing()`).
//
// The view is `security_invoker`: under RLS it shows what the policies on its
// tables let the caller see. That is more than their own grants (co-members',
// and any group's, as the group tables have no policy), so every query on it
// must filter by `user_id`.
export const projectAccess = pgView("project_access", {
  userId: uuid("user_id").notNull(),
  projectId: uuid("project_id").notNull(),
  role: projectRoleEnum("role").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
}).existing();
