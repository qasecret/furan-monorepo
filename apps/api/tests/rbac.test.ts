import { eq, projectMembers, projects, users } from "@furan/db";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import { requireProjectMember } from "../src/hooks/require-project-member.js";
import { requireRole } from "../src/hooks/require-role.js";
import { hashPassword } from "../src/lib/password.js";

import { createTestApp, type TestApp } from "./helpers.js";

describe("RBAC hooks", () => {
  let h: TestApp;
  let adminJwt: string;
  let editorJwt: string;
  let guestJwt: string;
  let editorId: string;
  let guestId: string;
  let memberProjectId: string;
  let nonMemberProjectId: string;

  beforeAll(async () => {
    h = await createTestApp({ skipReady: true });
    // Register probe routes exercising each hook.
    h.app.get(
      "/_test/admin-only",
      { preHandler: [h.app.authenticate, requireRole("admin")] },
      async () => ({ ok: true }),
    );
    h.app.get(
      "/_test/project/:id",
      {
        preHandler: [
          h.app.authenticate,
          requireProjectMember("read", { from: { params: "id" } }),
        ],
      },
      async (req) => ({ projectRole: req.projectRole }),
    );
    for (const action of ["write", "configure"] as const) {
      h.app.post(
        `/_test/project/:id/${action}`,
        {
          preHandler: [
            h.app.authenticate,
            requireProjectMember(action, { from: { params: "id" } }),
          ],
        },
        async (req) => ({ projectRole: req.projectRole }),
      );
    }
    await h.app.ready();
  });
  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    // FK-order: dependents before parents.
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
    const [editor] = await h.db
      .insert(users)
      .values({
        email: "editor@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "Ed",
        lastName: "Itor",
        role: "editor",
        isActive: true,
      })
      .returning();
    const [guest] = await h.db
      .insert(users)
      .values({
        email: "guest@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "G",
        lastName: "U",
        role: "guest",
        isActive: true,
      })
      .returning();

    editorId = editor!.id;
    guestId = guest!.id;
    adminJwt = h.app.jwt.sign({ sub: admin!.id, role: "admin" });
    editorJwt = h.app.jwt.sign({ sub: editor!.id, role: "editor" });
    guestJwt = h.app.jwt.sign({ sub: guest!.id, role: "guest" });

    const [pA] = await h.db
      .insert(projects)
      .values({ name: "alpha" })
      .returning();
    const [pB] = await h.db
      .insert(projects)
      .values({ name: "beta" })
      .returning();
    memberProjectId = pA!.id;
    nonMemberProjectId = pB!.id;

    await h.db.insert(projectMembers).values({
      userId: editor!.id,
      projectId: memberProjectId,
    });
  });

  test("requireRole('admin'): admin 200", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: "/_test/admin-only",
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(res.statusCode).toBe(200);
  });

  test("requireRole('admin'): editor 403", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: "/_test/admin-only",
      headers: { authorization: `Bearer ${editorJwt}` },
    });
    expect(res.statusCode).toBe(403);
  });

  test("requireProjectMember: admin bypass", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: `/_test/project/${nonMemberProjectId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ projectRole: "owner" });
  });

  /** The probe's answer to each action: the role, or the refusal's code. */
  async function outcomes(jwt: string) {
    const out: Record<string, string> = {};
    for (const action of ["read", "write", "configure"]) {
      const res = await h.app.inject({
        method: action === "read" ? "GET" : "POST",
        url: `/_test/project/${memberProjectId}${action === "read" ? "" : `/${action}`}`,
        headers: { authorization: `Bearer ${jwt}` },
      });
      const body = res.json() as { projectRole?: string; code?: string };
      out[action] = body.projectRole ?? `${res.statusCode} ${body.code}`;
    }
    return out;
  }

  test("requireProjectMember: each role passes what it allows and is handed on", async () => {
    const tooLow = "403 insufficient_project_role";
    const setRole = (userId: string, role: "read" | "write" | "owner") =>
      h.db
        .update(projectMembers)
        .set({ role })
        .where(eq(projectMembers.userId, userId));

    await setRole(editorId, "read");
    expect(await outcomes(editorJwt)).toEqual({
      read: "read",
      write: tooLow,
      configure: tooLow,
    });
    await setRole(editorId, "write");
    expect(await outcomes(editorJwt)).toEqual({
      read: "write",
      write: "write",
      configure: tooLow,
    });
    await setRole(editorId, "owner");
    expect(await outcomes(editorJwt)).toEqual({
      read: "owner",
      write: "owner",
      configure: "owner",
    });

    // A guest is handed on as `read`, whatever the grant says.
    await h.db
      .insert(projectMembers)
      .values({ userId: guestId, projectId: memberProjectId, role: "owner" });
    expect(await outcomes(guestJwt)).toEqual({
      read: "read",
      write: tooLow,
      configure: tooLow,
    });
  });

  test("requireProjectMember: editor member 200", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: `/_test/project/${memberProjectId}`,
      headers: { authorization: `Bearer ${editorJwt}` },
    });
    expect(res.statusCode).toBe(200);
  });

  test("requireProjectMember: editor non-member 403", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: `/_test/project/${nonMemberProjectId}`,
      headers: { authorization: `Bearer ${editorJwt}` },
    });
    expect(res.statusCode).toBe(403);
  });

  test("requireProjectMember: guest without a grant 403", async () => {
    const res = await h.app.inject({
      method: "GET",
      url: `/_test/project/${memberProjectId}`,
      headers: { authorization: `Bearer ${guestJwt}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "not_a_project_member" });
  });
});
