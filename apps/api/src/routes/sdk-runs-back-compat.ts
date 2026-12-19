// SDK 1.0.x sent POST /runs with `name` interpreted as the checkpoint
// (not the test) name, plus viewport/browser/os/device on the same call.
// Under v1.1.0 those fields belong on POST /runs/:id/screenshots.
//
// This shim detects the legacy shape (any of viewport/browser/os/device
// present on POST /runs) and synthesizes a v1.1.0 test_runs row using
// `body.name` as the run name. SDK 1.0.x then POSTs screenshots with
// its old payload — the v1.1.0 screenshots route already accepts that
// shape because it requires `name` + `viewport` + `browser`.
//
// The v1.0.x SDK never sends POST /runs/:id/complete. Its run still settles:
// the status follows from the steps' verdicts as each step's diff lands, and
// a run no step was uploaded to is turned `empty` after 5 minutes by the diff
// worker's reconciler. `checkpoint_count` is kept by the upload route (one
// per step); only `completed_at` of a run with steps, which /complete stamps,
// stays NULL.

import { testRuns } from "@furan/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { buildInProject } from "../lib/build-in-project.js";
import { withRequestScope } from "../lib/with-request-scope.js";

const legacyBody = z.object({
  projectId: z.string().uuid(),
  buildId: z.string().uuid(),
  name: z.string().min(1).max(255),
  branchName: z.string().min(1).max(255).optional(),
  viewport: z.string().optional(),
  browser: z.string().optional(),
  os: z.string().optional().nullable(),
  device: z.string().optional().nullable(),
});

export async function tryLegacyCreateRunSynthesis(
  app: FastifyInstance,
  req: FastifyRequest,
): Promise<
  { runId: string; status: string; name: string } | "invalid_build" | null
> {
  const parsed = legacyBody.safeParse(req.body);
  if (!parsed.success) return null;
  // Heuristic: presence of any legacy-only field on /runs.
  const isLegacy =
    parsed.data.viewport !== undefined ||
    parsed.data.browser !== undefined ||
    parsed.data.os !== undefined ||
    parsed.data.device !== undefined;
  if (!isLegacy) return null;

  const { buildId, projectId, name, branchName } = parsed.data;
  return withRequestScope(
    app,
    req,
    async (db) => {
      if (!(await buildInProject(db, buildId, projectId))) {
        return "invalid_build";
      }
      const [row] = await db
        .insert(testRuns)
        .values({
          projectId,
          buildId,
          name, // best we can do without an explicit open()
          branchName: branchName ?? "main",
          status: "running",
        })
        .returning({
          id: testRuns.id,
          status: testRuns.status,
          name: testRuns.name,
        });
      if (!row) return null;
      return { runId: row.id, status: row.status, name: row.name };
    },
    projectId,
  );
}
