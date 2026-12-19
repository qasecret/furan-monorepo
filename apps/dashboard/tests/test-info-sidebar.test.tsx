import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Isolate the sidebar's tab logic + metadata rendering from the heavy child
// panels (region list, comment editor) and their trpc dependencies.
vi.mock("@/components/diff-viewer/RegionListPanel", () => ({
  RegionListPanel: () => <div data-testid="region-list-panel" />,
}));
vi.mock("@/components/diff-viewer/RunCommentPanel", () => ({
  RunCommentPanel: ({ embedded }: { embedded?: boolean }) => (
    <div data-testid="comment-panel">{embedded ? "embedded" : "modal"}</div>
  ),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    baselines: {
      listForVariation: {
        useQuery: () => ({ data: { items: [] }, isLoading: false }),
      },
    },
  },
}));

import type { DiffRegion } from "@/components/diff-viewer/layers/regionTypes";
import { TestInfoSidebar } from "@/components/diff-viewer/TestInfoSidebar";
import {
  DEFAULT_VIEWER_PREFS,
  useViewerPrefs,
} from "@/components/diff-viewer/viewer-prefs";
import { SEVERITY_STYLE } from "@/lib/severity-style";

// The tab is a preference (spec §6.1): the store outlives each render.
beforeEach(() => {
  useViewerPrefs.setState({
    userId: null,
    prefs: DEFAULT_VIEWER_PREFS,
    previousMode: "side-by-side",
  });
});
afterEach(cleanup);

const baseProps = {
  test: "Pricing Page",
  stepLabel: "1/2 Monthly Plans",
  match: "strict",
  app: "Marketing Website",
  branch: "fix/pricing-page",
  os: "macOS 14",
  browser: "Chrome 131.0",
  viewport: "1440x900",
  startedAt: "2024-11-19T11:02:00.000Z",
  duration: "00:00:04",
  runBy: "Mike Larson",
  pixelDiffPercent: 1.18,
  regions: [],
  vlmDescription: null,
  testVariationId: null,
  currentBaselineKey: null,
  runId: "r1",
};

describe("TestInfoSidebar", () => {
  test("INFO tab shows the summary stat cards (pixel diff / regions / severity)", () => {
    render(
      <TestInfoSidebar
        canReview
        {...baseProps}
        pixelDiffPercent={1.18}
        regions={[]}
      />,
    );
    expect(screen.getByTestId("info-stat-cards")).toBeDefined();
    expect(screen.getByText("1.18%")).toBeDefined();
    expect(screen.getByText("Pixel diff")).toBeDefined();
    expect(screen.getByText("None")).toBeDefined(); // no regions → severity None
  });

  test("the pixel diff card shows the value it is given: a real 0 as 0.00%, none as an em dash", () => {
    const card = () =>
      screen.getByText("Pixel diff").previousElementSibling?.textContent;
    const { rerender } = render(
      <TestInfoSidebar canReview {...baseProps} pixelDiffPercent={0} />,
    );
    expect(card()).toBe("0.00%");
    rerender(
      <TestInfoSidebar canReview {...baseProps} pixelDiffPercent={null} />,
    );
    expect(card()).toBe("—");
  });

  const region = (id: string, severity: string): DiffRegion => ({
    id,
    severity,
    category: "image",
    bbox: { x: 0, y: 0, width: 10, height: 10 },
    description: "",
    source: "l1_pixel",
  });

  test.each([
    ["Breaking", "breaking", ["minor", "breaking", "cosmetic"]],
    ["Major", "major", ["major", "minor"]],
    ["Minor", "minor", ["minor", "none"]],
    ["Cosmetic", "cosmetic", ["cosmetic", "bogus"]],
    ["None", "none", []],
    ["None", "none", ["none", "none"]],
  ] as const)(
    "severity stat shows %s on the shared severity chip",
    (label, sev, severities) => {
      render(
        <TestInfoSidebar
          canReview
          {...baseProps}
          regions={severities.map((s, i) => region(`r${i}`, s))}
        />,
      );
      const stat = screen.getByText(label);
      for (const cls of SEVERITY_STYLE[sev].split(" ")) {
        expect(stat.classList.contains(cls), `${sev}: ${cls}`).toBe(true);
      }
    },
  );

  test("INFO tab shows test details / environment / execution + region list", () => {
    render(<TestInfoSidebar canReview {...baseProps} />);
    expect(screen.getByText("Pricing Page")).toBeDefined();
    expect(screen.getByText("1/2 Monthly Plans")).toBeDefined();
    expect(screen.getByText("Strict")).toBeDefined(); // match is capitalized
    expect(screen.getByText("Marketing Website")).toBeDefined();
    expect(screen.getByText("Chrome 131.0")).toBeDefined();
    expect(screen.getByText("1440x900")).toBeDefined();
    expect(screen.getByText("00:00:04")).toBeDefined();
    expect(screen.getByText("Mike Larson")).toBeDefined();
    expect(screen.getByTestId("region-list-panel")).toBeDefined();
  });

  test("null metadata values fall back to an em dash", () => {
    render(<TestInfoSidebar canReview {...baseProps} os={null} match={null} />);
    // OS (val) and Match (cap) both render "—"; nothing else is null.
    expect(screen.getAllByText("—").length).toBe(2);
  });

  test("COMMENTS tab embeds the comment editor and hides the region list", () => {
    render(<TestInfoSidebar canReview {...baseProps} />);
    fireEvent.click(screen.getByTestId("info-tab-comments"));
    expect(screen.getByTestId("comment-panel").textContent).toBe("embedded");
    expect(screen.queryByTestId("region-list-panel")).toBeNull();
  });

  test("is the rail's content: no landmark or fixed width of its own (InfoRail holds it)", () => {
    const { container } = render(<TestInfoSidebar canReview {...baseProps} />);
    expect(container.querySelector("aside")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(container.querySelector(".w-80")).toBeNull();
    // Hide details is the rail's: outside one, its place in the tab row is empty.
    expect(screen.queryByRole("button", { name: "Hide details" })).toBeNull();
  });

  test("its tab is the stored preference, and choosing one stores it", () => {
    useViewerPrefs.setState({
      prefs: { ...DEFAULT_VIEWER_PREFS, railTab: "history" },
    });
    render(<TestInfoSidebar canReview {...baseProps} />);
    const tab = (id: string) => screen.getByTestId(`info-tab-${id}`);
    expect(tab("history").getAttribute("aria-pressed")).toBe("true");
    expect(tab("info").getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("info-stat-cards")).toBeNull();

    fireEvent.click(tab("comments"));
    expect(useViewerPrefs.getState().prefs.railTab).toBe("comments");
    expect(tab("comments").getAttribute("aria-pressed")).toBe("true");
  });

  test("HISTORY tab explains itself when the checkpoint has no variation", () => {
    render(<TestInfoSidebar canReview {...baseProps} testVariationId={null} />);
    fireEvent.click(screen.getByTestId("info-tab-history"));
    expect(
      screen.getByText(/History will appear once a baseline/i),
    ).toBeDefined();
  });
});
