import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { ProjectIdRow } from "./_components/project-id-row";
import { ProjectSettingsForm } from "./_components/project-settings-form";

import { PageProjectRole } from "@/app/(protected)/_components/command-project-role";
import { Card } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageContainer } from "@/components/ui/page-container";
import { apiGet } from "@/lib/api-client";
import { getProject } from "@/lib/get-project";
import { can, type ViewerRole } from "@/lib/roles";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

interface Me {
  id: string;
  role: ViewerRole;
}

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const me = await apiGet<Me>("/users/me");
  if (me.status === 401 || !me.data) {
    redirect("/login");
  }

  const project = await getProject(projectId);
  if (project.status === 404) {
    notFound();
  }
  if (project.status === 403 || !project.data) {
    return (
      <PageContainer>
        <PageProjectRole role={null} />
        <Card>
          <h1 className="text-xl font-semibold text-fg">
            403 — not a project member
          </h1>
          <p className="text-sm text-fg-secondary">
            You need to be added to this project to view or edit its settings.
          </p>
        </Card>
      </PageContainer>
    );
  }

  if (!can(project.data.viewerRole, "project:configure")) {
    return (
      <PageContainer>
        <PageProjectRole role={project.data.viewerRole} />
        <Forbidden
          title="403 — project Owner only"
          description="Only a project Owner can change these settings."
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer maxWidth="5xl">
      <PageProjectRole role={project.data.viewerRole} />
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-fg">Settings</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Manage your project settings, diff configuration, and retention
          policies.
        </p>
        <ProjectIdRow projectId={projectId} />
      </div>
      <ProjectSettingsForm
        projectId={projectId}
        userRole={me.data.role}
        projectRole={project.data.viewerRole}
      />
    </PageContainer>
  );
}
