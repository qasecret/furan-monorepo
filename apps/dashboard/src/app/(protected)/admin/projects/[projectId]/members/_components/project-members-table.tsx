"use client";

import type { ProjectRole, UserRole } from "@furan/shared-types";
import { useState } from "react";
import { toast } from "sonner";

import { AddMemberDialog } from "./add-member-dialog";
import { RemoveMemberButton } from "./remove-member-button";

import { memberErrorMessage } from "@/components/access/access-errors";
import { ProjectRoleSelect } from "@/components/access/project-role-select";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { roleStyle } from "@/lib/role-style";
import { trpc } from "@/lib/trpc";

interface Props {
  projectId: string;
}

/** The project-role picker for one row: saves at once, reverts on failure. */
function ProjectRoleCell({
  projectId,
  userId,
  email,
  role,
  globalRole,
}: {
  projectId: string;
  userId: string;
  email: string;
  role: ProjectRole;
  globalRole: UserRole;
}) {
  const utils = trpc.useUtils();
  // The role just chosen, shown until the save settles; null = show stored.
  const [chosen, setChosen] = useState<ProjectRole | null>(null);
  const setRole = trpc.members.setRole.useMutation({
    onSuccess: async () => {
      await utils.members.list.invalidate({ projectId });
      setChosen(null);
      toast.success("Project role updated");
    },
    onError: (e: { message: string }) => {
      setChosen(null);
      toast.error(memberErrorMessage(e, "Failed to update project role"));
    },
  });

  return (
    <ProjectRoleSelect
      value={chosen ?? role}
      onChange={(next) => {
        setChosen(next);
        setRole.mutate({ projectId, userId, role: next });
      }}
      guest={globalRole === "guest"}
      disabled={setRole.isPending}
      label={`Project role for ${email}`}
      className="w-32"
      data-testid={`member-role-${userId}`}
    />
  );
}

export function ProjectMembersTable({ projectId }: Props) {
  const { data, isLoading, error } = trpc.members.list.useQuery({ projectId });

  if (isLoading) {
    return <div className="text-sm text-fg-secondary">Loading…</div>;
  }
  if (error) {
    return (
      <div className="text-sm text-destructive">Error: {error.message}</div>
    );
  }
  const members = data ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <AddMemberDialog projectId={projectId} />
      </div>
      <Table data-testid="project-members-table">
        <TableHeader>
          <tr>
            <TableHead>Email</TableHead>
            <TableHead>Global role</TableHead>
            <TableHead>Project role</TableHead>
            <TableHead>Added</TableHead>
            <TableHead className="text-right" />
          </tr>
        </TableHeader>
        <TableBody>
          {members.length === 0 ? (
            <TableEmpty colSpan={5}>No members yet. Add one above.</TableEmpty>
          ) : (
            members.map((m) => (
              <TableRow key={m.id} data-testid={`member-row-${m.userId}`}>
                <TableCell>{m.email}</TableCell>
                <TableCell>
                  <Badge
                    className={cn(
                      "border-transparent capitalize",
                      roleStyle(m.globalRole),
                    )}
                  >
                    {m.globalRole}
                  </Badge>
                </TableCell>
                <TableCell>
                  <ProjectRoleCell
                    projectId={projectId}
                    userId={m.userId}
                    email={m.email}
                    role={m.role}
                    globalRole={m.globalRole}
                  />
                </TableCell>
                <TableCell className="tabular-nums text-fg-muted">
                  {new Date(m.createdAt).toLocaleDateString()}
                </TableCell>
                <TableCell className="text-right">
                  <RemoveMemberButton
                    projectId={projectId}
                    userId={m.userId}
                    email={m.email}
                  />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
