import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import {
  autoRules,
  builds,
  checkpointDecisions,
  eq,
  groupMembers,
  groupProjects,
  groups,
  inArray,
  projectMembers,
  projects,
  sql,
  tokens,
  users,
} from "@furan/db";
import type { ProjectRole } from "@furan/shared-types";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import { generateRawToken } from "../src/lib/token.js";
import type { AppRouter } from "../src/trpc/v1/router.js";

import { createTestApp, type TestApp } from "./helpers.js";
import {
  cleanupReviewSeeds,
  cp,
  seedReviewRun,
  type ReviewSeed,
} from "./review-fixtures.js";

/**
 * Who may do what on a project (access model §5.1, §5.2), through production
 * endpoints behind both gates: tRPC `runs.list` (read), `review.approve`
 * (write) and `projects.update` (configure); REST `GET /projects/:id` (read)
 * and `POST /projects/:id/builds` (write). Every refusal is checked to have
 * written nothing. The gates themselves are covered by
 * project-member-gate.test.ts (tRPC) and rbac.test.ts (REST).
 */

const d = process.env.DATABASE_URL ? describe : describe.skip;

type GlobalRole = "admin" | "editor" | "guest";
/** Where a grant comes from: a `project_members` row, or a group. */
type Via = "direct" | "group";

const OK = "ok";
const TOO_LOW = "403 insufficient_project_role";
/** No access at all: what a caller without a grant has always been told. */
const TRPC_NO_ACCESS = "403 FORBIDDEN";
const REST_NO_ACCESS = "403 not_a_project_member";

interface Outcomes {
  read: string;
  write: string;
  configure: string;
  restRead: string;
  restWrite: string;
}

const READ_ONLY: Outcomes = {
  read: OK,
  write: TOO_LOW,
  configure: TOO_LOW,
  restRead: OK,
  restWrite: TOO_LOW,
};
const READ_WRITE: Outcomes = {
  read: OK,
  write: OK,
  configure: TOO_LOW,
  restRead: OK,
  restWrite: OK,
};
const EVERYTHING: Outcomes = {
  read: OK,
  write: OK,
  configure: OK,
  restRead: OK,
  restWrite: OK,
};
const NO_ACCESS: Outcomes = {
  read: TRPC_NO_ACCESS,
  write: TRPC_NO_ACCESS,
  configure: TRPC_NO_ACCESS,
  restRead: REST_NO_ACCESS,
  restWrite: REST_NO_ACCESS,
};

async function trpcOutcome(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return OK;
  } catch (err) {
    if (!(err instanceof TRPCClientError)) throw err;
    const data = err.data as { httpStatus?: number } | null;
    return `${data?.httpStatus} ${err.message}`;
  }
}

d("project roles", () => {
  let h: TestApp;
  let baseUrl: string;
  /** The project under test, with one pending checkpoint to approve. */
  let s: ReviewSeed;
  let userIds: string[] = [];
  let groupIds: string[] = [];

  beforeAll(async () => {
    h = await createTestApp();
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(h.app.server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    s = await seedReviewRun(h, { checkpoints: [cp("a", "unresolved")] });
  });
  afterEach(async () => {
    if (groupIds.length > 0) {
      await h.db.delete(groups).where(inArray(groups.id, groupIds));
    }
    await cleanupReviewSeeds(h, [s]);
    if (userIds.length > 0) {
      await h.db.delete(users).where(inArray(users.id, userIds));
    }
    groupIds = [];
    userIds = [];
  });

  async function addUser(role: GlobalRole) {
    const [row] = await h.db
      .insert(users)
      .values({
        email: `roles-${role}-${randomUUID()}@roles.example`,
        hashedPassword: "x",
        firstName: "Roles",
        lastName: role,
        role,
        isActive: true,
      })
      .returning({ id: users.id });
    const id = row!.id;
    userIds.push(id);
    return { id, jwt: h.app.jwt.sign({ sub: id, role }) };
  }

  async function grant(userId: string, role: ProjectRole, via: Via) {
    const { projectId } = s;
    if (via === "direct") {
      await h.db.insert(projectMembers).values({ userId, projectId, role });
      return;
    }
    const [group] = await h.db
      .insert(groups)
      .values({ name: `roles-${randomUUID()}` })
      .returning({ id: groups.id });
    groupIds.push(group!.id);
    await h.db.insert(groupMembers).values({ groupId: group!.id, userId });
    await h.db
      .insert(groupProjects)
      .values({ groupId: group!.id, projectId, role });
  }

  const api = (jwt: string) =>
    createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: `${baseUrl}/trpc`,
          headers: { authorization: `Bearer ${jwt}` },
        }),
      ],
    });

  async function rest(
    credential: string,
    method: "GET" | "POST",
    url: string,
  ): Promise<string> {
    const res = await h.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${credential}` },
      ...(method === "POST" ? { payload: { branchName: "main" } } : {}),
    });
    if (res.statusCode < 300) return OK;
    return `${res.statusCode} ${(res.json() as { code: string }).code}`;
  }
  const createBuild = (credential: string) =>
    rest(credential, "POST", `/projects/${s.projectId}/builds`);

  /** What the writes left behind: each refused one must leave nothing. */
  async function written() {
    const decisions = await h.db
      .select({ id: checkpointDecisions.id })
      .from(checkpointDecisions)
      .where(eq(checkpointDecisions.runId, s.runId));
    const [project] = await h.db
      .select({ retentionDays: projects.retentionDays })
      .from(projects)
      .where(eq(projects.id, s.projectId));
    const projectBuilds = await h.db
      .select({ id: builds.id })
      .from(builds)
      .where(eq(builds.projectId, s.projectId));
    return {
      decisions: decisions.length,
      retentionDays: project!.retentionDays,
      builds: projectBuilds.length,
    };
  }

  /** Every operation as `jwt`; each write is checked to have landed, or not. */
  async function outcomesOf(jwt: string): Promise<Outcomes> {
    const { projectId, runId } = s;
    const before = await written();
    const out: Outcomes = {
      read: await trpcOutcome(api(jwt).runs.list.query({ projectId })),
      write: await trpcOutcome(
        api(jwt).review.approve.mutate({ runId, actionId: randomUUID() }),
      ),
      configure: await trpcOutcome(
        api(jwt).projects.update.mutate({ projectId, retentionDays: 17 }),
      ),
      restRead: await rest(jwt, "GET", `/projects/${projectId}`),
      restWrite: await createBuild(jwt),
    };
    expect(before.retentionDays).not.toBe(17);
    expect(await written()).toEqual({
      decisions: out.write === OK ? 1 : 0,
      retentionDays: out.configure === OK ? 17 : before.retentionDays,
      builds: before.builds + (out.restWrite === OK ? 1 : 0),
    });
    return out;
  }

  describe.each(["direct", "group"] as const)("a %s grant", (via) => {
    test.each([
      ["editor", "read", READ_ONLY],
      ["editor", "write", READ_WRITE],
      ["editor", "owner", EVERYTHING],
      // A guest is view-only, whatever the grant says.
      ["guest", "read", READ_ONLY],
      ["guest", "write", READ_ONLY],
      ["guest", "owner", READ_ONLY],
    ] as const)("%s with %s", async (globalRole, role, expected) => {
      const user = await addUser(globalRole);
      await grant(user.id, role, via);
      expect(await outcomesOf(user.jwt)).toEqual(expected);
    });
  });

  test.each(["editor", "guest"] as const)(
    "%s without a grant has no access",
    async (globalRole) => {
      const user = await addUser(globalRole);
      expect(await outcomesOf(user.jwt)).toEqual(NO_ACCESS);
    },
  );

  test("an admin session needs no grant", async () => {
    expect(await outcomesOf(s.admin.jwt)).toEqual(EVERYTHING);
  });

  test("an admin session with a read grant still does everything", async () => {
    const admin = await addUser("admin");
    await grant(admin.id, "read", "direct");
    expect(await outcomesOf(admin.jwt)).toEqual(EVERYTHING);
  });

  test("the highest of a direct and a group grant counts", async () => {
    const user = await addUser("editor");
    await grant(user.id, "read", "direct");
    await grant(user.id, "owner", "group");
    expect(await outcomesOf(user.jwt)).toEqual(EVERYTHING);
  });

  test("a changed or removed grant counts on the next request", async () => {
    const user = await addUser("editor");
    await grant(user.id, "write", "direct");
    expect(await createBuild(user.jwt)).toBe(OK);

    const own = eq(projectMembers.userId, user.id);
    await h.db.update(projectMembers).set({ role: "read" }).where(own);
    expect(await createBuild(user.jwt)).toBe(TOO_LOW);

    await h.db.delete(projectMembers).where(own);
    expect(await createBuild(user.jwt)).toBe(REST_NO_ACCESS);
  });

  describe("auto rules", () => {
    const match = { type: "selector" as const, value: "#clock" };

    /** Create, update, toggle and delete, the last three on a fresh rule. */
    async function ruleOutcomes(jwt: string) {
      const { projectId } = s;
      const [rule] = await h.db
        .insert(autoRules)
        .values({
          projectId,
          label: "seeded",
          match,
          action: "flag",
          createdBy: s.admin.id,
          updatedBy: s.admin.id,
        })
        .returning();
      const { id, version } = rule!;
      const rules = api(jwt).autoRules;
      const outcomes = {
        list: await trpcOutcome(rules.list.query({ projectId })),
        get: await trpcOutcome(rules.get.query({ id })),
        applications: await trpcOutcome(
          rules.applications.query({ ruleId: id }),
        ),
        create: await trpcOutcome(
          rules.create.mutate({
            projectId,
            label: "created",
            match,
            action: "flag",
          }),
        ),
        update: await trpcOutcome(
          rules.update.mutate({ id, version, label: "updated" }),
        ),
        toggle: await trpcOutcome(rules.toggle.mutate({ id, enabled: false })),
        delete: await trpcOutcome(rules.delete.mutate({ id })),
      };
      const stored = await h.db
        .select()
        .from(autoRules)
        .where(eq(autoRules.projectId, projectId));
      return { outcomes, seeded: rule, stored };
    }

    const reads = { list: OK, get: OK, applications: OK };

    test("write may read them but change none; nothing is written", async () => {
      const user = await addUser("editor");
      await grant(user.id, "write", "direct");
      const { outcomes, seeded, stored } = await ruleOutcomes(user.jwt);
      expect(outcomes).toEqual({
        ...reads,
        create: TOO_LOW,
        update: TOO_LOW,
        toggle: TOO_LOW,
        delete: TOO_LOW,
      });
      expect(stored).toEqual([seeded]);
    });

    test("a project owner may change them", async () => {
      const user = await addUser("editor");
      await grant(user.id, "owner", "direct");
      const { outcomes, stored } = await ruleOutcomes(user.jwt);
      expect(outcomes).toEqual({
        ...reads,
        create: OK,
        update: OK,
        toggle: OK,
        delete: OK,
      });
      expect(stored.map((r) => r.label).sort()).toEqual(["created", "updated"]);
    });
  });

  describe("API tokens", () => {
    /** A token inserted as the mint route stores it (its rate limit aside). */
    async function token(
      userId: string,
      opts: { scope?: "sdk" | "read" | "legacy"; bound?: boolean } = {},
    ): Promise<string> {
      const { raw, hash } = generateRawToken();
      await h.db.insert(tokens).values({
        userId,
        label: "roles",
        hash,
        scopes: [opts.scope ?? "sdk"],
        projectId: opts.bound ? s.projectId : null,
        expiresAt: sql`now() + interval '1 day'`,
      });
      return raw;
    }

    test.each(["direct", "group"] as const)(
      "an admin's unbound sdk token works where the admin has a %s grant, as owner",
      async (via) => {
        const admin = await addUser("admin");
        await grant(admin.id, "read", via);
        expect(await createBuild(await token(admin.id))).toBe(OK);
      },
    );

    test("an admin's unbound sdk token without a grant has no access", async () => {
      const admin = await addUser("admin");
      expect(await createBuild(await token(admin.id))).toBe(REST_NO_ACCESS);
    });

    test("an admin's bound or legacy token needs no grant", async () => {
      const admin = await addUser("admin");
      expect(await createBuild(await token(admin.id, { bound: true }))).toBe(
        OK,
      );
      expect(
        await createBuild(await token(admin.id, { scope: "legacy" })),
      ).toBe(OK);
    });

    test("an editor's sdk token does no more than the editor can, bound or not", async () => {
      const editor = await addUser("editor");
      await grant(editor.id, "read", "direct");
      for (const bound of [false, true]) {
        const raw = await token(editor.id, { bound });
        expect(await createBuild(raw)).toBe(TOO_LOW);
        expect(await rest(raw, "GET", `/projects/${s.projectId}`)).toBe(OK);
      }
    });

    test("binding a token grants its owner nothing", async () => {
      const editor = await addUser("editor");
      expect(await createBuild(await token(editor.id, { bound: true }))).toBe(
        REST_NO_ACCESS,
      );
    });

    test("the token's scope is checked before its owner's role", async () => {
      const editor = await addUser("editor");
      await grant(editor.id, "read", "direct");
      expect(await createBuild(await token(editor.id, { scope: "read" }))).toBe(
        "403 insufficient_scope",
      );
    });
  });
});
