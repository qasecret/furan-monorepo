import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import { ApiClient, type Role } from "../../src/clients/api-client.js";
import { coverAnnotations } from "../../src/coverage/reporter.js";
import { API_URL as API } from "../../src/env.js";
import { loadSeed, principal } from "../../src/seed/load-seed.js";
import type { SeededPrincipal, SeedResult } from "../../src/seed/seed.js";

/**
 * RBAC gates via the seeded owner/admin/editor/guest principals. `GET /users`
 * is the admin-gated surface; a build on `alpha` is the member-scoped surface
 * (the editor and the guest are on alpha from seeding; nobody but the
 * bootstrap admin is on beta).
 */
test.describe.serial("rbac", () => {
  const api = new ApiClient(API);
  let admin = "";
  let seed: SeedResult;
  let alphaId = "";
  let betaId = "";
  const byRole = (r: Role): SeededPrincipal => principal(seed, r);

  test.beforeAll(() => {
    seed = loadSeed();
    admin = seed.bootstrapAdminJwt;
    const alpha = seed.projects.find((p) => p.name === "alpha");
    if (!alpha) throw new Error("alpha project not seeded");
    alphaId = alpha.id;
    const beta = seed.projects.find((p) => p.name === "beta");
    if (!beta) throw new Error("beta project not seeded");
    betaId = beta.id;
  });

  /** The names of `projectId`'s newest builds, as the admin sees them. */
  const buildNames = async (projectId: string): Promise<(string | null)[]> => {
    const res = await api.probe("GET", `/projects/${projectId}/builds`, {
      auth: admin,
    });
    expect(res.status).toBe(200);
    const { items } = res.body as { items: { name: string | null }[] };
    return items.map((b) => b.name);
  };

  /** The guest's two credentials: the dashboard session and an API token. */
  const guestAuths = (): [string, string][] => [
    ["session", byRole("guest").jwt],
    ["API token", byRole("guest").pat],
  ];

  test("owner + admin pass the admin gate; editor + guest are blocked", async ({}, testInfo) => {
    testInfo.annotations.push(
      ...coverAnnotations(["rbac.owner_all_gates", "rbac.guest_rejected"]),
    );
    expect(
      (await api.probe("GET", "/users", { auth: byRole("owner").jwt })).status,
    ).toBe(200);
    expect(
      (await api.probe("GET", "/users", { auth: byRole("admin").jwt })).status,
    ).toBe(200);
    expect(
      (await api.probe("GET", "/users", { auth: byRole("editor").pat })).status,
    ).toBe(403);
    expect(
      (await api.probe("GET", "/users", { auth: byRole("guest").pat })).status,
    ).toBe(403);
  });

  test("admin surfaces are session-only: an owner/admin API token gets session_required", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.owner_all_gates"]));
    for (const role of ["owner", "admin"] as const) {
      const res = await api.probe("GET", "/users", { auth: byRole(role).pat });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "session_required" });
    }
  });

  test("editor is allowed on a project it is a member of", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.editor_scoped"]));
    const res = await api.probe("POST", `/projects/${alphaId}/builds`, {
      auth: byRole("editor").pat,
      body: { branchName: "main", name: "rbac-editor-build" },
    });
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    // A build was actually created (not a silently-swallowed no-op) — assert the
    // returned build carries an id, so the member-write path is really exercised.
    expect(res.body).toMatchObject({ id: expect.any(String) });
  });

  test("guest on a project may view it, and a write is refused and changes nothing", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.guest_read_only"]));
    for (const [via, auth] of guestAuths()) {
      const read = await api.probe("GET", `/projects/${alphaId}`, { auth });
      expect(read.status, via).toBe(200);
      expect(read.body, via).toMatchObject({ id: alphaId, viewerRole: "read" });

      const name = `rbac-guest-${randomUUID()}`;
      const write = await api.probe("POST", `/projects/${alphaId}/builds`, {
        auth,
        body: { branchName: "main", name },
      });
      expect(write.status, via).toBe(403);
      expect(write.body, via).toMatchObject({
        code: "insufficient_project_role",
      });
      expect(await buildNames(alphaId), via).not.toContain(name);
    }
  });

  test("guest who is not on a project can neither view nor write it", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.guest_no_grant"]));
    for (const [via, auth] of guestAuths()) {
      const read = await api.probe("GET", `/projects/${betaId}`, { auth });
      expect(read.status, via).toBe(403);
      expect(read.body, via).toMatchObject({ code: "not_a_project_member" });

      const name = `rbac-guest-${randomUUID()}`;
      const write = await api.probe("POST", `/projects/${betaId}/builds`, {
        auth,
        body: { branchName: "main", name },
      });
      expect(write.status, via).toBe(403);
      expect(write.body, via).toMatchObject({ code: "not_a_project_member" });
      expect(await buildNames(betaId), via).not.toContain(name);

      // Nor does it show up in their project list.
      const list = await api.probe("GET", "/projects", { auth });
      expect(list.status, via).toBe(200);
      expect(
        (list.body as { id: string }[]).map((p) => p.id),
        via,
      ).toEqual([alphaId]);
    }
  });

  test("JWT and PAT both authenticate", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.jwt_and_pat"]));
    const owner = byRole("owner");
    expect(
      (await api.probe("GET", "/users/me", { auth: owner.jwt })).status,
    ).toBe(200);
    expect(
      (await api.probe("GET", "/users/me", { auth: owner.pat })).status,
    ).toBe(200);
  });

  test("deactivation takes effect on the next request", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.deactivation"]));
    const editor = byRole("editor");
    try {
      await api.updateUser(admin, editor.id, { isActive: false });
      // JWT path: the live user resolves but is inactive → 403 account_inactive.
      const viaJwt = await api.probe("GET", "/users/me", { auth: editor.jwt });
      expect(viaJwt.status).toBe(403);
      expect(viaJwt.body).toMatchObject({ code: "account_inactive" });
      // PAT path: loadActiveUserByPat filters isActive, so the token no longer
      // resolves → 401 invalid_token. Both prove deactivation is immediate.
      const viaPat = await api.probe("GET", "/users/me", { auth: editor.pat });
      expect(viaPat.status).toBe(401);
    } finally {
      // Always restore so a mid-test failure can't leave the editor disabled.
      await api.updateUser(admin, editor.id, { isActive: true });
    }
  });

  test("separation-of-duties invariants are enforced", async ({}, testInfo) => {
    testInfo.annotations.push(...coverAnnotations(["rbac.sod"]));
    const owner = byRole("owner");
    // A non-owner (admin) cannot deactivate an owner → owner_protected (403).
    const protectedRes = await api.probe("PATCH", `/users/${owner.id}`, {
      auth: admin,
      body: { isActive: false },
    });
    expect(protectedRes.status).toBe(403);
    expect(protectedRes.body).toMatchObject({ code: "owner_protected" });
    // Nor make anyone an owner while an owner exists: an owner it appointed
    // could demote the real one.
    const promoteRes = await api.probe(
      "PATCH",
      `/users/${byRole("editor").id}`,
      {
        auth: admin,
        body: { role: "owner" },
      },
    );
    expect(promoteRes.status).toBe(403);
    expect(promoteRes.body).toMatchObject({ code: "owner_protected" });
    // Nobody can change their OWN role → cannot_change_own_role (400). This
    // fires before the last_owner check, so it's the reachable self-service SoD
    // guard for the sole owner.
    const ownRole = await api.probe("PATCH", `/users/${owner.id}`, {
      auth: owner.jwt,
      body: { role: "admin" },
    });
    expect(ownRole.status).toBe(400);
    expect(ownRole.body).toMatchObject({ code: "cannot_change_own_role" });
  });
});
