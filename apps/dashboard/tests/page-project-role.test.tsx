import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * The commands go by the role the page on screen was answered with, not by
 * the protected layout's project list, which client navigation never asks for
 * again. Here the real server pages, in the real project layout, under a list
 * that is out of date; only the pages' client parts are stand-ins.
 */

const { undo, approve, reject, getProject } = vi.hoisted(() => ({
  undo: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  getProject: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/review/use-review-mutations", () => ({
  useReviewMutations: () => ({ undo }),
}));
vi.mock("@/lib/get-project", () => ({ getProject }));
vi.mock("@/lib/get-viewer", () => ({
  getViewer: async () => ({ id: "u1", role: "editor" }),
}));
vi.mock("@/lib/api-client", () => ({
  apiGet: async () => ({ status: 200, data: { id: "u1", role: "editor" } }),
}));
vi.mock("@/components/tour/page-tour", () => ({ PageTour: () => null }));
// The code-split viewer: its real commands, wired as DiffViewer wires them.
vi.mock("next/dynamic", async () => {
  const { useDiffViewerShortcuts } =
    await import("@/components/diff-viewer/useDiffViewerShortcuts");
  return {
    default: () =>
      function Viewer({ canReview }: { canReview: boolean }) {
        useDiffViewerShortcuts({
          viewports: [],
          projectId: "p1",
          onApprove: canReview ? approve : undefined,
          onReject: canReview ? reject : undefined,
        });
        return <div data-testid="viewer" />;
      },
  };
});
vi.mock(
  "@/app/(protected)/projects/[projectId]/builds/[buildId]/_components/batch-page",
  async () => {
    const { BATCH_PAGE_COMMANDS } =
      await import("@/app/(protected)/projects/[projectId]/builds/[buildId]/_components/batch-commands");
    const { useCommands } = await import("@/lib/commands/registry");
    return {
      BatchPage: ({ canReview }: { canReview: boolean }) => {
        useCommands("batch", BATCH_PAGE_COMMANDS, {
          canStart: canReview,
          start: vi.fn(),
        });
        return <div data-testid="batch" />;
      },
    };
  },
);
vi.mock(
  "@/app/(protected)/projects/[projectId]/builds/_components/latest-build-redirect",
  () => ({ LatestBuildRedirect: () => null }),
);
vi.mock(
  "@/app/(protected)/projects/[projectId]/settings/_components/project-settings-form",
  () => ({ ProjectSettingsForm: () => null }),
);
vi.mock(
  "@/app/(protected)/projects/[projectId]/variations/_components/merge-baselines-panel",
  () => ({ MergeBaselinesPanel: () => null }),
);
vi.mock(
  "@/app/(protected)/projects/[projectId]/variations/_components/variations-list",
  () => ({ VariationsList: () => null }),
);

import { createBackend, TrpcBackend } from "./trpc-backend";

import { CommandProjectRole } from "@/app/(protected)/_components/command-project-role";
import { CurrentProjectProvider } from "@/app/(protected)/_components/current-project-provider";
import ProtectedError from "@/app/(protected)/error";
import BatchRoute from "@/app/(protected)/projects/[projectId]/builds/[buildId]/page";
import BuildsRoute from "@/app/(protected)/projects/[projectId]/builds/page";
import ProjectLayout from "@/app/(protected)/projects/[projectId]/layout";
import CheckpointRoute from "@/app/(protected)/projects/[projectId]/runs/[runId]/checkpoints/[checkpointId]/page";
import SettingsRoute from "@/app/(protected)/projects/[projectId]/settings/page";
import VariationsRoute from "@/app/(protected)/projects/[projectId]/variations/page";
import { CommandPalette } from "@/components/cmdk/command-palette";
import { usePaletteStore } from "@/components/cmdk/use-command-palette";
import { useViewerStore } from "@/components/diff-viewer/useViewerStore";
import { ShortcutsSheet } from "@/components/shortcuts/shortcuts-sheet";
import { useShortcutsSheet } from "@/components/shortcuts/use-shortcuts-sheet";
import { TourProvider } from "@/components/tour/tour-context";
import { CommandDispatcher } from "@/lib/commands/dispatcher";
import { GlobalCommands } from "@/lib/commands/global-commands";
import {
  CommandRoleProvider,
  resolveCommands,
  useCommandRegistry,
} from "@/lib/commands/registry";
import { useUndoStore } from "@/lib/review/use-undo-store";
import type { ProjectRole } from "@/lib/roles";

const backend = createBackend();

/** The protected layout, with the project list as it was when it loaded. */
function Shell({
  listed,
  children,
}: {
  listed: ProjectRole;
  children?: ReactNode;
}) {
  return (
    <TrpcBackend backend={backend}>
      <TourProvider>
        <CommandRoleProvider role="editor">
          <CurrentProjectProvider
            initialProjects={[
              { id: "p1", name: "Acme", viewerRole: listed },
              { id: "p2", name: "Beta", viewerRole: "write" },
            ]}
            initialDefaultProjectId="p1"
          >
            <CommandProjectRole />
            <GlobalCommands />
            <CommandDispatcher />
            <ShortcutsSheet />
            <CommandPalette userRole="editor" userId="u1" />
            {children}
          </CurrentProjectProvider>
        </CommandRoleProvider>
      </TourProvider>
    </TrpcBackend>
  );
}

const answered = (viewerRole: ProjectRole) => ({
  status: 200,
  data: { id: "p1", name: "Acme", viewerRole },
});

type Route = (props: never) => Promise<ReactNode>;
const PAGES: Record<string, Route> = {
  batch: BatchRoute as unknown as Route,
  checkpoint: CheckpointRoute as unknown as Route,
  builds: BuildsRoute as unknown as Route,
  settings: SettingsRoute as unknown as Route,
  variations: VariationsRoute as unknown as Route,
};

/** A page in its project's layout, as Next renders it. */
async function open(page: string, projectId = "p1") {
  const params = Promise.resolve({
    projectId,
    buildId: "b1",
    runId: "r1",
    checkpointId: "c1",
  });
  return ProjectLayout({
    params,
    children: await PAGES[page]!({
      params,
      searchParams: Promise.resolve({}),
    } as never),
  });
}

const role = () => resolveCommands()[0]?.ctx().projectRole;
const ids = () => resolveCommands().map(({ command }) => command.id);

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

const WRITE_COMMANDS = [
  "review.undo",
  "review.approve",
  "review.reject",
  "editor.toggle",
  "editor.delete",
  "editor.copy",
  "editor.paste",
];
const WRITE_LABELS = [
  "Undo last review action",
  "Approve step",
  "Reject step",
  "Edit ignore regions",
  "Delete selected region",
  "Copy region",
  "Paste region",
];

/** What the `?` sheet and the palette list now. */
async function offered() {
  act(() => useShortcutsSheet.setState({ open: true }));
  const sheet = await screen.findByRole("dialog", {
    name: "Keyboard shortcuts",
  });
  const inSheet = within(sheet)
    .getAllByRole("listitem")
    .map((li) => li.firstElementChild?.textContent ?? "");
  act(() => useShortcutsSheet.setState({ open: false }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  act(() => usePaletteStore.setState({ open: true }));
  const inPalette = (await screen.findAllByRole("option")).map(
    (o) => o.textContent ?? "",
  );
  act(() => usePaletteStore.setState({ open: false }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return { inSheet, inPalette: inPalette.join(" | ") };
}

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => undefined;
});
beforeEach(() => {
  for (const spy of [undo, approve, reject, getProject]) spy.mockReset();
  useCommandRegistry.setState({ entries: [], role: "guest" });
  useViewerStore.setState({ ignoreEditMode: "off" });
  useUndoStore.setState({
    stack: [{ actionId: "a1", label: "Approved home", runIds: ["r1"] }],
  });
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  useUndoStore.setState({ stack: [] });
});

describe("the page's own project role reaches the commands", () => {
  it("lowered to Read since the list loaded: nothing to undo, decide or edit with", async () => {
    getProject.mockResolvedValue(answered("read"));
    for (const page of ["checkpoint", "batch"]) {
      render(<Shell listed="write">{await open(page)}</Shell>);
      for (const id of [...WRITE_COMMANDS, "batch.start"]) {
        expect(ids(), `${page}: ${id}`).not.toContain(id);
      }
      press("z", { ctrlKey: true });
      press("a");
      press("r");
      press("i");
      expect(undo, page).not.toHaveBeenCalled();
      expect(approve).not.toHaveBeenCalled();
      expect(reject).not.toHaveBeenCalled();
      expect(useViewerStore.getState().ignoreEditMode).toBe("off");

      const { inSheet, inPalette } = await offered();
      // They do list what anyone may do.
      expect(inSheet).toContain("Go to Batches");
      expect(inPalette).toContain("Toggle theme");
      for (const label of WRITE_LABELS) {
        expect(inSheet, `${page}: ${label}`).not.toContain(label);
        expect(inPalette, `${page}: ${label}`).not.toContain(label);
      }
      cleanup();
    }
  });

  it("raised to Write since the list loaded: the keys work without a reload", async () => {
    getProject.mockResolvedValue(answered("write"));
    render(<Shell listed="read">{await open("checkpoint")}</Shell>);
    press("a");
    press("r");
    press("z", { ctrlKey: true });
    expect(approve).toHaveBeenCalledOnce();
    expect(reject).toHaveBeenCalledOnce();
    expect(undo).toHaveBeenCalledOnce();
    press("i");
    expect(useViewerStore.getState().ignoreEditMode).not.toBe("off");
    const { inSheet, inPalette } = await offered();
    expect(inSheet).toEqual(expect.arrayContaining(WRITE_LABELS));
    expect(inPalette).toContain("Undo last review action");
    expect(inPalette).toContain("Approve step");
  });

  it("every page that asks for its project gives the answer, and a newer one replaces it", async () => {
    for (const page of Object.keys(PAGES)) {
      getProject.mockResolvedValue(answered("read"));
      const tree = render(<Shell listed="write">{await open(page)}</Shell>);
      expect(role(), page).toBe("read");
      getProject.mockResolvedValue(answered("owner"));
      tree.rerender(<Shell listed="write">{await open(page)}</Shell>);
      expect(role(), page).toBe("owner");
      cleanup();
    }
  });

  it("a page whose answer failed or is missing is view-only, never the list's role", async () => {
    for (const page of Object.keys(PAGES)) {
      for (const status of [403, 500]) {
        getProject.mockResolvedValue({ status, data: null });
        render(<Shell listed="owner">{await open(page)}</Shell>);
        expect(role(), `${page} ${status}`).toBeNull();
        press("z", { ctrlKey: true });
        expect(undo, `${page} ${status}`).not.toHaveBeenCalled();
        cleanup();
      }
    }
    // One that threw: the checkpoint page opens view-only, the others give
    // way to the error screen.
    getProject.mockRejectedValue(new Error("network"));
    render(<Shell listed="owner">{await open("checkpoint")}</Shell>);
    expect(role()).toBeNull();
    cleanup();
    await expect(open("batch")).rejects.toThrow("network");
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    render(
      <Shell listed="owner">
        <ProtectedError error={new Error("network")} reset={vi.fn()} />
      </Shell>,
    );
    expect(role()).toBeNull();
  });

  it("goes with its page: the list's role again after it, and another project's is its own", async () => {
    const shell = (children?: ReactNode) => (
      <Shell listed="write">{children}</Shell>
    );
    const quiet = async (projectId: string) =>
      ProjectLayout({
        params: Promise.resolve({ projectId }),
        children: <div>a page that asks nothing</div>,
      });
    getProject.mockResolvedValue(answered("read"));
    const tree = render(shell(await open("batch")));
    expect(role()).toBe("read");
    // From page to page of one project.
    tree.rerender(shell(await open("checkpoint")));
    expect(role()).toBe("read");
    // A page of the project that asks nothing: the list, as before.
    tree.rerender(shell(await quiet("p1")));
    expect(role()).toBe("write");
    tree.rerender(shell(await open("batch")));
    expect(role()).toBe("read");
    // Another project's page: its own.
    tree.rerender(shell(await quiet("p2")));
    expect(role()).toBe("write");
    getProject.mockResolvedValue(answered("owner"));
    tree.rerender(shell(await open("batch", "p2")));
    expect(role()).toBe("owner");
    // Outside any project: the current project's, from the list.
    tree.rerender(shell(<div>Batches</div>));
    expect(role()).toBe("write");
  });
});
