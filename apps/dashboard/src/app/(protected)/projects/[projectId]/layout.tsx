import type { ReactNode } from "react";

import { CommandProjectRole } from "../../_components/command-project-role";

/**
 * Project-scoped layout: the column every project page fills, and the
 * viewer's role on this project for the commands. Each page looks the project
 * up itself (`getProject`) and renders its own error card on a 403 / 404.
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CommandProjectRole projectId={projectId} />
      {children}
    </div>
  );
}
