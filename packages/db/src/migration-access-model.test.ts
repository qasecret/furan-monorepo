import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { UserRole } from "@furan/shared-types";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createDb,
  eq,
  groupMembers,
  groupProjects,
  groups,
  listProjectGrants,
  projectAccess,
  projectMembers,
  projects,
  users,
  and,
  type DB,
  type Tx,
} from "./index.js";

/**
 * Migration `0048_access_model`: `project_members.role` (a guest's existing rows
 * become `read`, everyone else's `write`, which is also the default), the group
 * tables, and the `project_access` view that folds direct and group
 * grants into one row per (user, project) with the highest role and the
 * earliest grant time.
 *
 * The `project_members` statement is global, so it runs inside a transaction
 * that is rolled back, leaving every other row as it was.
 *
 * Skipped when `DATABASE_URL` is unset, like the other migration tests.
 */
const RUN_INTEGRATION = !!process.env.DATABASE_URL;

const MIGRATION_SQL = RUN_INTEGRATION
  ? readFileSync(
      fileURLToPath(
        new URL("../migrations/0048_access_model.sql", import.meta.url),
      ),
      "utf8",
    )
  : "";

class Rollback extends Error {}

describe.runIf(RUN_INTEGRATION)("0048_access_model migration", () => {
  let db: DB;
  let close: () => Promise<void>;

  const tag = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const projectIds: string[] = [];
  const groupIds: string[] = [];

  beforeAll(async () => {
    const handle = createDb();
    db = handle.db;
    close = handle.close;
  });

  afterAll(async () => {
    for (const id of groupIds) await db.delete(groups).where(eq(groups.id, id));
    for (const id of projectIds)
      await db.delete(projects).where(eq(projects.id, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
    await close();
  });

  const newUser = async (role: UserRole = "editor") => {
    const id = randomUUID();
    await db.insert(users).values({
      id,
      email: `access-${tag}-${id}@t.example`,
      hashedPassword: "x",
      firstName: "Access",
      lastName: "Model",
      role,
    });
    userIds.push(id);
    return id;
  };
  const newProject = async () => {
    const [p] = await db
      .insert(projects)
      .values({ name: `access-${tag}-${randomUUID()}` })
      .returning({ id: projects.id });
    projectIds.push(p!.id);
    return p!.id;
  };
  const newGroup = async (name = `g-${tag}-${randomUUID()}`) => {
    const [g] = await db
      .insert(groups)
      .values({ name })
      .returning({ id: groups.id });
    groupIds.push(g!.id);
    return g!.id;
  };
  const accessOf = async (userId: string, projectId: string) =>
    db
      .select()
      .from(projectAccess)
      .where(
        and(
          eq(projectAccess.userId, userId),
          eq(projectAccess.projectId, projectId),
        ),
      );

  it("a project_members insert without a role gets write", async () => {
    const userId = await newUser();
    const projectId = await newProject();
    const [row] = await db
      .insert(projectMembers)
      .values({ userId, projectId })
      .returning();
    expect(row?.role).toBe("write");
  });

  it("the migration gives guests read and everyone else write, and changes nothing else", async () => {
    const projectId = await newProject();
    const otherProjectId = await newProject();
    const guestId = await newUser("guest");
    await db.insert(projectMembers).values([
      { userId: guestId, projectId },
      { userId: guestId, projectId: otherProjectId },
      { userId: await newUser("editor"), projectId },
      { userId: await newUser("admin"), projectId },
      { userId: await newUser("owner"), projectId },
    ]);

    // The migration's own statements on tables that hold user data.
    const statements = MIGRATION_SQL.split("--> statement-breakpoint")
      .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
      .filter((s) =>
        /^(ALTER TABLE|UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\s+"?(project_members|users|projects)\b/i.test(
          s,
        ),
      );

    // Every row as JSON, so a column this test does not know about counts too.
    const rows = async (tx: Tx) => ({
      members: await tx.execute<{ id: string; row: string }>(
        sql`SELECT id, (to_jsonb(m) - 'role')::text AS row FROM project_members m ORDER BY id`,
      ),
      users: await tx.execute<{ row: string }>(
        sql`SELECT to_jsonb(u)::text AS row FROM users u ORDER BY id`,
      ),
      projects: await tx.execute<{ row: string }>(
        sql`SELECT to_jsonb(p)::text AS row FROM projects p ORDER BY id`,
      ),
    });

    let before: Awaited<ReturnType<typeof rows>> | undefined;
    let after: Awaited<ReturnType<typeof rows>> | undefined;
    let roles: Array<{ globalRole: string; role: string }> = [];
    await expect(
      db.transaction(async (tx) => {
        // Put the table back to its pre-migration shape (the view depends on
        // the column), then run the migration's own statements.
        await tx.execute(sql`SET LOCAL client_min_messages = warning`);
        await tx.execute(
          sql`ALTER TABLE project_members DROP COLUMN role CASCADE`,
        );
        before = await rows(tx);
        for (const statement of statements) {
          await tx.execute(sql.raw(statement.replace(/;$/, "")));
        }
        after = await rows(tx);
        roles = await tx
          .selectDistinct({
            globalRole: users.role,
            role: projectMembers.role,
          })
          .from(projectMembers)
          .innerJoin(users, eq(users.id, projectMembers.userId));
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(before?.members.length).toBeGreaterThanOrEqual(5);
    expect(after).toEqual(before);
    expect(roles.map((r) => `${r.globalRole}: ${r.role}`).sort()).toEqual([
      "admin: write",
      "editor: write",
      "guest: read",
      "owner: write",
    ]);
  });

  it("the view returns the highest of a direct and a group role", async () => {
    const projectId = await newProject();
    const readDirect = await newUser();
    const ownerDirect = await newUser();
    const groupId = await newGroup();
    await db.insert(projectMembers).values([
      { userId: readDirect, projectId, role: "read" },
      { userId: ownerDirect, projectId, role: "owner" },
    ]);
    await db.insert(groupMembers).values([
      { groupId, userId: readDirect },
      { groupId, userId: ownerDirect },
    ]);
    // `read` direct + `write` via group; `owner` direct + `write` via group
    // (the second is raised to `read` below to test the other direction).
    await db
      .insert(groupProjects)
      .values({ groupId, projectId, role: "write" });

    const a = await accessOf(readDirect, projectId);
    expect(a).toHaveLength(1);
    expect(a[0]?.role).toBe("write");

    const otherProject = await newProject();
    const lowGroup = await newGroup();
    await db.insert(projectMembers).values({
      userId: ownerDirect,
      projectId: otherProject,
      role: "owner",
    });
    await db.insert(groupMembers).values({
      groupId: lowGroup,
      userId: ownerDirect,
    });
    await db
      .insert(groupProjects)
      .values({ groupId: lowGroup, projectId: otherProject, role: "read" });
    const b = await accessOf(ownerDirect, otherProject);
    expect(b).toHaveLength(1);
    expect(b[0]?.role).toBe("owner");
  });

  it("grantedAt is the earliest grant", async () => {
    const userId = await newUser();
    const projectId = await newProject();
    const groupId = await newGroup();
    const early = new Date("2020-01-01T00:00:00Z");
    const late = new Date("2024-01-01T00:00:00Z");
    await db
      .insert(projectMembers)
      .values({ userId, projectId, role: "read", createdAt: late });
    await db.insert(groupMembers).values({ groupId, userId, createdAt: early });
    await db
      .insert(groupProjects)
      .values({ groupId, projectId, role: "read", createdAt: early });
    const [row] = await accessOf(userId, projectId);
    expect(row?.grantedAt.toISOString()).toBe(early.toISOString());

    // A group grant dates from the later of the two memberships.
    const projectId2 = await newProject();
    const groupId2 = await newGroup();
    await db
      .insert(groupMembers)
      .values({ groupId: groupId2, userId, createdAt: early });
    await db.insert(groupProjects).values({
      groupId: groupId2,
      projectId: projectId2,
      role: "read",
      createdAt: late,
    });
    const [row2] = await accessOf(userId, projectId2);
    expect(row2?.grantedAt.toISOString()).toBe(late.toISOString());
  });

  it("a group grant alone gives access, and deleting the group removes it", async () => {
    const userId = await newUser();
    const projectId = await newProject();
    const groupId = await newGroup();
    await db.insert(groupMembers).values({ groupId, userId });
    await db.insert(groupProjects).values({ groupId, projectId, role: "read" });
    expect(await accessOf(userId, projectId)).toHaveLength(1);

    await db.delete(groups).where(eq(groups.id, groupId));
    expect(await accessOf(userId, projectId)).toHaveLength(0);
  });

  it("group names are unique ignoring case", async () => {
    const name = `QA-${tag}`;
    await newGroup(name);
    let code: string | undefined;
    try {
      await db.insert(groups).values({ name: name.toLowerCase() });
    } catch (e) {
      code =
        (e as { cause?: { code?: string }; code?: string }).cause?.code ??
        (e as { code?: string }).code;
    }
    expect(code).toBe("23505");
  });

  it("listProjectGrants returns the oldest grant first", async () => {
    const userId = await newUser();
    const [p1, p2, p3] = [
      await newProject(),
      await newProject(),
      await newProject(),
    ];
    const groupId = await newGroup();
    await db.insert(projectMembers).values([
      {
        userId,
        projectId: p1,
        role: "write",
        createdAt: new Date("2023-01-01"),
      },
      {
        userId,
        projectId: p2,
        role: "owner",
        createdAt: new Date("2021-01-01"),
      },
    ]);
    await db
      .insert(groupMembers)
      .values({ groupId, userId, createdAt: new Date("2022-01-01") });
    await db.insert(groupProjects).values({
      groupId,
      projectId: p3,
      role: "read",
      createdAt: new Date("2022-01-01"),
    });

    const grants = await listProjectGrants(db, userId);
    expect(grants.map((g) => g.projectId)).toEqual([p2, p3, p1]);
    expect(grants.map((g) => g.role)).toEqual(["owner", "read", "write"]);
    expect(grants[0]?.grantedAt).toBeInstanceOf(Date);
  });
});
