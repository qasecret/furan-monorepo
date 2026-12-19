import { eq, groups, projectMembers, projects, tokens, users } from "@furan/db";
import type { ProjectRole } from "@furan/shared-types";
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

import { createTestApp, grantThroughGroup, type TestApp } from "./helpers.js";

describe("PAT lifecycle", () => {
  let h: TestApp;
  let aliceId: string;
  let aliceJwt: string;

  beforeAll(async () => {
    h = await createTestApp();
  });
  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.db.delete(users);
    const [alice] = await h.db
      .insert(users)
      .values({
        email: "alice@team.example",
        hashedPassword: await hashPassword("pw-not-checked-here"),
        firstName: "Alice",
        lastName: "A",
        role: "admin",
        isActive: true,
      })
      .returning();
    aliceId = alice!.id;
    aliceJwt = h.app.jwt.sign({ sub: aliceId, role: "admin" });
  });

  test("POST /account/tokens returns raw token once", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "CI - main" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; label: string; token: string };
    expect(body.token).toMatch(/^furan_pat_[0-9A-Za-z]{32}$/);
    expect(body.label).toBe("CI - main");
  });

  test("GET /account/tokens does NOT include hash or raw token", async () => {
    await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "label-A" },
    });
    const res = await h.app.inject({
      method: "GET",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json() as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThan(0);
    for (const item of list) {
      expect(item).not.toHaveProperty("hash");
      expect(item).not.toHaveProperty("token");
    }
  });

  test("Authorization: Bearer <pat> authenticates as token owner", async () => {
    const created = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "pat-auth-test" },
    });
    const { token } = created.json() as { token: string };

    const me = await h.app.inject({
      method: "GET",
      url: "/users/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { id: string }).id).toBe(aliceId);
  });

  test("a PAT-authenticated request records the token's lastUsedAt", async () => {
    const created = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "last-used" },
    });
    const { id, token } = created.json() as { id: string; token: string };

    // Freshly minted token has never been used.
    const before = await h.db
      .select({ lastUsedAt: tokens.lastUsedAt })
      .from(tokens)
      .where(eq(tokens.id, id));
    expect(before[0]?.lastUsedAt).toBeNull();

    const me = await h.app.inject({
      method: "GET",
      url: "/users/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);

    // Using the PAT must stamp last_used_at.
    const after = await h.db
      .select({ lastUsedAt: tokens.lastUsedAt })
      .from(tokens)
      .where(eq(tokens.id, id));
    expect(after[0]?.lastUsedAt).toBeInstanceOf(Date);
  });

  test("apiKey: <pat> header still works (deprecation shim)", async () => {
    const created = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "legacy-shim" },
    });
    const { token } = created.json() as { token: string };

    const me = await h.app.inject({
      method: "GET",
      url: "/users/me",
      headers: { apiKey: token },
    });
    expect(me.statusCode).toBe(200);
  });

  test("DELETE /account/tokens/:id removes own token; missing returns 404", async () => {
    const created = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { label: "to-delete" },
    });
    const { id } = created.json() as { id: string };

    const del = await h.app.inject({
      method: "DELETE",
      url: `/account/tokens/${id}`,
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(del.statusCode).toBe(204);

    const missing = await h.app.inject({
      method: "DELETE",
      url: "/account/tokens/00000000-0000-0000-0000-000000000000",
      headers: { authorization: `Bearer ${aliceJwt}` },
    });
    expect(missing.statusCode).toBe(404);
  });

  test("no credentials → 401", async () => {
    const res = await h.app.inject({ method: "GET", url: "/account/tokens" });
    expect(res.statusCode).toBe(401);
  });
});

describe("binding a token to a project", () => {
  const CREATED = "201";
  const TOO_LOW = "403 insufficient_project_role";
  const NOT_FOUND = "404 project_not_found";

  let h: TestApp;
  let projectId: string;

  // An app per test: the mint route allows 10 requests an hour per instance.
  beforeEach(async () => {
    h = await createTestApp();
    await h.db.delete(projectMembers);
    await h.db.delete(projects);
    await h.db.delete(groups);
    await h.db.delete(users);
    const [project] = await h.db
      .insert(projects)
      .values({ name: "bind-target" })
      .returning({ id: projects.id });
    projectId = project!.id;
  });
  afterEach(async () => {
    await h.db.delete(groups);
    await h.close();
  });

  async function seedCaller(
    role: "admin" | "editor" | "guest",
    grant?: ProjectRole,
  ) {
    const [user] = await h.db
      .insert(users)
      .values({
        email: `bind-${role}@t.example`,
        hashedPassword: "x",
        firstName: "Bind",
        lastName: role,
        role,
        isActive: true,
      })
      .returning({ id: users.id });
    const id = user!.id;
    if (grant) {
      await h.db
        .insert(projectMembers)
        .values({ userId: id, projectId, role: grant });
    }
    return { id, jwt: h.app.jwt.sign({ sub: id, role }) };
  }

  async function bind(
    jwt: string,
    scopes: string[] | undefined,
    target: string | null = projectId,
  ): Promise<string> {
    const before = await h.db.select({ id: tokens.id }).from(tokens);
    const res = await h.app.inject({
      method: "POST",
      url: "/account/tokens",
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        label: "bound",
        projectId: target,
        ...(scopes ? { scopes } : {}),
      },
    });
    const after = await h.db.select({ id: tokens.id }).from(tokens);
    // A refusal mints nothing.
    expect(after.length - before.length).toBe(res.statusCode === 201 ? 1 : 0);
    if (res.statusCode === 201) return CREATED;
    return `${res.statusCode} ${(res.json() as { code: string }).code}`;
  }

  test.each([
    ["editor", "read"],
    ["guest", "read"],
    // A guest is view-only, whatever the grant says.
    ["guest", "owner"],
  ] as const)(
    "%s with a %s grant: a read token yes, an sdk token no",
    async (globalRole, grant) => {
      const { jwt } = await seedCaller(globalRole, grant);
      expect(await bind(jwt, ["read"])).toBe(CREATED);
      expect(await bind(jwt, ["sdk"])).toBe(TOO_LOW);
      // `sdk` wins over `read`, and is what an omitted scope means.
      expect(await bind(jwt, ["read", "sdk"])).toBe(TOO_LOW);
      expect(await bind(jwt, undefined)).toBe(TOO_LOW);
    },
  );

  test("a grant through a group counts like a direct one", async () => {
    const { id, jwt } = await seedCaller("editor", "read");
    expect(await bind(jwt, ["sdk"])).toBe(TOO_LOW);
    await grantThroughGroup(h.db, { userId: id, projectId, role: "write" });
    expect(await bind(jwt, ["sdk"])).toBe(CREATED);
  });

  test.each(["editor", "guest"] as const)(
    "%s without a grant: the project is not found, as if it didn't exist",
    async (globalRole) => {
      const { jwt } = await seedCaller(globalRole);
      const missing = "00000000-0000-4000-8000-000000000000";
      for (const scopes of [["read"], ["sdk"]]) {
        expect(await bind(jwt, scopes)).toBe(NOT_FOUND);
        expect(await bind(jwt, scopes, missing)).toBe(NOT_FOUND);
      }
    },
  );

  test("an admin binds either scope to any project that exists", async () => {
    const { jwt } = await seedCaller("admin");
    expect(await bind(jwt, ["sdk"])).toBe(CREATED);
    expect(await bind(jwt, ["read"])).toBe(CREATED);
    expect(
      await bind(jwt, ["sdk"], "00000000-0000-4000-8000-000000000000"),
    ).toBe(NOT_FOUND);
  });

  test("an unbound token stays open to everyone", async () => {
    const { jwt } = await seedCaller("guest");
    expect(await bind(jwt, ["sdk"], null)).toBe(CREATED);
    expect(await bind(jwt, ["read"], null)).toBe(CREATED);
  });
});
