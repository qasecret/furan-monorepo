import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  unique,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

import { projectRoleEnum } from "./enums.js";
import { projects } from "./projects.js";
import { users } from "./users.js";

// A named set of users that is granted projects as one. Names are unique
// ignoring case, so `QA` and `qa` cannot both exist.
export const groups = pgTable(
  "groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    nameLowerUnique: uniqueIndex("groups_name_lower_unique").on(
      sql`lower(${t.name})`,
    ),
  }),
);

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    groupUserUnique: unique("group_members_group_user_unique").on(
      t.groupId,
      t.userId,
    ),
    userIdx: index("group_members_user_id_idx").on(t.userId),
  }),
);

export const groupProjects = pgTable(
  "group_projects",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: projectRoleEnum("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    groupProjectUnique: unique("group_projects_group_project_unique").on(
      t.groupId,
      t.projectId,
    ),
    projectIdx: index("group_projects_project_id_idx").on(t.projectId),
  }),
);
