import { and, asc, eq, projectMembers, users } from "@furan/db";
import { boundedArray, projectRoleSchema } from "@furan/shared-types";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { emitAudit } from "../../lib/emit-audit.js";
import {
  assertMayChangeGrantOf,
  storedGrantRole,
} from "../../lib/member-grants.js";
import { isAtLeastAdmin, isOwner } from "../../lib/roles.js";
import type { Context } from "../context.js";
import { requireAdmin, requireSession } from "../middlewares/admin.js";
import { authed } from "../middlewares/authed.js";
import { projectMember } from "../middlewares/project-member.js";
import { publicProcedure, t } from "../trpc.js";

const projectIdInput = z.object({ projectId: z.string().uuid() });
type ProjectIdInput = z.infer<typeof projectIdInput>;

/** Managing a project's members needs the project's `configure` permission. */
const configureGate = projectMember<ProjectIdInput>("configure", {
  from: {
    resolver: ({ input }: { input: ProjectIdInput; ctx: Context }) =>
      Promise.resolve(input.projectId),
  },
});

export const membersRouter = t.router({
  /**
   * List project_members for `projectId`, joined with `users` so the UI can
   * render email + roles without a second roundtrip. `role` is the direct
   * project role, `globalRole` the user's role on the install. Project owners
   * and admins only.
   */
  list: publicProcedure
    .input(projectIdInput)
    .use(authed)
    .use(configureGate)
    .query(async ({ input, ctx }) => {
      return ctx.db
        .select({
          id: projectMembers.id,
          userId: projectMembers.userId,
          createdAt: projectMembers.createdAt,
          email: users.email,
          role: projectMembers.role,
          globalRole: users.role,
        })
        .from(projectMembers)
        .innerJoin(users, eq(projectMembers.userId, users.id))
        .where(eq(projectMembers.projectId, input.projectId))
        .orderBy(asc(users.email));
    }),

  /**
   * Project owners (and admins): look up the user by email and grant them
   * `role` on the project (a guest always gets `read`). Anyone may be added, but
   * only an admin may add an admin or owner. A duplicate is a CONFLICT.
   */
  add: publicProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        email: z.string().email(),
        role: projectRoleSchema.default("write"),
      }),
    )
    .use(authed)
    .use(requireSession)
    .use(configureGate)
    .mutation(async ({ input, ctx }) => {
      const userRows = await ctx.db
        .select({ id: users.id, role: users.role, isActive: users.isActive })
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);
      const targetUser = userRows[0];
      // Only an admin may add a deactivated account; for anyone else it does
      // not exist.
      if (
        !targetUser ||
        (!targetUser.isActive && !isAtLeastAdmin(ctx.user.role))
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "no_user_with_that_email",
        });
      }
      assertMayChangeGrantOf(ctx.user.role, targetUser.role);
      const role = storedGrantRole(targetUser.role, input.role);

      // `ON CONFLICT DO NOTHING RETURNING` instead of catch-the-unique-
      // violation: catching a failed INSERT would poison the surrounding
      // per-request transaction (ADR-058 scoping), and this is also race-free.
      // An empty result means the (project_id, user_id) row already existed.
      const inserted = await ctx.db
        .insert(projectMembers)
        .values({ projectId: input.projectId, userId: targetUser.id, role })
        .onConflictDoNothing()
        .returning({ id: projectMembers.id });
      if (inserted.length === 0) {
        throw new TRPCError({ code: "CONFLICT", message: "already_a_member" });
      }

      // New membership → invalidate the cached set so it's visible next request.
      await ctx.req.server.memberProjectsCache?.del(targetUser.id);
      await emitAudit(
        ctx.db,
        {
          actorId: ctx.user.id,
          action: "member.add",
          targetType: "project",
          targetId: input.projectId,
          metadata: { userId: targetUser.id, email: input.email, role },
        },
        ctx.req.log,
      );
      return { added: true };
    }),

  /**
   * Change the role of an existing direct grant (a guest's stays `read`).
   * No grant is NOT_FOUND `not_a_member`; setting the role they already hold
   * succeeds and writes no audit row.
   */
  setRole: publicProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        userId: z.string().uuid(),
        role: projectRoleSchema,
      }),
    )
    .use(authed)
    .use(requireSession)
    .use(configureGate)
    .mutation(async ({ input, ctx }) => {
      const target = (
        await ctx.db
          .select({ role: users.role })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1)
      )[0];
      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "not_a_member" });
      }
      assertMayChangeGrantOf(ctx.user.role, target.role);
      const to = storedGrantRole(target.role, input.role);

      const grant = (
        await ctx.db
          .select({ role: projectMembers.role })
          .from(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, input.projectId),
              eq(projectMembers.userId, input.userId),
            ),
          )
          .limit(1)
      )[0];
      if (!grant) {
        throw new TRPCError({ code: "NOT_FOUND", message: "not_a_member" });
      }
      if (grant.role === to) return { updated: false };

      const updated = await ctx.db
        .update(projectMembers)
        .set({ role: to })
        .where(
          and(
            eq(projectMembers.projectId, input.projectId),
            eq(projectMembers.userId, input.userId),
          ),
        )
        .returning({ id: projectMembers.id });
      // The grant was removed since it was read.
      if (updated.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "not_a_member" });
      }
      await ctx.req.server.memberProjectsCache?.del(input.userId);
      await emitAudit(
        ctx.db,
        {
          actorId: ctx.user.id,
          action: "member.role_changed",
          targetType: "project",
          targetId: input.projectId,
          metadata: { userId: input.userId, from: grant.role, to },
        },
        ctx.req.log,
      );
      return { updated: true };
    }),

  /**
   * Idempotent delete of `(project_id, user_id)`. Only an admin may remove an
   * admin or owner.
   */
  remove: publicProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        userId: z.string().uuid(),
      }),
    )
    .use(authed)
    .use(requireSession)
    .use(configureGate)
    .mutation(async ({ input, ctx }) => {
      const target = (
        await ctx.db
          .select({ role: users.role })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1)
      )[0];
      if (target) assertMayChangeGrantOf(ctx.user.role, target.role);
      await ctx.db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, input.projectId),
            eq(projectMembers.userId, input.userId),
          ),
        );
      // Invalidate the member-project cache so revoked access takes effect on
      // the target's next request rather than after the 30s TTL (ADR-058).
      await ctx.req.server.memberProjectsCache?.del(input.userId);
      await emitAudit(
        ctx.db,
        {
          actorId: ctx.user.id,
          action: "member.remove",
          targetType: "project",
          targetId: input.projectId,
          metadata: { userId: input.userId },
        },
        ctx.req.log,
      );
      return { removed: true };
    }),

  /** Admin-only: a user's direct project grants (for the assignment panel). */
  listUserProjects: publicProcedure
    .input(z.object({ userId: z.string().uuid() }))
    .use(authed)
    .use(requireAdmin)
    .query(async ({ input, ctx }) => {
      const rows = await ctx.db
        .select({
          projectId: projectMembers.projectId,
          role: projectMembers.role,
        })
        .from(projectMembers)
        .where(eq(projectMembers.userId, input.userId))
        .orderBy(asc(projectMembers.createdAt), asc(projectMembers.projectId));
      return rows;
    }),

  /**
   * Admin-only: reconcile a user's direct project grants to exactly `projects`
   * (each with its role) and set their default landing project.
   * `defaultProjectId` must be one of them (or null). A project listed twice
   * keeps the last role given. A grant whose role changed is updated in place.
   * Atomic.
   */
  setUserProjects: publicProcedure
    .input(
      z.object({
        userId: z.string().uuid(),
        // Cap the set so a single admin request can't open a huge insert
        // transaction. 200 matches the codebase's other bulk caps
        // (BULK_CAP / GROUP_APPROVE_CAP) and is far above any real
        // per-user project count.
        projects: boundedArray(
          z.object({ projectId: z.string().uuid(), role: projectRoleSchema }),
          200,
        ),
        defaultProjectId: z.string().uuid().nullable(),
      }),
    )
    .use(authed)
    .use(requireAdmin)
    .mutation(async ({ input, ctx }) => {
      // A repeated project keeps the last role given.
      const wanted = new Map(input.projects.map((p) => [p.projectId, p.role]));
      if (
        input.defaultProjectId !== null &&
        !wanted.has(input.defaultProjectId)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "default_must_be_one_of_assigned_projects",
        });
      }
      const target = (
        await ctx.db
          .select({ id: users.id, role: users.role })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1)
      )[0];
      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "no_such_user" });
      }
      // Owner-protection (separation of duties): only an owner may rewrite an
      // owner's project memberships / default project — parallels the
      // owner_protected rule on PATCH /users/:id.
      if (isOwner(target.role) && !isOwner(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "owner_protected" });
      }

      const grants = [...wanted].map(([projectId, role]) => ({
        projectId,
        role: storedGrantRole(target.role, role),
      }));
      const want = new Map(grants.map((g) => [g.projectId, g.role]));

      try {
        await ctx.db.transaction(async (tx) => {
          const existing = await tx
            .select({
              projectId: projectMembers.projectId,
              role: projectMembers.role,
            })
            .from(projectMembers)
            .where(eq(projectMembers.userId, input.userId));
          const have = new Map(existing.map((r) => [r.projectId, r.role]));
          // `want` is already deduplicated, so a repeated id can't insert a
          // duplicate (user_id, project_id) row and trip the unique constraint.
          const toAdd = grants.filter((g) => !have.has(g.projectId));
          const toChange = grants.filter(
            (g) => have.has(g.projectId) && have.get(g.projectId) !== g.role,
          );
          const toRemove = [...have.keys()].filter((id) => !want.has(id));

          for (const projectId of toRemove) {
            await tx
              .delete(projectMembers)
              .where(
                and(
                  eq(projectMembers.userId, input.userId),
                  eq(projectMembers.projectId, projectId),
                ),
              );
          }
          // An UPDATE, not a delete and insert: the grant keeps its created_at.
          for (const g of toChange) {
            await tx
              .update(projectMembers)
              .set({ role: g.role })
              .where(
                and(
                  eq(projectMembers.userId, input.userId),
                  eq(projectMembers.projectId, g.projectId),
                ),
              );
          }
          if (toAdd.length > 0) {
            await tx.insert(projectMembers).values(
              toAdd.map((g) => ({
                userId: input.userId,
                projectId: g.projectId,
                role: g.role,
              })),
            );
          }
          await tx
            .update(users)
            .set({ defaultProjectId: input.defaultProjectId })
            .where(eq(users.id, input.userId));
        });
      } catch (err) {
        // FK (23503: a projectId that doesn't exist) and unique (23505)
        // violations surface via `code`; drizzle wraps the PostgresError as
        // `cause` — mirror the `add` handler and translate to clean 4xx.
        const outerCode = (err as { code?: string })?.code;
        const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
        if (outerCode === "23503" || causeCode === "23503") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "unknown_project_id",
          });
        }
        if (outerCode === "23505" || causeCode === "23505") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "already_a_member",
          });
        }
        throw err;
      }
      // Membership set changed → drop the cached member-project set (ADR-058).
      await ctx.req.server.memberProjectsCache?.del(input.userId);
      await emitAudit(
        ctx.db,
        {
          actorId: ctx.user.id,
          action: "member.set_projects",
          targetType: "user",
          targetId: input.userId,
          metadata: {
            projects: grants,
            defaultProjectId: input.defaultProjectId,
          },
        },
        ctx.req.log,
      );
      return { ok: true };
    }),
});
