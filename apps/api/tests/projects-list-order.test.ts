import {
  diffRegions,
  groups,
  projectMembers,
  projects,
  screenshots,
  testRuns,
  testVariations,
  builds,
  users,
} from "@furan/db";
import type { UserRole } from "@furan/shared-types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { hashPassword } from "../src/lib/password.js";

import { createTestApp, grantThroughGroup, type TestApp } from "./helpers.js";

const skip = !process.env.DATABASE_URL;
const d = skip ? describe.skip : describe;

d("GET /projects — name ordering", () => {
  let h: TestApp;

  beforeAll(async () => {
    process.env.S3_ENDPOINT ??= "http://localhost:9000";
    process.env.S3_BUCKET ??= "furan-dev";
    process.env.S3_ACCESS_KEY ??= "furan";
    process.env.S3_SECRET_KEY ??= "devpw_must_be_long"; // gitleaks:allow

    h = await createTestApp();
    await h.app.ready();
  });

  afterAll(async () => {
    await h.close();
  });

  async function wipe() {
    await h.db.delete(diffRegions);
    await h.db.delete(screenshots);
    await h.db.delete(testRuns);
    await h.db.delete(testVariations);
    await h.db.delete(builds);
    await h.db.delete(projectMembers);
    await h.db.delete(projects);
    await h.db.delete(groups);
    await h.db.delete(users);
  }

  /** A signed-in user with the given global role. */
  async function seedCaller(role: UserRole) {
    const [user] = await h.db
      .insert(users)
      .values({
        email: `viewer-role-${role}@t.example`,
        hashedPassword: "x",
        firstName: "Viewer",
        lastName: role,
        role,
        isActive: true,
      })
      .returning({ id: users.id });
    const id = user!.id;
    return { id, jwt: h.app.jwt.sign({ sub: id, role }) };
  }

  async function seedProjects(...names: string[]): Promise<string[]> {
    const rows = await h.db
      .insert(projects)
      .values(names.map((name) => ({ name })))
      .returning({ id: projects.id, name: projects.name });
    return names.map((name) => rows.find((r) => r.name === name)!.id);
  }

  /** `name → viewerRole` of what `GET /projects` lists for `jwt`. */
  async function listedRoles(jwt: string): Promise<Record<string, string>> {
    const res = await h.app.inject({
      method: "GET",
      url: "/projects",
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json() as Array<{ name: string; viewerRole: string }>;
    return Object.fromEntries(list.map((p) => [p.name, p.viewerRole]));
  }

  async function fetchedRole(jwt: string, projectId: string): Promise<string> {
    const res = await h.app.inject({
      method: "GET",
      url: `/projects/${projectId}`,
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { viewerRole: string }).viewerRole;
  }

  test("GET /projects returns projects name-ordered (admin branch)", async () => {
    await wipe();
    const [admin] = await h.db
      .insert(users)
      .values({
        email: "order-admin@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "O",
        lastName: "R",
        role: "admin",
        isActive: true,
      })
      .returning();
    if (!admin) throw new Error("admin");
    const jwt = h.app.jwt.sign({ sub: admin.id, role: "admin" });
    await h.db
      .insert(projects)
      .values([{ name: "zeta" }, { name: "alpha" }, { name: "mid" }]);

    const res = await h.app.inject({
      method: "GET",
      url: "/projects",
      headers: { authorization: `Bearer ${jwt}` },
    });
    const names = (res.json() as Array<{ name: string }>).map((p) => p.name);
    expect(names).toEqual(["alpha", "mid", "zeta"]);
  });

  test("GET /projects returns projects name-ordered (editor/member branch)", async () => {
    await wipe();
    // Create editor user
    const [editor] = await h.db
      .insert(users)
      .values({
        email: "order-editor@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "E",
        lastName: "D",
        role: "editor",
        isActive: true,
      })
      .returning();
    if (!editor) throw new Error("editor");
    const jwt = h.app.jwt.sign({ sub: editor.id, role: "editor" });

    // Insert projects in non-alphabetical order
    const inserted = await h.db
      .insert(projects)
      .values([{ name: "zeta" }, { name: "alpha" }, { name: "mid" }])
      .returning();

    // Add editor as member of all three
    for (const proj of inserted) {
      await h.db
        .insert(projectMembers)
        .values({ projectId: proj.id, userId: editor.id });
    }

    const res = await h.app.inject({
      method: "GET",
      url: "/projects",
      headers: { authorization: `Bearer ${jwt}` },
    });
    const names = (res.json() as Array<{ name: string }>).map((p) => p.name);
    expect(names).toEqual(["alpha", "mid", "zeta"]);
  });

  test('lists a guest\'s granted projects with viewerRole "read", whatever the grant says', async () => {
    await wipe();
    const guest = await seedCaller("guest");
    const [direct, viaGroup] = await seedProjects("direct", "group", "other");
    await h.db
      .insert(projectMembers)
      .values({ projectId: direct!, userId: guest.id, role: "owner" });
    await grantThroughGroup(h.db, {
      userId: guest.id,
      projectId: viaGroup!,
      role: "write",
    });

    expect(await listedRoles(guest.jwt)).toEqual({
      direct: "read",
      group: "read",
    });
    expect(await fetchedRole(guest.jwt, direct!)).toBe("read");
    expect(await fetchedRole(guest.jwt, viaGroup!)).toBe("read");
  });

  test('lists every project to an admin with viewerRole "owner", a read grant or none', async () => {
    await wipe();
    const admin = await seedCaller("admin");
    const [granted, other] = await seedProjects("granted", "other");
    await h.db
      .insert(projectMembers)
      .values({ projectId: granted!, userId: admin.id, role: "read" });

    expect(await listedRoles(admin.jwt)).toEqual({
      granted: "owner",
      other: "owner",
    });
    expect(await fetchedRole(admin.jwt, granted!)).toBe("owner");
    expect(await fetchedRole(admin.jwt, other!)).toBe("owner");
  });

  test("lists an editor's projects with the highest role of their grants", async () => {
    await wipe();
    const editor = await seedCaller("editor");
    const [read, write, both, group] = await seedProjects(
      "read",
      "write",
      "both",
      "group",
      "other",
    );
    await h.db.insert(projectMembers).values([
      { projectId: read!, userId: editor.id, role: "read" },
      { projectId: write!, userId: editor.id, role: "write" },
      { projectId: both!, userId: editor.id, role: "read" },
    ]);
    for (const projectId of [both!, group!]) {
      await grantThroughGroup(h.db, {
        userId: editor.id,
        projectId,
        role: "owner",
      });
    }

    expect(await listedRoles(editor.jwt)).toEqual({
      read: "read",
      write: "write",
      both: "owner",
      group: "owner",
    });
    expect(await fetchedRole(editor.jwt, read!)).toBe("read");
    expect(await fetchedRole(editor.jwt, group!)).toBe("owner");
  });

  test('POST /projects answers the creator with viewerRole "owner"', async () => {
    await wipe();
    const admin = await seedCaller("admin");
    const res = await h.app.inject({
      method: "POST",
      url: "/projects",
      headers: { authorization: `Bearer ${admin.jwt}` },
      payload: { name: "created" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "created", viewerRole: "owner" });
  });
});
