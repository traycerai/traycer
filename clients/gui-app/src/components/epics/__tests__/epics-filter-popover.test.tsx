/**
 * The Filter popover the split-slot chooser draws, driven through the real
 * `<PickerEpicsListPanel>`. The picker's search is private to it, so these
 * read what it hands the list query.
 */
import "./stub-sweep-dialog-host-hooks";
import { resetHistoryFilterSources } from "./history-filter-sources";

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PickerEpicsListPanel } from "@/components/epics/epics-list-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import type { HistorySearchState } from "@/lib/history-search";

const listed = vi.hoisted(() => ({
  search: null as HistorySearchState | null,
}));

vi.mock("@/hooks/home/use-history-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/home/use-history-query")>()),
  useHistoryQuery: (params: UseHistoryQueryParams) => {
    listed.search = params.search;
    return {
      data: {
        items: [],
        availableRepos: ["acme/web"],
        availableWorkspaces: [
          { hostId: "host-a", workspacePath: "/work/app" },
          { hostId: "host-b", workspacePath: "/work/app" },
        ],
        totalCount: 0,
        facets: null,
        worktreesByEpicId: new Map(),
        completeness: null,
        chatHostFilterUnsupported: false,
        filterUnsupported: null,
        hostRequiresCloudToList: false,
      },
      sort: params.search.sort,
      createdSortAvailable: true,
      isPending: false,
      isFetching: false,
      cloudPagePending: false,
      isCountPending: false,
      error: null,
      hostId: "host-a",
      refetch: () => Promise.resolve(),
      refetchOnScreen: () => Promise.resolve(),
      fetchNextPage: () => Promise.resolve(),
      hasNextPage: false,
      isFetchingNextPage: false,
    };
  },
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: () => ({
    tasksById: new Map(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  }),
}));

vi.mock("@/hooks/epic/use-epic-batch-delete-mutation", () => {
  const nothingInFlight = (): boolean => false;
  return {
    useEpicBatchDelete: () => ({ isPending: false, mutate: vi.fn() }),
    usePendingDeleteEpicIds: () => new Set<string>(),
    useIsEpicDeleteInFlight: nothingInFlight,
    useEpicDeleteInFlightReader: () => nothingInFlight,
    useEpicDeleteRequestUserId: () => () => "user-test",
    useEpicDeleteDestination: () => () => ({
      kind: "direct",
      hostId: "host-test",
    }),
  };
});

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: vi.fn() }),
  usePendingSetPinnedEpicIds: () => new Set<string>(),
}));

function renderPicker(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PickerEpicsListPanel
            className={undefined}
            onSelectEpic={() => undefined}
            onOpenItem={null}
            historyNowMs={1_700_000_000_000}
            autoFocusSearch={false}
          />
        </TooltipProvider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

async function openFilters(): Promise<{
  readonly user: UserEvent;
  readonly button: HTMLElement;
  readonly popover: HTMLElement;
}> {
  const user = userEvent.setup();
  renderPicker();
  const button = await screen.findByRole("button", { name: /^filter/i });
  await user.click(button);
  return {
    user,
    button,
    popover: await screen.findByTestId("epics-filter-popover"),
  };
}

beforeEach(() => {
  resetHistoryFilterSources();
  listed.search = null;
});

afterEach(cleanup);

describe("the picker's Filter popover", () => {
  it("narrows the list to a clicked repository", async () => {
    const { user, popover } = await openFilters();

    await user.click(
      within(popover).getByRole("checkbox", { name: "acme/web" }),
    );

    expect(listed.search?.repos).toEqual(["acme/web"]);
  });

  it("tells one folder path on two computers apart and filters by the clicked one", async () => {
    const { user, popover } = await openFilters();

    expect(
      within(popover).getByRole("checkbox", { name: /\/work\/app.*host-a/ }),
    ).toBeDefined();
    await user.click(
      within(popover).getByRole("checkbox", { name: /\/work\/app.*host-b/ }),
    );

    expect(listed.search?.workspaces).toEqual([
      { hostId: "host-b", workspacePath: "/work/app" },
    ]);
  });

  it("counts a picked Factory in the number on the Filter button", async () => {
    const { user, button, popover } = await openFilters();

    await user.click(
      within(popover).getByRole("checkbox", { name: "Factory" }),
    );
    expect(within(button).getByText("1")).toBeDefined();

    await user.click(
      within(popover).getByRole("checkbox", { name: "acme/web" }),
    );
    expect(within(button).getByText("2")).toBeDefined();
  });
});
