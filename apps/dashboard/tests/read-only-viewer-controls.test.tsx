import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { createBackend, TrpcBackend } from "./trpc-backend";

import { RunCommentPanel } from "@/components/diff-viewer/RunCommentPanel";
import { SensitivityControl } from "@/components/diff-viewer/SensitivityControl";
import { useViewerStore } from "@/components/diff-viewer/useViewerStore";
import { ViewerToolbar } from "@/components/diff-viewer/ViewerToolbar";

/** What each of the viewer's write controls shows a Read member. */

const RUN = "11111111-1111-1111-1111-111111111111";
let comment: string | null;
let backend = createBackend();

beforeEach(() => {
  comment = "Header moved on purpose.\nSee the ticket.";
  backend = createBackend();
  backend.answer = async ({ path }) =>
    path === "runs.getById" ? { id: RUN, comment } : { items: [] };
  useViewerStore.setState({ ignoreEditMode: "off", commentDrafts: {} });
});
afterEach(cleanup);

const mount = (ui: React.ReactElement) =>
  render(<TrpcBackend backend={backend}>{ui}</TrpcBackend>);

describe("the run's comment", () => {
  test("a Read member reads it, with nothing to type in or save", async () => {
    mount(<RunCommentPanel runId={RUN} embedded canReview={false} />);
    const text = await screen.findByTestId("comment-text");
    expect(text.textContent).toBe("Header moved on purpose.\nSee the ticket.");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByText(/to save/)).toBeNull();
    fireEvent.keyDown(text, { key: "Enter", ctrlKey: true });
    expect(backend.calls.map((c) => c.path)).not.toContain("runs.setComment");
  });

  test("a draft typed before the role was lowered is not shown as the comment", async () => {
    useViewerStore.setState({ commentDrafts: { [RUN]: "unsent" } });
    mount(<RunCommentPanel runId={RUN} embedded canReview={false} />);
    expect((await screen.findByTestId("comment-text")).textContent).toContain(
      "Header moved",
    );
    expect(screen.queryByText("unsent")).toBeNull();
  });

  test("with no comment it says so", async () => {
    comment = null;
    mount(<RunCommentPanel runId={RUN} embedded canReview={false} />);
    expect(await screen.findByText("No comment on this run.")).toBeDefined();
  });

  test("a Write member still has the box", async () => {
    mount(<RunCommentPanel runId={RUN} embedded canReview />);
    expect(await screen.findByTestId("comment-textarea")).toBeDefined();
    expect(screen.getByTestId("comment-save-button")).toBeDefined();
  });
});

describe("the diff threshold", () => {
  test("a Read member sees the value and that it is this run's own, as text", () => {
    mount(
      <SensitivityControl
        runId={RUN}
        runOverride={0.02}
        projectThreshold={0.001}
        canReview={false}
      />,
    );
    const value = screen.getByTestId("sensitivity-value");
    expect(value.textContent).toBe("Sensitivity: 2% ✱");
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("a Write member has the menu", () => {
    mount(
      <SensitivityControl
        runId={RUN}
        runOverride={null}
        projectThreshold={0.001}
        canReview
      />,
    );
    expect(screen.getByTestId("sensitivity-trigger").textContent).toBe(
      "Sensitivity: 0.1%",
    );
    expect(screen.queryByTestId("sensitivity-value")).toBeNull();
  });
});

describe("the ignore-region editor", () => {
  test("a Read member has no way in, and no editor controls even if its store is open", () => {
    useViewerStore.setState({ ignoreEditMode: "variation" });
    mount(<ViewerToolbar runId={RUN} checkpointId="c1" canReview={false} />);
    for (const id of [
      "edit-regions-toggle",
      "ignore-save-button",
      "ignore-discard-button",
      "region-copy-button",
      "region-paste-button",
      "temp-ignore-toggle",
      "region-settings-trigger",
    ]) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
    expect(screen.getByTestId("zoom-in-button")).toBeDefined();
  });
});
