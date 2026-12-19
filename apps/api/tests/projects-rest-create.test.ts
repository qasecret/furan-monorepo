import { eq, projectMembers, projects, users } from "@furan/db";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { hashPassword } from "../src/lib/password.js";

import { createTestApp, type TestApp } from "./helpers.js";

const skip = !process.env.DATABASE_URL;
const d = skip ? describe.skip : describe;

interface Seeded {
  adminJwt: string;
  adminId: string;
}

async function seed(h: TestApp): Promise<Seeded> {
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
  if (!admin) throw new Error("admin not seeded");

  return {
    adminJwt: h.app.jwt.sign({ sub: admin.id, role: "admin" }),
    adminId: admin.id,
  };
}

d("POST /projects — error mapping (F7)", () => {
  let h: TestApp;
  let s: Seeded;

  beforeAll(async () => {
    h = await createTestApp();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    s = await seed(h);
    vi.restoreAllMocks();
  });

  const create = (jwt: string, name: string) =>
    h.app.inject({
      method: "POST",
      url: "/projects",
      headers: { authorization: `Bearer ${jwt}` },
      payload: { name, mainBranchName: "main" },
    });

  // A changed price or heading at 1280×720 is under 0.1% of the pixels, so a
  // non-zero default let real regressions pass on a new project.
  test("a new project fails a step on any changed pixel (diffThreshold 0)", async () => {
    const res = await create(s.adminJwt, "Strict by default");
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ diffThreshold: 0 });
  });

  test("the project creator's row is owner", async () => {
    const res = await create(s.adminJwt, "Owned");
    expect(res.statusCode).toBe(201);
    const rows = await h.db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, res.json().id));
    expect(rows).toEqual([{ userId: s.adminId, role: "owner" }]);
  });

  test("a duplicate project name is reported as 409 project_name_taken", async () => {
    const first = await create(s.adminJwt, "Dup");
    expect(first.statusCode).toBe(201);

    const second = await create(s.adminJwt, "Dup");
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: "project_name_taken" });
  });

  // Skipped under TEST_RLS=1: this mocks `h.db.transaction`, but with RLS the
  // app-under-test uses a separate `furan_app` connection, so the mock on the
  // owner handle never fires. It validates error mapping, not RLS.
  test.skipIf(process.env.TEST_RLS === "1")(
    "a non-unique insert failure is surfaced (500), not masked as 409",
    async () => {
      // Force a DB error that is NOT a unique violation (23502 = not_null).
      // The catch block must not report this as "project_name_taken".
      const notNull = Object.assign(new Error("null value in column"), {
        code: "23502",
      });
      vi.spyOn(h.db, "transaction").mockRejectedValueOnce(notNull);

      const res = await create(s.adminJwt, "Whatever");

      expect(res.statusCode).not.toBe(409);
      expect(res.statusCode).toBe(500);
      expect(res.json()).not.toMatchObject({ code: "project_name_taken" });
    },
  );
});
