import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createDb,
  type DB,
  groupMembers,
  groupProjects,
  groups,
  sql,
} from "@furan/db";
import type { DiffJob } from "@furan/queue";
import type { ProjectRole } from "@furan/shared-types";
import {
  bootstrapTelemetry,
  type Registry,
  type Telemetry,
} from "@furan/telemetry";
import type { FastifyInstance } from "fastify";
import { vi, type Mock } from "vitest";

import { createApp, type AppDeps } from "../src/app.js";
import { envSchema, type Env } from "../src/env.js";
import type { Broadcaster } from "../src/lib/broadcast.js";
import type { MemberProjectsCache } from "../src/lib/member-projects-cache.js";
import type { DiffQueueProducer } from "../src/trpc/context.js";

/** One job of a diff-queue bulk, as a fake producer records it. */
export type DiffJobAdd = (
  name: "diff",
  data: DiffJob,
  opts: { jobId: string },
) => Promise<unknown>;

/**
 * A fake diff-queue producer whose `addBulk` hands each job to `add`, in
 * order, and rejects as a whole when any of them throws (BullMQ sends a bulk
 * in one round trip, so the caller learns of it as one failure).
 */
export function bulkProducer(add: DiffJobAdd): DiffQueueProducer {
  return {
    addBulk: (jobs) =>
      Promise.all(jobs.map((j) => add(j.name, j.data, j.opts))),
  };
}

export interface TestApp {
  app: FastifyInstance;
  db: DB;
  telemetry: Telemetry;
  env: Env;
  /**
   * Spy on each job the diff queue is handed, as `(name, data, opts)`: the
   * default producer's `addBulk` calls it once per job of a bulk, in order,
   * and the bulk fails as a whole when any call throws. Detached/inert when
   * `opts.diffQueue` is overridden. Reset via `diffQueueAdd.mockReset()`
   * between tests.
   */
  diffQueueAdd: Mock<DiffJobAdd>;
  /** Spy on the default producer's `addBulk` calls (one per round trip). */
  diffQueueAddBulk: Mock<DiffQueueProducer["addBulk"]>;
  /**
   * Spy on `broadcaster.publishProjectEvent` calls. Tests that exercise
   * the producer wiring assert against this; tests that don't care about
   * broadcasts ignore it. Reset via `broadcasterPublish.mockReset()`.
   */
  broadcasterPublish: Mock;
  close: () => Promise<void>;
}

const DEFAULT_DATABASE_URL =
  "postgresql://furan:devpw@localhost:5433/furan_dev";
const DEFAULT_JWT_SECRET = "test_jwt_secret_at_least_32_chars_long_for_tests"; // gitleaks:allow

// ADR-058 / issue #351: test-only password for the RLS `furan_app` role. Only
// used when TEST_RLS=1; migration 0032 creates the role NOLOGIN, so we grant it
// LOGIN once per process here. Not a real credential.
const FURAN_APP_TEST_PASSWORD = "furan_app_test"; // gitleaks:allow
let furanAppLoginGranted = false;
async function ensureFuranAppLogin(owner: DB): Promise<void> {
  if (furanAppLoginGranted) return;
  // Password is the FURAN_APP_TEST_PASSWORD literal (kept in sync with the URL).
  await owner.execute(
    sql`ALTER ROLE furan_app WITH LOGIN PASSWORD 'furan_app_test'`,
  );
  furanAppLoginGranted = true;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const COMPOSE_ENV_CANDIDATES = [
  // monorepo-root paths from apps/api/tests/helpers.ts
  resolve(HERE, "../../../infra/docker/.env"),
];

/**
 * Best-effort lookup for the running dev MinIO's root credentials. Used
 * to recover from three drift scenarios that all manifest as
 * SignatureDoesNotMatch + 500 on every S3 round-trip:
 *
 *   1. Host shell sourced the monorepo-root `.env` which still has the
 *      `.env.example` placeholder (`devpw_must_be_long`).
 *   2. Host shell sourced a stale `.env` whose value diverged from the
 *      running container.
 *   3. `infra/docker/.env` itself is stale relative to what the running
 *      MinIO container was started with (compose generates on first `up`
 *      but if the container outlives the file rewrite, they diverge).
 *
 * Source-of-truth order:
 *   (a) docker exec into a known MinIO container name — the password
 *       *literally accepted right now*.
 *   (b) Fall back to `infra/docker/.env` if docker isn't available.
 *
 * CI sets explicit env vars and has no docker socket / compose file, so
 * both lookups no-op and the test honours the shell creds.
 */
function loadMinioCredsFromRunningContainer(): {
  user?: string | undefined;
  password?: string | undefined;
  bucket?: string | undefined;
} {
  // Common dev container names: docker compose default + the compose
  // project name override. `printenv` exits non-zero if the var is unset,
  // so wrap each lookup individually.
  const candidates = ["docker-minio-1", "furan-minio-1", "minio"];
  const printenv = (container: string, name: string): string | undefined => {
    try {
      const out = execSync(`docker exec ${container} printenv ${name}`, {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1500,
      })
        .toString("utf8")
        .trim();
      return out || undefined;
    } catch {
      return undefined;
    }
  };
  for (const name of candidates) {
    const user = printenv(name, "MINIO_ROOT_USER");
    const password = printenv(name, "MINIO_ROOT_PASSWORD");
    if (!user || !password) continue;
    // MINIO_BUCKET isn't set on the minio container itself — only on
    // minio-init + the app services. Probe a sibling minio-init container
    // for it; fall back to anything we can find on the api service.
    const bucket =
      printenv("docker-minio-init-1", "MINIO_BUCKET") ??
      printenv("docker-api-1", "S3_BUCKET");
    return { user, password, bucket };
  }
  return {};
}

/**
 * Best-effort `mc mb` against the running MinIO. Idempotent (mc returns
 * non-zero if the bucket already exists; we swallow that). Used to recover
 * when the shell's S3_BUCKET names a bucket that minio-init never created
 * (compose was first brought up with a different MINIO_BUCKET value, or
 * the shell .env is stale).
 */
function ensureMinioBucket(bucket: string): void {
  const candidates = ["docker-minio-1", "furan-minio-1", "minio"];
  for (const name of candidates) {
    try {
      execSync(
        `docker exec ${name} sh -c 'mc alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1 && mc mb --ignore-existing local/${bucket} >/dev/null 2>&1'`,
        { stdio: ["ignore", "ignore", "ignore"], timeout: 3000 },
      );
      return;
    } catch {
      // try next candidate
    }
  }
}

function loadMinioCredsFromComposeEnv(): {
  user?: string | undefined;
  password?: string | undefined;
} {
  for (const path of COMPOSE_ENV_CANDIDATES) {
    if (!existsSync(path)) continue;
    try {
      const text = readFileSync(path, "utf8");
      const user = text.match(/^MINIO_ROOT_USER=(.+)$/m)?.[1]?.trim();
      const password = text.match(/^MINIO_ROOT_PASSWORD=(.+)$/m)?.[1]?.trim();
      if (user || password) return { user, password };
    } catch {
      // unreadable .env — fall through, helpers.ts won't realign and
      // the storage-touching tests will fail loudly.
    }
  }
  return {};
}

export interface CreateTestAppOpts {
  envOverrides?: Partial<Env>;
  /** Skip `app.ready()` so callers can register probe routes first. */
  skipReady?: boolean;
  /** Override the default vi.fn() diffQueue mock. */
  diffQueue?: DiffQueueProducer;
  /**
   * Override the default vi.fn() broadcaster mock. The project-events
   * SSE integration test substitutes a real broadcaster wired to a
   * shared Redis connection so the test can verify the full pub/sub
   * path end-to-end.
   */
  broadcaster?: Broadcaster;
  /** Inject a member-project cache (storage-proxy hot path). Absent → null. */
  memberProjectsCache?: MemberProjectsCache;
  /** Shared rate-limit store (ADR-063). Absent → per-app in-memory store. */
  rateLimitStore?: AppDeps["rateLimitStore"];
}

export async function createTestApp(
  opts: CreateTestAppOpts = {},
): Promise<TestApp> {
  process.env.DATABASE_URL ??= DEFAULT_DATABASE_URL;
  process.env.JWT_SECRET ??= DEFAULT_JWT_SECRET;

  // The running dev MinIO uses creds from `infra/docker/.env` (compose
  // generates a random MINIO_ROOT_PASSWORD on first `up`). The host shell
  // typically has the monorepo-root `.env` sourced — which carries either
  // the `.env.example` placeholder or a stale copy from a previous compose
  // generation. When the two diverge every S3 round-trip returns
  // SignatureDoesNotMatch (HTTP 403 deserialized as a 500) and the
  // sdk-routes + storage-proxy suites fail with no clear pointer.
  //
  // Resolve the conflict in favour of the running container, then fall
  // back to the compose .env. CI has no docker socket / compose file so
  // both lookups no-op and the test honours the shell creds.
  const liveCreds = loadMinioCredsFromRunningContainer();
  const liveOk = liveCreds.user && liveCreds.password;
  const composeCreds = liveOk ? liveCreds : loadMinioCredsFromComposeEnv();
  if (composeCreds.user) process.env.MINIO_ROOT_USER = composeCreds.user;
  if (composeCreds.password)
    process.env.MINIO_ROOT_PASSWORD = composeCreds.password;
  if (process.env.MINIO_ROOT_USER && process.env.MINIO_ROOT_PASSWORD) {
    if (!process.env.S3_ACCESS_KEY || process.env.S3_ACCESS_KEY === "furan") {
      process.env.S3_ACCESS_KEY = process.env.MINIO_ROOT_USER;
    }
    if (
      !process.env.S3_SECRET_KEY ||
      process.env.S3_SECRET_KEY === "devpw_must_be_long" ||
      // Always realign when we just loaded fresh creds from compose env:
      // a previously-shell-exported placeholder must lose to the live value.
      composeCreds.password
    ) {
      process.env.S3_SECRET_KEY = process.env.MINIO_ROOT_PASSWORD;
    }
  }
  // S3_BUCKET realign: the shell might have a bucket name that doesn't
  // exist in the running container (e.g. `furan-dev` from a stale .env
  // when minio-init created `furan`). The minio-init container is
  // single-shot and may have exited before this bucket was named — so
  // mc-create it if needed using the realigned creds we just wrote.
  if (liveOk && process.env.S3_BUCKET) {
    ensureMinioBucket(process.env.S3_BUCKET);
  }

  const env = envSchema.parse({ ...process.env, ...(opts.envOverrides ?? {}) });
  const telemetry = bootstrapTelemetry({
    service: "api-test",
    version: "test",
  });
  // Owner connection — used by tests for seeding + assertions (bypasses RLS).
  const { db, close: closeDb } = createDb();

  // ADR-058: with TEST_RLS=1 the APP-under-test connects as the non-owner
  // `furan_app` role (SUBJECT to RLS), while the test's `db` stays the owner
  // (so seeding/asserts aren't fail-closed). This exercises the whole suite
  // under RLS to prove correctly-scoped code is unaffected (issue #351).
  let appDb = db;
  let closeAppDb: () => Promise<void> = async () => {};
  if (process.env.TEST_RLS === "1") {
    await ensureFuranAppLogin(db);
    const appUrl = (process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL).replace(
      /\/\/[^/@]+@/,
      `//furan_app:${FURAN_APP_TEST_PASSWORD}@`,
    );
    const a = createDb({ url: appUrl });
    appDb = a.db;
    closeAppDb = a.close;
  }

  const diffQueueAdd = vi
    .fn<DiffJobAdd>()
    .mockResolvedValue({ id: "test-job-id" });
  const diffQueueAddBulk = vi.fn(bulkProducer(diffQueueAdd).addBulk);
  const diffQueue: DiffQueueProducer = opts.diffQueue ?? {
    addBulk: diffQueueAddBulk,
  };

  // Mock broadcaster — tests that exercise the producer wiring assert
  // against `broadcasterPublish`; the project-events SSE integration
  // test overrides this to a real broadcaster that hits Redis.
  const broadcasterPublish = vi.fn().mockResolvedValue(undefined);
  const broadcaster: Broadcaster =
    opts.broadcaster ??
    ({ publishProjectEvent: broadcasterPublish } as Broadcaster);

  const app = await createApp({
    db: appDb,
    telemetry,
    env,
    diffQueue,
    broadcaster,
    ...(opts.memberProjectsCache
      ? { memberProjectsCache: opts.memberProjectsCache }
      : {}),
    ...(opts.rateLimitStore ? { rateLimitStore: opts.rateLimitStore } : {}),
  });
  if (!opts.skipReady) {
    await app.ready();
  }
  return {
    app,
    db,
    telemetry,
    env,
    diffQueueAdd,
    diffQueueAddBulk,
    broadcasterPublish,
    close: async () => {
      await app.close();
      await closeAppDb();
      await closeDb();
      await telemetry.shutdown();
    },
  };
}

/**
 * Gives `userId` `role` on `projectId` through a new group of their own, with
 * no `project_members` row. Returns the group's id: groups outlive their
 * users and projects, so the caller deletes it.
 */
export async function grantThroughGroup(
  db: DB,
  grant: { userId: string; projectId: string; role: ProjectRole },
): Promise<string> {
  const [group] = await db
    .insert(groups)
    .values({ name: `test-group-${randomUUID()}` })
    .returning({ id: groups.id });
  const groupId = group!.id;
  await db.insert(groupMembers).values({ groupId, userId: grant.userId });
  await db
    .insert(groupProjects)
    .values({ groupId, projectId: grant.projectId, role: grant.role });
  return groupId;
}

/**
 * Current value of one series of counter `name`: the one whose labels match
 * every entry of `labels`. 0 when the counter, or that series, does not exist
 * yet. An app's registry is shared by every test in a file, so tests compare a
 * before and an after reading rather than an absolute value.
 */
export async function counterValue(
  registry: Registry,
  name: string,
  labels: Record<string, string>,
): Promise<number> {
  const metric = registry.getSingleMetric(name);
  if (!metric) return 0;
  const { values } = await metric.get();
  const hit = (
    values as Array<{
      value: number;
      labels: Partial<Record<string, string | number>>;
    }>
  ).find((v) =>
    Object.entries(labels).every(([k, want]) => v.labels[k] === want),
  );
  return hit?.value ?? 0;
}

/** `furan_diff_jobs_enqueued_total{trigger}` on `registry`. */
export function diffJobsEnqueued(
  registry: Registry,
  trigger: string,
): Promise<number> {
  return counterValue(registry, "furan_diff_jobs_enqueued_total", { trigger });
}

/** `furan_diff_enqueue_failures_total{trigger}` on `registry`. */
export function diffEnqueueFailures(
  registry: Registry,
  trigger: string,
): Promise<number> {
  return counterValue(registry, "furan_diff_enqueue_failures_total", {
    trigger,
  });
}
