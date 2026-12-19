import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Who reaches a project's Settings: the server page asks the viewer's role on
 * THIS project, never their global role.
 */

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ apiGet }));
const getProject = vi.hoisted(() => vi.fn());
vi.mock("@/lib/get-project", () => ({ getProject }));
const form = vi.hoisted(() => ({ props: undefined as unknown }));
vi.mock(
  "@/app/(protected)/projects/[projectId]/settings/_components/project-settings-form",
  () => ({
    ProjectSettingsForm: (props: unknown) => {
      form.props = props;
      return <div data-testid="settings-form" />;
    },
  }),
);
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import ProjectSettingsPage from "@/app/(protected)/projects/[projectId]/settings/page";

const REFUSAL = "Only a project Owner can change these settings.";

function viewer(role: string, viewerRole: string | undefined) {
  apiGet.mockResolvedValue({ status: 200, data: { id: "u1", role } });
  getProject.mockResolvedValue({
    status: 200,
    data: { id: "p1", name: "Acme", viewerRole },
  });
}

const renderPage = async () =>
  render(
    await ProjectSettingsPage({ params: Promise.resolve({ projectId: "p1" }) }),
  );

beforeEach(() => {
  apiGet.mockReset();
  getProject.mockReset();
  form.props = undefined;
});
afterEach(cleanup);

describe("project settings page", () => {
  test.each([
    ["guest", "read"],
    ["editor", "read"],
    ["editor", "write"],
  ])("a %s with %s gets a 403 card and no form", async (role, projectRole) => {
    viewer(role, projectRole);
    await renderPage();
    expect(screen.getByRole("heading", { name: /^403/ })).toBeDefined();
    expect(screen.getByText(REFUSAL)).toBeDefined();
    expect(screen.queryByTestId("settings-form")).toBeNull();
  });

  test.each([["editor"], ["admin"]])(
    "a %s gets the 403 card when the API's answer has no viewerRole",
    async (role) => {
      viewer(role, undefined);
      await renderPage();
      expect(screen.getByText(REFUSAL)).toBeDefined();
      expect(screen.queryByTestId("settings-form")).toBeNull();
    },
  );

  test.each([["editor"], ["admin"], ["owner"]])(
    "a %s who is project Owner gets the form, with both roles",
    async (role) => {
      viewer(role, "owner");
      await renderPage();
      expect(screen.getByTestId("settings-form")).toBeDefined();
      // The global role still decides the admin-only Visual-AI settings.
      expect(form.props).toMatchObject({
        projectId: "p1",
        userRole: role,
        projectRole: "owner",
      });
      expect(screen.queryByText(REFUSAL)).toBeNull();
    },
  );

  test("a non-member still gets the not-a-member card", async () => {
    viewer("editor", "write");
    getProject.mockResolvedValue({ status: 403, data: null });
    await renderPage();
    expect(
      screen.getByRole("heading", { name: "403 — not a project member" }),
    ).toBeDefined();
    expect(screen.queryByText(REFUSAL)).toBeNull();
  });
});
