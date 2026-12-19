import type { ProjectRole } from "@furan/shared-types";

import { useProvideProjectRole } from "@/lib/commands/registry";

/**
 * The project role every command is checked against, as the protected layout
 * provides it (`CommandProjectRole`), for a test that mounts only part of the
 * layout. With a `projectId` it is the project page's, which wins.
 */
export function TestProjectRole({
  role,
  projectId,
}: {
  role: ProjectRole | null;
  projectId?: string;
}): null {
  useProvideProjectRole(projectId, role);
  return null;
}
