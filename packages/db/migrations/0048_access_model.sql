-- Per-project roles and user groups (access model, part 1).
--
-- Decisions recorded here:
--   1. `project_access` is a security_invoker view: it reads its tables with
--      the CALLER's rights, so under RLS a caller sees no more than the
--      policies on those tables allow (project_members: their own rows and
--      their co-members'). The access lookups see what they need because they
--      read as the elevated role or only their own user_id;
--      app_current_user_projects() reads as its owner (SECURITY DEFINER).
--   2. The group tables get no RLS policy, like `users` and `tokens`: their
--      only writers are gated procedures. So decision 1 does not hide grants
--      that come through a group, and EVERY query on the view must still
--      filter by user_id.
--
-- Additive only: every existing project_members row is kept. A guest's becomes
-- `read`, the most a guest can do, so making them an editor later hands them
-- nothing unseen; everyone else's becomes `write`, what they could do before.
CREATE TYPE "public"."project_role" AS ENUM('read', 'write', 'owner');--> statement-breakpoint
CREATE TABLE "group_members" (
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_members_group_user_unique" UNIQUE("group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "group_projects" (
	"group_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"role" "project_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_projects_group_project_unique" UNIQUE("group_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "role" "project_role" DEFAULT 'write' NOT NULL;--> statement-breakpoint
UPDATE "project_members" SET "role" = 'read'
  WHERE "user_id" IN (SELECT "id" FROM "users" WHERE "role" = 'guest');--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_projects" ADD CONSTRAINT "group_projects_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_projects" ADD CONSTRAINT "group_projects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_members_user_id_idx" ON "group_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "group_projects_project_id_idx" ON "group_projects" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "groups_name_lower_unique" ON "groups" USING btree (lower("name"));
--> statement-breakpoint
CREATE VIEW "project_access" WITH (security_invoker = true) AS
  SELECT g.user_id, g.project_id, max(g.role) AS role, min(g.granted_at) AS granted_at
  FROM (
    SELECT user_id, project_id, role, created_at AS granted_at FROM "project_members"
    UNION ALL
    SELECT gm.user_id, gp.project_id, gp.role, greatest(gm.created_at, gp.created_at)
    FROM "group_members" gm JOIN "group_projects" gp ON gp.group_id = gm.group_id
  ) g
  GROUP BY g.user_id, g.project_id;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_user_projects() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT pa.project_id FROM project_access pa WHERE pa.user_id = app_current_user_id() $$;
--> statement-breakpoint
-- Explicit grants for the API's RLS role. 0032's default privileges cover only
-- what the role that ran 0032 creates, and a security_invoker view needs the
-- caller to hold SELECT on the tables below it as well.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'furan_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON "groups", "group_members", "group_projects" TO furan_app;
    GRANT SELECT ON "project_access" TO furan_app;
  END IF;
END
$$;
