import {
  and,
  auditLog,
  eq,
  projectMembers,
  projects,
  sql,
  users,
} from "@furan/db";
import type { ProjectRole, UserRole } from "@furan/shared-types";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import { hashPassword } from "../src/lib/password.js";

import { createTestApp, type TestApp } from "./helpers.js";

describe("admin user CRUD", () => {
  let h: TestApp;
  let adminId: string;
  let adminJwt: string;
  let editorJwt: string;

  beforeAll(async () => {
    h = await createTestApp();
  });
  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.db.delete(users);

    const [admin] = await h.db
      .insert(users)
      .values({
        email: "admin@t.example",
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Ad",
        lastName: "Min",
        role: "admin",
        isActive: true,
      })
      .returning();
    const [editor] = await h.db
      .insert(users)
      .values({
        email: "editor@t.example",
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Ed",
        lastName: "Itor",
        role: "editor",
        isActive: true,
      })
      .returning();
    adminId = admin!.id;
    adminJwt = h.app.jwt.sign({ sub: admin!.id, role: "admin" });
    editorJwt = h.app.jwt.sign({ sub: editor!.id, role: "editor" });
  });

  test("GET /users (admin) returns list without hashedPassword", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json() as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (const u of list) {
      expect(u).not.toHaveProperty("hashedPassword");
    }
  });

  test("GET /users?q= filters by email substring (case-insensitive)", async () => {
    await h.db.insert(users).values([
      {
        email: "alice@x.example",
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Al",
        lastName: "Ice",
        role: "editor",
        isActive: true,
      },
      {
        email: "bob@x.example",
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Bo",
        lastName: "B",
        role: "editor",
        isActive: true,
      },
      {
        email: "charlie@alice.io",
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Char",
        lastName: "Lie",
        role: "guest",
        isActive: true,
      },
    ]);

    const res = await h.app.inject({
      method: "GET",
      url: "/users?q=alice",
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json() as Array<{ email: string }>;
    const emails = list.map((u) => u.email).sort();
    expect(emails).toEqual(["alice@x.example", "charlie@alice.io"]);
  });

  test("GET /users (editor) -> 403", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${editorJwt}` },
    });
    expect(res.statusCode).toBe(403);
  });

  test("POST /users (admin) creates user", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        email: "new@t.example",
        password: "secure-pw-1",
        firstName: "New",
        lastName: "User",
        role: "editor",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { email: string };
    expect(body.email).toBe("new@t.example");
  });

  test("POST /users (admin) - duplicate email -> 409", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        email: "admin@t.example",
        password: "secure-pw-1",
        firstName: "Dup",
        lastName: "User",
        role: "editor",
      },
    });
    expect(res.statusCode).toBe(409);
  });

  test("POST /users (admin) - weak password -> 400", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        email: "weak@t.example",
        password: "short",
        firstName: "W",
        lastName: "K",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  test("PATCH /users/:id (admin) updates role", async () => {
    const list = await h.app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    const editorRow = (list.json() as Array<{ id: string; role: string }>).find(
      (u) => u.role === "editor",
    );
    if (!editorRow) throw new Error("editor not seeded");

    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${editorRow.id}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "admin" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { role: string }).role).toBe("admin");
  });

  test("PATCH /users/:id (admin) - cannot disable self", async () => {
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${adminId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { isActive: false },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("cannot_disable_self");
  });

  test("PATCH /users/:id (admin) - unknown id -> 404", async () => {
    const res = await h.app.inject({
      method: "PATCH",
      url: "/users/00000000-0000-0000-0000-000000000000",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "editor" },
    });
    expect(res.statusCode).toBe(404);
  });

  async function findUserId(role: string): Promise<string> {
    const list = await h.app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    const row = (list.json() as Array<{ id: string; role: string }>).find(
      (u) => u.role === role,
    );
    if (!row) throw new Error(`no ${role} seeded`);
    return row.id;
  }

  test("PATCH /users/:id (admin) - cannot change own role", async () => {
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${adminId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "editor" },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe(
      "cannot_change_own_role",
    );
  });

  // Post-RBAC-hardening, auth resolves the LIVE DB role rather than trusting the
  // JWT claim, so a forged/stale token claiming role:"admin" for an editor no
  // longer passes the admin gate — it's rejected 403 before any mutation. This
  // is why the previous "last admin" integration scenario (an editor wielding a
  // stale admin token to demote the sole real admin) is unreachable via
  // legitimate auth: any caller who DID pass the admin gate would be counted in
  // otherActiveAdminCount, so the target is never the last one. The last-admin
  // integrity invariant itself is covered by the pure-function unit tests in
  // users-admin-guards.test.ts and enforced atomically in the UPDATE WHERE.
  test("PATCH /users/:id - a forged admin JWT for an editor is rejected (live role wins)", async () => {
    const editorId = await findUserId("editor");
    const forgedAdminJwt = h.app.jwt.sign({ sub: editorId, role: "admin" });
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${adminId}`,
      headers: { authorization: `Bearer ${forgedAdminJwt}` },
      payload: { role: "editor" },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("forbidden");
  });

  test("PATCH /users/:id - a forged admin JWT cannot deactivate an admin (live role wins)", async () => {
    const editorId = await findUserId("editor");
    const forgedAdminJwt = h.app.jwt.sign({ sub: editorId, role: "admin" });
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${adminId}`,
      headers: { authorization: `Bearer ${forgedAdminJwt}` },
      payload: { isActive: false },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("forbidden");
  });

  test("PATCH /users/:id - can demote an admin when another admin remains", async () => {
    const editorId = await findUserId("editor");
    // Promote the editor so there are two admins.
    await h.app.inject({
      method: "PATCH",
      url: `/users/${editorId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "admin" },
    });
    // Now demoting that second admin is allowed (the seed admin remains).
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${editorId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "editor" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { role: string }).role).toBe("editor");
  });

  async function insertOwner(email: string): Promise<string> {
    const [owner] = await h.db
      .insert(users)
      .values({
        email,
        hashedPassword: await hashPassword("x12345678"),
        firstName: "Ow",
        lastName: "Ner",
        role: "owner",
        isActive: true,
      })
      .returning();
    return owner!.id;
  }

  // An admin who could grant the owner role could appoint an owner it
  // controls and have it demote the real owners.
  test("POST /users - an admin cannot create an owner while an owner exists", async () => {
    await insertOwner("owner@t.example");
    const res = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        email: "puppet@t.example",
        password: "x12345678",
        firstName: "Pu",
        lastName: "Ppet",
        role: "owner",
      },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("owner_protected");
  });

  test("POST /users - an admin creates the first owner, and an owner creates more", async () => {
    const first = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        email: "first-owner@t.example",
        password: "x12345678",
        firstName: "Fi",
        lastName: "Rst",
        role: "owner",
      },
    });
    expect(first.statusCode).toBe(201);
    const ownerJwt = h.app.jwt.sign({
      sub: (first.json() as { id: string }).id,
      role: "owner",
    });
    const second = await h.app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: {
        email: "second-owner@t.example",
        password: "x12345678",
        firstName: "Se",
        lastName: "Cond",
        role: "owner",
      },
    });
    expect(second.statusCode).toBe(201);
  });

  test("PATCH /users/:id - an admin cannot promote anyone to owner while an owner exists", async () => {
    await insertOwner("owner@t.example");
    const editorId = await findUserId("editor");
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${editorId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "owner" },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("owner_protected");
  });

  test("PATCH /users/:id - an admin promotes the first owner; an owner promotes more", async () => {
    const editorId = await findUserId("editor");
    const first = await h.app.inject({
      method: "PATCH",
      url: `/users/${editorId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { role: "owner" },
    });
    expect(first.statusCode).toBe(200);
    const ownerJwt = h.app.jwt.sign({ sub: editorId, role: "owner" });
    const res = await h.app.inject({
      method: "PATCH",
      url: `/users/${adminId}`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { role: "owner" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { role: string }).role).toBe("owner");
  });

  // A guest's stored project roles must be the Read they get: the role
  // pickers show Read, and promoting them must not hand an old role back.
  describe("PATCH /users/:id - project roles of someone made a guest", () => {
    const made: string[] = [];
    let first: string;
    let second: string;

    beforeEach(async () => {
      const rows = await h.db
        .insert(projects)
        .values([{ name: "guest-roles-1" }, { name: "guest-roles-2" }])
        .returning({ id: projects.id });
      [first, second] = rows.map((r) => r.id) as [string, string];
      made.push(first, second);
      await h.db.delete(auditLog).where(eq(auditLog.action, "user.updated"));
    });
    afterEach(async () => {
      h.app.cache = null;
      for (const id of made.splice(0)) {
        await h.db.delete(projects).where(eq(projects.id, id));
      }
    });

    const grant = (userId: string, projectId: string, role: ProjectRole) =>
      h.db.insert(projectMembers).values({ userId, projectId, role });
    const storedRoles = async (userId: string) => {
      const rows = await h.db
        .select({
          projectId: projectMembers.projectId,
          role: projectMembers.role,
        })
        .from(projectMembers)
        .where(eq(projectMembers.userId, userId));
      return Object.fromEntries(rows.map((r) => [r.projectId, r.role]));
    };
    const setRole = (id: string, role: UserRole, jwt = adminJwt) =>
      h.app.inject({
        method: "PATCH",
        url: `/users/${id}`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { role },
      });
    const audits = async (userId: string) =>
      (
        await h.db
          .select({ metadata: auditLog.metadata })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, "user.updated"),
              eq(auditLog.targetId, userId),
            ),
          )
          .orderBy(auditLog.createdAt)
      ).map((r) => r.metadata as Record<string, unknown>);

    test("an editor made a guest, then an editor again, has Read everywhere; nobody else changes", async () => {
      const editorId = await findUserId("editor");
      await grant(editorId, first, "owner");
      await grant(editorId, second, "write");
      await grant(adminId, first, "owner");

      expect((await setRole(editorId, "guest")).statusCode).toBe(200);
      expect(await storedRoles(editorId)).toEqual({
        [first]: "read",
        [second]: "read",
      });
      expect((await setRole(editorId, "editor")).statusCode).toBe(200);
      expect(await storedRoles(editorId)).toEqual({
        [first]: "read",
        [second]: "read",
      });
      expect(await storedRoles(adminId)).toEqual({ [first]: "owner" });

      const [demoted, promoted] = await audits(editorId);
      expect(demoted).toMatchObject({ oldRole: "editor", newRole: "guest" });
      expect([...(demoted?.projectRolesSetToRead as string[])].sort()).toEqual(
        [first, second].sort(),
      );
      expect(promoted).toEqual({
        oldRole: "guest",
        newRole: "editor",
        oldIsActive: true,
        newIsActive: true,
      });
    });

    test("an admin made a guest ends at Read where they had an Owner grant", async () => {
      const otherAdminId = await findUserId("editor");
      await h.db
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.id, otherAdminId));
      await grant(otherAdminId, first, "owner");
      expect((await setRole(otherAdminId, "guest")).statusCode).toBe(200);
      expect(await storedRoles(otherAdminId)).toEqual({ [first]: "read" });
    });

    test("lowering what a guest still had stored is recorded, though their role stays guest", async () => {
      const guestId = await findUserId("editor");
      await h.db
        .update(users)
        .set({ role: "guest" })
        .where(eq(users.id, guestId));
      await grant(guestId, first, "write");
      await grant(guestId, second, "read");
      expect((await setRole(guestId, "guest")).statusCode).toBe(200);
      expect(await storedRoles(guestId)).toEqual({
        [first]: "read",
        [second]: "read",
      });
      expect(await audits(guestId)).toEqual([
        expect.objectContaining({
          oldRole: "guest",
          newRole: "guest",
          projectRolesSetToRead: [first],
        }),
      ]);
      // Nothing left to lower: nothing to record.
      expect((await setRole(guestId, "guest")).statusCode).toBe(200);
      expect(await audits(guestId)).toHaveLength(1);
    });

    test("another change of role leaves the project roles alone", async () => {
      const editorId = await findUserId("editor");
      await grant(editorId, first, "owner");
      expect((await setRole(editorId, "admin")).statusCode).toBe(200);
      expect((await setRole(editorId, "editor")).statusCode).toBe(200);
      expect(await storedRoles(editorId)).toEqual({ [first]: "owner" });
    });

    test("a refused demotion leaves the project roles alone", async () => {
      // The last admin-capable user: the actor's cached admin role is stale.
      const actorId = await findUserId("editor");
      await grant(adminId, first, "owner");
      h.app.cache = {
        get: (id) =>
          Promise.resolve(
            id === actorId ? { role: "admin", isActive: true } : null,
          ),
        set: () => Promise.resolve(),
        del: () => Promise.resolve(),
      };
      const last = await setRole(
        adminId,
        "guest",
        h.app.jwt.sign({ sub: actorId, role: "admin" }),
      );
      expect(last.statusCode).toBe(409);
      expect((last.json() as { code: string }).code).toBe("last_admin");
      h.app.cache = null;

      const ownerId = await insertOwner("protected-owner@t.example");
      await grant(ownerId, second, "write");
      expect((await setRole(ownerId, "guest")).statusCode).toBe(403);

      expect(await storedRoles(adminId)).toEqual({ [first]: "owner" });
      expect(await storedRoles(ownerId)).toEqual({ [second]: "write" });
    });

    test("when the project roles can't be changed, the global role isn't either", async () => {
      const editorId = await findUserId("editor");
      await grant(editorId, first, "owner");
      await h.db.execute(sql`
        CREATE FUNCTION test_refuse_role_change() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$`);
      await h.db.execute(sql`
        CREATE TRIGGER test_refuse_role_change BEFORE UPDATE ON project_members
        FOR EACH ROW EXECUTE FUNCTION test_refuse_role_change()`);
      try {
        expect((await setRole(editorId, "guest")).statusCode).toBe(500);
      } finally {
        await h.db.execute(
          sql`DROP FUNCTION test_refuse_role_change() CASCADE`,
        );
      }
      const [user] = await h.db
        .select({ role: users.role })
        .from(users)
        .where(eq(users.id, editorId));
      expect(user?.role).toBe("editor");
      expect(await storedRoles(editorId)).toEqual({ [first]: "owner" });
      expect(await audits(editorId)).toEqual([]);
    });
  });
});
