import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createDb, type DB } from "./client.js";
import {
  builds,
  checkpointDecisions,
  groupMembers,
  groupProjects,
  groups,
  projectAccess,
  projectMembers,
  projects,
  screenshots,
  testRuns,
  testVariations,
  users,
} from "./schema/index.js";
import { gateProjectMember, withUserScope } from "./scope.js";

/**
 * ADR-058 tenant-isolation proof. Connects as the non-owner `furan_app` role
 * (which is SUBJECT to RLS — the owner used by every other test bypasses it),
 * seeds two isolated projects via the owner, then asserts the policies from
 * migration 0033 actually enforce: read isolation, WITH CHECK on writes,
 * fail-closed with no identity, admin bypass, and no GUC leak across the pool.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const RUN = !!DATABASE_URL;

describe.runIf(RUN)("RLS tenant isolation (integration, as furan_app)", () => {
  let owner: DB;
  let ownerClose: () => Promise<void>;
  let app: DB;
  let appClose: () => Promise<void>;

  const uidA = randomUUID();
  const uidB = randomUUID();
  let projA: string;
  let projB: string;
  // One checkpoint decision seeded per project (migration 0035).
  let decA: string;
  let decB: string;
  let runA: string;
  let shotB: string;
  let runB: string;

  beforeAll(async () => {
    const o = createDb();
    owner = o.db;
    ownerClose = o.close;

    // Test-only: grant furan_app LOGIN + a known password so we can connect as
    // it (migration 0032 creates it NOLOGIN — the operator sets this in prod).
    await owner.execute(
      sql`ALTER ROLE furan_app WITH LOGIN PASSWORD 'furan_app_test'`,
    );
    const appUrl = DATABASE_URL!.replace(
      /\/\/[^/@]+@/,
      "//furan_app:furan_app_test@",
    );
    const a = createDb({ url: appUrl });
    app = a.db;
    appClose = a.close;

    // Seed via the OWNER connection (bypasses RLS): two users, two isolated
    // projects, A∈projA and B∈projB, one build + run in each.
    await owner.insert(users).values([
      {
        id: uidA,
        email: `rls-a-${uidA}@t.example`,
        hashedPassword: "x",
        firstName: "A",
        lastName: "A",
        role: "editor",
        isActive: true,
      },
      {
        id: uidB,
        email: `rls-b-${uidB}@t.example`,
        hashedPassword: "x",
        firstName: "B",
        lastName: "B",
        role: "editor",
        isActive: true,
      },
    ]);
    const [pa] = await owner
      .insert(projects)
      .values({ name: `rls-A-${randomUUID()}` })
      .returning();
    const [pb] = await owner
      .insert(projects)
      .values({ name: `rls-B-${randomUUID()}` })
      .returning();
    projA = pa!.id;
    projB = pb!.id;
    await owner.insert(projectMembers).values([
      { userId: uidA, projectId: projA },
      { userId: uidB, projectId: projB },
    ]);
    const [ba] = await owner
      .insert(builds)
      .values({ projectId: projA })
      .returning();
    const [bb] = await owner
      .insert(builds)
      .values({ projectId: projB })
      .returning();
    const runs = await owner
      .insert(testRuns)
      .values([
        { projectId: projA, buildId: ba!.id, name: "runA", status: "passed" },
        { projectId: projB, buildId: bb!.id, name: "runB", status: "passed" },
      ])
      .returning();
    runA = runs.find((r) => r.projectId === projA)!.id;
    runB = runs.find((r) => r.projectId === projB)!.id;

    // One checkpoint + decision per project (checkpoint_decisions, 0035).
    const seedDecision = async (
      projectId: string,
      runId: string,
      actor: string,
    ): Promise<{ decisionId: string; screenshotId: string }> => {
      const [v] = await owner
        .insert(testVariations)
        .values({ name: `rls-var-${randomUUID()}`, projectId })
        .returning();
      const [s] = await owner
        .insert(screenshots)
        .values({
          runId,
          projectId,
          testVariationId: v!.id,
          name: "home",
          viewport: "1280x720",
          browser: "chromium",
          imageKey: randomUUID(),
        })
        .returning();
      const [d] = await owner
        .insert(checkpointDecisions)
        .values({
          projectId,
          runId,
          screenshotId: s!.id,
          actionId: randomUUID(),
          decision: "approved",
          actorId: actor,
          source: "viewer",
        })
        .returning();
      return { decisionId: d!.id, screenshotId: s!.id };
    };
    const sa = await seedDecision(projA, runA, uidA);
    const sb = await seedDecision(projB, runB, uidB);
    decA = sa.decisionId;
    decB = sb.decisionId;
    shotB = sb.screenshotId;
  });

  afterAll(async () => {
    if (appClose) await appClose();
    if (ownerClose) await ownerClose();
  });

  test("read isolation: an unfiltered select returns only the caller's projects", async () => {
    const seen = await withUserScope(
      app,
      { userId: uidA, role: "editor" },
      (tx) => tx.select({ projectId: testRuns.projectId }).from(testRuns),
    );
    // A is a member of projA only. A deliberately UNFILTERED query must still
    // see only projA rows (RLS caught the missing filter) and never projB.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.projectId === projA)).toBe(true);
    expect(seen.some((r) => r.projectId === projB)).toBe(false);
  });

  test("cross-tenant: B cannot see A's project rows", async () => {
    const seen = await withUserScope(
      app,
      { userId: uidB, role: "editor" },
      (tx) => tx.select({ projectId: testRuns.projectId }).from(testRuns),
    );
    expect(seen.every((r) => r.projectId === projB)).toBe(true);
    expect(seen.some((r) => r.projectId === projA)).toBe(false);
  });

  test("fail-closed: no identity set → zero rows", async () => {
    const rows = await app.select({ id: testRuns.id }).from(testRuns).limit(5);
    expect(rows).toHaveLength(0);
  });

  test("admin role bypasses RLS (sees both projects)", async () => {
    const seen = await withUserScope(
      app,
      { userId: uidA, role: "admin" },
      (tx) => tx.select({ projectId: testRuns.projectId }).from(testRuns),
    );
    expect(seen.some((r) => r.projectId === projA)).toBe(true);
    expect(seen.some((r) => r.projectId === projB)).toBe(true);
  });

  test("WITH CHECK: an editor cannot INSERT into a non-member project", async () => {
    await expect(
      withUserScope(app, { userId: uidA, role: "editor" }, async (tx) => {
        const [b] = await tx
          .select({ id: builds.id })
          .from(builds)
          .where(eq(builds.projectId, projB))
          .limit(1);
        // A is not a member of projB → WITH CHECK must reject this insert.
        // (A can't see projB's build under RLS, so seed the id via owner.)
        await tx.insert(testRuns).values({
          projectId: projB,
          buildId: b?.id ?? randomUUID(),
          name: "illegal",
          status: "passed",
        });
      }),
    ).rejects.toThrow();
  });

  test("no GUC leak: a reused connection without a fresh scope sees nothing", async () => {
    await withUserScope(app, { userId: uidA, role: "editor" }, async () => {
      /* no-op — just borrow + release a pooled connection under scope */
    });
    const rows = await app.select({ id: testRuns.id }).from(testRuns).limit(5);
    expect(rows).toHaveLength(0);
  });

  test("a user whose only grant is through a group sees that project and its builds, and not another project's", async () => {
    const uidG = randomUUID();
    await owner.insert(users).values({
      id: uidG,
      email: `rls-g-${uidG}@t.example`,
      hashedPassword: "x",
      firstName: "G",
      lastName: "G",
      role: "editor",
      isActive: true,
    });
    const [g] = await owner
      .insert(groups)
      .values({ name: `rls-group-${randomUUID()}` })
      .returning({ id: groups.id });
    try {
      await owner.insert(groupMembers).values({ groupId: g!.id, userId: uidG });
      await owner
        .insert(groupProjects)
        .values({ groupId: g!.id, projectId: projA, role: "read" });

      const seen = await withUserScope(
        app,
        { userId: uidG, role: "editor" },
        async (tx) => ({
          projects: await tx.select({ id: projects.id }).from(projects),
          builds: await tx.select({ projectId: builds.projectId }).from(builds),
        }),
      );
      expect(seen.projects.map((p) => p.id)).toEqual([projA]);
      expect(seen.builds.length).toBeGreaterThan(0);
      expect(seen.builds.every((b) => b.projectId === projA)).toBe(true);

      // The access gates' own read, as furan_app: `project_access` directly
      // (REST) and through gateProjectMember (tRPC). The gate elevates, so it
      // resolves a project RLS hides from the caller, and still refuses it.
      const gates = await withUserScope(
        app,
        { userId: uidG, role: "editor" },
        async (tx) => ({
          grants: await tx
            .select({
              projectId: projectAccess.projectId,
              role: projectAccess.role,
            })
            .from(projectAccess)
            .where(eq(projectAccess.userId, uidG)),
          own: await gateProjectMember(tx, uidG, {
            query: sql`SELECT ${testRuns.projectId} FROM ${testRuns} WHERE ${testRuns.id} = ${runA}`,
          }),
          other: await gateProjectMember(tx, uidG, {
            query: sql`SELECT ${testRuns.projectId} FROM ${testRuns} WHERE ${testRuns.id} = ${runB}`,
          }),
        }),
      );
      expect(gates).toEqual({
        grants: [{ projectId: projA, role: "read" }],
        own: { outcome: "ok", projectId: projA, grant: "read" },
        other: { outcome: "forbidden", grant: null },
      });
    } finally {
      await owner.delete(groups).where(eq(groups.id, g!.id));
      await owner.delete(users).where(eq(users.id, uidG));
    }
  });

  test("an unscoped select on project_access shows no grant from a project the caller is not in", async () => {
    // Co-members are visible, as they are in project_members (0033): C is in
    // project A with the caller, B is not.
    const uidC = randomUUID();
    await owner.insert(users).values({
      id: uidC,
      email: `rls-c-${uidC}@t.example`,
      hashedPassword: "x",
      firstName: "C",
      lastName: "C",
      role: "editor",
      isActive: true,
    });
    try {
      await owner
        .insert(projectMembers)
        .values({ userId: uidC, projectId: projA, role: "owner" });
      // Deliberately no user_id filter. Only direct grants are seeded here:
      // the group tables carry no policy (see migration 0048).
      const unscoped = (tx: DB) =>
        tx
          .select({
            userId: projectAccess.userId,
            projectId: projectAccess.projectId,
          })
          .from(projectAccess)
          .where(inArray(projectAccess.projectId, [projA, projB]));
      const byUser = (a: { userId: string }, b: { userId: string }) =>
        a.userId.localeCompare(b.userId);

      const asA = await withUserScope(
        app,
        { userId: uidA, role: "editor" },
        unscoped,
      );
      expect(asA.sort(byUser)).toEqual(
        [
          { userId: uidA, projectId: projA },
          { userId: uidC, projectId: projA },
        ].sort(byUser),
      );
      const asB = await withUserScope(
        app,
        { userId: uidB, role: "editor" },
        unscoped,
      );
      expect(asB).toEqual([{ userId: uidB, projectId: projB }]);
      expect(await unscoped(app), "no identity").toEqual([]);
    } finally {
      await owner.delete(users).where(eq(users.id, uidC));
    }
  });

  describe("checkpoint_decisions (migration 0035)", () => {
    test("read isolation: a member of A cannot SELECT project B's decision", async () => {
      const seen = await withUserScope(
        app,
        { userId: uidA, role: "editor" },
        // Deliberately unfiltered: RLS must catch the missing project filter.
        (tx) =>
          tx
            .select({
              id: checkpointDecisions.id,
              projectId: checkpointDecisions.projectId,
            })
            .from(checkpointDecisions),
      );
      expect(seen.map((r) => r.id)).toContain(decA);
      expect(seen.map((r) => r.id)).not.toContain(decB);
      expect(seen.every((r) => r.projectId === projA)).toBe(true);
    });

    test("cross-tenant: B cannot see A's decision", async () => {
      const seen = await withUserScope(
        app,
        { userId: uidB, role: "editor" },
        (tx) =>
          tx.select({ id: checkpointDecisions.id }).from(checkpointDecisions),
      );
      expect(seen.map((r) => r.id)).toContain(decB);
      expect(seen.map((r) => r.id)).not.toContain(decA);
    });

    test("a direct id lookup of another project's decision returns nothing", async () => {
      const rows = await withUserScope(
        app,
        { userId: uidA, role: "editor" },
        (tx) =>
          tx
            .select({ id: checkpointDecisions.id })
            .from(checkpointDecisions)
            .where(eq(checkpointDecisions.id, decB)),
      );
      expect(rows).toHaveLength(0);
    });

    test("fail-closed: no identity set → zero rows", async () => {
      const rows = await app
        .select({ id: checkpointDecisions.id })
        .from(checkpointDecisions)
        .limit(5);
      expect(rows).toHaveLength(0);
    });

    test("admin role bypasses RLS (sees both projects' decisions)", async () => {
      const seen = await withUserScope(
        app,
        { userId: uidA, role: "admin" },
        (tx) =>
          tx.select({ id: checkpointDecisions.id }).from(checkpointDecisions),
      );
      expect(seen.map((r) => r.id)).toEqual(
        expect.arrayContaining([decA, decB]),
      );
    });

    test("WITH CHECK: a member of A cannot INSERT a decision into project B", async () => {
      let caught: unknown;
      try {
        await withUserScope(app, { userId: uidA, role: "editor" }, (tx) =>
          tx.insert(checkpointDecisions).values({
            projectId: projB,
            runId: runB,
            screenshotId: shotB,
            actionId: randomUUID(),
            decision: "rejected",
            actorId: uidA,
            source: "viewer",
          }),
        );
      } catch (e) {
        caught = e;
      }
      expect(caught, "insert should be rejected by the policy").toBeDefined();
      // 42501 = insufficient_privilege ("violates row-level security policy").
      const code =
        (caught as { cause?: { code?: string }; code?: string }).cause?.code ??
        (caught as { code?: string }).code;
      expect(code).toBe("42501");
    });

    test("UPDATE isolation: a member of A cannot mark project B's decision reverted (0 rows)", async () => {
      // An undo stamps reverted_at/reverted_by. Under RLS the policy's USING
      // clause hides B's row from A's UPDATE, so it matches nothing.
      const updated = await withUserScope(
        app,
        { userId: uidA, role: "editor" },
        (tx) =>
          tx
            .update(checkpointDecisions)
            .set({ revertedAt: sql`clock_timestamp()`, revertedBy: uidA })
            .where(eq(checkpointDecisions.id, decB))
            .returning({ id: checkpointDecisions.id }),
      );
      expect(updated).toEqual([]);
      const [b] = await owner
        .select({
          revertedAt: checkpointDecisions.revertedAt,
          revertedBy: checkpointDecisions.revertedBy,
        })
        .from(checkpointDecisions)
        .where(eq(checkpointDecisions.id, decB));
      expect(b).toEqual({ revertedAt: null, revertedBy: null });

      // Control: the same statement on A's own decision does match (so the
      // empty result above is the policy, not a missing grant).
      const own = await withUserScope(
        app,
        { userId: uidA, role: "editor" },
        (tx) =>
          tx
            .update(checkpointDecisions)
            .set({ revertedAt: sql`clock_timestamp()`, revertedBy: uidA })
            .where(eq(checkpointDecisions.id, decA))
            .returning({ id: checkpointDecisions.id }),
      );
      expect(own).toEqual([{ id: decA }]);
      await owner
        .update(checkpointDecisions)
        .set({ revertedAt: null, revertedBy: null })
        .where(eq(checkpointDecisions.id, decA));
    });
  });
});
