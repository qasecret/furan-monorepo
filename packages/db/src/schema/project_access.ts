import { pgView, uuid, timestamp } from "drizzle-orm/pg-core";

import { projectRoleEnum } from "./enums.js";

// One row per (user, project) the user can reach, directly or through a group,
// with the highest role from any grant and the earliest grant time. Created by
// migration 0048 (drizzle does not generate views, hence `.existing()`).
//
// The view runs with its owner's rights, so every query on it must filter by
// `user_id`.
export const projectAccess = pgView("project_access", {
  userId: uuid("user_id").notNull(),
  projectId: uuid("project_id").notNull(),
  role: projectRoleEnum("role").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
}).existing();
