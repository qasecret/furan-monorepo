import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@/app/(protected)/_components/logout-action", () => ({
  logoutAction: vi.fn(),
}));
// AccountMenu reads the current project for its Settings link.
const current = vi.hoisted(() => ({
  id: "p1" as string | null,
  role: "owner" as string | null,
}));
vi.mock("@/app/(protected)/_components/current-project-provider", () => ({
  useCurrentProject: () => ({
    currentProjectId: current.id,
    currentProject: null,
    projects: [],
  }),
  useProjectRole: () => current.role,
}));

import { AccountMenu } from "@/app/(protected)/_components/account-menu";
import { ROLE_STYLE } from "@/lib/role-style";

afterEach(() => {
  cleanup();
  current.id = "p1";
  current.role = "owner";
});

describe("AccountMenu", () => {
  test("trigger shows the initial and is labelled", () => {
    render(<AccountMenu email="me@x.io" initial="M" role="admin" />);
    const trigger = screen.getByRole("button", { name: /account menu/i });
    expect(trigger.textContent).toContain("M");
  });

  test("open menu shows email, project Settings, and Sign out", async () => {
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="admin" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(screen.getByText("me@x.io")).toBeDefined();
    expect(
      screen.getByRole("menuitem", { name: /settings/i }).getAttribute("href"),
    ).toBe("/projects/p1/settings");
    const signOut = screen.getByRole("menuitem", { name: /sign out/i });
    expect(signOut.tagName).toBe("BUTTON");
    expect(signOut.getAttribute("type")).toBe("submit");
  });

  test.each([
    ["owner", "/admin/api-keys"],
    ["admin", "/admin/api-keys"],
    ["editor", "/account/tokens"],
  ] as const)("a %s's API tokens item goes to %s", async (role, href) => {
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role={role} />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(
      screen.getByRole("menuitem", { name: "API tokens" }).getAttribute("href"),
    ).toBe(href);
  });

  test("a guest has no API tokens item", async () => {
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="guest" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(screen.queryByRole("menuitem", { name: "API tokens" })).toBeNull();
  });

  test("API tokens is there without a current project", async () => {
    current.id = null;
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="editor" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(
      screen.getByRole("menuitem", { name: "API tokens" }).getAttribute("href"),
    ).toBe("/account/tokens");
    expect(screen.queryByRole("menuitem", { name: /settings/i })).toBeNull();
  });

  test("Settings is there for a project Owner only", async () => {
    const user = userEvent.setup();
    for (const [projectRole, shown] of [
      ["owner", true],
      ["write", false],
      ["read", false],
      [null, false],
    ] as const) {
      current.role = projectRole;
      render(<AccountMenu email="me@x.io" initial="M" role="editor" />);
      await user.click(screen.getByTestId("account-menu-trigger"));
      expect(
        screen.queryByRole("menuitem", { name: /settings/i }) !== null,
        `${projectRole}`,
      ).toBe(shown);
      cleanup();
    }
  });

  test("with neither API tokens nor Settings there is one separator, not two", async () => {
    current.role = "read";
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="guest" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });

  test("role chip uses the shared role style for every role", async () => {
    const user = userEvent.setup();
    for (const role of ["owner", "admin", "editor", "guest"] as const) {
      render(<AccountMenu email="me@x.io" initial="M" role={role} />);
      await user.click(screen.getByTestId("account-menu-trigger"));
      const chip = screen.getByText(role, { selector: "span" });
      for (const cls of ROLE_STYLE[role].split(" ")) {
        expect(chip.className, `${role}: ${cls}`).toContain(cls);
      }
      cleanup();
    }
  });

  test("an unknown role renders the guest chip", async () => {
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="bogus" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    const chip = screen.getByText("bogus", { selector: "span" });
    expect(chip.className).toContain(ROLE_STYLE.guest);
  });

  test("account menu has no Preferences item", async () => {
    const user = userEvent.setup();
    render(<AccountMenu email="a@b.c" initial="A" role="admin" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    expect(screen.queryByRole("menuitem", { name: "Preferences" })).toBeNull();
  });

  test("menu items take the shared menu highlight, not a brand wash", async () => {
    const user = userEvent.setup();
    render(<AccountMenu email="me@x.io" initial="M" role="admin" />);
    await user.click(screen.getByTestId("account-menu-trigger"));
    const settings = screen.getByRole("menuitem", { name: /settings/i });
    expect(settings.className).not.toContain("bg-brand/10");
    expect(settings.className).not.toContain("text-brand-text");
    expect(
      settings.classList.contains("data-[highlighted]:bg-overlay-hover"),
    ).toBe(true);
    expect(settings.classList.contains("data-[highlighted]:text-fg")).toBe(
      true,
    );
  });
});
