/**
 * Island-level tests for the /account/tokens surface. We render the client
 * components directly (CreateTokenDialog, DeleteTokenButton, TokensTable) and
 * mock the global fetch, mirroring the pattern from admin-members.test.tsx.
 *
 * The highest-stakes invariant under test is the show-once flow: the raw
 * `furan_pat_*` value must appear in the DOM exactly once, must be removed
 * from in-memory state when the dialog closes, and MUST NEVER be persisted
 * to localStorage / sessionStorage (spec D3.6).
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

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ apiGet }));

const routerRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: routerRefresh,
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

import { CreateTokenDialog } from "../src/app/(protected)/account/tokens/_components/create-token-dialog";
import { DeleteTokenButton } from "../src/app/(protected)/account/tokens/_components/delete-token-button";
import {
  expiry,
  lifetimeLabel,
  scopeLabel,
  type ProjectOption,
  type TokenRow,
} from "../src/app/(protected)/account/tokens/_components/token-grant";
import { TokensTable } from "../src/app/(protected)/account/tokens/_components/tokens-table";
import { loadTokenPage } from "../src/app/(protected)/account/tokens/_lib/load-token-page";
import { ApiKeysPanel } from "../src/app/(protected)/admin/(area)/api-keys/_components/api-keys-panel";

type FetchCall = { url: string; init?: RequestInit };

function setupFetch(
  handler?: (call: FetchCall) => Response | Promise<Response>,
): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });
    if (handler) return handler({ url, init });
    return new Response("{}", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return { calls };
}

const RAW_TOKEN = "furan_pat_test_abc123def456ghi789";

const DAY = 86_400_000;

/** A `GET /account/tokens` row: an unbound `sdk` token, 90 days to go. */
function tokenRow(over: Partial<TokenRow> & { id: string }): TokenRow {
  return {
    label: "CI",
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    lastUsedIp: null,
    scopes: ["sdk"],
    projectId: null,
    projectName: null,
    expiresAt: new Date(Date.now() + 90 * DAY).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  routerRefresh.mockReset();
  // Each test gets a fresh clipboard mock; some tests overwrite this.
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
    writable: true,
  });
  // Clear any storage leakage from prior tests.
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* jsdom may not implement; ignore */
  }
});

afterEach(() => {
  cleanup();
});

describe("TokensTable", () => {
  test("renders one row per token with label, created-at and last-used", () => {
    setupFetch();
    const now = new Date();
    const fiveMinAgo = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const twoHrAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const tokens = [
      tokenRow({
        id: "tok-1",
        label: "CI — main",
        createdAt: fiveMinAgo,
        lastUsedAt: twoHrAgo,
      }),
      tokenRow({
        id: "tok-2",
        label: "Laptop",
        createdAt: fiveMinAgo,
        lastUsedAt: null,
      }),
    ];
    render(<TokensTable initialTokens={tokens} />);

    expect(screen.getByTestId("token-row-tok-1")).toBeDefined();
    expect(screen.getByTestId("token-row-tok-2")).toBeDefined();
    expect(screen.getByText("CI — main")).toBeDefined();
    expect(screen.getByText("Laptop")).toBeDefined();
    // "Never" label for the never-used token
    const row2 = screen.getByTestId("token-row-tok-2");
    expect(row2.textContent).toContain("Never");
  });

  // The row highlights with bg-hover; a tile filled with the same token would
  // vanish into the row on hover, so it sits on the edge surface instead.
  test("row icon tile stays distinct from the row's hover fill", () => {
    setupFetch();
    render(<TokensTable initialTokens={[tokenRow({ id: "tok-1" })]} />);
    const tile = screen
      .getByTestId("token-row-tok-1")
      .querySelector("svg")!.parentElement!;
    expect(tile.classList.contains("bg-edge")).toBe(true);
    expect(tile.classList.contains("bg-hover")).toBe(false);
  });

  test("renders an empty state when there are no tokens", () => {
    setupFetch();
    render(<TokensTable initialTokens={[]} />);
    expect(screen.getByText(/no tokens yet/i)).toBeDefined();
    expect(
      screen.getByText(/Create an API token to authenticate/),
    ).toBeDefined();
  });

  test("calls them API tokens", () => {
    setupFetch();
    const { container } = render(<TokensTable initialTokens={[]} />);
    expect(screen.getByText("API tokens")).toBeDefined();
    expect(container.textContent).not.toMatch(/personal access token/i);
  });

  // ADR-064 step A: a token is NOT the account — it can't manage tokens or
  // reach admin features, so the page must not claim otherwise.
  test("states what a token can and can't do", () => {
    setupFetch();
    const { container } = render(<TokensTable initialTokens={[]} />);
    expect(container.textContent).toMatch(
      /can't manage tokens or use admin features/i,
    );
    expect(container.textContent).not.toMatch(/same access as your account/i);
  });
});

describe("ApiKeysPanel (admin)", () => {
  test("states that tokens can't manage tokens or use admin features", () => {
    setupFetch();
    const { container } = render(<ApiKeysPanel initialTokens={[]} />);
    expect(container.textContent).toMatch(
      /can't manage tokens or use admin features/i,
    );
  });

  test("calls them API tokens, created with Create token", () => {
    setupFetch();
    const { container } = render(<ApiKeysPanel initialTokens={[]} />);
    expect(screen.getByText("API Tokens")).toBeDefined();
    expect(screen.getByText("No API tokens yet")).toBeDefined();
    expect(screen.getByTestId("create-token-button").textContent?.trim()).toBe(
      "Create token",
    );
    expect(container.textContent).toContain(
      "Create a token and add it to your CI as FURAN_API_TOKEN",
    );
    expect(container.textContent).not.toMatch(/\bkeys?\b/i);
  });
});

describe("CreateTokenDialog", () => {
  test("submits the label and transitions to phase 2 with the raw token", async () => {
    const { calls } = setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-new",
            label: "CI — main",
            createdAt: new Date().toISOString(),
            token: RAW_TOKEN,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<CreateTokenDialog />);
    fireEvent.click(screen.getByTestId("create-token-button"));

    const labelInput = await screen.findByTestId("label-input");
    expect(screen.getByText("Create API token")).toBeDefined();
    fireEvent.input(labelInput, { target: { value: "CI — main" } });
    fireEvent.click(screen.getByTestId("submit-create-token"));

    // Phase 2: raw token revealed, and what to do with it next
    const display = await screen.findByTestId("raw-token-display");
    expect(display.textContent).toBe(RAW_TOKEN);
    expect(display.getAttribute("aria-label")).toBe("API token");
    expect(screen.getByTestId("token-next-step")).toBeDefined();

    const post = calls.find(
      (c) => c.url.endsWith("/account/tokens") && c.init?.method === "POST",
    );
    expect(post).toBeDefined();
    // No projects to choose from → unbound; the api's default lifetime.
    expect(JSON.parse(String(post!.init?.body))).toEqual({
      label: "CI — main",
      scopes: ["sdk"],
      projectId: null,
      expiresInDays: 90,
    });
  });

  test("close button is disabled until the acknowledge checkbox is checked", async () => {
    setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-new",
            label: "test",
            createdAt: new Date().toISOString(),
            token: RAW_TOKEN,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<CreateTokenDialog />);
    fireEvent.click(screen.getByTestId("create-token-button"));
    const labelInput = await screen.findByTestId("label-input");
    fireEvent.input(labelInput, { target: { value: "test" } });
    fireEvent.click(screen.getByTestId("submit-create-token"));

    const closeBtn = (await screen.findByTestId(
      "close-token-dialog",
    )) as HTMLButtonElement;
    expect(closeBtn.disabled).toBe(true);

    const checkbox = screen.getByTestId(
      "acknowledge-checkbox",
    ) as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(closeBtn.disabled).toBe(false);
  });

  test("copy button writes the raw token to navigator.clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-new",
            label: "test",
            createdAt: new Date().toISOString(),
            token: RAW_TOKEN,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<CreateTokenDialog />);
    fireEvent.click(screen.getByTestId("create-token-button"));
    const labelInput = await screen.findByTestId("label-input");
    fireEvent.input(labelInput, { target: { value: "test" } });
    fireEvent.click(screen.getByTestId("submit-create-token"));

    const copyBtn = await screen.findByTestId("copy-token-button");
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(RAW_TOKEN);
    });
  });

  test("does not persist the raw token in localStorage/sessionStorage", async () => {
    setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-new",
            label: "test",
            createdAt: new Date().toISOString(),
            token: RAW_TOKEN,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<CreateTokenDialog />);
    fireEvent.click(screen.getByTestId("create-token-button"));
    const labelInput = await screen.findByTestId("label-input");
    fireEvent.input(labelInput, { target: { value: "test" } });
    fireEvent.click(screen.getByTestId("submit-create-token"));

    // Wait for phase 2 to render so the token has been handled.
    await screen.findByTestId("raw-token-display");

    // Acknowledge + close the dialog.
    fireEvent.click(screen.getByTestId("acknowledge-checkbox"));
    fireEvent.click(screen.getByTestId("close-token-dialog"));

    // Scan all storage keys for any leakage of the raw PAT prefix.
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      expect(localStorage.getItem(key) ?? "").not.toMatch(/furan_pat_/);
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)!;
      expect(sessionStorage.getItem(key) ?? "").not.toMatch(/furan_pat_/);
    }

    // Also assert the raw token is no longer rendered in the DOM after close.
    expect(screen.queryByTestId("raw-token-display")).toBeNull();
  });
});

describe("DeleteTokenButton", () => {
  test("confirming the alert dialog DELETEs /account/tokens/:id", async () => {
    const { calls } = setupFetch(({ init }) => {
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("{}", { status: 200 });
    });

    const onDeleted = vi.fn();
    render(
      <DeleteTokenButton
        tokenId="tok-9"
        label="Old CI"
        onDeleted={onDeleted}
      />,
    );

    fireEvent.click(screen.getByTestId("delete-token-tok-9"));
    const confirm = await screen.findByTestId("delete-token-confirm-tok-9");
    fireEvent.click(confirm);

    await waitFor(() => {
      const del = calls.find((c) => c.init?.method === "DELETE");
      expect(del).toBeDefined();
      expect(del!.url).toMatch(/\/account\/tokens\/tok-9$/);
    });
    expect(onDeleted).toHaveBeenCalled();
  });
});

// ADR-064 step B: scopes, project binding, expiry and last use.
describe("token grant", () => {
  test("labels: scope, lifetime, expiry state", () => {
    expect(scopeLabel(["sdk"])).toBe("SDK & CI");
    expect(scopeLabel(["read"])).toBe("Read-only");
    expect(scopeLabel(["legacy"])).toBe("Legacy");
    expect(lifetimeLabel(30)).toBe("30 days");
    expect(lifetimeLabel(365)).toBe("1 year");

    const now = Date.UTC(2026, 10, 1);
    expect(expiry(null, now)).toEqual({
      state: "never",
      label: "Never expires",
    });
    expect(expiry(new Date(now - 1), now)).toEqual({
      state: "expired",
      label: "Expired",
    });
    expect(expiry(new Date(now + 3 * DAY), now)).toEqual({
      state: "soon",
      label: "Expires in 3 days",
    });
    expect(expiry(new Date(now + 90 * DAY), now).state).toBe("active");
  });

  test("the table shows access, project, expiry and where the token was last used", () => {
    setupFetch();
    render(
      <TokensTable
        initialTokens={[
          tokenRow({
            id: "bound",
            scopes: ["read"],
            projectId: "p-1",
            projectName: "storefront",
            lastUsedAt: new Date().toISOString(),
            lastUsedIp: "203.0.113.9",
          }),
          tokenRow({
            id: "expired",
            expiresAt: new Date(Date.now() - DAY).toISOString(),
          }),
        ]}
      />,
    );
    const bound = screen.getByTestId("token-row-bound");
    expect(bound.textContent).toContain("Read-only");
    expect(bound.textContent).toContain("storefront");
    expect(bound.textContent).toContain("from 203.0.113.9");
    const expired = screen.getByTestId("token-row-expired");
    expect(expired.textContent).toContain("SDK & CI");
    expect(expired.textContent).toContain("All my projects");
    expect(expired.textContent).toContain("Expired");
    expect(screen.queryByTestId("legacy-tokens-notice")).toBeNull();
  });

  test("legacy tokens get a notice with the date they stop working", () => {
    setupFetch();
    const expiresAt = new Date(Date.now() + 60 * DAY);
    render(
      <TokensTable
        initialTokens={[
          tokenRow({
            id: "old",
            scopes: ["legacy"],
            expiresAt: expiresAt.toISOString(),
          }),
        ]}
      />,
    );
    const notice = screen.getByTestId("legacy-tokens-notice");
    expect(notice.textContent).toMatch(
      /1 token was created before token scopes/,
    );
    expect(notice.textContent).toContain(
      expiresAt.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    );
    expect(screen.getByTestId("token-row-old").textContent).toContain("Legacy");
  });

  test("the admin key card shows the grant too", () => {
    setupFetch();
    const { container } = render(
      <ApiKeysPanel
        initialTokens={[
          tokenRow({
            id: "k-1",
            label: "nightly",
            projectId: "p-2",
            projectName: "checkout",
          }),
        ]}
      />,
    );
    expect(container.textContent).toContain("nightly");
    expect(container.textContent).toContain("SDK & CI");
    expect(container.textContent).toContain("checkout");
    expect(container.textContent).toMatch(/Expires /);
  });

  test("create: the first project is preselected; the summary names the grant", async () => {
    const expiresAt = new Date(Date.now() + 30 * DAY).toISOString();
    const { calls } = setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-new",
            label: "CI",
            createdAt: new Date().toISOString(),
            scopes: ["sdk"],
            projectId: "p-1",
            expiresAt,
            token: RAW_TOKEN,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(
      <CreateTokenDialog
        projects={[
          { id: "p-1", name: "storefront", viewerRole: "write" },
          { id: "p-2", name: "checkout", viewerRole: "write" },
        ]}
        policy={{
          lifetimeDays: [7, 30],
          defaultLifetimeDays: 30,
          allowNoExpiry: false,
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("create-token-button"));
    expect((await screen.findByTestId("project-trigger")).textContent).toBe(
      "storefront",
    );
    expect(screen.getByTestId("lifetime-trigger").textContent).toBe("30 days");
    fireEvent.input(screen.getByTestId("label-input"), {
      target: { value: "CI" },
    });
    fireEvent.click(screen.getByTestId("submit-create-token"));

    const summary = await screen.findByTestId("created-token-summary");
    expect(summary.textContent).toMatch(/^SDK & CI · storefront · Expires /);
    const post = calls.find(
      (c) => c.url.endsWith("/account/tokens") && c.init?.method === "POST",
    );
    expect(JSON.parse(String(post!.init?.body))).toEqual({
      label: "CI",
      scopes: ["sdk"],
      projectId: "p-1",
      expiresInDays: 30,
    });
  });

  test("create: the api's refusal message is shown", async () => {
    const { toast } = await import("sonner");
    setupFetch(({ url, init }) => {
      if (url.endsWith("/account/tokens") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            code: "expiry_too_long",
            message: "Tokens may last at most 30 days",
            statusCode: 400,
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });
    render(<CreateTokenDialog />);
    fireEvent.click(screen.getByTestId("create-token-button"));
    fireEvent.input(await screen.findByTestId("label-input"), {
      target: { value: "CI" },
    });
    fireEvent.click(screen.getByTestId("submit-create-token"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Tokens may last at most 30 days",
      );
    });
  });
});

// An `sdk` token needs Write on its project: the API answers 403 to one
// asked for with Read, so the dialog must not start there.
describe("CreateTokenDialog access by project role", () => {
  const PROJECTS: ProjectOption[] = [
    { id: "p-r", name: "viewed", viewerRole: "read" },
    { id: "p-w", name: "reviewed", viewerRole: "write" },
  ];
  const READ_NOTE = /You can only view viewed, so a token for it can only read/;

  async function open(projects: ProjectOption[]) {
    const { calls } = setupFetch();
    const user = userEvent.setup();
    render(<CreateTokenDialog projects={projects} />);
    await user.click(screen.getByTestId("create-token-button"));
    await screen.findByTestId("scope-trigger");
    const pick = async (trigger: string, option: RegExp) => {
      await user.click(screen.getByTestId(trigger));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    return {
      user,
      scope: () => screen.getByTestId("scope-trigger").textContent,
      pickProject: (name: RegExp) => pick("project-trigger", name),
      pickScope: (name: RegExp) => pick("scope-trigger", name),
      submit: async () => {
        await user.type(screen.getByTestId("label-input"), "CI");
        await user.click(screen.getByTestId("submit-create-token"));
        await waitFor(() => expect(calls).toHaveLength(1));
        return JSON.parse(String(calls[0]!.init?.body)) as {
          scopes: string[];
          projectId: string | null;
        };
      },
    };
  }

  test("a Read project starts read-only, says why, and is accepted as it is", async () => {
    const d = await open(PROJECTS);
    expect(d.scope()).toMatch(/^Read-only/);
    expect(screen.getByText(READ_NOTE)).toBeDefined();
    // The refused choice is there, switched off.
    await d.user.click(screen.getByTestId("scope-trigger"));
    const sdk = await screen.findByRole("option", { name: /^SDK/ });
    expect(sdk.getAttribute("aria-disabled")).toBe("true");
    await d.user.keyboard("{Escape}");
    expect(await d.submit()).toMatchObject({
      scopes: ["read"],
      projectId: "p-r",
    });
  });

  test("the access follows the project until it is picked", async () => {
    const d = await open(PROJECTS);
    await d.pickProject(/^reviewed/);
    expect(d.scope()).toMatch(/^SDK/);
    expect(screen.queryByText(READ_NOTE)).toBeNull();
    await d.pickProject(/^viewed/);
    expect(d.scope()).toMatch(/^Read-only/);

    // Picked: another project no longer changes it.
    await d.pickProject(/^reviewed/);
    await d.pickScope(/^Read-only/);
    await d.pickProject(/^All my projects/);
    expect(d.scope()).toMatch(/^Read-only/);
    await d.pickProject(/^reviewed/);
    expect(await d.submit()).toMatchObject({
      scopes: ["read"],
      projectId: "p-w",
    });
  });

  test("a picked SDK token is never sent for a project the API would refuse it on", async () => {
    const d = await open(PROJECTS);
    await d.pickProject(/^reviewed/);
    await d.pickScope(/^SDK/);
    await d.pickProject(/^viewed/);
    expect(d.scope()).toMatch(/^Read-only/);
    expect(screen.getByText(READ_NOTE)).toBeDefined();
    expect(await d.submit()).toMatchObject({
      scopes: ["read"],
      projectId: "p-r",
    });
  });

  test("a new dialog starts over: the last pick is forgotten", async () => {
    const d = await open([PROJECTS[1]!, PROJECTS[0]!]);
    await d.pickScope(/^Read-only/);
    await d.user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("scope-trigger")).toBeNull(),
    );
    await d.user.click(screen.getByTestId("create-token-button"));
    await screen.findByTestId("scope-trigger");
    expect(d.scope()).toMatch(/^SDK/);
  });

  test.each([
    ["Read on every project", ["read", "read"], /^Read-only/],
    ["Write on one of them", ["read", "write"], /^SDK/],
  ] as const)(
    "All my projects, with %s",
    async (_what, [first, second], expected) => {
      const d = await open([
        { id: "p-1", name: "one", viewerRole: first },
        { id: "p-2", name: "two", viewerRole: second },
      ]);
      await d.pickProject(/^All my projects/);
      expect(d.scope()).toMatch(expected);
    },
  );

  test("the page hands each project's role to the dialog", async () => {
    apiGet.mockImplementation((path: string) =>
      Promise.resolve({
        status: 200,
        data:
          path === "/projects"
            ? [{ id: "p-r", name: "viewed", viewerRole: "read", extra: 1 }]
            : path === "/account/tokens"
              ? []
              : null,
      }),
    );
    expect((await loadTokenPage()).projects).toEqual([
      { id: "p-r", name: "viewed", viewerRole: "read" },
    ]);
  });
});
