import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The layout is a server component: its server-only data calls are replaced,
// and the shell and palette (their own tests) are left out, so what is under
// test is the keyboard the layout mounts.
const { apiGetMock, paletteProps } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  paletteProps: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireJwt: vi.fn(async () => "jwt") }));
vi.mock("@/lib/api-client", () => ({ apiGet: apiGetMock }));
vi.mock("@/app/(protected)/_components/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("@/components/cmdk/command-palette", () => ({
  CommandPalette: (props: unknown) => {
    paletteProps(props);
    return null;
  },
}));
vi.mock("@/components/themed-toaster", () => ({ ThemedToaster: () => null }));
vi.mock("@/lib/review/use-review-mutations", () => ({
  useReviewMutations: () => ({ undo: vi.fn() }),
}));

import ProtectedLayout from "@/app/(protected)/layout";
import ProjectLayout from "@/app/(protected)/projects/[projectId]/layout";
import { useShortcutsSheet } from "@/components/shortcuts/use-shortcuts-sheet";
import { resolveCommands, useCommandRegistry } from "@/lib/commands/registry";

function me(role: string, projects: unknown[] = []) {
  apiGetMock.mockImplementation(async (path: string) =>
    path === "/users/me"
      ? {
          status: 200,
          data: {
            id: "u1",
            email: "a@x.test",
            firstName: "A",
            lastName: "B",
            role,
            defaultProjectId: null,
          },
        }
      : { status: 200, data: projects },
  );
}

async function mountLayout() {
  const tree = await ProtectedLayout({ children: <div>page</div> });
  render(tree);
}

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

beforeEach(() => {
  useCommandRegistry.setState({ entries: [], role: "guest" });
  useShortcutsSheet.setState({ open: false });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  apiGetMock.mockReset();
  paletteProps.mockReset();
});

describe("the protected layout's keyboard", () => {
  it("? opens the Keyboard shortcuts sheet, listing what the viewer's role may do", async () => {
    me("editor", [{ id: "p1", name: "Acme", viewerRole: "write" }]);
    await mountLayout();
    expect(screen.queryByRole("dialog")).toBeNull();

    press("?", { shiftKey: true });

    const sheet = await screen.findByRole("dialog", {
      name: "Keyboard shortcuts",
    });
    const labels = within(sheet)
      .getAllByRole("listitem")
      .map((li) => li.firstElementChild?.textContent);
    // An editor: undo and Go to Batches, but not the admin pages.
    expect(labels).toEqual(
      expect.arrayContaining(["Undo last review action", "Go to Batches"]),
    );
    expect(labels).not.toContain("Go to Analytics");
  });

  it("has no undo where the current project is Read, or there is none", async () => {
    for (const projects of [
      [{ id: "p1", name: "Acme", viewerRole: "read" }],
      [],
    ]) {
      me("editor", projects);
      await mountLayout();
      const ids = resolveCommands().map(({ command }) => command.id);
      expect(ids).toContain("go.batches");
      expect(ids).not.toContain("review.undo");
      cleanup();
    }
  });

  it("follows the project on screen, and the current one again after it", async () => {
    // Write on the current project, Read on another one's page.
    me("editor", [
      { id: "p1", name: "Acme", viewerRole: "write" },
      { id: "p2", name: "Beta", viewerRole: "read" },
    ]);
    apiGetMock.mockImplementation(
      ((real) => async (path: string) => {
        const answer = await real(path);
        if (path === "/users/me") answer.data.defaultProjectId = "p1";
        return answer;
      })(apiGetMock.getMockImplementation()!),
    );
    const page = async (projectId: string | null) =>
      ProtectedLayout({
        children: projectId ? (
          await ProjectLayout({
            children: <div>page</div>,
            params: Promise.resolve({ projectId }),
          } as never)
        ) : (
          <div>page</div>
        ),
      });
    const ids = () => resolveCommands().map(({ command }) => command.id);
    const tree = render(await page(null));
    expect(ids()).toContain("review.undo");
    tree.rerender(await page("p2"));
    expect(ids()).not.toContain("review.undo");
    // A project the list doesn't have: unknown, never the current one's.
    tree.rerender(await page("p9"));
    expect(ids()).not.toContain("review.undo");
    tree.rerender(await page("p1"));
    expect(ids()).toContain("review.undo");
    tree.rerender(await page("p2"));
    tree.rerender(await page(null));
    expect(ids()).toContain("review.undo");
  });

  it("lists the admin pages for an admin", async () => {
    me("admin");
    await mountLayout();
    press("?", { shiftKey: true });
    const sheet = await screen.findByRole("dialog", {
      name: "Keyboard shortcuts",
    });
    const labels = within(sheet)
      .getAllByRole("listitem")
      .map((li) => li.firstElementChild?.textContent);
    expect(labels).toEqual(
      expect.arrayContaining(["Go to Analytics", "Go to Projects"]),
    );
  });

  it("gives the palette the signed-in user's id, for their own Recent", async () => {
    me("editor");
    await mountLayout();
    expect(paletteProps).toHaveBeenLastCalledWith({
      userRole: "editor",
      userId: "u1",
    });
    cleanup();

    // No user record: no id, so Recent is neither read nor kept.
    apiGetMock.mockImplementation(async (path: string) =>
      path === "/users/me"
        ? { status: 404, data: null }
        : { status: 200, data: [] },
    );
    await mountLayout();
    expect(paletteProps).toHaveBeenLastCalledWith({
      userRole: "guest",
      userId: "",
    });
  });
});
