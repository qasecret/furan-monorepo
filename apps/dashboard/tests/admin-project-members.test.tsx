/**
 * Island-level tests for the /admin/projects/[projectId]/members surface.
 * Mocks the dashboard's typed tRPC client so we can drive the table, add
 * dialog, and remove confirm without spinning up a real server.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

const addMutate = vi.fn();
const removeMutate = vi.fn();
const listInvalidate = vi.fn();
const setRoleMutate = vi.fn();
// When set, setRole.mutate fails with this message (via the hook's onError).
let setRoleFailure: string | null = null;
// The same for add.mutate.
let addFailure: string | null = null;

vi.mock("@/lib/trpc", () => ({
  trpc: {
    members: {
      list: {
        useQuery: (_input: { projectId: string }) => ({
          data: [
            {
              id: "m1",
              userId: "11111111-1111-4111-8111-111111111111",
              createdAt: new Date("2026-05-01T00:00:00Z"),
              email: "alice@x.test",
              role: "write",
              globalRole: "editor",
            },
            {
              id: "m2",
              userId: "22222222-2222-4222-8222-222222222222",
              createdAt: new Date("2026-05-02T00:00:00Z"),
              email: "bob@x.test",
              role: "write",
              globalRole: "editor",
            },
            {
              id: "m3",
              userId: "33333333-3333-4333-8333-333333333334",
              createdAt: new Date("2026-05-03T00:00:00Z"),
              email: "gus@x.test",
              role: "read",
              globalRole: "guest",
            },
          ],
          isLoading: false,
          error: null,
        }),
      },
      add: {
        useMutation: (opts?: {
          onSuccess?: () => void;
          onError?: (e: { message: string }) => void;
        }) => ({
          mutate: (input: unknown) => {
            addMutate(input);
            if (addFailure !== null) opts?.onError?.({ message: addFailure });
          },
          isPending: false,
        }),
      },
      setRole: {
        useMutation: (opts?: {
          onSuccess?: () => Promise<void> | void;
          onError?: (e: { message: string }) => void;
        }) => ({
          mutate: (input: unknown) => {
            setRoleMutate(input);
            if (setRoleFailure !== null) {
              opts?.onError?.({ message: setRoleFailure });
            } else {
              void opts?.onSuccess?.();
            }
          },
          isPending: false,
        }),
      },
      remove: {
        useMutation: (opts?: {
          onSuccess?: () => void;
          onError?: (e: Error) => void;
        }) => ({
          mutate: removeMutate,
          isPending: false,
          ...(opts ?? {}),
        }),
      },
    },
    useUtils: () => ({
      members: { list: { invalidate: listInvalidate } },
    }),
  },
}));

import { AddMemberDialog } from "../src/app/(protected)/admin/projects/[projectId]/members/_components/add-member-dialog";
import { ProjectMembersTable } from "../src/app/(protected)/admin/projects/[projectId]/members/_components/project-members-table";
import { RemoveMemberButton } from "../src/app/(protected)/admin/projects/[projectId]/members/_components/remove-member-button";
import { ROLE_STYLE } from "../src/lib/role-style";

const PROJECT_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  addMutate.mockReset();
  removeMutate.mockReset();
  listInvalidate.mockReset();
  setRoleMutate.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setRoleFailure = null;
  addFailure = null;
});

afterEach(() => {
  cleanup();
});

describe("ProjectMembersTable", () => {
  test("renders rows for each member returned by trpc.members.list", () => {
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    expect(
      screen.getByTestId("member-row-11111111-1111-4111-8111-111111111111"),
    ).toBeDefined();
    expect(
      screen.getByTestId("member-row-22222222-2222-4222-8222-222222222222"),
    ).toBeDefined();
    expect(screen.getByText("alice@x.test")).toBeDefined();
    expect(screen.getByText("bob@x.test")).toBeDefined();
  });

  test("role badges use the same chip classes as the account menu", () => {
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    const badges = screen.getAllByText("editor");
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      for (const cls of ROLE_STYLE.editor.split(" ")) {
        expect(badge.className).toContain(cls);
      }
      // The Badge primitive's neutral fill must not survive the merge.
      expect(badge.className).not.toContain("bg-muted");
    }
  });
});

describe("ProjectMembersTable project roles", () => {
  const ALICE = "11111111-1111-4111-8111-111111111111";

  test("global role and project role are separate columns", () => {
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    expect(screen.getByText("Global role")).toBeDefined();
    expect(screen.getByText("Project role")).toBeDefined();
  });

  test("changing the role saves through members.setRole and confirms", async () => {
    const user = userEvent.setup();
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    await user.click(
      screen.getByRole("combobox", { name: "Project role for alice@x.test" }),
    );
    await user.click(screen.getByRole("option", { name: /^Owner/ }));
    expect(setRoleMutate).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      userId: ALICE,
      role: "owner",
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(listInvalidate).toHaveBeenCalledWith({ projectId: PROJECT_ID });
  });

  test("an admin_grant_protected failure shows the plain message and reverts", async () => {
    setRoleFailure = "admin_grant_protected";
    const user = userEvent.setup();
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    const picker = screen.getByRole("combobox", {
      name: "Project role for alice@x.test",
    });
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: /^Owner/ }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Only an admin can change an admin's access.",
      ),
    );
    expect(picker.textContent).toBe("Write");
  });

  test("a guest's picker is fixed at Read", () => {
    render(<ProjectMembersTable projectId={PROJECT_ID} />);
    const picker = screen.getByRole("combobox", {
      name: "Project role for gus@x.test",
    }) as HTMLButtonElement;
    expect(picker.disabled).toBe(true);
    expect(picker.textContent).toBe("Read");
    expect(screen.getByText("Guests can only view.")).toBeDefined();
  });
});

describe("AddMemberDialog", () => {
  test("submit calls trpc.members.add.mutate with { projectId, email }", async () => {
    render(<AddMemberDialog projectId={PROJECT_ID} />);
    fireEvent.click(screen.getByTestId("add-member-button"));

    const emailInput = await screen.findByTestId("add-email-input");
    fireEvent.input(emailInput, { target: { value: "carol@x.test" } });
    fireEvent.click(screen.getByTestId("submit-add"));

    await waitFor(() => {
      expect(addMutate).toHaveBeenCalledTimes(1);
    });
    expect(addMutate).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      email: "carol@x.test",
      role: "write",
    });
  });

  test("sends the chosen role and says guests always get Read", async () => {
    const user = userEvent.setup();
    render(<AddMemberDialog projectId={PROJECT_ID} />);
    await user.click(screen.getByTestId("add-member-button"));
    await user.type(await screen.findByTestId("add-email-input"), "dan@x.test");
    expect(screen.getByText("Guests always get Read.")).toBeDefined();
    await user.click(
      screen.getByRole("combobox", { name: "Role in this project" }),
    );
    await user.click(screen.getByRole("option", { name: /^Read/ }));
    await user.click(screen.getByTestId("submit-add"));
    await waitFor(() => expect(addMutate).toHaveBeenCalledTimes(1));
    expect(addMutate).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      email: "dan@x.test",
      role: "read",
    });
  });

  test("closing without adding forgets the email, the role and any message", async () => {
    const user = userEvent.setup();
    addFailure = "no_user_with_that_email";
    render(<AddMemberDialog projectId={PROJECT_ID} />);
    await user.click(screen.getByTestId("add-member-button"));
    await user.type(await screen.findByTestId("add-email-input"), "eve@x.test");
    await user.click(
      screen.getByRole("combobox", { name: "Role in this project" }),
    );
    await user.click(screen.getByRole("option", { name: /^Owner/ }));
    await user.click(screen.getByTestId("submit-add"));
    expect(await screen.findByText("No user with that email")).toBeDefined();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("add-member-form")).toBeNull(),
    );
    await user.click(screen.getByTestId("add-member-button"));

    const email = await screen.findByTestId("add-email-input");
    expect((email as HTMLInputElement).value).toBe("");
    expect(
      screen.getByRole("combobox", { name: "Role in this project" })
        .textContent,
    ).toBe("Write");
    expect(screen.queryByText("No user with that email")).toBeNull();
  });
});

describe("RemoveMemberButton", () => {
  test("confirming the alert dialog calls trpc.members.remove.mutate with { projectId, userId }", async () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    render(
      <RemoveMemberButton
        projectId={PROJECT_ID}
        userId={userId}
        email="alice@x.test"
      />,
    );

    fireEvent.click(screen.getByTestId(`remove-${userId}`));
    const confirm = await screen.findByTestId(`remove-confirm-${userId}`);
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(removeMutate).toHaveBeenCalledTimes(1);
    });
    expect(removeMutate).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      userId,
    });
  });
});
