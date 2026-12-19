import {
  asc,
  eq,
  inArray,
  listProjectGrants,
  projectMembers,
  projects,
} from "@furan/db";
import {
  effectiveProjectRole,
  projectRoleSchema,
  type ProjectRole,
} from "@furan/shared-types";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requireProjectMember } from "../hooks/require-project-member.js";
import { requireRole } from "../hooks/require-role.js";
import {
  mergeBranchBaselinesImpl,
  SameBranchError,
} from "../lib/branch-merge.js";
import { sendError, sendSessionRequired } from "../lib/errors.js";
import { toPublicProject } from "../lib/project-ai-config.js";
import { hasAdminSurface, isAtLeastAdmin } from "../lib/roles.js";
import { bypassesMembership, isScopedToken } from "../lib/token-access.js";
import { withRequestScope } from "../lib/with-request-scope.js";

export const mergeBody = z.object({
  fromBranch: z.string().min(1).max(255),
  toBranch: z.string().min(1).max(255),
});

export const createBody = z.object({
  name: z.string().min(1).max(120),
  mainBranchName: z.string().min(1).max(120).optional(),
});

export const paramsId = z.object({ id: z.string().uuid() });

export const projectResponse = z.object({
  id: z.string().uuid(),
  name: z.string(),
  mainBranchName: z.string().nullable(),
  buildsCounter: z.number().int().nonnegative(),
  maxBuildAllowed: z.number().int().nonnegative().nullable(),
  maxBranchLifetime: z.number().int().nonnegative().nullable(),
  autoApproveFeature: z.boolean(),
  imageComparison: z.enum(["odiff", "pixelmatch", "looks_same"]),
  // ADR-060: the Visual-AI `apiKey` is never returned — see hasVlmApiKey.
  imageComparisonConfig: z.unknown().nullable(),
  hasVlmApiKey: z.boolean(),
  retentionDays: z.number().int().nonnegative().nullable(),
  diffThreshold: z.number().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  viewerRole: projectRoleSchema.describe(
    "The caller's role on this project: `read` (view), `write` (review and upload) or `owner` (configure). An admin's is `owner`, a guest's at most `read`.",
  ),
});

export const projectListResponse = z.array(projectResponse);

/** A project row as the REST routes return it (`projectResponse`). */
function toProjectResponse(
  row: typeof projects.$inferSelect,
  viewerRole: ProjectRole,
) {
  return { ...toPublicProject(row), viewerRole };
}

export async function registerProjectsRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get(
    "/projects",
    { preHandler: app.authenticate, config: { tokenAccess: "read" } },
    async (req, reply) => {
      if (!req.auth) {
        return sendError(reply, 401, "unauthenticated");
      }
      const auth = req.auth;
      // Listing EVERY project is an admin surface → session-only (ADR-064):
      // an admin's `legacy` API token gets session_required rather than a
      // silently narrower list. A scoped token lists the projects it works on:
      // its bound project, or those its owner has a grant on (step B).
      const scoped = isScopedToken(auth);
      const listAll = hasAdminSurface(auth);
      if (!listAll && !scoped && isAtLeastAdmin(auth.role)) {
        return sendSessionRequired(reply);
      }
      return withRequestScope(app, req, async (db) => {
        if (listAll) {
          const rows = await db
            .select()
            .from(projects)
            .orderBy(asc(projects.name));
          return rows.map((row) => toProjectResponse(row, "owner"));
        }
        // Editor, guest, or a scoped token: the projects they have a role on.
        // A bound token is asked about its one project, grant or not, since an
        // admin's works there without one.
        const grants = new Map(
          (await listProjectGrants(db, auth.id)).map((g) => [
            g.projectId,
            g.role,
          ]),
        );
        const candidates =
          scoped && auth.projectId !== null
            ? [auth.projectId]
            : [...grants.keys()];
        const roles = new Map<string, ProjectRole>();
        for (const id of candidates) {
          const role = effectiveProjectRole({
            globalRole: auth.role,
            grant: grants.get(id) ?? null,
            bypassesMembership: bypassesMembership(auth, id),
          });
          if (role !== null) roles.set(id, role);
        }
        if (roles.size === 0) return [];
        const rows = await db
          .select()
          .from(projects)
          .where(inArray(projects.id, [...roles.keys()]))
          .orderBy(asc(projects.name));
        return rows.map((row) => toProjectResponse(row, roles.get(row.id)!));
      });
    },
  );

  app.post(
    "/projects",
    { preHandler: [app.authenticate, requireRole("admin")] },
    async (req, reply) => {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        return sendError(reply, 400, "invalid_body");
      }
      const creatorId = req.auth!.id;
      // The scope transaction IS the atomic unit (project + member insert).
      // `ON CONFLICT DO NOTHING RETURNING` on projects.name gives a clean 409
      // without catching a failed INSERT (which would poison the transaction);
      // any other failure surfaces as a real 500.
      return withRequestScope(app, req, async (db) => {
        const inserted = await db
          .insert(projects)
          .values(parsed.data)
          .onConflictDoNothing()
          .returning();
        const created = inserted[0];
        if (!created) {
          req.log.warn({ name: parsed.data.name }, "project_create_conflict");
          return sendError(reply, 409, "project_name_taken");
        }
        // Auto-add the creator as a project member with the owner role.
        // Admins already bypass the membership gate everywhere, but the row
        // materializes their relationship for: (a) the project's member list
        // under /admin/projects/:id/members, (b) the RLS flip (ADR-058) where
        // admin-bypass is on a separate axis, (c) less-than-admin co-creators
        // in environments that drop a user to editor post-bootstrap.
        await db
          .insert(projectMembers)
          .values({ projectId: created.id, userId: creatorId, role: "owner" })
          .onConflictDoNothing();
        // Creator gained a project → invalidate their cached set (ADR-058).
        await app.memberProjectsCache?.del(creatorId);
        // Set status + RETURN the row so Fastify sends it AFTER the scope
        // commits (a client that reads the project right after must see it).
        reply.code(201);
        return toProjectResponse(created, "owner");
      });
    },
  );

  app.get(
    "/projects/:id",
    {
      config: { tokenAccess: "read" },
      preHandler: [
        app.authenticate,
        requireProjectMember("read", { from: { params: "id" } }),
      ],
    },
    async (req, reply) => {
      const parsed = paramsId.safeParse(req.params);
      if (!parsed.success) {
        return sendError(reply, 404, "not_found");
      }
      return withRequestScope(
        app,
        req,
        async (db) => {
          const rows = await db
            .select()
            .from(projects)
            .where(eq(projects.id, parsed.data.id))
            .limit(1);
          if (!rows[0]) {
            return sendError(reply, 404, "not_found");
          }
          // Set by requireProjectMember on every caller it lets through.
          return toProjectResponse(rows[0], req.projectRole!);
        },
        parsed.data.id,
      );
    },
  );

  /**
   * Cross-branch baseline merge — REST surface for the GitHub App
   * webhook + any HTTP-only consumer. Delegates to the same
   * `mergeBranchBaselinesImpl` helper as the tRPC mutation so both
   * surfaces stay in lock-step.
   *
   * Body: { fromBranch, toBranch }
   * Auth: write access to the project, direct or through a group (admins
   * need no grant).
   *
   * Why POST, not GET (legacy used GET): this is a mutation — creates a
   * synthetic build + a fan-out of test_runs + enqueues N diff jobs.
   * Legacy's NestJS controller used `@Get('merge/')` which was incorrect
   * REST shape; the rewrite fixes it.
   */
  app.post(
    "/projects/:id/merge",
    {
      config: { tokenAccess: "sdk" },
      preHandler: [
        app.authenticate,
        requireProjectMember("write", { from: { params: "id" } }),
      ],
    },
    async (req, reply) => {
      const params = paramsId.safeParse(req.params);
      if (!params.success) {
        return sendError(reply, 404, "not_found");
      }
      const body = mergeBody.safeParse(req.body);
      if (!body.success) {
        return sendError(reply, 400, "invalid_body");
      }
      try {
        const result = await withRequestScope(
          app,
          req,
          (db, onCommit) =>
            mergeBranchBaselinesImpl(
              {
                projectId: params.data.id,
                fromBranch: body.data.fromBranch,
                toBranch: body.data.toBranch,
              },
              {
                db,
                diffQueue: app.diffQueue,
                telemetry: app.telemetry,
                broadcaster: app.broadcaster,
                userId: req.auth?.id ?? null,
                log: req.log,
                onCommit,
              },
            ),
          params.data.id,
        );
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof SameBranchError) {
          return sendError(reply, 400, "same_branch");
        }
        throw err;
      }
    },
  );
}
