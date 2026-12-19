"use client";

import { useProjectRole } from "./current-project-provider";

import { useProvideProjectRole } from "@/lib/commands/registry";

/**
 * Tells the commands the viewer's role on the project on screen. Mounted
 * twice: by each project's layout with its `projectId`, and by the protected
 * layout without one, for the pages outside a project (Batches), which work
 * on the current project.
 */
export function CommandProjectRole({ projectId }: { projectId?: string }) {
  useProvideProjectRole(projectId, useProjectRole(projectId));
  return null;
}
