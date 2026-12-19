// @vitest-environment node
// The server render: what a page shows by project role must already be right
// there, with no Start reviewing that then goes away, or comes late.
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/useProjectEvents", () => ({
  useProjectEvents: () => undefined,
}));

import { createBackend, TrpcBackend } from "./trpc-backend";

import {
  CommandProjectRole,
  PageProjectRole,
} from "@/app/(protected)/_components/command-project-role";
import { CurrentProjectProvider } from "@/app/(protected)/_components/current-project-provider";
import { InboxPage } from "@/app/(protected)/inbox/_components/inbox-page";
import {
  CommandRoleProvider,
  useCommandRegistry,
} from "@/lib/commands/registry";
import { parseReviewContext } from "@/lib/review-context";

const batches = (viewerRole: "read" | "write" | "owner") =>
  renderToString(
    <TrpcBackend backend={createBackend()}>
      <CommandRoleProvider role="editor">
        <CurrentProjectProvider
          initialProjects={[{ id: "p1", name: "Acme", viewerRole }]}
          initialDefaultProjectId="p1"
        >
          <InboxPage context={parseReviewContext(new URLSearchParams())} />
        </CurrentProjectProvider>
      </CommandRoleProvider>
    </TrpcBackend>,
  );

describe("the Batches page in the server render", () => {
  test("a Read member's has no Start reviewing", () => {
    const html = batches("read");
    expect(html).toContain("Batches");
    expect(html).not.toContain("inbox-start-reviewing");
  });

  test("Write and Owner have it from the first paint", () => {
    expect(batches("write")).toContain("inbox-start-reviewing");
    expect(batches("owner")).toContain("inbox-start-reviewing");
  });
});

describe("the commands' project role in the server render", () => {
  test("is written nowhere: the registry is shared between requests", () => {
    const before = useCommandRegistry.getState();
    renderToString(
      <CurrentProjectProvider
        initialProjects={[{ id: "p1", name: "Acme", viewerRole: "owner" }]}
        initialDefaultProjectId="p1"
      >
        <CommandProjectRole />
        <CommandProjectRole projectId="p1" />
        <PageProjectRole role="owner" />
      </CurrentProjectProvider>,
    );
    expect(useCommandRegistry.getState()).toBe(before);
  });
});
