import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "./_components/app-shell";
import { CommandProjectRole } from "./_components/command-project-role";
import {
  CurrentProjectProvider,
  type ProjectListItem,
} from "./_components/current-project-provider";

import { Providers } from "@/app/providers";
import { CommandPalette } from "@/components/cmdk/command-palette";
import { ShortcutsSheet } from "@/components/shortcuts/shortcuts-sheet";
import { ThemedToaster } from "@/components/themed-toaster";
import { apiGet } from "@/lib/api-client";
import { requireJwt } from "@/lib/auth";
import { CommandDispatcher } from "@/lib/commands/dispatcher";
import { GlobalCommands } from "@/lib/commands/global-commands";
import { CommandRoleProvider } from "@/lib/commands/registry";
import { ReviewAnnouncer } from "@/lib/review/review-announcer";
import type { ViewerRole } from "@/lib/roles";

interface Me {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: ViewerRole;
  defaultProjectId: string | null;
}

/**
 * Mounts the AppShell + cmdk palette + themed Toaster once at the
 * protected-layout level so they're available on every authed page, with
 * the keyboard: the viewer's global role and their role on the current
 * project for every command (`CommandRoleProvider`, `CommandProjectRole`),
 * the commands of every page (`GlobalCommands`), the one key listener
 * (`CommandDispatcher`) and the `?` sheet it opens (`ShortcutsSheet`).
 *
 * The `/users/me` lookup is fetched server-side and degrades to a "guest"
 * shape on miss so a transient auth-introspection failure can't broaden
 * the admin command surface. The JWT fence has already run (requireJwt
 * redirects to /login on miss), so a missing `me` payload here is a
 * legitimate "user isn't represented in the users table yet" case.
 */
export default async function ProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  await requireJwt();
  const [me, projectsRes] = await Promise.all([
    apiGet<Me>("/users/me").catch(() => ({
      status: 0,
      data: null as Me | null,
    })),
    apiGet<ProjectListItem[]>("/projects").catch(() => ({
      status: 0,
      data: [] as ProjectListItem[],
    })),
  ]);
  // A valid JWT whose user was deactivated (or demoted to no access) now gets a
  // 403 from the API (account_inactive). /users/me is self-readable by any
  // authenticated user, so a 403 here means the account is disabled — bounce to
  // login with a reason instead of silently degrading to a guest shell. (The
  // login page does not auto-redirect authed users, so this can't loop.)
  if (me.status === 403) {
    redirect("/login?reason=account_inactive");
  }
  // The JWT cookie is present but the API refuses it: it expired (7 days), or
  // it was signed for a user this install doesn't have (a reinstall with the
  // same JWT_SECRET). A guest shell would only say "No project assigned", so
  // send the user to sign in again; signing in replaces the cookie.
  if (me.status === 401) {
    redirect("/login");
  }
  const userRole: Me["role"] = me.data?.role ?? "guest";
  const userEmail = me.data?.email ?? "";
  const userInitial = (me.data?.email ?? me.data?.role ?? "U")
    .charAt(0)
    .toUpperCase();
  const projects = (projectsRes.data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    viewerRole: p.viewerRole,
  }));

  return (
    <Providers>
      <CommandRoleProvider role={userRole}>
        <CurrentProjectProvider
          initialProjects={projects}
          initialDefaultProjectId={me.data?.defaultProjectId ?? null}
        >
          <CommandProjectRole />
          <AppShell
            userRole={userRole}
            userEmail={userEmail}
            userInitial={userInitial}
          >
            {children}
          </AppShell>
          <CommandPalette userRole={userRole} userId={me.data?.id ?? ""} />
          <ShortcutsSheet />
          <GlobalCommands />
          <CommandDispatcher />
          <ThemedToaster />
          {/* The review loop's live region: here, because the loop's own
              moves replace the page it speaks from. */}
          <ReviewAnnouncer />
        </CurrentProjectProvider>
      </CommandRoleProvider>
    </Providers>
  );
}
