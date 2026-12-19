import type { AddressInfo } from "node:net";

import {
  and,
  auditLog,
  baselines,
  builds,
  diffRegions,
  eq,
  projectMembers,
  projects,
  screenshots,
  sql,
  testRuns,
  testVariations,
  users,
} from "@furan/db";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import type { MemberProjectsCache } from "../src/lib/member-projects-cache.js";
import { hashPassword } from "../src/lib/password.js";
import type { AppRouter } from "../src/trpc/v1/router.js";

import { createTestApp, type TestApp } from "./helpers.js";

const skip = !process.env.DATABASE_URL;
const d = skip ? describe.skip : describe;

interface Seeded {
  adminId: string;
  adminJwt: string;
  editorMemberId: string;
  editorMemberJwt: string;
  editorOutsiderId: string;
  editorOutsiderJwt: string;
  projectOwnerId: string;
  projectOwnerJwt: string;
  otherAdminId: string;
  otherAdminEmail: string;
  editorCandidateId: string;
  editorCandidateEmail: string;
  guestCandidateId: string;
  guestCandidateEmail: string;
  projectId: string;
}

async function seed(h: TestApp): Promise<Seeded> {
  // FK-order: dependents before parents. Same pattern used by trpc-runs.test.ts.
  await h.db.delete(diffRegions);
  await h.db.delete(screenshots);
  await h.db.delete(baselines);
  await h.db.delete(testRuns);
  await h.db.delete(testVariations);
  await h.db.delete(builds);
  await h.db.delete(auditLog);
  await h.db.delete(projectMembers);
  await h.db.delete(projects);
  await h.db.delete(users);

  const [admin] = await h.db
    .insert(users)
    .values({
      email: "admin@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ad",
      lastName: "Min",
      role: "admin",
      isActive: true,
    })
    .returning();
  const [editorMember] = await h.db
    .insert(users)
    .values({
      email: "editor-member@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ed",
      lastName: "Mem",
      role: "editor",
      isActive: true,
    })
    .returning();
  const [projectOwner] = await h.db
    .insert(users)
    .values({
      email: "project-owner@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Pro",
      lastName: "Owner",
      role: "editor",
      isActive: true,
    })
    .returning();
  const [otherAdmin] = await h.db
    .insert(users)
    .values({
      email: "other-admin@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Oth",
      lastName: "Admin",
      role: "admin",
      isActive: true,
    })
    .returning();
  const [editorOutsider] = await h.db
    .insert(users)
    .values({
      email: "editor-outsider@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ed",
      lastName: "Out",
      role: "editor",
      isActive: true,
    })
    .returning();
  const [editorCandidate] = await h.db
    .insert(users)
    .values({
      email: "editor-candidate@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ed",
      lastName: "Cand",
      role: "editor",
      isActive: true,
    })
    .returning();
  const [guestCandidate] = await h.db
    .insert(users)
    .values({
      email: "guest-candidate@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Gu",
      lastName: "Cand",
      role: "guest",
      isActive: true,
    })
    .returning();

  const [project] = await h.db
    .insert(projects)
    .values({ name: "alpha" })
    .returning();

  // editorMember is a project_members row; admin is implicitly granted via
  // admin-bypass in projectMember middleware; editorOutsider is NOT a member.
  await h.db.insert(projectMembers).values([
    { userId: editorMember!.id, projectId: project!.id, role: "write" },
    { userId: projectOwner!.id, projectId: project!.id, role: "owner" },
    { userId: otherAdmin!.id, projectId: project!.id, role: "write" },
  ]);

  return {
    adminId: admin!.id,
    adminJwt: h.app.jwt.sign({ sub: admin!.id, role: "admin" }),
    editorMemberId: editorMember!.id,
    editorMemberJwt: h.app.jwt.sign({
      sub: editorMember!.id,
      role: "editor",
    }),
    projectOwnerId: projectOwner!.id,
    projectOwnerJwt: h.app.jwt.sign({ sub: projectOwner!.id, role: "editor" }),
    otherAdminId: otherAdmin!.id,
    otherAdminEmail: otherAdmin!.email,
    editorOutsiderId: editorOutsider!.id,
    editorOutsiderJwt: h.app.jwt.sign({
      sub: editorOutsider!.id,
      role: "editor",
    }),
    editorCandidateId: editorCandidate!.id,
    editorCandidateEmail: editorCandidate!.email,
    guestCandidateId: guestCandidate!.id,
    guestCandidateEmail: guestCandidate!.email,
    projectId: project!.id,
  };
}

function makeClient(baseUrl: string, jwt?: string) {
  return createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: `${baseUrl}/trpc`,
        headers: jwt ? { authorization: `Bearer ${jwt}` } : {},
      }),
    ],
  });
}

d("tRPC members router", () => {
  let h: TestApp;
  let baseUrl: string;
  let s: Seeded;
  const cacheDel = vi.fn<(userId: string) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const cache: MemberProjectsCache = {
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(),
    del: cacheDel,
  };

  beforeAll(async () => {
    h = await createTestApp({ memberProjectsCache: cache });
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = h.app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    s = await seed(h);
    cacheDel.mockClear();
  });

  /** The error a call rejects with, so a test can assert code + message. */
  async function failure(
    call: Promise<unknown>,
  ): Promise<TRPCClientError<AppRouter>> {
    try {
      await call;
    } catch (e) {
      return e as TRPCClientError<AppRouter>;
    }
    throw new Error("expected the call to fail");
  }

  const roleOf = async (projectId: string, userId: string) =>
    (
      await h.db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, userId),
          ),
        )
    )[0]?.role;

  test("list: admin caller (admin-bypass) receives rows for any project", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    const rows = await client.members.list.query({ projectId: s.projectId });
    expect(Array.isArray(rows)).toBe(true);
    expect(rows).toHaveLength(3);
    const row = rows.find((r) => r.userId === s.editorMemberId);
    expect(row?.email).toBe("editor-member@t.example");
    expect(row?.role).toBe("write");
    expect(row?.globalRole).toBe("editor");
    expect(rows.find((r) => r.userId === s.projectOwnerId)?.role).toBe("owner");
  });

  test("list: a project owner receives rows", async () => {
    const client = makeClient(baseUrl, s.projectOwnerJwt);
    const rows = await client.members.list.query({ projectId: s.projectId });
    expect(rows).toHaveLength(3);
  });

  test("list: a Write member gets insufficient_project_role", async () => {
    const client = makeClient(baseUrl, s.editorMemberJwt);
    const err = await failure(
      client.members.list.query({ projectId: s.projectId }),
    );
    expect(err.data?.code).toBe("FORBIDDEN");
    expect(err.message).toBe("insufficient_project_role");
  });

  test("list: non-member editor receives FORBIDDEN", async () => {
    const client = makeClient(baseUrl, s.editorOutsiderJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.list.query({ projectId: s.projectId });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("FORBIDDEN");
  });

  test("add: admin appends an editor; list reflects the new membership", async () => {
    const adminClient = makeClient(baseUrl, s.adminJwt);
    const res = await adminClient.members.add.mutate({
      projectId: s.projectId,
      email: s.editorCandidateEmail,
    });
    expect(res).toEqual({ added: true });

    const rows = await adminClient.members.list.query({
      projectId: s.projectId,
    });
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.userId)).toContain(s.editorCandidateId);
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBe("write");
  });

  test("a project owner who is not an admin can add, re-role and remove an editor", async () => {
    const client = makeClient(baseUrl, s.projectOwnerJwt);
    await client.members.add.mutate({
      projectId: s.projectId,
      email: s.editorCandidateEmail,
      role: "read",
    });
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBe("read");

    await client.members.setRole.mutate({
      projectId: s.projectId,
      userId: s.editorCandidateId,
      role: "owner",
    });
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBe("owner");

    await client.members.remove.mutate({
      projectId: s.projectId,
      userId: s.editorCandidateId,
    });
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBeUndefined();
  });

  test("a project owner cannot add, re-role or remove an admin or owner", async () => {
    const client = makeClient(baseUrl, s.projectOwnerJwt);
    const attempts = [
      client.members.add.mutate({
        projectId: s.projectId,
        email: s.otherAdminEmail,
      }),
      client.members.setRole.mutate({
        projectId: s.projectId,
        userId: s.otherAdminId,
        role: "read",
      }),
      client.members.remove.mutate({
        projectId: s.projectId,
        userId: s.otherAdminId,
      }),
    ];
    for (const attempt of attempts) {
      const err = await failure(attempt);
      expect(err.data?.code).toBe("FORBIDDEN");
      expect(err.message).toBe("admin_grant_protected");
    }
    expect(await roleOf(s.projectId, s.otherAdminId)).toBe("write");

    // A global owner is protected the same way.
    const [globalOwner] = await h.db
      .insert(users)
      .values({
        email: "global-owner@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "Glo",
        lastName: "Owner",
        role: "owner",
        isActive: true,
      })
      .returning();
    const err = await failure(
      client.members.add.mutate({
        projectId: s.projectId,
        email: globalOwner!.email,
      }),
    );
    expect(err.message).toBe("admin_grant_protected");

    // An admin may.
    const adminClient = makeClient(baseUrl, s.adminJwt);
    await adminClient.members.setRole.mutate({
      projectId: s.projectId,
      userId: s.otherAdminId,
      role: "read",
    });
    expect(await roleOf(s.projectId, s.otherAdminId)).toBe("read");
  });

  test("a project owner cannot add a deactivated account, as if it did not exist", async () => {
    await h.db
      .update(users)
      .set({ isActive: false })
      .where(eq(users.id, s.editorCandidateId));
    const err = await failure(
      makeClient(baseUrl, s.projectOwnerJwt).members.add.mutate({
        projectId: s.projectId,
        email: s.editorCandidateEmail,
      }),
    );
    expect(err.data?.code).toBe("NOT_FOUND");
    expect(err.message).toBe("no_user_with_that_email");
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBeUndefined();
  });

  test("an admin can still add a deactivated account", async () => {
    await h.db
      .update(users)
      .set({ isActive: false })
      .where(eq(users.id, s.editorCandidateId));
    await makeClient(baseUrl, s.adminJwt).members.add.mutate({
      projectId: s.projectId,
      email: s.editorCandidateEmail,
    });
    expect(await roleOf(s.projectId, s.editorCandidateId)).toBe("write");
  });

  test("setRole: a user with no direct grant is not_a_member", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    const err = await failure(
      client.members.setRole.mutate({
        projectId: s.projectId,
        userId: s.editorOutsiderId,
        role: "read",
      }),
    );
    expect(err.data?.code).toBe("NOT_FOUND");
    expect(err.message).toBe("not_a_member");
  });

  test("setRole writes a member.role_changed audit row and clears the cache; the same role writes nothing", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.setRole.mutate({
      projectId: s.projectId,
      userId: s.editorMemberId,
      role: "read",
    });
    expect(cacheDel).toHaveBeenCalledWith(s.editorMemberId);
    const rows = await h.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "member.role_changed"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetId).toBe(s.projectId);
    expect(rows[0]?.metadata).toEqual({
      userId: s.editorMemberId,
      from: "write",
      to: "read",
    });

    cacheDel.mockClear();
    await client.members.setRole.mutate({
      projectId: s.projectId,
      userId: s.editorMemberId,
      role: "read",
    });
    expect(
      await h.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "member.role_changed")),
    ).toHaveLength(1);
  });

  test("setRole: a grant removed meanwhile is not_a_member, and writes no audit row", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    let call: Promise<unknown> | undefined;
    // Removed but not committed: setRole still reads the grant, then waits
    // for this transaction before it can update the row.
    await h.db.transaction(async (tx) => {
      await tx
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, s.projectId),
            eq(projectMembers.userId, s.editorMemberId),
          ),
        );
      const [me] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      call = client.members.setRole
        .mutate({
          projectId: s.projectId,
          userId: s.editorMemberId,
          role: "read",
        })
        .catch((err: unknown) => err);
      await vi.waitFor(
        async () => {
          const blocked = await h.db.execute(
            sql`SELECT 1 FROM pg_stat_activity WHERE ${me!.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          expect(blocked).toHaveLength(1);
        },
        { timeout: 5000 },
      );
    });
    expect(await call).toMatchObject({
      message: "not_a_member",
      data: { code: "NOT_FOUND" },
    });
    expect(cacheDel).not.toHaveBeenCalled();
    expect(
      await h.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "member.role_changed")),
    ).toEqual([]);
  });

  test("add and remove clear the target's member-projects cache", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.add.mutate({
      projectId: s.projectId,
      email: s.editorCandidateEmail,
    });
    expect(cacheDel).toHaveBeenCalledWith(s.editorCandidateId);
    cacheDel.mockClear();
    await client.members.remove.mutate({
      projectId: s.projectId,
      userId: s.editorCandidateId,
    });
    expect(cacheDel).toHaveBeenCalledWith(s.editorCandidateId);
  });

  test("add: a Write member gets insufficient_project_role", async () => {
    const client = makeClient(baseUrl, s.editorMemberJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.add.mutate({
        projectId: s.projectId,
        email: s.editorCandidateEmail,
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err?.data?.code).toBe("FORBIDDEN");
    expect(err?.message).toBe("insufficient_project_role");
  });

  test("add accepts a guest and stores read", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.add.mutate({
      projectId: s.projectId,
      email: s.guestCandidateEmail,
      role: "owner",
    });
    expect(await roleOf(s.projectId, s.guestCandidateId)).toBe("read");
    const audit = await h.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "member.add"));
    expect(audit[0]?.metadata).toMatchObject({ role: "read" });
  });

  test("REST POST /projects/:id/members takes a role, defaults to write, and stores read for a guest", async () => {
    const post = (userId: string, role?: string) =>
      h.app.inject({
        method: "POST",
        url: `/projects/${s.projectId}/members`,
        headers: { authorization: `Bearer ${s.adminJwt}` },
        payload: role ? { userId, role } : { userId },
      });
    const owner = await post(s.editorCandidateId, "owner");
    expect(owner.statusCode).toBe(201);
    expect(owner.json()).toMatchObject({ role: "owner" });
    const guest = await post(s.guestCandidateId, "owner");
    expect(guest.statusCode).toBe(201);
    expect(guest.json()).toMatchObject({ role: "read" });
    const plain = await post(s.editorOutsiderId);
    expect(plain.json()).toMatchObject({ role: "write" });
    const bad = await post(s.otherAdminId, "boss");
    expect(bad.statusCode).toBe(400);
  });

  test("setRole keeps a guest at read", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.add.mutate({
      projectId: s.projectId,
      email: s.guestCandidateEmail,
    });
    await client.members.setRole.mutate({
      projectId: s.projectId,
      userId: s.guestCandidateId,
      role: "owner",
    });
    expect(await roleOf(s.projectId, s.guestCandidateId)).toBe("read");
  });

  test("add: duplicate membership rejected as CONFLICT", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    // editorMember is already on the project (seeded directly into project_members).
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.add.mutate({
        projectId: s.projectId,
        email: "editor-member@t.example",
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("CONFLICT");
    expect(err?.message).toMatch(/already_a_member/);
  });

  test("remove: deletes the join row; the removed editor can no longer list", async () => {
    const adminClient = makeClient(baseUrl, s.adminJwt);
    const res = await adminClient.members.remove.mutate({
      projectId: s.projectId,
      userId: s.editorMemberId,
    });
    expect(res).toEqual({ removed: true });

    // DB-level confirmation.
    const remaining = await h.db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, s.projectId));
    expect(remaining).toHaveLength(2);

    // The removed editor now hits FORBIDDEN on list.
    const editorClient = makeClient(baseUrl, s.editorMemberJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await editorClient.members.list.query({ projectId: s.projectId });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("FORBIDDEN");
  });
});

interface AssignSeeded {
  adminId: string;
  adminJwt: string;
  editorId: string;
  editorJwt: string;
  targetUserId: string;
  projectAId: string;
  projectBId: string;
  projectCId: string;
}

/**
 * Independent seed for the assignment procedures: needs three projects
 * (A, B, C) and a target user pre-assigned to {A, B} so reconciliation to
 * {A, C} can be observed.
 */
async function seedAssign(h: TestApp): Promise<AssignSeeded> {
  await h.db.delete(diffRegions);
  await h.db.delete(screenshots);
  await h.db.delete(baselines);
  await h.db.delete(testRuns);
  await h.db.delete(testVariations);
  await h.db.delete(builds);
  await h.db.delete(auditLog);
  await h.db.delete(projectMembers);
  await h.db.delete(users);
  await h.db.delete(projects);

  const [admin] = await h.db
    .insert(users)
    .values({
      email: "admin@assign.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ad",
      lastName: "Min",
      role: "admin",
      isActive: true,
    })
    .returning();
  const [editor] = await h.db
    .insert(users)
    .values({
      email: "editor@assign.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ed",
      lastName: "Itor",
      role: "editor",
      isActive: true,
    })
    .returning();
  const [target] = await h.db
    .insert(users)
    .values({
      email: "target@assign.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Tar",
      lastName: "Get",
      role: "editor",
      isActive: true,
    })
    .returning();

  const [projectA] = await h.db
    .insert(projects)
    .values({ name: "proj-a" })
    .returning();
  const [projectB] = await h.db
    .insert(projects)
    .values({ name: "proj-b" })
    .returning();
  const [projectC] = await h.db
    .insert(projects)
    .values({ name: "proj-c" })
    .returning();

  // target starts in {A, B}.
  await h.db.insert(projectMembers).values([
    { userId: target!.id, projectId: projectA!.id },
    { userId: target!.id, projectId: projectB!.id },
  ]);

  return {
    adminId: admin!.id,
    adminJwt: h.app.jwt.sign({ sub: admin!.id, role: "admin" }),
    editorId: editor!.id,
    editorJwt: h.app.jwt.sign({ sub: editor!.id, role: "editor" }),
    targetUserId: target!.id,
    projectAId: projectA!.id,
    projectBId: projectB!.id,
    projectCId: projectC!.id,
  };
}

d("tRPC members assignment (admin)", () => {
  let h: TestApp;
  let baseUrl: string;
  let s: AssignSeeded;

  beforeAll(async () => {
    h = await createTestApp();
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = h.app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    s = await seedAssign(h);
  });

  test("listUserProjects: returns the user's project ids", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    const ids = await client.members.listUserProjects.query({
      userId: s.targetUserId,
    });
    expect(
      [...ids].sort((a, b) => a.projectId.localeCompare(b.projectId)),
    ).toEqual(
      [
        { projectId: s.projectAId, role: "write" },
        { projectId: s.projectBId, role: "write" },
      ].sort((a, b) => a.projectId.localeCompare(b.projectId)),
    );
  });

  test("setUserProjects: reconciles memberships {A,B} -> {A,C} and sets default A", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    const res = await client.members.setUserProjects.mutate({
      userId: s.targetUserId,
      projects: [
        { projectId: s.projectAId, role: "write" },
        { projectId: s.projectCId, role: "write" },
      ],
      defaultProjectId: s.projectAId,
    });
    expect(res).toEqual({ ok: true });

    // Membership set is now {A, C}.
    const rows = await h.db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, s.targetUserId));
    expect(rows.map((r) => r.projectId).sort()).toEqual(
      [s.projectAId, s.projectCId].sort(),
    );

    // default_project_id is now A.
    const [u] = await h.db
      .select({ defaultProjectId: users.defaultProjectId })
      .from(users)
      .where(eq(users.id, s.targetUserId));
    expect(u?.defaultProjectId).toBe(s.projectAId);
  });

  test("setUserProjects: rejects a defaultProjectId not in projectIds (BAD_REQUEST)", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.setUserProjects.mutate({
        userId: s.targetUserId,
        projects: [
          { projectId: s.projectAId, role: "write" },
          { projectId: s.projectCId, role: "write" },
        ],
        defaultProjectId: s.projectBId, // not in {A, C}
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("BAD_REQUEST");
    expect(err?.message).toMatch(/default_must_be_one_of_assigned_projects/);
  });

  test("setUserProjects: non-admin (editor) caller receives FORBIDDEN", async () => {
    const client = makeClient(baseUrl, s.editorJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.setUserProjects.mutate({
        userId: s.targetUserId,
        projects: [{ projectId: s.projectAId, role: "write" }],
        defaultProjectId: s.projectAId,
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("FORBIDDEN");
  });

  test("setUserProjects: deduplicates repeated projectIds on insert (no 500)", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    const res = await client.members.setUserProjects.mutate({
      userId: s.targetUserId,
      // listed twice, not yet a member: the last role given is kept
      projects: [
        { projectId: s.projectCId, role: "read" },
        { projectId: s.projectCId, role: "owner" },
      ],
      defaultProjectId: s.projectCId,
    });
    expect(res).toEqual({ ok: true });
    const rows = await h.db
      .select({
        projectId: projectMembers.projectId,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .where(eq(projectMembers.userId, s.targetUserId));
    expect(rows).toEqual([{ projectId: s.projectCId, role: "owner" }]);
  });

  test("setUserProjects: unknown projectId is a clean BAD_REQUEST (not 500)", async () => {
    const client = makeClient(baseUrl, s.adminJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.setUserProjects.mutate({
        userId: s.targetUserId,
        projects: [
          { projectId: "00000000-0000-0000-0000-000000000000", role: "write" },
        ],
        defaultProjectId: null,
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("BAD_REQUEST");
    expect(err?.message).toMatch(/unknown_project_id/);
  });

  test("listUserProjects: non-admin (editor) caller receives FORBIDDEN", async () => {
    const client = makeClient(baseUrl, s.editorJwt);
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.listUserProjects.query({ userId: s.targetUserId });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err).toBeDefined();
    expect(err?.data?.code).toBe("FORBIDDEN");
  });

  test("setUserProjects updates the role of an existing grant in place and audits the roles", async () => {
    const before = await h.db
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.userId, s.targetUserId),
          eq(projectMembers.projectId, s.projectAId),
        ),
      );
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.setUserProjects.mutate({
      userId: s.targetUserId,
      projects: [
        { projectId: s.projectAId, role: "owner" },
        { projectId: s.projectBId, role: "write" },
      ],
      defaultProjectId: s.projectAId,
    });
    const after = await h.db
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.userId, s.targetUserId),
          eq(projectMembers.projectId, s.projectAId),
        ),
      );
    expect(after[0]?.role).toBe("owner");
    expect(after[0]?.id).toBe(before[0]?.id);
    expect(after[0]?.createdAt).toEqual(before[0]?.createdAt);

    const audit = await h.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "member.set_projects"));
    expect(audit[0]?.metadata).toEqual({
      projects: [
        { projectId: s.projectAId, role: "owner" },
        { projectId: s.projectBId, role: "write" },
      ],
      defaultProjectId: s.projectAId,
    });
  });

  test("setUserProjects stores read for a guest, and keeps the owner-protection rule", async () => {
    const [guest] = await h.db
      .insert(users)
      .values({
        email: "guest@assign.example",
        hashedPassword: await hashPassword("x"),
        firstName: "Gu",
        lastName: "Est",
        role: "guest",
        isActive: true,
      })
      .returning();
    const client = makeClient(baseUrl, s.adminJwt);
    await client.members.setUserProjects.mutate({
      userId: guest!.id,
      projects: [{ projectId: s.projectAId, role: "owner" }],
      defaultProjectId: null,
    });
    const rows = await h.db
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.userId, guest!.id));
    expect(rows).toEqual([{ role: "read" }]);

    const [owner] = await h.db
      .insert(users)
      .values({
        email: "owner@assign.example",
        hashedPassword: await hashPassword("x"),
        firstName: "Ow",
        lastName: "Ner",
        role: "owner",
        isActive: true,
      })
      .returning();
    let err: TRPCClientError<AppRouter> | undefined;
    try {
      await client.members.setUserProjects.mutate({
        userId: owner!.id,
        projects: [],
        defaultProjectId: null,
      });
    } catch (e) {
      err = e as TRPCClientError<AppRouter>;
    }
    expect(err?.message).toBe("owner_protected");
  });
});
