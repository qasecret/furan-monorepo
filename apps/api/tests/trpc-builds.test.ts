import type { AddressInfo } from "node:net";

import {
  builds,
  diffRegions,
  eq,
  inArray,
  projectMembers,
  projects,
  screenshots,
  sql,
  testRuns,
  testVariations,
  users,
} from "@furan/db";
import {
  buildAggregateStatusSchema,
  runStatusSchema,
} from "@furan/shared-types";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import { encodeKeysetCursor } from "../src/lib/keyset-cursor.js";
import { hashPassword } from "../src/lib/password.js";
import type { Context } from "../src/trpc/context.js";
import { AGGREGATE_STATUS_RUNS, buildsRouter } from "../src/trpc/v1/builds.js";
import type { AppRouter } from "../src/trpc/v1/router.js";

import {
  bodyStatements,
  capturing,
  type CapturedStatement,
} from "./capturing-db.js";
import { createTestApp, type TestApp } from "./helpers.js";
import {
  addOutsiderGuest,
  addReviewBuild,
  addReviewRun,
  cleanupReviewSeeds,
  decideDirectly,
  failDiff,
  seedReviewRun,
  syncRunCounters,
  type ReviewRunSpec,
  type ReviewSeed,
} from "./review-fixtures.js";

const skip = !process.env.DATABASE_URL;
const d = skip ? describe.skip : describe;

describe("the aggregate status table", () => {
  // The CASE that picks a build's status, its per-status counts and the
  // status filter are all derived from AGGREGATE_STATUS_RUNS: this pins the
  // table itself to spec §3.2.
  test("is in precedence order, one row per aggregate status but empty", () => {
    expect(AGGREGATE_STATUS_RUNS.map(([status]) => status)).toEqual([
      "running",
      "unresolved",
      "failed",
      "aborted",
      "passed",
    ]);
    expect(
      [...AGGREGATE_STATUS_RUNS.map(([status]) => status), "empty"].sort(),
    ).toEqual([...buildAggregateStatusSchema.options].sort());
  });

  test("puts every run status but empty behind exactly one aggregate status", () => {
    // A `new` run rolls up to passed while its steps still need review (the
    // Passed chip adds `noPending` for that, Ruling R32).
    expect(
      AGGREGATE_STATUS_RUNS.find(([status]) => status === "passed")![1],
    ).toEqual(["passed", "new"]);
    const behind = AGGREGATE_STATUS_RUNS.flatMap(([, runs]) => runs);
    expect([...behind].sort()).toEqual(
      runStatusSchema.options.filter((s) => s !== "empty").sort(),
    );
  });
});

interface Seeded {
  editorId: string;
  editorJwt: string;
  projectId: string;
}

async function seed(h: TestApp): Promise<Seeded> {
  // FK-order: dependents before parents.
  await h.db.delete(diffRegions);
  await h.db.delete(screenshots);
  await h.db.delete(testRuns);
  await h.db.delete(testVariations);
  await h.db.delete(builds);
  await h.db.delete(projectMembers);
  await h.db.delete(projects);
  await h.db.delete(users);

  const [editor] = await h.db
    .insert(users)
    .values({
      email: "ed@t.example",
      hashedPassword: await hashPassword("x"),
      firstName: "Ed",
      lastName: "X",
      role: "editor",
      isActive: true,
    })
    .returning();
  if (!editor) throw new Error("editor not seeded");

  const [proj] = await h.db
    .insert(projects)
    .values({ name: "p1", mainBranchName: "main" })
    .returning();
  if (!proj) throw new Error("project not seeded");

  await h.db
    .insert(projectMembers)
    .values({ projectId: proj.id, userId: editor.id });

  return {
    editorId: editor.id,
    editorJwt: h.app.jwt.sign({ sub: editor.id, role: "editor" }),
    projectId: proj.id,
  };
}

function mkClient(h: TestApp, jwt: string) {
  const addr = h.app.server.address() as AddressInfo;
  return createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: `http://127.0.0.1:${addr.port}/trpc`,
        headers: () => ({ authorization: `Bearer ${jwt}` }),
      }),
    ],
  });
}

d("tRPC builds router", () => {
  let h: TestApp;
  let s: Seeded;

  beforeAll(async () => {
    process.env.S3_ENDPOINT ??= "http://localhost:9000";
    process.env.S3_BUCKET ??= "furan-dev";
    process.env.S3_ACCESS_KEY ??= "furan";
    process.env.S3_SECRET_KEY ??= "devpw_must_be_long"; // gitleaks:allow
    h = await createTestApp();
    await h.app.listen({ host: "127.0.0.1", port: 0 });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    s = await seed(h);
  });

  test("list returns builds ordered desc with empty aggregate", async () => {
    await h.db.insert(builds).values([
      { projectId: s.projectId, ciBuildId: "a", branchName: "main" },
      { projectId: s.projectId, ciBuildId: "b", branchName: "main" },
    ]);
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.list.query({ projectId: s.projectId });
    expect(res.items).toHaveLength(2);
    expect(res.items[0]?.aggregateStatus).toBe("empty");
  });

  test("list paginates builds created within the same millisecond without skipping any", async () => {
    // created_at is microsecond-precision; a JS Date is not. Six builds share
    // the millisecond .123 at different µs (two share one exact instant, one
    // sits on the ms boundary), bracketed by a build in the next and previous
    // ms. Ids are chosen so id order disagrees with time order.
    const id = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const seeds: { id: string; at: string }[] = [
      { id: id(7), at: "2026-01-01T00:00:00.124100Z" },
      { id: id(1), at: "2026-01-01T00:00:00.123900Z" },
      { id: id(5), at: "2026-01-01T00:00:00.123700Z" },
      { id: id(4), at: "2026-01-01T00:00:00.123500Z" },
      { id: id(3), at: "2026-01-01T00:00:00.123500Z" },
      { id: id(6), at: "2026-01-01T00:00:00.123300Z" },
      { id: id(2), at: "2026-01-01T00:00:00.123000Z" },
      { id: id(8), at: "2026-01-01T00:00:00.122999Z" },
    ];
    for (const b of seeds) {
      await h.db.insert(builds).values({
        id: b.id,
        projectId: s.projectId,
        createdAt: sql`${b.at}::timestamptz`,
      });
    }
    // Newest first, id DESC on an exact tie.
    const expected = seeds.map((b) => b.id);

    const client = mkClient(h, s.editorJwt);
    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page: Awaited<ReturnType<typeof client.builds.list.query>> =
          await client.builds.list.query({
            projectId: s.projectId,
            limit,
            cursor,
          });
        expect(page.items.length).toBeGreaterThan(0);
        expect(page.items.length).toBeLessThanOrEqual(limit);
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages <= seeds.length);
      expect(seen, `limit=${limit}`).toEqual(expected);
      expect(pages, `limit=${limit}`).toBe(Math.ceil(seeds.length / limit));
    }
  });

  test("aggregate_status reflects run statuses (unresolved > failed > passed)", async () => {
    const [b] = await h.db
      .insert(builds)
      .values({ projectId: s.projectId, ciBuildId: "z" })
      .returning();
    if (!b) throw new Error("build not seeded");
    const [v] = await h.db
      .insert(testVariations)
      .values({ projectId: s.projectId, name: "test1" })
      .returning();
    if (!v) throw new Error("variation not seeded");
    await h.db.insert(testRuns).values([
      {
        projectId: s.projectId,
        buildId: b.id,
        name: "test1",
        branchName: "main",
        status: "passed",
      },
      {
        projectId: s.projectId,
        buildId: b.id,
        name: "test2",
        branchName: "main",
        status: "unresolved",
      },
      {
        projectId: s.projectId,
        buildId: b.id,
        name: "test3",
        branchName: "main",
        status: "failed",
      },
    ]);
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.list.query({ projectId: s.projectId });
    expect(res.items[0]?.aggregateStatus).toBe("unresolved");
    expect(res.items[0]?.unresolvedCount).toBe(1);
    expect(res.items[0]?.failedCount).toBe(1);
    expect(res.items[0]?.passedCount).toBe(1);
    expect(res.items[0]?.runCount).toBe(3);
  });

  test("list filters by property", async () => {
    await h.db.insert(builds).values([
      {
        projectId: s.projectId,
        ciBuildId: "p1",
        properties: { region: "us-east-1", shard: "1" },
      },
      {
        projectId: s.projectId,
        ciBuildId: "p2",
        properties: { region: "us-west-2", shard: "1" },
      },
      {
        projectId: s.projectId,
        ciBuildId: "p3",
        properties: { region: "us-east-1", shard: "2" },
      },
    ]);
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.list.query({
      projectId: s.projectId,
      properties: { region: "us-east-1" },
    });
    expect(res.items.map((b) => b.ciBuildId).sort()).toEqual(["p1", "p3"]);
  });

  test("a page past the end is empty, not an error", async () => {
    await h.db.insert(builds).values([
      { projectId: s.projectId, ciBuildId: "e1", branchName: "main" },
      { projectId: s.projectId, ciBuildId: "e2", branchName: "main" },
      { projectId: s.projectId, ciBuildId: "e3", branchName: "main" },
    ]);
    const client = mkClient(h, s.editorJwt);
    const first = await client.builds.list.query({
      projectId: s.projectId,
      limit: 2,
    });
    expect(first.items).toHaveLength(2);
    const second = await client.builds.list.query({
      projectId: s.projectId,
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();

    // A cursor at the oldest build, as the list would write it: nothing is
    // older, whatever the filter.
    const oldest = second.items[0]!.id;
    const [row] = await h.db.execute<{ at: string }>(sql`
      select to_char(created_at at time zone 'UTC',
                     'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from builds where id = ${oldest}`);
    const past = encodeKeysetCursor({ createdAt: row!.at, id: oldest });
    for (const filter of [
      {},
      { needsReview: true },
      { noPending: true },
      { anyFailed: true },
      { status: "empty" as const },
      { status: "failed" as const },
    ]) {
      await expect(
        client.builds.list.query({
          projectId: s.projectId,
          cursor: past,
          ...filter,
        }),
      ).resolves.toEqual({ items: [], nextCursor: null });
    }
  });

  test("list AND-joins multiple property filters", async () => {
    await h.db.insert(builds).values([
      {
        projectId: s.projectId,
        ciBuildId: "p1",
        properties: { region: "us-east-1", shard: "1" },
      },
      {
        projectId: s.projectId,
        ciBuildId: "p2",
        properties: { region: "us-east-1", shard: "2" },
      },
    ]);
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.list.query({
      projectId: s.projectId,
      properties: { region: "us-east-1", shard: "1" },
    });
    expect(res.items.map((b) => b.ciBuildId)).toEqual(["p1"]);
  });

  test("get returns single build", async () => {
    const [b] = await h.db
      .insert(builds)
      .values({ projectId: s.projectId, ciBuildId: "single", name: "nice" })
      .returning();
    if (!b) throw new Error("build not seeded");
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.get.query({
      projectId: s.projectId,
      buildId: b.id,
    });
    expect(res.name).toBe("nice");
    expect(res.ciBuildId).toBe("single");
  });

  test("listProperties returns distinct keys + values", async () => {
    await h.db.insert(builds).values([
      {
        projectId: s.projectId,
        ciBuildId: "k1",
        properties: { region: "us-east-1", shard: "1" },
      },
      {
        projectId: s.projectId,
        ciBuildId: "k2",
        properties: { region: "us-west-2", shard: "1" },
      },
    ]);
    const client = mkClient(h, s.editorJwt);
    const res = await client.builds.listProperties.query({
      projectId: s.projectId,
    });
    const byKey: Record<string, string[]> = {};
    for (const { key, values } of res) byKey[key] = values;
    expect(byKey.region?.sort()).toEqual(["us-east-1", "us-west-2"]);
    expect(byKey.shard).toEqual(["1"]);
  });

  describe("builds.getById", () => {
    test("returns one build with aggregateStatus + counts", async () => {
      const [b] = await h.db
        .insert(builds)
        .values({
          projectId: s.projectId,
          ciBuildId: "g1",
          number: 7,
          name: "nightly",
          branchName: "main",
        })
        .returning();
      if (!b) throw new Error("build not seeded");
      await h.db.insert(testRuns).values([
        {
          projectId: s.projectId,
          buildId: b.id,
          name: "t1",
          branchName: "main",
          status: "passed",
        },
        {
          projectId: s.projectId,
          buildId: b.id,
          name: "t2",
          branchName: "main",
          status: "unresolved",
        },
        {
          projectId: s.projectId,
          buildId: b.id,
          name: "t3",
          branchName: "main",
          status: "failed",
        },
      ]);
      const client = mkClient(h, s.editorJwt);
      const res = await client.builds.getById.query({ buildId: b.id });
      expect(res.id).toBe(b.id);
      expect(res.number).toBe(7);
      expect(res.name).toBe("nightly");
      expect(res.aggregateStatus).toBe("unresolved");
      expect(res.runCount).toBe(3);
      expect(res.unresolvedCount).toBe(1);
      expect(res.failedCount).toBe(1);
      expect(res.passedCount).toBe(1);
      expect(res.newCount).toBe(0);
      expect(res.stepsTotal).toBe(0);
      expect(res.runByName).toBeNull();
    });

    test("NOT_FOUND for a missing build id", async () => {
      const client = mkClient(h, s.editorJwt);
      await expect(
        client.builds.getById.query({
          buildId: "00000000-0000-0000-0000-000000000000",
        }),
      ).rejects.toThrow(/NOT_FOUND/);
    });

    test("non-member is rejected (FORBIDDEN) for another project's build", async () => {
      const [other] = await h.db
        .insert(users)
        .values({
          email: "other-gbi@t.example",
          hashedPassword: await hashPassword("x"),
          firstName: "O",
          lastName: "X",
          role: "editor",
          isActive: true,
        })
        .returning();
      if (!other) throw new Error("other user not seeded");
      const [b] = await h.db
        .insert(builds)
        .values({ projectId: s.projectId, ciBuildId: "g2" })
        .returning();
      if (!b) throw new Error("build not seeded");
      const otherJwt = h.app.jwt.sign({ sub: other.id, role: "editor" });
      const client = mkClient(h, otherJwt);
      await expect(
        client.builds.getById.query({ buildId: b.id }),
      ).rejects.toThrow(/FORBIDDEN/);
    });

    test("admin bypasses membership", async () => {
      const [admin] = await h.db
        .insert(users)
        .values({
          email: "admin-gbi@t.example",
          hashedPassword: await hashPassword("x"),
          firstName: "A",
          lastName: "D",
          role: "admin",
          isActive: true,
        })
        .returning();
      if (!admin) throw new Error("admin not seeded");
      const [b] = await h.db
        .insert(builds)
        .values({ projectId: s.projectId, ciBuildId: "g3" })
        .returning();
      if (!b) throw new Error("build not seeded");
      const adminJwt = h.app.jwt.sign({ sub: admin.id, role: "admin" });
      const client = mkClient(h, adminJwt);
      const res = await client.builds.getById.query({ buildId: b.id });
      expect(res.id).toBe(b.id);
    });

    test("returns aggregateStatus 'empty' + zero counts for a build with no runs", async () => {
      const [b] = await h.db
        .insert(builds)
        .values({ projectId: s.projectId, ciBuildId: "g-empty" })
        .returning();
      if (!b) throw new Error("build not seeded");
      const client = mkClient(h, s.editorJwt);
      const res = await client.builds.getById.query({ buildId: b.id });
      expect(res.aggregateStatus).toBe("empty");
      expect(res.runCount).toBe(0);
    });
  });

  test("non-member is rejected with FORBIDDEN", async () => {
    const [other] = await h.db
      .insert(users)
      .values({
        email: "other@t.example",
        hashedPassword: await hashPassword("x"),
        firstName: "O",
        lastName: "X",
        role: "editor",
        isActive: true,
      })
      .returning();
    if (!other) throw new Error("other user not seeded");
    const otherJwt = h.app.jwt.sign({ sub: other.id, role: "editor" });
    const client = mkClient(h, otherJwt);
    await expect(
      client.builds.list.query({ projectId: s.projectId }),
    ).rejects.toThrow(/FORBIDDEN/);
  });
});

d("tRPC builds: needing review, pending counts and the pending badge", () => {
  let h: TestApp;
  const seeds: ReviewSeed[] = [];

  async function seed(
    spec: ReviewRunSpec,
    opts?: { branch?: string },
  ): Promise<ReviewSeed> {
    const s = await seedReviewRun(h, spec, opts);
    seeds.push(s);
    return s;
  }

  /** The client of one of the seed's users. */
  const as = (user: { jwt: string }) => mkClient(h, user.jwt);

  const idsOf = (page: { items: Array<{ id: string }> }) =>
    page.items.map((i) => i.id);
  const sorted = (ids: string[]) => [...ids].sort();

  beforeAll(async () => {
    h = await createTestApp();
    h.app.log.level = "silent";
    await h.app.listen({ host: "127.0.0.1", port: 0 });
  });
  afterAll(async () => {
    await cleanupReviewSeeds(h, seeds);
    await h.close();
  });

  test("needsReview keeps builds with pending steps", async () => {
    // A: a build whose only run is all `new`: pending.
    const s = await seed({
      checkpoints: [
        { name: "a1", verdict: "new" },
        { name: "a2", verdict: "new" },
      ],
    });
    const a = s.buildId;
    // B: every step rejected: nothing left to review.
    const bRun = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "b1", verdict: "unresolved" }] },
    });
    await decideDirectly(h, s, [bRun.shots["b1"]!.id], {
      decision: "rejected",
    });
    // C: only passed steps: nothing to review.
    const c = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "c1", verdict: "passed" }] },
    });
    // D: an unresolved step whose approve was reverted: pending again.
    const dRun = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "d1", verdict: "unresolved" }] },
    });
    await decideDirectly(h, s, [dRun.shots["d1"]!.id], { reverted: true });
    // E: still running, so not reviewable: its steps are not pending.
    const e = await addReviewBuild(h, s, {
      spec: {
        lifecycle: "running",
        checkpoints: [{ name: "e1", verdict: "unresolved" }],
      },
    });
    // F: no runs at all.
    const [f] = await h.db
      .insert(builds)
      .values({ projectId: s.projectId, branchName: s.branch })
      .returning({ id: builds.id });

    const client = as(s.editor);
    const all = await client.builds.list.query({ projectId: s.projectId });
    expect(sorted(idsOf(all))).toEqual(
      sorted([a, bRun.buildId, c.buildId, dRun.buildId, e.buildId, f!.id]),
    );

    const needing = await client.builds.list.query({
      projectId: s.projectId,
      needsReview: true,
    });
    expect(sorted(idsOf(needing))).toEqual(sorted([a, dRun.buildId]));

    // `false` is no filter, like leaving it out.
    const notFiltering = await client.builds.list.query({
      projectId: s.projectId,
      needsReview: false,
    });
    expect(sorted(idsOf(notFiltering))).toEqual(sorted(idsOf(all)));
  });

  test("needsReview combines with the other filters and pages without gaps", async () => {
    const s = await seed(
      { checkpoints: [{ name: "x1", verdict: "new" }] },
      { branch: "feature/one" },
    );
    const b2 = await addReviewBuild(h, s, {
      branch: "feature/two",
      spec: { checkpoints: [{ name: "x2", verdict: "unresolved" }] },
    });
    const b3 = await addReviewBuild(h, s, {
      branch: "feature/one",
      spec: { checkpoints: [{ name: "x3", verdict: "new" }] },
    });
    // Nothing to review on this one, between the others in time.
    await addReviewBuild(h, s, {
      branch: "feature/one",
      spec: { checkpoints: [{ name: "x4", verdict: "passed" }] },
    });
    const b5 = await addReviewBuild(h, s, {
      branch: "feature/one",
      spec: { checkpoints: [{ name: "x5", verdict: "unresolved" }] },
    });
    const client = as(s.editor);

    // AND with the branch filter.
    const onOne = await client.builds.list.query({
      projectId: s.projectId,
      needsReview: true,
      branch: "feature/one",
    });
    expect(sorted(idsOf(onOne))).toEqual(
      sorted([s.buildId, b3.buildId, b5.buildId]),
    );
    // AND with the aggregate status: x1/x3 are `new` (passed in the rollup),
    // x2/x5 are unresolved.
    const unresolved = await client.builds.list.query({
      projectId: s.projectId,
      needsReview: true,
      status: "unresolved",
    });
    expect(sorted(idsOf(unresolved))).toEqual(sorted([b2.buildId, b5.buildId]));

    // Keyset paging walks exactly the matching builds, newest first.
    const walked: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 6; i++) {
      const page = await client.builds.list.query({
        projectId: s.projectId,
        needsReview: true,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      walked.push(...idsOf(page));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(walked).toEqual([b5.buildId, b3.buildId, b2.buildId, s.buildId]);
  });

  test("anyFailed keeps batches with at least one failed run, whatever else they hold", async () => {
    // A: one rejected run and one pending run. The batch rolls up to
    // `unresolved`, yet it has a failed test and a step to review.
    const s = await seed({
      lifecycle: "failed",
      checkpoints: [{ name: "a-rejected", verdict: "unresolved" }],
    });
    await decideDirectly(h, s, [s.shots["a-rejected"]!.id], {
      decision: "rejected",
    });
    await addReviewRun(h, s, {
      checkpoints: [{ name: "a-pending", verdict: "unresolved" }],
    });
    const a = s.buildId;
    // B: only a rejected run: failed, nothing left to review.
    const b = await addReviewBuild(h, s, {
      spec: {
        lifecycle: "failed",
        checkpoints: [{ name: "b-rejected", verdict: "unresolved" }],
      },
    });
    await decideDirectly(h, s, [b.shots["b-rejected"]!.id], {
      decision: "rejected",
    });
    // C: only a pending run: to review, no failure.
    const c = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "c1", verdict: "new" }] },
    });
    // D: only passed steps.
    const dBuild = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "d1", verdict: "passed" }] },
    });
    // E: no runs at all.
    const [e] = await h.db
      .insert(builds)
      .values({ projectId: s.projectId, branchName: s.branch })
      .returning({ id: builds.id });

    const client = as(s.editor);
    const list = (extra: {
      anyFailed?: boolean;
      needsReview?: boolean;
      status?: "failed" | "unresolved";
    }) => client.builds.list.query({ projectId: s.projectId, ...extra });

    const failing = await list({ anyFailed: true });
    expect(sorted(idsOf(failing))).toEqual(sorted([a, b.buildId]));
    // A is `unresolved` in the rollup, so `status: "failed"` would miss it.
    expect(failing.items.find((i) => i.id === a)?.aggregateStatus).toBe(
      "unresolved",
    );
    expect(failing.items.find((i) => i.id === a)?.failedCount).toBe(1);

    // The same batch is under Needs review as well: the chips are filters,
    // not a partition.
    const needing = await list({ needsReview: true });
    expect(sorted(idsOf(needing))).toEqual(sorted([a, c.buildId]));

    // It combines with the other filters by AND.
    expect(
      sorted(idsOf(await list({ anyFailed: true, needsReview: true }))),
    ).toEqual([a]);
    expect(
      sorted(idsOf(await list({ anyFailed: true, status: "failed" }))),
    ).toEqual([b.buildId]);

    // `false` is no filter, like leaving it out.
    const all = await list({});
    expect(sorted(idsOf(await list({ anyFailed: false })))).toEqual(
      sorted(idsOf(all)),
    );
    expect(sorted(idsOf(all))).toEqual(
      sorted([a, b.buildId, c.buildId, dBuild.buildId, e!.id]),
    );
  });

  test("Passed excludes a batch whose runs are all new (pending)", async () => {
    // A: a first-baseline batch, every step `new` and undecided. `new` runs
    // roll up to `passed`, yet every step still needs review.
    const s = await seed({
      checkpoints: [
        { name: "first-a", verdict: "new" },
        { name: "first-b", verdict: "new" },
      ],
    });
    const a = s.buildId;
    // B: every step passed.
    const b = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "b1", verdict: "passed" }] },
    });
    // C: a `new` step approved: nothing left to review.
    const c = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "c1", verdict: "new" }] },
    });
    await decideDirectly(h, s, [c.shots["c1"]!.id]);
    // D: one `new` step approved, its sibling still pending.
    const dBuild = await addReviewBuild(h, s, {
      spec: {
        checkpoints: [
          { name: "d-done", verdict: "new" },
          { name: "d-open", verdict: "new" },
        ],
      },
    });
    await decideDirectly(h, s, [dBuild.shots["d-done"]!.id]);
    // E: an unresolved step: not passed in the rollup.
    const e = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "e1", verdict: "unresolved" }] },
    });
    // F: no runs at all: nothing pending, but `empty`, not passed.
    const [f] = await h.db
      .insert(builds)
      .values({ projectId: s.projectId, branchName: s.branch })
      .returning({ id: builds.id });

    const client = as(s.editor);
    const list = (extra: {
      status?: "passed";
      noPending?: boolean;
      needsReview?: boolean;
    }) => client.builds.list.query({ projectId: s.projectId, ...extra });

    // The rollup alone lists the pending batches as passed.
    expect(sorted(idsOf(await list({ status: "passed" })))).toEqual(
      sorted([a, b.buildId, c.buildId, dBuild.buildId]),
    );
    // The Passed chip (Ruling R32): passed AND no pending step.
    expect(
      sorted(idsOf(await list({ status: "passed", noPending: true }))),
    ).toEqual(sorted([b.buildId, c.buildId]));
    // On its own, `noPending` is the complement of `needsReview`.
    expect(sorted(idsOf(await list({ noPending: true })))).toEqual(
      sorted([b.buildId, c.buildId, f!.id]),
    );
    expect(sorted(idsOf(await list({ needsReview: true })))).toEqual(
      sorted([a, dBuild.buildId, e.buildId]),
    );
    // `false` is no filter, like leaving it out.
    expect(sorted(idsOf(await list({ noPending: false })))).toEqual(
      sorted([a, b.buildId, c.buildId, dBuild.buildId, e.buildId, f!.id]),
    );
  });

  test("pendingCheckpoints per row equals builds.getById.pendingCheckpoints", async () => {
    // A: three steps, two pending (one decided).
    const s = await seed({
      checkpoints: [
        { name: "a-new", verdict: "new" },
        { name: "a-unresolved", verdict: "unresolved" },
        { name: "a-decided", verdict: "unresolved" },
      ],
    });
    await decideDirectly(h, s, [s.shots["a-decided"]!.id]);
    // A second run in the same build: one more pending step, and a run that is
    // still running (not reviewable, so none of its steps count).
    await addReviewRun(h, s, {
      checkpoints: [{ name: "a2", verdict: "new" }],
    });
    await addReviewRun(h, s, {
      lifecycle: "running",
      checkpoints: [{ name: "a3", verdict: "unresolved" }],
    });
    // B: nothing pending.
    await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "b", verdict: "passed" }] },
    });
    // C: three pending steps over two runs.
    const c = await addReviewBuild(h, s, {
      spec: {
        checkpoints: [
          { name: "c1", verdict: "new" },
          { name: "c2", verdict: "unresolved" },
        ],
      },
    });
    await addReviewRun(
      h,
      s,
      { checkpoints: [{ name: "c3", verdict: "unresolved" }] },
      { buildId: c.buildId },
    );
    // D: no runs.
    await h.db
      .insert(builds)
      .values({ projectId: s.projectId, branchName: s.branch });

    const client = as(s.editor);
    const page = await client.builds.list.query({ projectId: s.projectId });
    expect(page.items).toHaveLength(4);
    for (const item of page.items) {
      const detail = await client.builds.getById.query({ buildId: item.id });
      expect(item.pendingCheckpoints).toBe(detail.pendingCheckpoints);
    }
    // And the numbers are what the seed says they are, not all zero.
    const byId = new Map(page.items.map((i) => [i.id, i.pendingCheckpoints]));
    expect(byId.get(s.buildId)).toBe(3);
    expect(byId.get(c.buildId)).toBe(3);
    expect(page.items.filter((i) => i.pendingCheckpoints === 0)).toHaveLength(
      2,
    );

    // needsReview rows count the same.
    const needing = await client.builds.list.query({
      projectId: s.projectId,
      needsReview: true,
    });
    expect(
      Object.fromEntries(
        needing.items.map((i) => [i.id, i.pendingCheckpoints]),
      ),
    ).toEqual({ [s.buildId]: 3, [c.buildId]: 3 });
  });

  /**
   * Writes runs' stored columns directly: the stale values a writer that
   * skipped `recomputeRunStatus` (the counters) or the step count would
   * leave. `fn` runs with them; both are restored after, whatever happens.
   */
  async function withStaleColumns(
    stale: Record<
      string,
      { pendingSteps?: number; failedSteps?: number; checkpointCount?: number }
    >,
    fn: () => Promise<void>,
  ): Promise<void> {
    const runIds = Object.keys(stale);
    const kept = await h.db
      .select({ id: testRuns.id, checkpointCount: testRuns.checkpointCount })
      .from(testRuns)
      .where(inArray(testRuns.id, runIds));
    try {
      for (const [runId, columns] of Object.entries(stale)) {
        await h.db.update(testRuns).set(columns).where(eq(testRuns.id, runId));
      }
      await fn();
    } finally {
      for (const r of kept) {
        await h.db
          .update(testRuns)
          .set({ checkpointCount: r.checkpointCount })
          .where(eq(testRuns.id, r.id));
      }
      await syncRunCounters(h.db, runIds);
    }
  }

  test("getById counts from the runs' columns: the list's pending number, steps from checkpoint_count", async () => {
    // Run 1: two pending steps and a passed one. Run 2: a pending step whose
    // diff failed: pending (the list and the badge count it), not approvable.
    const s = await seed({
      checkpoints: [
        { name: "a1", verdict: "new" },
        { name: "a2", verdict: "unresolved" },
        { name: "a3", verdict: "passed" },
      ],
    });
    const failed = await addReviewRun(h, s, {
      checkpoints: [{ name: "a4", verdict: "unresolved" }],
    });
    await failDiff(h, failed.shots.a4!.id);

    const client = as(s.editor);
    const detail = () => client.builds.getById.query({ buildId: s.buildId });
    const listed = async () => {
      const page = await client.builds.list.query({ projectId: s.projectId });
      return page.items.find((i) => i.id === s.buildId)!.pendingCheckpoints;
    };

    expect(await detail()).toMatchObject({
      pendingCheckpoints: 3,
      approvableCheckpoints: 2,
      stepsTotal: 4,
    });
    expect(await listed()).toBe(3);
    // Approve-pending acts on the approvable ones only: the batch's count.
    const preview = await client.review.previewApproveBuild.query({
      buildId: s.buildId,
    });
    expect(preview.pendingCheckpoints).toBe(2);

    // The numbers are the columns', even stale: getById and the list agree.
    await withStaleColumns(
      {
        [s.runId]: { pendingSteps: 7, failedSteps: 2, checkpointCount: 10 },
        [failed.runId]: { pendingSteps: 0, failedSteps: 0 },
      },
      async () => {
        expect(await detail()).toMatchObject({
          pendingCheckpoints: 7,
          approvableCheckpoints: 5,
          stepsTotal: 11,
        });
        expect(await listed()).toBe(7);
      },
    );
    expect(await detail()).toMatchObject({
      pendingCheckpoints: 3,
      approvableCheckpoints: 2,
      stepsTotal: 4,
    });
    expect(await listed()).toBe(3);
  });

  test("getById: a batch whose only pending steps failed their diff has nothing approvable", async () => {
    const s = await seed({
      checkpoints: [
        { name: "f1", verdict: "unresolved" },
        { name: "f2", verdict: "new" },
        { name: "ok", verdict: "passed" },
      ],
    });
    await failDiff(h, s.shots.f1!.id);
    await failDiff(h, s.shots.f2!.id);

    const client = as(s.editor);
    // Still pending (the list, the badge and the review loop stop on them),
    // but approve-pending has nothing to act on until they are retried.
    expect(
      await client.builds.getById.query({ buildId: s.buildId }),
    ).toMatchObject({ pendingCheckpoints: 2, approvableCheckpoints: 0 });
    const page = await client.builds.list.query({ projectId: s.projectId });
    expect(page.items.find((i) => i.id === s.buildId)).toMatchObject({
      pendingCheckpoints: 2,
    });
    const preview = await client.review.previewApproveBuild.query({
      buildId: s.buildId,
    });
    expect(preview.pendingCheckpoints).toBe(0);
  });

  test("getById is one statement, however many runs and steps the batch has", async () => {
    const small = await seed({ checkpoints: [{ name: "s1", verdict: "new" }] });
    const big = await seed({
      checkpoints: [
        { name: "b1", verdict: "new" },
        { name: "b2", verdict: "unresolved" },
        { name: "b3", verdict: "passed" },
      ],
    });
    for (let i = 0; i < 5; i++) {
      await addReviewRun(h, big, {
        checkpoints: [
          { name: `b${i}-1`, verdict: "unresolved" },
          { name: `b${i}-2`, verdict: "new" },
          { name: `b${i}-3`, verdict: "passed" },
        ],
      });
    }
    /** getById as an admin, with the request body's statements. */
    const read = async (s: ReviewSeed) => {
      const statements: CapturedStatement[] = [];
      const res = await buildsRouter
        .createCaller({
          user: { id: s.admin.id, role: "admin", via: "jwt" },
          db: capturing(h.db, statements),
        } as unknown as Context)
        .getById({ buildId: s.buildId });
      return { res, statements: bodyStatements(statements) };
    };
    const one = await read(small);
    const many = await read(big);
    expect(one.res).toMatchObject({ runCount: 1, stepsTotal: 1 });
    expect(many.res).toMatchObject({
      runCount: 6,
      stepsTotal: 18,
      pendingCheckpoints: 12,
    });
    expect(one.statements).toHaveLength(1);
    expect(many.statements).toHaveLength(1);
  });

  test("builds.pendingCount counts builds, member-gated", async () => {
    // A: three pending steps over two runs count once.
    const s = await seed({
      checkpoints: [
        { name: "a1", verdict: "new" },
        { name: "a2", verdict: "unresolved" },
      ],
    });
    await addReviewRun(h, s, {
      checkpoints: [{ name: "a3", verdict: "new" }],
    });
    // B: pending. C: nothing pending.
    const b = await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "b1", verdict: "unresolved" }] },
    });
    await addReviewBuild(h, s, {
      spec: { checkpoints: [{ name: "c1", verdict: "passed" }] },
    });
    // A build in another project does not count.
    const other = await seed({
      checkpoints: [{ name: "o1", verdict: "new" }],
    });

    const count = (user: { jwt: string }, projectId: string) =>
      as(user).builds.pendingCount.query({ projectId });
    expect(await count(s.editor, s.projectId)).toEqual({ total: 2 });
    expect(await count(other.editor, other.projectId)).toEqual({ total: 1 });

    // It follows the decisions: deciding B's only step takes B out.
    await decideDirectly(h, s, [b.shots["b1"]!.id], { decision: "rejected" });
    expect(await count(s.editor, s.projectId)).toEqual({ total: 1 });

    // A project without builds is zero.
    const empty = await seed({
      checkpoints: [{ name: "e1", verdict: "passed" }],
    });
    expect(await count(empty.editor, empty.projectId)).toEqual({ total: 0 });

    // The gate: admins and anyone with a grant, a guest included.
    await expect(count(s.outsider, s.projectId)).rejects.toThrow(/FORBIDDEN/);
    await expect(
      count(await addOutsiderGuest(h, s), s.projectId),
    ).rejects.toThrow(/FORBIDDEN/);
    await expect(count(s.guest, s.projectId)).resolves.toEqual({ total: 1 });
    await expect(count(s.editor, other.projectId)).rejects.toThrow(/FORBIDDEN/);
    await expect(count(s.admin, s.projectId)).resolves.toEqual({ total: 1 });
    await expect(
      mkClient(h, "not-a-token").builds.pendingCount.query({
        projectId: s.projectId,
      }),
    ).rejects.toThrow(/UNAUTHORIZED/);
  });
});
