"use client";

import { Play, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  BATCHES_COMMANDS,
  BATCHES_LIST_ATTR,
  type BatchesCtx,
} from "./batches-commands";
import {
  NoBatchesMatch,
  NoBatchesYet,
  NothingNeedsReview,
} from "./empty-states";
import { StatusChips } from "./status-chips";
import { useUrlText } from "./use-url-text";

import {
  useCurrentProject,
  useProjectRole,
} from "@/app/(protected)/_components/current-project-provider";
import { NoCurrentProject } from "@/app/(protected)/_components/no-current-project";
import { Button } from "@/components/ui/button";
import { DisabledAwareButton } from "@/components/ui/disabled-aware-button";
import { Input } from "@/components/ui/input";
import { PageContainer } from "@/components/ui/page-container";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { useProjectEvents } from "@/hooks/useProjectEvents";
import { buildDisplayName, matchesBatchSearch } from "@/lib/build-display-name";
import { buildStatusMeta } from "@/lib/build-status-meta";
import { cn } from "@/lib/cn";
import { useCommandKeys, useCommands } from "@/lib/commands/registry";
import { useListCursor } from "@/lib/commands/use-list-cursor";
import { diffViewerHref } from "@/lib/diff-viewer-href";
import { formatBatchDateTime } from "@/lib/format";
import {
  batchHref,
  DEFAULT_REVIEW_STATUS,
  toBuildsListFilter,
  useReviewContext,
  type ReviewContext,
} from "@/lib/review-url";
import { can } from "@/lib/roles";
import { trpc, type RouterOutputs } from "@/lib/trpc";

type BuildRow = RouterOutputs["builds"]["list"]["items"][number];

/** The rows on screen while the list loads: skeletons, not rows. */
const NO_ROWS: BuildRow[] = [];

interface Props {
  /**
   * The review context the server parsed from the request's search params
   * (spec §3.3). The URL is the source of truth: a chip, the branch field or
   * the search writes it (through `useReviewContext`), and the server hands
   * the new context back.
   */
  context: ReviewContext;
}

/** The pages of the list loaded so far, for the filters they were loaded under. */
interface Paging {
  key: string;
  cursor: string | null;
  accumulated: BuildRow[];
}

const firstPage = (key: string): Paging => ({
  key,
  cursor: null,
  accumulated: [],
});

/**
 * How many batches Start reviewing looks through under a branch or a search:
 * one page of the filtered Needs review list. More than that reads "N+".
 */
const FILTERED_START_LIMIT = 100;

/**
 * Batches: the start of the review loop (spec §5.1). A full-width table of the
 * project's test-result batches, opening on the ones that need review. The
 * chips, the branch and the search live in the URL; "Start reviewing" opens the
 * first pending step of the newest batch that needs it, within the branch and
 * the search when either is set (Ruling R34); every empty state names a next
 * action.
 */
export function InboxPage({ context }: Props) {
  const { currentProjectId } = useCurrentProject();
  // Below Write (or with the role unknown) there is no reviewing to start.
  const canReview = can(useProjectRole(), "project:write");
  const router = useRouter();
  const utils = trpc.useUtils();
  const [, setContext] = useReviewContext();
  const branchListId = useId();
  const [starting, setStarting] = useState(false);

  // Search is client-side over the loaded rows; the branch is the API's exact
  // match. Both are typed into at once and written to the URL after a pause.
  const search = useUrlText(context.q, (q) => setContext({ q }));
  const branch = useUrlText(context.branch, (b) => setContext({ branch: b }));

  // What the list is loaded under: a change starts the pages over.
  const filterKey = `${context.status}|${context.branch ?? ""}`;
  const [paging, setPaging] = useState<Paging>(() => firstPage(filterKey));
  let page = paging;
  if (paging.key !== filterKey) {
    // Adjusting state while rendering: React re-renders at once, before paint.
    page = firstPage(filterKey);
    setPaging(page);
  }

  // Auto-refresh on build/run events for this project (ref-counted pool).
  useProjectEvents(currentProjectId ?? "");

  const list = trpc.builds.list.useQuery(
    {
      projectId: currentProjectId ?? "",
      ...toBuildsListFilter(context),
      cursor: page.cursor ?? undefined,
    },
    { enabled: !!currentProjectId },
  );
  // How many batches need review, project-wide: the badge's number.
  const pending = trpc.builds.pendingCount.useQuery(
    { projectId: currentProjectId ?? "" },
    { enabled: !!currentProjectId },
  );

  // Merge loaded pages (dedupe by id) — cursor pagination can overlap on a
  // page boundary when createdAt isn't strictly monotonic.
  const currentPage = list.data?.items;
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: BuildRow[] = [];
    for (const b of [...page.accumulated, ...(currentPage ?? [])]) {
      if (!seen.has(b.id)) {
        seen.add(b.id);
        out.push(b);
      }
    }
    return out;
  }, [page.accumulated, currentPage]);

  // The branches seen so far, to suggest in the branch field (it takes any).
  const [seenBranches, setSeenBranches] = useState<string[]>([]);
  useEffect(() => {
    setSeenBranches((prev) => {
      const next = new Set(prev);
      for (const b of items) if (b.branchName) next.add(b.branchName);
      if (context.branch) next.add(context.branch);
      return next.size === prev.length ? prev : [...next].sort();
    });
  }, [items, context.branch]);

  // Client-side search over the loaded rows (batch name / branch).
  const query = search.text.trim().toLowerCase();
  const rows = useMemo(
    () => (query ? items.filter((b) => matchesBatchSearch(b, query)) : items),
    [items, query],
  );

  // The keyboard cursor walks the rows on screen: none while the skeleton
  // stands in for them. A row is one Tab stop and the list a place the arrow
  // keys work in (spec §4.2, §6).
  const listRef = useRef<HTMLTableSectionElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const shownRows = list.isLoading ? NO_ROWS : rows;
  const cursor = useListCursor({ items: shownRows, listRef });

  /**
   * Where a row goes: its batch, only the status travelling (the Batches
   * page has no facets, the same as Start reviewing). The row's link, a
   * click on the row and the Open batch command all use it.
   */
  const rowHref = (b: BuildRow) =>
    batchHref(b.projectId, b.id, { status: context.status });
  const cursorRow = shownRows.find((b) => b.id === cursor.cursorId);

  // Start reviewing follows the branch and the search (Ruling R34, spec
  // §1.3): with either set it counts and opens the filtered Needs review
  // list, whatever chip is showing. Without them it is the project's count.
  const filtered = !!context.branch || query !== "";
  const filteredInput = {
    projectId: currentProjectId ?? "",
    needsReview: true,
    ...(context.branch ? { branch: context.branch } : {}),
    limit: FILTERED_START_LIMIT,
  };
  const filteredPending = trpc.builds.list.useQuery(filteredInput, {
    enabled: !!currentProjectId && filtered && canReview,
  });
  const filteredRows = useMemo(
    () =>
      (filteredPending.data?.items ?? []).filter(
        (b) => !query || matchesBatchSearch(b, query),
      ),
    [filteredPending.data, query],
  );

  // The list came back with nothing at all, whatever the search says.
  const serverEmpty = !!list.data && !list.isError && items.length === 0;
  // The newest batch in the project, filters aside: it tells "no batches at
  // all" from "none match", and is what an empty Needs review points at.
  const latest = trpc.builds.list.useQuery(
    { projectId: currentProjectId ?? "", limit: 1 },
    { enabled: !!currentProjectId && serverEmpty },
  );

  const loadMore = () => {
    if (!list.data?.nextCursor) return;
    setPaging({
      key: filterKey,
      cursor: list.data.nextCursor,
      accumulated: items,
    });
  };

  const clearFilters = () => {
    search.reset();
    branch.reset();
    // Back to the page's default view (the Needs review chip, no branch, no
    // search); if nothing is pending that shows its own empty state.
    setContext({
      status: DEFAULT_REVIEW_STATUS,
      branch: undefined,
      q: undefined,
    });
  };

  /** The batch Start reviewing opens under a branch or a search, fresh. */
  const firstFilteredBatch = async (): Promise<BuildRow | undefined> => {
    const fresh = await utils.builds.list.fetch(filteredInput);
    return fresh.items.find((b) => !query || matchesBatchSearch(b, query));
  };

  const startReviewing = async () => {
    if (!currentProjectId || starting) return;
    setStarting(true);
    try {
      // Filtered: the first pending step of the newest batch in the filtered
      // Needs review list, through a build-only `at`. Otherwise no `at`: the
      // first pending step of the newest batch needing review.
      const batch = filtered ? await firstFilteredBatch() : undefined;
      if (filtered && !batch) {
        toast.info("Nothing in these filters needs review.");
        void utils.builds.pendingCount.invalidate();
        void utils.builds.list.invalidate();
        return;
      }
      const next = await utils.review.next.fetch(
        batch
          ? { projectId: currentProjectId, at: { buildId: batch.id } }
          : { projectId: currentProjectId },
      );
      // A batch reviewed meanwhile answers with another batch's step, which
      // may be outside the filters: refresh instead of going there.
      if (next.target && (!batch || next.target.buildId === batch.id)) {
        router.push(
          diffViewerHref(
            currentProjectId,
            next.target.runId,
            next.target.checkpointId,
            // The Batches page has no facets: only the status travels.
            { status: context.status },
          ),
        );
      } else {
        // The count was stale: someone decided the last step meanwhile.
        toast.info(
          batch
            ? "That batch has nothing left to review."
            : "Nothing needs review.",
        );
        void utils.builds.pendingCount.invalidate();
        void utils.builds.list.invalidate();
      }
    } catch {
      toast.error("Couldn't open the next step. Try again.");
    } finally {
      setStarting(false);
    }
  };

  // The filtered list's own count when a branch or a search is set; "N+"
  // when it holds more batches than one page.
  const total = filtered
    ? filteredPending.data
      ? filteredRows.length
      : undefined
    : pending.data?.total;
  const totalLabel =
    filtered && filteredPending.data?.nextCursor ? `${total}+` : `${total}`;
  const countLoading = filtered ? filteredPending.isLoading : pending.isLoading;
  const startReason =
    total === 0
      ? filtered
        ? "Nothing in these filters needs review"
        : "Nothing needs review"
      : starting
        ? "Opening the first step…"
        : null;

  // Whether Start reviewing is available: the button and its key (`s`) are
  // one and the same.
  const startDisabled = countLoading || total === 0 || starting;
  const startKeys = useCommandKeys("batches.start");

  useCommands<BatchesCtx>("batches", BATCHES_COMMANDS, {
    rowCount: shownRows.length,
    next: cursor.next,
    prev: cursor.prev,
    first: cursor.first,
    last: cursor.last,
    canOpen: cursorRow !== undefined,
    open: () => {
      if (cursorRow) router.push(rowHref(cursorRow));
    },
    canStart: canReview && !!currentProjectId && !startDisabled,
    start: startReviewing,
    focusSearch: () => searchRef.current?.focus(),
    show: (status) => setContext({ status }),
  });

  if (!currentProjectId) return <NoCurrentProject />;

  // What the body shows when there is no row to show.
  const showTable = list.isLoading || rows.length > 0;
  const emptyBody = (() => {
    if (list.isError) {
      return (
        <div
          className="flex flex-col items-center gap-3 px-5 py-16 text-center"
          data-testid="inbox-error"
        >
          <p className="text-base font-medium text-fg">
            Couldn&apos;t load batches.
          </p>
          <Button variant="secondary" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      );
    }
    if (serverEmpty) {
      if (latest.isLoading) return <LoadingRows />;
      if (latest.data && latest.data.items.length === 0) {
        return <NoBatchesYet projectId={currentProjectId} />;
      }
      if (context.status === "needs-review" && !context.branch) {
        return (
          <NothingNeedsReview
            projectId={currentProjectId}
            latest={latest.data?.items[0]}
            onShowAll={() => setContext({ status: "all" })}
          />
        );
      }
    }
    return <NoBatchesMatch onClear={clearFilters} />;
  })();

  return (
    <PageContainer fullBleed>
      <div className="flex min-h-0 flex-1 flex-col gap-5 px-6 py-6">
        <PageHeader
          title="Batches"
          description="Test result batches across your project, starting with what needs review."
          actions={
            <>
              <Button
                variant="secondary"
                className="h-9 gap-2"
                onClick={() => {
                  void list.refetch();
                  void pending.refetch();
                }}
                disabled={list.isFetching}
                title="Refresh"
              >
                <RefreshCw
                  className={cn("h-4 w-4", list.isFetching && "animate-spin")}
                  aria-hidden
                />
                Refresh
              </Button>
              {canReview && (
                <DisabledAwareButton
                  variant="default"
                  testId="inbox-start-reviewing"
                  className="h-9 gap-2"
                  disabled={startDisabled}
                  reason={startReason}
                  ariaKeyShortcuts={startKeys.ariaKeyShortcuts}
                  title={
                    startKeys.titleSuffix
                      ? `Start reviewing${startKeys.titleSuffix}`
                      : undefined
                  }
                  onClick={() => void startReviewing()}
                >
                  <Play className="h-4 w-4" aria-hidden />
                  {total === undefined
                    ? "Start reviewing"
                    : `Start reviewing (${totalLabel})`}
                </DisabledAwareButton>
              )}
            </>
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusChips
            value={context.status}
            onChange={(status) => setContext({ status })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <Input
                type="text"
                list={branchListId}
                value={branch.text}
                onChange={(e) => branch.setText(e.target.value)}
                onBlur={branch.flush}
                onKeyDown={(e) => {
                  if (e.key === "Enter") branch.flush();
                }}
                maxLength={200}
                placeholder="Branch…"
                aria-label="Filter by branch"
                className="h-9 w-48 font-mono text-xs"
                data-testid="inbox-branch-input"
              />
              <datalist id={branchListId}>
                {seenBranches.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted"
                aria-hidden
              />
              <Input
                ref={searchRef}
                type="search"
                value={search.text}
                onChange={(e) => search.setText(e.target.value)}
                onBlur={search.flush}
                onKeyDown={(e) => {
                  if (e.key === "Enter") search.flush();
                }}
                maxLength={200}
                placeholder="Search batches…"
                aria-label="Search batches"
                className="h-9 w-56 pl-8"
                data-testid="inbox-search-input"
              />
            </div>
          </div>
        </div>

        <div
          id="inbox-batches-table"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-raised shadow-raised"
        >
          {/* scroll-pt-11: room for the sticky header (41px) above the first
              row a scroll can reach, so a row brought into view walking up is
              never under it. */}
          <div className="min-h-0 flex-1 overflow-auto scroll-pt-11">
            {showTable ? (
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-10 border-b border-edge bg-sunken text-2xs uppercase tracking-wide text-fg-muted">
                  <tr>
                    <th className="px-5 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium">Batch</th>
                    <th className="px-5 py-3 font-medium">Branch</th>
                    <th className="px-5 py-3 font-medium">Tests</th>
                    <th className="px-5 py-3 font-medium">Started</th>
                  </tr>
                </thead>
                <tbody
                  ref={listRef}
                  {...{ [BATCHES_LIST_ATTR]: "" }}
                  className="divide-y divide-edge-subtle"
                >
                  {list.isLoading
                    ? Array.from({ length: 8 }).map((_, i) => (
                        <tr key={i}>
                          <td className="px-5 py-3.5" colSpan={5}>
                            <Skeleton className="h-5 w-full" />
                          </td>
                        </tr>
                      ))
                    : rows.map((b) => {
                        const href = rowHref(b);
                        const meta = buildStatusMeta(b.aggregateStatus);
                        return (
                          <tr
                            key={b.id}
                            {...cursor.itemProps(b.id)}
                            onClick={() => router.push(href)}
                            className="group cursor-pointer transition-colors hover:bg-hover focus-ring focus-visible:-outline-offset-2"
                            data-testid={`inbox-batch-row-${b.id}`}
                          >
                            <td className="px-5 py-3.5 align-middle">
                              <span
                                className={cn(
                                  "inline-flex items-center rounded-md border px-2 py-1 text-xs font-medium",
                                  meta.pill,
                                )}
                              >
                                {meta.word}
                              </span>
                            </td>
                            <td className="px-5 py-3.5 align-middle">
                              {/* The row is the Tab stop and Enter opens it; the
                                  link stays a link (middle-click, new tab) and
                                  is read with the row. */}
                              <Link
                                href={href}
                                tabIndex={-1}
                                onClick={(e) => e.stopPropagation()}
                                className="font-medium text-fg transition-colors focus-ring group-hover:text-brand-text"
                              >
                                {buildDisplayName(b)}
                              </Link>
                            </td>
                            <td className="px-5 py-3.5 align-middle font-mono text-xs text-fg-muted">
                              {b.branchName ?? "—"}
                            </td>
                            <td className="px-5 py-3.5 align-middle tabular-nums text-fg-secondary">
                              {b.runCount}
                              {b.pendingCheckpoints > 0 && (
                                <span className="font-medium text-fg">
                                  {" · "}
                                  {b.pendingCheckpoints} pending
                                </span>
                              )}
                            </td>
                            <td className="px-5 py-3.5 align-middle whitespace-nowrap tabular-nums text-fg-muted">
                              {formatBatchDateTime(b.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </table>
            ) : (
              emptyBody
            )}
            {list.data?.nextCursor && !search.text.trim() && (
              <div className="flex justify-center border-t border-edge p-3">
                <Button
                  variant="secondary"
                  onClick={loadMore}
                  disabled={list.isFetching}
                >
                  Load more
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}

function LoadingRows() {
  return (
    <div className="flex flex-col gap-3 p-5" aria-hidden>
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-5 w-full" />
      ))}
    </div>
  );
}
