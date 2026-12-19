/**
 * Island-level tests for AssignProjectsDialog (U8 — single-project tenancy).
 *
 * Mocks the dashboard's typed tRPC client so we can drive the membership
 * toggles + default selector and assert the exact setUserProjects payload
 * without a real server. No jest-dom — plain matchers + mutate.mock.calls.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// AssignProjectsDialog calls router.refresh() on success.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const setProjectsMutate = vi.fn();
// The user already belongs to p1 + p2 (drives the pre-checked boxes), p2 as an
// owner: saving must keep that role.
const MEMBERSHIP: { projectId: string; role: "read" | "write" | "owner" }[] = [
  { projectId: "p1", role: "write" },
  { projectId: "p2", role: "owner" },
];

// Mutable so individual tests can exercise the loading / error gate.
let membershipResult: {
  data: typeof MEMBERSHIP | undefined;
  isLoading: boolean;
  isError: boolean;
} = { data: MEMBERSHIP, isLoading: false, isError: false };

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      members: { listUserProjects: { invalidate: vi.fn() } },
    }),
    members: {
      listUserProjects: {
        useQuery: (_input: { userId: string }, _opts?: unknown) =>
          membershipResult,
      },
      setUserProjects: {
        useMutation: (opts?: {
          onSuccess?: () => void;
          onError?: (e: Error) => void;
        }) => ({
          mutate: setProjectsMutate,
          isPending: false,
          ...(opts ?? {}),
        }),
      },
    },
  },
}));

import { AssignProjectsDialog } from "../src/app/(protected)/admin/(area)/members/_components/assign-projects-dialog";

const USER_ID = "11111111-1111-4111-8111-111111111111";

const ALL_PROJECTS = [
  { id: "p1", name: "Alpha" },
  { id: "p2", name: "Beta" },
  { id: "p3", name: "Gamma" },
];

function isOn(el: HTMLElement): boolean {
  return el.getAttribute("aria-checked") === "true";
}

beforeEach(() => {
  setProjectsMutate.mockReset();
  membershipResult = { data: MEMBERSHIP, isLoading: false, isError: false };
});

afterEach(() => {
  cleanup();
});

describe("AssignProjectsDialog", () => {
  test("opening pre-checks the boxes from listUserProjects", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId="p1"
        allProjects={ALL_PROJECTS}
      />,
    );

    await user.click(screen.getByTestId("assign-projects-trigger"));

    expect(isOn(screen.getByTestId("assign-project-p1"))).toBe(true);
    expect(isOn(screen.getByTestId("assign-project-p2"))).toBe(true);
    expect(isOn(screen.getByTestId("assign-project-p3"))).toBe(false);
  });

  test("the default selector only offers checked projects (+ None)", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId="p1"
        allProjects={ALL_PROJECTS}
      />,
    );

    await user.click(screen.getByTestId("assign-projects-trigger"));
    await user.click(screen.getByTestId("assign-default-select"));

    // p1 + p2 are checked → offered; p3 is unchecked → absent.
    expect(screen.getByRole("option", { name: "None" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Alpha" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Beta" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Gamma" })).toBeNull();
  });

  test("toggling a box + picking a default + Save sends the exact payload", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId={null}
        allProjects={ALL_PROJECTS}
      />,
    );

    await user.click(screen.getByTestId("assign-projects-trigger"));

    // Add p3 to the membership set (p1 + p2 already on).
    await user.click(screen.getByTestId("assign-project-p3"));

    // Now p3 should be selectable as the default.
    await user.click(screen.getByTestId("assign-default-select"));
    await user.click(screen.getByRole("option", { name: "Gamma" }));

    await user.click(screen.getByTestId("assign-projects-save"));

    expect(setProjectsMutate).toHaveBeenCalledTimes(1);
    const [payload] = setProjectsMutate.mock.calls[0] as [
      {
        userId: string;
        projects: { projectId: string; role: string }[];
        defaultProjectId: string | null;
      },
    ];
    expect(payload.userId).toBe(USER_ID);
    // Existing grants keep their role; the newly ticked p3 gets write.
    expect(
      [...payload.projects].sort((a, b) =>
        a.projectId.localeCompare(b.projectId),
      ),
    ).toEqual([
      { projectId: "p1", role: "write" },
      { projectId: "p2", role: "owner" },
      { projectId: "p3", role: "write" },
    ]);
    expect(payload.defaultProjectId).toBe("p3");
  });

  test("unchecking the current default resets it to null in the payload", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId="p1"
        allProjects={ALL_PROJECTS}
      />,
    );

    await user.click(screen.getByTestId("assign-projects-trigger"));

    // p1 is the default; unchecking it must drop the default.
    await user.click(screen.getByTestId("assign-project-p1"));
    await user.click(screen.getByTestId("assign-projects-save"));

    expect(setProjectsMutate).toHaveBeenCalledTimes(1);
    const [payload] = setProjectsMutate.mock.calls[0] as [
      {
        projects: { projectId: string; role: string }[];
        defaultProjectId: string | null;
      },
    ];
    expect(payload.projects).toEqual([{ projectId: "p2", role: "owner" }]);
    expect(payload.defaultProjectId).toBeNull();
  });

  test("Save is disabled while memberships are still loading", async () => {
    membershipResult = { data: undefined, isLoading: true, isError: false };
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId={null}
        allProjects={ALL_PROJECTS}
      />,
    );

    await user.click(screen.getByTestId("assign-projects-trigger"));

    expect(screen.getByTestId("assign-loading")).toBeDefined();
    expect(
      (screen.getByTestId("assign-projects-save") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test("a role picker shows only for ticked projects, named by project", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId={null}
        allProjects={ALL_PROJECTS}
      />,
    );
    await user.click(screen.getByTestId("assign-projects-trigger"));

    expect(
      screen.getByRole("combobox", { name: "Role in Alpha" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("combobox", { name: "Role in Gamma" }),
    ).toBeNull();
    // Existing grants show their stored role.
    expect(
      screen.getByRole("combobox", { name: "Role in Beta" }).textContent,
    ).toBe("Owner");
    // A newly ticked project starts at Write.
    await user.click(screen.getByTestId("assign-project-p3"));
    expect(
      screen.getByRole("combobox", { name: "Role in Gamma" }).textContent,
    ).toBe("Write");
  });

  test("a changed role is submitted, and survives unticking and ticking again", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="alice@x.test"
        globalRole="editor"
        defaultProjectId={null}
        allProjects={ALL_PROJECTS}
      />,
    );
    await user.click(screen.getByTestId("assign-projects-trigger"));
    await user.click(screen.getByTestId("assign-project-p3"));
    await user.click(screen.getByRole("combobox", { name: "Role in Gamma" }));
    await user.click(screen.getByRole("option", { name: /^Read/ }));
    await user.click(screen.getByTestId("assign-project-p3"));
    await user.click(screen.getByTestId("assign-project-p3"));
    expect(
      screen.getByRole("combobox", { name: "Role in Gamma" }).textContent,
    ).toBe("Read");
    await user.click(screen.getByTestId("assign-projects-save"));
    const [payload] = setProjectsMutate.mock.calls[0] as [
      { projects: { projectId: string; role: string }[] },
    ];
    expect(payload.projects).toContainEqual({ projectId: "p3", role: "read" });
  });

  test("a guest gets Read everywhere, with pickers disabled", async () => {
    const user = userEvent.setup();
    render(
      <AssignProjectsDialog
        userId={USER_ID}
        userEmail="gus@x.test"
        globalRole="guest"
        defaultProjectId={null}
        allProjects={ALL_PROJECTS}
      />,
    );
    await user.click(screen.getByTestId("assign-projects-trigger"));
    await user.click(screen.getByTestId("assign-project-p3"));
    const picker = screen.getByRole("combobox", {
      name: "Role in Gamma",
    }) as HTMLButtonElement;
    expect(picker.disabled).toBe(true);
    expect(picker.textContent).toBe("Read");
    expect(screen.getByText("Guests can only view.")).toBeDefined();
    await user.click(screen.getByTestId("assign-projects-save"));
    const [payload] = setProjectsMutate.mock.calls[0] as [
      { projects: { role: string }[] },
    ];
    expect(payload.projects.every((g) => g.role === "read")).toBe(true);
  });
});
