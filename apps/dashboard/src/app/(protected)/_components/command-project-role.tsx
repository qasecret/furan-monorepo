"use client";

import { useProjectRole } from "./current-project-provider";

import {
  useProvidePageRole,
  useProvideProjectRole,
} from "@/lib/commands/registry";
import type { ProjectRole } from "@/lib/roles";

/**
 * Tells the commands the viewer's role on the project on screen, as the
 * layout's project list has it. Mounted
 * twice: by each project's layout with its `projectId`, and by the protected
 * layout without one, for the pages outside a project (Batches), which work
 * on the current project.
 */
export function CommandProjectRole({ projectId }: { projectId?: string }) {
  useProvideProjectRole(projectId, useProjectRole(projectId));
  return null;
}

/**
 * Tells the commands the role the server answered this page with. Client
 * navigation asks again for the page but not for the layout's list, so after
 * a role change only the page knows. Every page that looks its project up
 * mounts it, with null when the lookup gave no role: view-only.
 */
export function PageProjectRole({ role }: { role: ProjectRole | null }) {
  useProvidePageRole(role);
  return null;
}
