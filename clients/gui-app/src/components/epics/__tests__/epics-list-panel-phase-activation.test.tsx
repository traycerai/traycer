import "./stub-sweep-dialog-host-hooks";

vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: {}, chats: {} },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));

// The in-progress lift (`useInProgressHistoryItems`) backfills a running task
// no listed page carries through `epic.getTaskContexts`, which needs a host
// runtime this suite deliberately does not mount. Inert here: nothing is
// running in these fixtures, so the lift has nothing to lift either way.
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

const tabNavigationMocks = vi.hoisted(() => ({
  activateTabIntent: vi.fn(),
}));

// Only `activateTabIntent` is replaced with a spy so we can observe HOW the
// Phase row opens without changing the controller's real behavior; every
// other export (notably `tabNavigationController` and `openPhaseMigrationIntent`,
// used both by production and to build the expected call args below) stays
// the real implementation via `importActual`.
vi.mock("@/lib/tab-navigation", async () => {
  const actual = await vi.importActual<typeof import("@/lib/tab-navigation")>(
    "@/lib/tab-navigation",
  );
  return {
    ...actual,
    activateTabIntent: tabNavigationMocks.activateTabIntent,
  };
});

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { DEFAULT_HISTORY_SEARCH } from "@/lib/history-search";
import {
  __resetTabNavigationControllerForTesting,
  openPhaseMigrationIntent,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { flattenLayoutRefs, tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";

/**
 * F-phase: opening a legacy Phase row from the epics list must route through
 * the canonical activation boundary (`activateTabIntent` carrying an
 * `open-phase-migration` intent with `focus.migrationSource: "phase"`) instead of a raw
 * mutating navigate over a route builder - so a rejected phase navigation can
 * roll back to the tab the user actually started on, the same guarantee every
 * other opener in this boundary gets (see
 * `src/lib/tab-navigation/__tests__/navigation-envelope.test.ts`'s
 * "rejecting an open-epic-from-list navigation restores the genuine prior
 * tab").
 */

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const testState = vi.hoisted(() => ({
  items: [] as HistoryItem[],
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
}));

// The desktop scope bar names the host through the directory, which needs a
// runtime provider this fixture does not mount.
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: (params: UseHistoryQueryParams) => ({
    data: {
      items: testState.items,
      availableRepos: [],
      availableWorkspaces: [],
      totalCount: testState.items.length,
      facets: { repos: [], workspaces: [], ownershipScopes: [] },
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
    error: null,
    hostId: "host-test",
    refetch: testState.refetch,
    refetchOnScreen: () => Promise.resolve(),
    fetchNextPage: testState.fetchNextPage,
    hasNextPage: false,
    isFetchingNextPage: false,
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

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({ candidates: [], isError: false }),
}));

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: vi.fn() }),
  usePendingSetPinnedEpicIds: () => new Set<string>(),
}));

vi.mock("@/hooks/epic/use-epic-activity-status", () => ({
  useEpicActivityStatus: () => "idle" as const,
}));

// The session-import prompt row sits above the list and reads the same host
// runtime this file renders without. An unadvertised capability is what a host
// that predates session import reports, and it draws no row at all - which is
// the shape every assertion below already expects the panel to have.
vi.mock("@/hooks/session-import/use-session-import-available", () => ({
  useSessionImportAvailable: () => false,
}));

vi.mock("@/hooks/session-import/use-session-import-status-query", () => ({
  useSessionImportStatus: () => ({ data: undefined }),
}));

const PHASE_EPIC_ID = "phase-open-target";

function phaseHistoryItem(): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: "history-phase-open",
    epicId: PHASE_EPIC_ID,
    taskType: "phase",
    title: "Legacy phase row",
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
  };
}

function renderPanel() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicsListPanel
            variant="page"
            className={undefined}
            onSelectEpic={null}
            onOpenItem={null}
            routeSearch={null}
            historyNowMs={null}
            autoFocusSearch={false}
          />
        </TooltipProvider>
      </QueryClientProvider>
    ),
  });
  const tabEpicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-tab-route" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, tabEpicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

function seedCommittedLayout(args: {
  readonly items: ReadonlyArray<{
    readonly kind: "tab";
    readonly id: string;
    readonly ref: TabRef;
  }>;
  readonly activeItemId: string | null;
}): void {
  const layout = {
    version: 2 as const,
    items: args.items,
    activeItemId: args.activeItemId,
    systemTabs: { history: null, settings: null },
  };
  useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
}

describe("<EpicsListPanel /> Phase row activation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    testState.items = [phaseHistoryItem()];
    testState.refetch.mockReset();
    testState.fetchNextPage.mockReset();
    tabNavigationMocks.activateTabIntent.mockReset();
    queryClient.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    __resetTabNavigationControllerForTesting();
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    __resetTabNavigationControllerForTesting();
  });

  it('routes a Phase row click through activateTabIntent with an open-phase-migration intent carrying migrationSource: "phase"', async () => {
    renderPanel();

    fireEvent.click(
      await screen.findByRole("link", { name: /open task legacy phase row/i }),
    );

    await waitFor(() => {
      expect(tabNavigationMocks.activateTabIntent).toHaveBeenCalledTimes(1);
    });
    expect(tabNavigationMocks.activateTabIntent).toHaveBeenCalledWith(
      expect.any(Function),
      openPhaseMigrationIntent({
        phaseId: PHASE_EPIC_ID,
        name: "Legacy phase row",
        focus: {
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          migrationSource: "phase",
        },
      }),
      undefined,
    );
  });

  it("restores the prior tab when a rejected Phase-row migration navigation is rolled back", async () => {
    // A real prior tab, open before the phase-open attempt - drives the REAL
    // controller directly (bypassing the mocked `activateTabIntent` free
    // function above) via `tabNavigationController.activate`, exactly the
    // seam the Phase row itself calls in production.
    const priorTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-prior", "Prior");
    const priorRef: TabRef = { kind: "epic", id: priorTabId };
    seedCommittedLayout({
      items: [{ kind: "tab", id: tabItemId(priorRef), ref: priorRef }],
      activeItemId: tabItemId(priorRef),
    });

    const resolvers: Array<{
      readonly resolve: () => void;
      readonly reject: (error: Error) => void;
    }> = [];
    const asNavigate: UseNavigateResult<string> = ((
      _options: NavigateOptions,
    ) =>
      new Promise<void>((resolve, reject) => {
        resolvers.push({ resolve, reject });
      })) as UseNavigateResult<string>;

    tabNavigationController.activate(
      asNavigate,
      openPhaseMigrationIntent({
        phaseId: PHASE_EPIC_ID,
        name: "Legacy phase row",
        focus: {
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          migrationSource: "phase",
        },
      }),
      undefined,
    );

    // The freshly resolved phase-target epic is now selected - not the prior.
    expect(useTabsStore.getState().activeItemId).not.toBe(tabItemId(priorRef));

    const entry = resolvers[0];
    expect(entry, "expected a pending navigate to reject").toBeDefined();
    entry.reject(new Error("navigation cancelled"));

    // The rejection restores the true pre-command selection: the prior tab.
    // Waited on rather than drained with a fixed number of microtask ticks -
    // that encoded the controller's current `then` depth, so adding an await
    // anywhere in the rollback path would break this test for no real reason.
    await waitFor(() => {
      expect(useTabsStore.getState().activeItemId).toBe(tabItemId(priorRef));
    });
  });
});
