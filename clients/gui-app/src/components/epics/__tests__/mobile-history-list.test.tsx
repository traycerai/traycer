import "./stub-sweep-dialog-host-hooks";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import {
  findFactoryBadge,
  requireFactoryBadge,
} from "@/components/task-bots/__tests__/factory-badge-probe";
import {
  createTitleRequesterFixture,
  mountPoolServingWithHomeOffline,
  resetTitleRequesterFixture,
  signInTaskTitleTestUser,
  titleUpdateCalls,
  TITLE_TEST_USER_ID,
} from "@/lib/test-support/epic-title-requester-fixture";

vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: testState.notificationIndicatorsByEpicId, chats: {} },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));

vi.mock(
  "@/hooks/notifications/use-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-notification-indicators-query")
    >()),
    useNotificationIndicators: () => ({
      epics: testState.notificationIndicatorsByEpicId,
      chats: {},
    }),
  }),
);

const tabNavigationMocks = vi.hoisted(() => ({
  activateTabIntent: vi.fn(),
}));

// Only `activateTabIntent` is replaced with a spy so a Phase row's tap can be
// observed going through the canonical activation boundary rather than a raw
// route push; every other export (`openPhaseMigrationIntent`,
// `__resetTabNavigationControllerForTesting`, and everything else the render
// tree reaches) stays the real implementation via `importActual`.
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScopedEpicsListPanel } from "./scoped-panel-harness";
import type { EpicsListPanelVariant } from "@/components/epics/epics-list-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import type {
  ListTaskLight,
  ListTasksCompleteness,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { cloudRow } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
} from "@/lib/history-search";
import {
  __resetTabNavigationControllerForTesting,
  openPhaseMigrationIntent,
} from "@/lib/tab-navigation";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { TaskOrganization } from "@traycer/protocol/host/organization/schemas";
import type { OrganizationDialog } from "@/components/organization/organization-dialogs";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import { ownTaskLabel } from "@/__tests__/organization-label-fixtures";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

/**
 * The breakpoint `useIsMobileViewport()` reads is 768px - anything narrower
 * mounts `<MobileHistoryList>` in place of the desktop row chrome.
 */
const MOBILE_VIEWPORT_WIDTH = 375;
const DESKTOP_VIEWPORT_WIDTH = 1280;
const ORIGINAL_INNER_WIDTH = window.innerWidth;

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

interface DeleteEpicsMutationVariables {
  readonly ids: string[];
  readonly worktreeCleanup: {
    readonly candidates: ReadonlyArray<{
      readonly worktreePath: string;
      readonly ownerEpicIds: ReadonlyArray<string>;
    }>;
  } | null;
}

interface SetEpicPinnedVariables {
  // Mirrors production's dispatch-side host. Declared locally here, which is
  // exactly why the compile cannot flag a drift - the assertions below are the
  // only thing that can, and only if they name the key.
  readonly hostId: string | null;
  readonly epicId: string;
  readonly pinned: boolean;
}

/** What `useOrganization()` answers while a case has staged a context. */
interface StagedOrganization {
  readonly supported: boolean;
  readonly hostSupport: boolean | null;
  readonly userId: string | null;
  /**
   * The account's projection. A row's organization controls appear because
   * the account has an answer to put behind them, so a staged context that
   * carries no view is one that draws nothing.
   */
  readonly readView: () => OrganizationView | undefined;
  readonly subscribeView: (listener: () => void) => () => void;
  readonly openDialog: (dialog: OrganizationDialog) => void;
}

const testState = vi.hoisted(() => ({
  items: [] as HistoryItem[],
  completeness: null as ListTasksCompleteness | null,
  filterUnsupported: null as UnsupportedHistoryFilterReason | null,
  cloudPagePending: false,
  mutate: vi.fn<(variables: DeleteEpicsMutationVariables) => void>(),
  titleClient: null as HostClient<HostRpcRegistry> | null,
  setPinnedMutate: vi.fn<(variables: SetEpicPinnedVariables) => void>(),
  refetch: vi.fn<() => Promise<void>>(),
  fetchNextPage: vi.fn<() => void>(),
  /** Epics an agent is working on right now, per the agent-activity store. */
  workingEpicIds: new Set<string>() as ReadonlySet<string>,
  /** Notification indicator state per epic id for history-row marks. */
  notificationIndicatorsByEpicId: {} as SurfaceNotificationIndicators["epics"],
  notificationFeedMode: null as "local" | "cloud" | null,
  /** Rows `epic.getTaskContexts` can answer, keyed by epic id. */
  backfillTasks: new Map<string, ListTaskLight>(),
  /** The id lists the in-progress lift asked that batch about. */
  backfillIdCalls: [] as ReadonlyArray<string>[],
  /**
   * What `useOrganization()` answers. `null` is the no-provider reading every
   * case here predates, under which a row's organization dropdown is not
   * rendered at all - so only a case that stages a supported one sees it.
   */
  organization: null as StagedOrganization | null,
  /** What a row's organization chip opens, so a case reads the `canEdit` it asked for. */
  openOrganizationDialog: vi.fn<(dialog: OrganizationDialog) => void>(),
}));

vi.mock("@/hooks/organization/organization-context", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/organization/organization-context")
    >();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () => testState.organization,
    ...organizationViewHookOverrides(
      () => testState.organization?.readView(),
      actual.taskOrganization,
    ),
  };
});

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
      worktreesByEpicId: new Map<string, readonly WorktreeHostEntryV12[]>(),
      completeness: testState.completeness,
      filterUnsupported: testState.filterUnsupported,
    },
    sort: params.search.sort,
    createdSortAvailable: true,
    isPending: false,
    isFetching: false,
    error: null,
    hostId: testState.titleClient === null ? "host-test" : POOL_HOST_ID,
    refetch: testState.refetch,
    fetchNextPage: testState.fetchNextPage,
    hasNextPage: false,
    isFetchingNextPage: false,
    cloudPagePending: testState.cloudPagePending,
    currentUserId:
      testState.titleClient === null ? "user-test" : TITLE_TEST_USER_ID,
  }),
}));

// The in-progress lift's two inputs, mocked at their own boundaries so the
// real `useInProgressHistoryItems` / `withInProgressFirst` pair runs here: the
// store says WHICH epics are running, and the by-id batch answers the running
// epics no listed page carries.
vi.mock("@/stores/use-own-turn-epic-ids", () => ({
  useOwnTurnEpicIds: (): ReadonlySet<string> => testState.workingEpicIds,
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: (taskIds: ReadonlyArray<string>) => {
    testState.backfillIdCalls.push([...taskIds]);
    return {
      tasksById: new Map(
        taskIds.flatMap((taskId) => {
          const task = testState.backfillTasks.get(taskId);
          return task === undefined ? [] : [[taskId, task] as const];
        }),
      ),
      localHomedTaskIds: new Set<string>(),
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      refetchBatches: [],
    };
  },
}));

// Only the dispatch is replaced (it needs a host runtime this suite does not
// mount). The pending-delete readers stay REAL and read the `queryClient`'s
// mutation cache, so an in-flight delete is staged as a held `epic.batchDelete`.
vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
    >()),
    useEpicBatchDelete: () => ({
      isPending: false,
      mutate: testState.mutate,
    }),
  }),
);

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: [],
    isError: false,
  }),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () =>
      testState.titleClient === null
        ? null
        : {
            hostClient: testState.titleClient,
            hostId: POOL_HOST_ID,
            auth: null,
            directory: null,
          },
  };
});

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({
    mutate: testState.setPinnedMutate,
  }),
  usePendingSetPinnedEpicIds: () => new Set<string>(),
}));

// The panel binds a delete to the account it was chosen under, read by the
// real `useEpicDeleteRequestUserId` through `useHostClient()`, which throws
// without a host runtime (this suite mounts none). The delete itself is mocked
// above, so the stub only has to answer the identity.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const stubHostClient = {
    getRequestContextUserId: (): string =>
      testState.titleClient?.getRequestContextUserId() ?? "user-test",
  };
  return { ...actual, useHostClient: () => stubHostClient };
});

/**
 * `useEpicPinLocalHomeSupported` reads `useHostClient()`, which throws
 * outside a `<HostRuntimeProvider>` - absent in this file. Fixed at `false`:
 * every existing case here predates lane 9 item 5 and pins the pre-`@1.1`
 * reading (`local-home` permanently unavailable).
 */
vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useHistoryRowLocalHomePinSupported: () => false,
}));

function historyItem(overrides: Partial<HistoryItem>): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: "history-epic-1",
    epicId: "epic-from-history",
    taskType: "epic",
    title: "Open from landing",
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
    ...overrides,
  };
}

const LABEL = ownTaskLabel("Backend", "#445566");

/**
 * A signed-in account that takes organization edits, holding the label on
 * `labeledTaskIds`. The view is what the account answers, so it says the same
 * thing about those tasks as the rows' own `labeledOrganization` does.
 */
function supportedOrganization(
  labeledTaskIds: ReadonlyArray<string>,
): StagedOrganization {
  return {
    supported: true,
    hostSupport: true,
    userId: "user-test",
    readView: () => ({
      catalog: [],
      groups: { version: "1", groups: [], memberships: [] },
      appearances: [],
      taskLabels: Object.fromEntries(
        labeledTaskIds.map((taskId) => [
          taskId,
          { labels: [LABEL], removed: [] },
        ]),
      ),
      ready: true,
      authenticationRequired: false,
      pending: [],
      failures: [],
    }),
    subscribeView: () => () => undefined,
    openDialog: testState.openOrganizationDialog,
  };
}

/** A task with a label, so its row draws an organization chip. */
function labeledOrganization(taskId: string): TaskOrganization {
  return {
    labels: [LABEL],
    appearance: { taskId, version: "0", color: null, icon: null },
    group: null,
  };
}

/**
 * A row as `epic.getTaskContexts` hands it back - what the shared activity projection
 * backfills a running epic from when no listed page carries it.
 */
function backfillTask(overrides: {
  readonly id: string;
  readonly title: string;
  readonly updatedAtMs: number;
}): ListTaskLight {
  return {
    epic: {
      light: {
        id: overrides.id,
        title: overrides.title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: overrides.updatedAtMs,
        createdBy: "user-test",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned: false,
  };
}

function renderPanel(variant: EpicsListPanelVariant, initialEntry: string) {
  return renderPanelWithOpenItem(variant, initialEntry, null);
}

function renderPanelWithOpenItem(
  variant: EpicsListPanelVariant,
  initialEntry: string,
  onOpenItem: ((item: HistoryItem) => void) | null,
) {
  const rootRoute = createRootRoute({
    component: () => <RootOutlet />,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <ScopedEpicsListPanel
        initialScope="all"
        onScopeSpy={null}
        variant={variant}
        className={undefined}
        onSelectEpic={null}
        onOpenItem={onOpenItem}
        routeSearch={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    ),
  });
  const tabEpicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-tab-route" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, tabEpicRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

function RootOutlet(): ReactNode {
  const content = (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Outlet />
      </TooltipProvider>
    </QueryClientProvider>
  );
  return testState.notificationFeedMode === null ? (
    content
  ) : (
    <NotificationFeedModeContext.Provider
      value={testState.notificationFeedMode}
    >
      {content}
    </NotificationFeedModeContext.Provider>
  );
}

/**
 * A fixed pointer identity for every gesture dispatched in this file. Only
 * one touch pointer is ever live at a time in these scenarios, so a shared
 * constant is enough to keep `pointerdown` / `pointermove` / `pointerup`
 * addressing the same in-flight gesture.
 */
const TOUCH_POINTER_ID = 7;

function firePointerDown(el: Element, clientX: number, clientY: number): void {
  fireEvent.pointerDown(el, {
    pointerId: TOUCH_POINTER_ID,
    pointerType: "touch",
    isPrimary: true,
    clientX,
    clientY,
  });
}

function firePointerMove(el: Element, clientX: number, clientY: number): void {
  fireEvent.pointerMove(el, {
    pointerId: TOUCH_POINTER_ID,
    pointerType: "touch",
    isPrimary: true,
    clientX,
    clientY,
  });
}

function firePointerUp(el: Element, clientX: number, clientY: number): void {
  fireEvent.pointerUp(el, {
    pointerId: TOUCH_POINTER_ID,
    pointerType: "touch",
    isPrimary: true,
    clientX,
    clientY,
  });
}

/**
 * Drags a row card 80px left in one motion, well past the half-tray commit
 * distance for the default three-action tray (pin/rename/delete, 44px each -
 * 132px total, so a 66px commit threshold), and releases. A single move is
 * enough: the classifier and the commit rule both key off cumulative travel
 * from the gesture's start, not the number of intermediate samples.
 */
function openTrayByDrag(card: Element): void {
  firePointerDown(card, 300, 100);
  firePointerMove(card, 220, 100);
  firePointerUp(card, 220, 100);
}

/**
 * A touch point shaped to match what the production listeners read off a
 * real `Touch`: an `identifier` plus a coordinate pair.
 */
interface FakeTouchPoint {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

/**
 * jsdom implements `TouchEvent` but no usable `Touch`/`TouchList`
 * constructor, so a touch here is a plain `Event` wearing the one shape the
 * pull-to-refresh listeners read off it: a `touches` list indexable both by
 * `[]` and `.item()` (the real `TouchList` shape).
 */
function makeTouchList(
  points: ReadonlyArray<FakeTouchPoint>,
): ReadonlyArray<FakeTouchPoint> & {
  item(index: number): FakeTouchPoint | null;
} {
  return Object.assign([...points], {
    item: (index: number): FakeTouchPoint | null => points[index] ?? null,
  });
}

function fireTouchStart(
  target: Element,
  touches: ReadonlyArray<FakeTouchPoint>,
): void {
  const event = new Event("touchstart", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", {
    value: makeTouchList(touches),
    configurable: true,
  });
  target.dispatchEvent(event);
}

function fireTouchMove(
  target: Element,
  touches: ReadonlyArray<FakeTouchPoint>,
): void {
  const event = new Event("touchmove", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", {
    value: makeTouchList(touches),
    configurable: true,
  });
  target.dispatchEvent(event);
}

function fireTouchEnd(target: Element): void {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
}

function fireTouchCancel(target: Element): void {
  const event = new Event("touchcancel", { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
}

describe("<MobileHistoryList /> (via <EpicsListPanel /> at a mobile viewport)", () => {
  beforeEach(() => {
    __resetAgentActivityStoreForTests();
    useCloudNotificationsStore.getState().reset();
    testState.notificationFeedMode = null;
    setViewportWidth(MOBILE_VIEWPORT_WIDTH);
    window.localStorage.clear();
    testState.items = [historyItem({})];
    testState.completeness = null;
    testState.filterUnsupported = null;
    testState.cloudPagePending = false;
    testState.mutate.mockReset();
    testState.titleClient = null;
    testState.setPinnedMutate.mockReset();
    testState.fetchNextPage.mockReset();
    testState.refetch.mockReset();
    testState.refetch.mockResolvedValue(undefined);
    testState.workingEpicIds = new Set<string>();
    testState.notificationIndicatorsByEpicId = {};
    testState.backfillTasks = new Map<string, ListTaskLight>();
    testState.backfillIdCalls = [];
    testState.organization = null;
    testState.openOrganizationDialog.mockReset();
    tabNavigationMocks.activateTabIntent.mockReset();
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    // Pin is a cloud CAPABILITY. The store defaults to `signed-out`, under
    // which the tray's pin action is admitted but unavailable, and the
    // assertions below would pass against a disabled control.
    useAuthStore.setState({ status: "signed-in" });
    queryClient.clear();
  });

  afterEach(() => {
    cleanup();
    useCloudNotificationsStore.getState().reset();
    if (testState.titleClient !== null) resetTitleRequesterFixture();
    // Module-scope store: a staged status outlives this file in the worker.
    useAuthStore.setState({ status: "signed-out" });
    vi.useRealTimers();
    setViewportWidth(ORIGINAL_INNER_WIDTH);
    document.body.innerHTML = "";
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });

  // Recent uses the shared durable/optimistic activity projection on every
  // surface. Missing turn rows are fetched together; listed rows are not.
  describe("optimistic activity ordering", () => {
    it("puts a turn-active task no listed page carries at the top", async () => {
      testState.items = [
        historyItem({ id: "a", epicId: "a", title: "listed one" }),
        historyItem({ id: "b", epicId: "b", title: "listed two" }),
      ];
      testState.workingEpicIds = new Set(["z"]);
      testState.backfillTasks = new Map([
        ["z", backfillTask({ id: "z", title: "running", updatedAtMs: 1 })],
      ]);
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");

      expect(cards.length).toBe(3);
      expect(cards[0]?.textContent).toContain("running");
      expect(testState.backfillIdCalls.at(-1)).toEqual(["z"]);
    });

    it("moves a listed turn-active task to the top without duplicating it", async () => {
      testState.items = [
        historyItem({ id: "a", epicId: "a", title: "listed one" }),
        historyItem({ id: "b", epicId: "b", title: "listed two" }),
        historyItem({ id: "c", epicId: "c", title: "running" }),
      ];
      testState.workingEpicIds = new Set(["c"]);
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");

      expect(cards.length).toBe(3);
      expect(cards[0]?.textContent).toContain("running");
      expect(
        cards.filter((card) => card.textContent.includes("running")).length,
      ).toBe(1);
      expect(testState.backfillIdCalls.at(-1)).not.toContain("c");
    });

    it("leaves the order alone while a search is active", async () => {
      testState.items = [
        historyItem({ id: "a", epicId: "a", title: "best match" }),
        historyItem({ id: "c", epicId: "c", title: "running" }),
      ];
      testState.workingEpicIds = new Set(["c"]);
      useHistorySearchStore.setState({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, { query: "match" }),
      });
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");

      expect(cards.length).toBe(2);
      expect(cards[0]?.textContent).toContain("best match");
      expect(cards[1]?.textContent).toContain("running");
      expect(testState.backfillIdCalls.at(-1)).toEqual([]);
    });

    it("uses the same activity ordering on desktop", async () => {
      setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
      testState.items = [
        historyItem({ id: "a", epicId: "a", title: "listed one" }),
        historyItem({ id: "c", epicId: "c", title: "running" }),
      ];
      testState.workingEpicIds = new Set(["c"]);
      renderPanel("page", "/");
      const rows = await screen.findAllByTestId("epics-list-row-card");

      expect(rows[0]?.textContent).toContain("running");
      expect(testState.backfillIdCalls.at(-1)).not.toContain("c");
    });
  });

  describe("swipe tray", () => {
    it("opens the tray on a leftward drag well past half the tray width", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      openTrayByDrag(card);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");
    });

    it("stays closed on a leftward drag of only a few px", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      firePointerDown(card, 300, 100);
      firePointerMove(card, 297, 100);
      firePointerUp(card, 297, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    // The single-sided design: right belongs to the shell's nav-drawer edge
    // gesture, so a rightward drag must never reveal the tray, however far it
    // travels. `classifyDirectionalIntent`'s counter-direction arm fails this
    // outright at 10px, well before any commit distance is even evaluated -
    // this case is a pure distance check with no timing dependency.
    it("stays closed on a rightward drag of any distance", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      firePointerDown(card, 300, 100);
      firePointerMove(card, 380, 100);
      firePointerUp(card, 380, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    // The edge guard in `withinEdgeZone` only reads `clientX` on an OPEN tray
    // - a closed one's forward direction is leftward, so a rightward drag
    // fails `classifyDirectionalIntent`'s counter-direction arm the same way
    // it does starting anywhere else on the row. Pinned as its own case
    // because it starts inside the strip the open-tray guard below tests
    // against, so a regression that widened the guard to the closed state
    // would still be caught here.
    it("stays closed on a rightward drag starting inside the reserved edge zone", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      firePointerDown(card, 10, 100);
      firePointerMove(card, 90, 100);
      firePointerUp(card, 90, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    it("stays closed on a vertical drag", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      firePointerDown(card, 300, 100);
      firePointerMove(card, 300, 160);
      firePointerUp(card, 300, 160);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    it("closes the first row's tray when a second row's tray opens", async () => {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");
      expect(cards).toHaveLength(2);

      openTrayByDrag(cards[0]);
      const rows = screen.getAllByTestId("epics-list-row");
      expect(rows[0].getAttribute("data-tray-open")).toBe("true");
      expect(rows[1].getAttribute("data-tray-open")).toBeNull();

      openTrayByDrag(cards[1]);
      const rowsAfter = screen.getAllByTestId("epics-list-row");
      expect(rowsAfter[0].getAttribute("data-tray-open")).toBeNull();
      expect(rowsAfter[1].getAttribute("data-tray-open")).toBe("true");
    });

    it("closes an open tray when the list scrolls", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      fireEvent.scroll(screen.getByTestId("mobile-history-scroller"));

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    // Once the tray is open the recognizer's forward direction flips to
    // rightward, so putting the tray away is a second, independent drag - not
    // the leftward one reversing. 80px clears half the 132px tray by distance
    // alone, the same margin `openTrayByDrag` uses for the leftward case, so
    // this needs no control over event timing. The origin, `clientX: 220`, is
    // deliberate: it sits outside the nav-drawer's edge strip (the strip is
    // `[0, 32]` at the jsdom-default zero safe-area inset), so this is the
    // contrasting case to the in-strip one below - the row is free to claim
    // this drag.
    it("closes an already-open tray on a rightward drag past half the tray width", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      firePointerDown(card, 220, 100);
      firePointerMove(card, 300, 100);
      firePointerUp(card, 300, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    // The row sits under `touch-action: pan-y`, not `pan-x`, so nothing
    // upstream stands a shell recognizer down when a close-swipe starts
    // inside the reserved strip - the row has to yield instead.
    // `withinEdgeZone` does that at `onPointerDown`: a touch starting at
    // `clientX: 10`, inside `[0, 32]` at the jsdom-default zero safe-area
    // inset, is never tracked, so the tray stays open however far past its
    // commit distance the drag travels.
    it("leaves an open tray open on a rightward close-swipe starting inside the reserved edge zone", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      firePointerDown(card, 10, 100);
      firePointerMove(card, 90, 100);
      firePointerUp(card, 90, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");
    });

    // Nothing is pointer-captured until a drag ACTIVATES, so a touch that goes
    // down on the card, moves a little without declaring an axis, and then
    // ends somewhere the card never sees a `pointerup` or `pointercancel` for,
    // leaves its tracker resident in `trackingRef`. Touch pointer ids are
    // reused between contacts, so a later contact carrying the same id would
    // match that stale tracker by id alone and inherit its start coordinates
    // instead of getting a fresh one - which is how a touch landing inside the
    // nav-drawer strip could still end up driving the row. `onPointerDown`
    // clears the tracker before the edge-zone check runs, precisely so the
    // yielded contact never gets a chance to claim it.
    //
    // The drag target here (400, not the sibling case's 90) is deliberate: the
    // stale tracker's start (300, outside the strip - a tracker only survives
    // a contact the edge-zone gate let through) has to still be far enough
    // from the release point that a row using it as its anchor would clear the
    // half-tray commit distance, or the exploit this case pins would go
    // unnoticed even while it silently mis-captured the pointer.
    it("yields the drawer strip even when a prior undecided pointer left its tracker resident", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      // Undecided: starts outside the strip, moves a few px - under the 15px
      // activation distance - and is never released on the card.
      firePointerDown(card, 300, 100);
      firePointerMove(card, 305, 100);

      // A fresh contact reusing the same pointer id (every gesture in this
      // file shares `TOUCH_POINTER_ID`), landing inside the strip.
      firePointerDown(card, 10, 100);
      firePointerMove(card, 400, 100);
      firePointerUp(card, 400, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");
    });

    // A rightward drag this short never clears `classifyDirectionalIntent`'s
    // 15px activation distance, so the drag never declares itself and the
    // tray's open state is left exactly where it was - a pure distance check,
    // like the closed-state "few px" case above.
    it("leaves an already-open tray open on a rightward drag of only a few px", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      firePointerDown(card, 220, 100);
      firePointerMove(card, 223, 100);
      firePointerUp(card, 223, 100);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");
    });
  });

  describe("tray actions", () => {
    it("opens the shared confirm dialog on delete, without deleting immediately", async () => {
      renderPanel("page", "/");

      fireEvent.click(await screen.findByTestId("epics-list-row-tray-delete"));

      expect(await screen.findByTestId("delete-tasks-dialog")).not.toBeNull();
      expect(testState.mutate).not.toHaveBeenCalled();
    });

    it("calls the set-pinned mutation with the flipped pin state", async () => {
      renderPanel("page", "/");

      fireEvent.click(await screen.findByTestId("epics-list-row-tray-pin"));

      expect(testState.setPinnedMutate).toHaveBeenCalledWith({
        epicId: "epic-from-history",
        pinned: true,
        isLocalHome: false,
        hostId: null,
      });
    });

    it("keeps the local-home pin action unavailable and does not mutate", async () => {
      testState.items = [
        historyItem({
          title: "Local only epic",
          isLocalHome: true,
        }),
      ];
      renderPanel("page", "/");

      const pin = await screen.findByRole("button", {
        name: "Pinning Local only epic needs a newer Traycer host",
      });
      expect(pin.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(pin);

      expect(testState.setPinnedMutate).not.toHaveBeenCalled();
    });

    it("keeps the preserved-orphan pin action unavailable and does not mutate", async () => {
      testState.items = [
        historyItem({
          title: "Orphaned epic",
          isPreservedOrphan: true,
        }),
      ];
      renderPanel("page", "/");

      const pin = await screen.findByRole("button", {
        name: "Pinning Orphaned epic is unavailable; the task was deleted and only its unsynced edits remain",
      });
      expect(pin.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(pin);

      expect(testState.setPinnedMutate).not.toHaveBeenCalled();
    });

    it("reveals the inline title input on rename", async () => {
      renderPanel("page", "/");

      fireEvent.click(await screen.findByTestId("epics-list-row-tray-rename"));

      expect(
        await screen.findByTestId("epics-list-row-title-input"),
      ).not.toBeNull();
    });

    it("submits an inline rename from the mobile History row", async () => {
      const { client, messenger } = createTitleRequesterFixture();
      testState.titleClient = client;
      testState.items = [historyItem({ listedByPeerId: POOL_HOST_ID })];
      signInTaskTitleTestUser();
      mountPoolServingWithHomeOffline();
      renderPanel("page", "/");

      fireEvent.click(await screen.findByTestId("epics-list-row-tray-rename"));
      const input = await screen.findByTestId("epics-list-row-title-input");
      fireEvent.change(input, {
        target: { value: "Edited on mobile History" },
      });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => {
        expect(titleUpdateCalls(messenger)).toEqual([
          {
            hostId: POOL_HOST_ID,
            epicId: "epic-from-history",
            title: "Edited on mobile History",
          },
        ]);
      });
    });
  });

  describe("unavailable and pending cloud page", () => {
    it("does not declare the account empty when the cloud page is unavailable", async () => {
      testState.items = [];
      testState.completeness = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "present",
        sort: "loaded-union",
      };
      renderPanel("page", "/");

      const unavailable = await screen.findByTestId("epics-list-unavailable");
      expect(unavailable).not.toBeNull();
      expect(screen.queryByTestId("epics-list-empty")).toBeNull();
      expect(unavailable.getAttribute("data-remedy")).toBe("retry");
    });

    it("offers sign-in instead of a dead Retry when the session is unverified", async () => {
      testState.items = [];
      testState.completeness = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "none",
        sort: "server",
      };
      useAuthStore.setState({ status: "unverified" });
      renderPanel("page", "/");

      const unavailable = await screen.findByTestId("epics-list-unavailable");
      expect(unavailable.getAttribute("data-remedy")).toBe("sign-in");
      expect(screen.queryByTestId("epics-list-unavailable-retry")).toBeNull();
      expect(unavailable.textContent).toMatch(/once it is/i);
      expect(unavailable.textContent).not.toMatch(/sign in again/i);
      expect(screen.queryByTestId("epics-list-empty")).toBeNull();
    });

    it("renders the rows with the reduced-coverage line, naming no cloud or device, when the cloud page is unavailable", async () => {
      testState.items = [
        historyItem({ id: "history-local", epicId: "local", title: "Local" }),
      ];
      testState.completeness = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "present",
        sort: "loaded-union",
      };
      renderPanel("page", "/");

      const rows = await screen.findByTestId("epics-list-rows");
      expect(rows.textContent).toContain("Local");
      // The serving tier did not answer, so the host's rows alone are on
      // screen: the list says some may be missing, never where rows came from.
      expect(screen.getByRole("status").textContent).toBe(
        "Some tasks may be missing from this list.",
      );
      // Scoped to the list body's own container rather than the whole
      // document: unrelated chrome (a filter chip label, for example) could
      // otherwise fail this assertion for a reason that has nothing to do
      // with the row or empty-state copy under test.
      const listBody = rows.closest("section");
      expect(listBody).not.toBeNull();
      expect(listBody?.textContent ?? "").not.toMatch(/cloud/i);
      expect(listBody?.textContent ?? "").not.toMatch(/device/i);
    });

    it("does not call a filtered result empty when the listing was unavailable", async () => {
      testState.items = [];
      testState.completeness = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "suppressed-unprovable-filter",
        sort: "server",
      };
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, query: "missing" },
      });
      renderPanel("page", "/");

      expect(
        await screen.findByTestId("epics-list-unavailable"),
      ).not.toBeNull();
      expect(screen.queryByTestId("epics-list-empty")).toBeNull();
      expect(screen.queryByTestId("epics-list-filtered-empty")).toBeNull();
    });

    it("shows the explicit cloud-pending state when local storage is empty", async () => {
      testState.items = [];
      testState.cloudPagePending = true;
      renderPanel("page", "/");

      expect(screen.queryByTestId("epics-list-empty")).toBeNull();
      expect(await screen.findByTestId("epics-list-loading")).not.toBeNull();
    });
  });

  describe("tap and long press", () => {
    it("opens the task on a plain tap", async () => {
      const onOpenItem = vi.fn();
      renderPanelWithOpenItem("page", "/", onOpenItem);

      fireEvent.click(
        await screen.findByRole("link", {
          name: "Open task Open from landing",
        }),
      );

      expect(onOpenItem).toHaveBeenCalledWith(testState.items[0]);
    });

    // A Phase row's overlay is a router `Link` exactly like an Epic row's, so
    // a raw click on it pushes straight to the epic route by itself. Only the
    // canonical activation boundary carries the migration intent, so a Phase
    // tap has to go through it rather than through the Link's own
    // navigation - this observes `activateTabIntent` firing with an
    // `open-phase-migration` intent, and the router never having moved off
    // its starting location on its own.
    it("routes a tap on a phase row through the phase migration activation path, not a raw router navigation", async () => {
      testState.items = [
        historyItem({
          id: "history-phase-1",
          epicId: "phase-target",
          taskType: "phase",
          title: "Legacy phase row",
        }),
      ];
      const router = renderPanel("page", "/");

      fireEvent.click(
        await screen.findByRole("link", { name: "Open task Legacy phase row" }),
      );

      expect(tabNavigationMocks.activateTabIntent).toHaveBeenCalledTimes(1);
      expect(tabNavigationMocks.activateTabIntent).toHaveBeenCalledWith(
        expect.any(Function),
        openPhaseMigrationIntent({
          phaseId: "phase-target",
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
      expect(router.state.location.pathname).toBe("/");
    });

    it("closes an open tray on tap instead of opening the task", async () => {
      const onOpenItem = vi.fn();
      renderPanelWithOpenItem("page", "/", onOpenItem);
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      // A fresh, stationary press-and-release: distinct from the drag that
      // opened the tray, so neither recognizer has anything to swallow and
      // the row's own tap-while-open rule is what decides.
      firePointerDown(card, 300, 100);
      firePointerUp(card, 300, 100);
      fireEvent.click(
        screen.getByRole("link", { name: "Open task Open from landing" }),
      );

      expect(onOpenItem).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    it("enters selection mode on a stationary 450ms hold, and swallows the trailing click", async () => {
      const onOpenItem = vi.fn();
      renderPanelWithOpenItem("page", "/", onOpenItem);
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 100);
      // Selection mode swaps the overlay from a `Link` to a toggle button, so
      // the trailing click this case is about lands there.
      fireEvent.click(
        screen.getByRole("button", {
          name: "Toggle selection for Open from landing",
        }),
      );

      const checkbox = screen.getByTestId("epics-list-row-select");
      expect(checkbox.getAttribute("aria-checked")).toBe("true");
      expect(onOpenItem).not.toHaveBeenCalled();
    });

    it("does not enter selection mode when the press moves past the hold's slop before 450ms", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      firePointerMove(card, 300, 112);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 112);

      expect(screen.queryByTestId("epics-list-row-select")).toBeNull();
    });
  });

  describe("a Task whose deletion is in flight", () => {
    function seedDeletingAndLiveRows(): void {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
    }

    function cardTitled(title: string): HTMLElement {
      const card = screen
        .getAllByTestId("epics-list-row-card")
        .find((el) => el.textContent.includes(title));
      if (card === undefined) throw new Error(`expected a row card: ${title}`);
      return card;
    }

    it("shows the delete in progress on its row only", async () => {
      seedDeletingAndLiveRows();
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findAllByTestId("epics-list-row-card");

      const deleting = cardTitled("Open from landing");
      const live = cardTitled("Second history item");

      expect(deleting.getAttribute("data-deleting")).toBe("true");
      expect(deleting.getAttribute("aria-busy")).toBe("true");
      expect(
        within(deleting).getByRole("status", {
          name: "Deleting Open from landing",
        }),
      ).not.toBeNull();
      expect(live.getAttribute("data-deleting")).toBeNull();
      expect(within(live).queryByTestId("epics-list-row-deleting")).toBeNull();
    });

    it("does not call onOpen on a tap", async () => {
      const onOpenItem = vi.fn();
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanelWithOpenItem("page", "/", onOpenItem);

      fireEvent.click(
        await screen.findByRole("link", {
          name: "Open task Open from landing",
        }),
      );

      expect(onOpenItem).not.toHaveBeenCalled();
      expect(tabNavigationMocks.activateTabIntent).not.toHaveBeenCalled();
    });

    it("does not mount the action tray, and a swipe reveals nothing", async () => {
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      expect(screen.queryByTestId("epics-list-row-tray-delete")).toBeNull();
      expect(screen.queryByTestId("epics-list-row-tray-pin")).toBeNull();
      expect(screen.queryByTestId("epics-list-row-tray-rename")).toBeNull();

      openTrayByDrag(card);

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBeNull();
    });

    it("offers no organization dropdown, and keeps the other rows' controls", async () => {
      seedDeletingAndLiveRows();
      testState.organization = supportedOrganization([]);
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findAllByTestId("epics-list-row-card");

      const deleting = cardTitled("Open from landing");
      const live = cardTitled("Second history item");

      expect(
        within(live).queryByRole("button", {
          name: "Organize Second history item",
        }),
      ).not.toBeNull();
      expect(
        within(deleting).queryByRole("button", {
          name: "Organize Open from landing",
        }),
      ).toBeNull();
      // The neighbour's tray is mounted, so the deleting row's absence of one
      // is the row's own decision rather than a page that has no trays.
      expect(screen.getAllByTestId("epics-list-row-tray-delete")).toHaveLength(
        1,
      );
    });

    it("takes the destination off its open link, so the browser has nothing to open or drag", async () => {
      seedDeletingAndLiveRows();
      const held = holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      const deletingLink = await screen.findByRole("link", {
        name: "Open task Open from landing",
      });
      const liveLink = screen.getByRole("link", {
        name: "Open task Second history item",
      });

      // The real router `Link`: a disabled one renders no `href`, and the row
      // stays a keyboard stop because `tabindex` is stated on it.
      expect(deletingLink.hasAttribute("href")).toBe(false);
      expect(deletingLink.getAttribute("aria-disabled")).toBe("true");
      expect(deletingLink.getAttribute("tabindex")).toBe("0");
      // The neighbour is the control: the same page does render a destination.
      expect(liveLink.getAttribute("href")).toContain("/epics/epic-two/");
      expect(liveLink.hasAttribute("aria-disabled")).toBe(false);
      expect(liveLink.hasAttribute("tabindex")).toBe(false);

      await act(async () => {
        await held.settle();
      });

      await waitFor(() => {
        expect(
          screen
            .getByRole("link", { name: "Open task Open from landing" })
            .getAttribute("href"),
        ).toContain("/epics/epic-from-history/");
      });
      const settledLink = screen.getByRole("link", {
        name: "Open task Open from landing",
      });
      expect(settledLink.hasAttribute("aria-disabled")).toBe(false);
      expect(settledLink.hasAttribute("tabindex")).toBe(false);
    });

    it("opens its organization chip read-only, and a live row's editable, until the delete settles", async () => {
      testState.organization = supportedOrganization([
        "epic-from-history",
        "epic-two",
      ]);
      testState.items = [
        historyItem({ organization: labeledOrganization("epic-from-history") }),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
          organization: labeledOrganization("epic-two"),
        }),
      ];
      const held = holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findAllByTestId("epics-list-row-card");
      const chipOf = (title: string): HTMLElement =>
        within(cardTitled(title)).getByRole("button", {
          name: /^Task organization/,
        });

      fireEvent.click(chipOf("Second history item"));
      expect(testState.openOrganizationDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-two",
        canEdit: true,
      });

      fireEvent.click(chipOf("Open from landing"));
      expect(testState.openOrganizationDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-from-history",
        canEdit: false,
      });
      expect(testState.openOrganizationDialog).toHaveBeenCalledTimes(2);

      await act(async () => {
        await held.settle();
      });

      await waitFor(() => {
        expect(screen.queryByTestId("epics-list-row-deleting")).toBeNull();
      });
      fireEvent.click(chipOf("Open from landing"));
      expect(testState.openOrganizationDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-from-history",
        canEdit: true,
      });
    });

    it("does not enter selection mode on a long press", async () => {
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 100);

      expect(screen.queryByTestId("epics-list-row-select")).toBeNull();
    });

    it("returns the row to normal once the delete settles", async () => {
      const onOpenItem = vi.fn();
      const held = holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanelWithOpenItem("page", "/", onOpenItem);
      await screen.findByTestId("epics-list-row-deleting");

      await act(async () => {
        await held.settle();
      });

      await waitFor(() => {
        expect(screen.queryByTestId("epics-list-row-deleting")).toBeNull();
      });
      expect(
        screen.getByTestId("epics-list-row-card").getAttribute("data-deleting"),
      ).toBeNull();
      expect(screen.getByTestId("epics-list-row-tray-delete")).not.toBeNull();
      fireEvent.click(
        screen.getByRole("link", { name: "Open task Open from landing" }),
      );
      expect(onOpenItem).toHaveBeenCalledTimes(1);
    });
  });

  describe("selection checkbox", () => {
    it("toggles the row's selection when its select checkbox is clicked, without opening the task", async () => {
      const onOpenItem = vi.fn();
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
      renderPanelWithOpenItem("page", "/", onOpenItem);
      const cards = await screen.findAllByTestId("epics-list-row-card");
      const secondCard = cards.find((card) =>
        card.textContent.includes("Second history item"),
      );
      if (secondCard === undefined)
        throw new Error("second row was not rendered");

      // Long-press the second row to enter selection mode; the first row's
      // checkbox starts unselected, so clicking it below is the toggle under
      // test rather than a re-toggle of the row the hold already selected.
      vi.useFakeTimers();
      firePointerDown(secondCard, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(secondCard, 300, 100);

      const checkbox = screen.getByRole("checkbox", {
        name: "Select Open from landing",
      });
      expect(checkbox.getAttribute("aria-checked")).toBe("false");

      fireEvent.click(checkbox);

      expect(checkbox.getAttribute("aria-checked")).toBe("true");
      // The checkbox and the card's overlay are disjoint subtrees, so a click
      // on the checkbox has no bubbling path to the overlay's own activation
      // handler - this is the double-fire guard.
      expect(onOpenItem).not.toHaveBeenCalled();
    });

    it("disables the select checkbox for a row the user may not delete, and a click on it does not toggle selection", async () => {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-viewer",
          epicId: "epic-viewer",
          title: "Viewer only row",
          permissionRole: null,
        }),
      ];
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");
      const firstCard = cards.find((card) =>
        card.textContent.includes("Open from landing"),
      );
      if (firstCard === undefined)
        throw new Error("first row was not rendered");

      // Long-press the first, deletable row to enter selection mode - a
      // viewer-only row's own long press is disabled, since a row nobody may
      // select has nothing to hold into selection mode.
      vi.useFakeTimers();
      firePointerDown(firstCard, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(firstCard, 300, 100);

      const viewerCheckbox = screen.getByRole("checkbox", {
        name: "Select Viewer only row",
      });
      expect(viewerCheckbox.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(viewerCheckbox);

      expect(viewerCheckbox.getAttribute("aria-checked")).toBe("false");
    });
  });

  describe("selection mode versus the swipe tray", () => {
    // The tray is a sibling parked behind the row card, concealed only by the
    // card's own opaque background - so anything that makes the card
    // translucent shows the tray through it, with no drag involved at all. A
    // long press enters selection mode with the pressed row already checked,
    // and a checked row's card carries its own tint, which makes this the one
    // path into the mode where that could happen. A few px of drift is
    // included because a hold rarely lands perfectly still, and it stays
    // under the hold's own 6px slop so the press still completes.
    it("enters selection mode from a long-press with slight drift, with the tray absent and the card untranslated", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      firePointerMove(card, 303, 103);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 303, 103);

      const row = screen.getByTestId("epics-list-row");
      expect(within(row).queryByTestId("epics-list-row-tray")).toBeNull();
      expect(
        screen
          .getByTestId("epics-list-row-select")
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(screen.getByTestId("epics-list-row-card").style.transform).toBe(
        "translate3d(-0px, 0, 0)",
      );
    });

    it("hides an already-open tray when a long-press on the same row enters selection mode", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");
      openTrayByDrag(card);
      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 100);

      const row = screen.getByTestId("epics-list-row");
      expect(within(row).queryByTestId("epics-list-row-tray")).toBeNull();
      expect(
        screen
          .getByTestId("epics-list-row-select")
          .getAttribute("aria-checked"),
      ).toBe("true");
    });

    // Selection mode is one boolean shared by the whole list, not a per-row
    // flag the pressed row alone flips, so a tray left open on a row the
    // gesture never touched still has to go.
    it("hides another row's open tray when a long-press elsewhere enters selection mode", async () => {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");
      openTrayByDrag(cards[0]);
      expect(
        screen
          .getAllByTestId("epics-list-row")[0]
          .getAttribute("data-tray-open"),
      ).toBe("true");

      vi.useFakeTimers();
      firePointerDown(cards[1], 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(cards[1], 300, 100);

      const rows = screen.getAllByTestId("epics-list-row");
      expect(within(rows[0]).queryByTestId("epics-list-row-tray")).toBeNull();
      expect(within(rows[1]).queryByTestId("epics-list-row-tray")).toBeNull();
      expect(
        screen
          .getAllByTestId("epics-list-row-select")[1]
          .getAttribute("aria-checked"),
      ).toBe("true");
    });

    it("does not open the tray on a leftward drag past the commit distance while in selection mode, and leaves the card untranslated", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 100);
      expect(
        screen
          .getByTestId("epics-list-row-select")
          .getAttribute("aria-checked"),
      ).toBe("true");

      openTrayByDrag(screen.getByTestId("epics-list-row-card"));

      const row = screen.getByTestId("epics-list-row");
      expect(within(row).queryByTestId("epics-list-row-tray")).toBeNull();
      expect(screen.getByTestId("epics-list-row-card").style.transform).toBe(
        "translate3d(-0px, 0, 0)",
      );
    });

    it("restores the swipe once selection mode is cancelled", async () => {
      renderPanel("page", "/");
      const card = await screen.findByTestId("epics-list-row-card");

      vi.useFakeTimers();
      firePointerDown(card, 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(card, 300, 100);
      expect(
        screen
          .getByTestId("epics-list-row-select")
          .getAttribute("aria-checked"),
      ).toBe("true");

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByTestId("epics-list-row-select")).toBeNull();

      openTrayByDrag(screen.getByTestId("epics-list-row-card"));

      expect(
        screen.getByTestId("epics-list-row").getAttribute("data-tray-open"),
      ).toBe("true");
    });

    // A tracker is created on `pointerdown` and only ever cleared by a FRESH
    // contact landing on that same row's card - `onPointerDown` says so
    // explicitly. A long press on a different row enters selection mode
    // without ever touching the first row's card, so its tracker survives the
    // stand-down untouched, still carrying the pointerdown it was built from.
    // The recognizer must reject that tracker on identity once selection mode
    // has come and gone, not merely refuse it while disabled - otherwise the
    // same tracker matches again by `pointerId` once re-enabled, and a finger
    // that was only ever resting on the row would resume travel measured from
    // an origin the row last believed in before a mode it never took part in.
    it("rejects a contact that was already down when selection mode came and went", async () => {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");

      // The first row's pointer goes down and is left resting - no pointerup,
      // no pointercancel - so whatever tracker this creates is still resident
      // when the next thing happens.
      firePointerDown(cards[0], 300, 100);

      // Selection mode is entered by a long press on the OTHER row, the same
      // route the cross-row tray case above uses. This never issues a new
      // contact on the first row's card, so the first row's tracker is not
      // the one being cleared here.
      vi.useFakeTimers();
      firePointerDown(cards[1], 300, 100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(460);
      });
      vi.useRealTimers();
      firePointerUp(cards[1], 300, 100);
      expect(
        screen
          .getAllByTestId("epics-list-row-select")[1]
          .getAttribute("aria-checked"),
      ).toBe("true");

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByTestId("epics-list-row-select")).toBeNull();

      // The same pointer id now moves on the first row's card, travelling far
      // enough - measured from the pointerdown issued before selection mode
      // ever started - to clear the tray's commit distance if that origin
      // were honored.
      const cardsAfterCancel = screen.getAllByTestId("epics-list-row-card");
      firePointerMove(cardsAfterCancel[0], 220, 100);
      firePointerUp(cardsAfterCancel[0], 220, 100);

      // The tray element stays mounted at rest once selection mode has been
      // left - only `isTrayOpen` governs whether it is revealed - so the
      // regression this pins is read off `data-tray-open`, the same attribute
      // every other swipe case in this file asserts against.
      const rows = screen.getAllByTestId("epics-list-row");
      expect(rows[0].getAttribute("data-tray-open")).toBeNull();
    });
  });

  describe("pull to refresh", () => {
    // The trigger compares raw finger travel against `PULL_TRIGGER_PX`, not
    // the damped surface distance the user sees - the two diverge fast, and
    // reading the threshold off the damped value would need roughly double
    // the raw travel to fire. Two moves: the first (30px) clears the
    // classifier's 15px activation distance without yet reaching the
    // trigger, and the second lands raw travel exactly on it.
    it("refetches on a raw downward travel of 64px, the trigger threshold", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 130 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 164 }]);
      fireTouchEnd(scroller);

      expect(testState.refetch).toHaveBeenCalledTimes(1);
    });

    it("does not refetch a raw downward travel of 63px, just under the trigger threshold", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 130 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 163 }]);
      fireTouchEnd(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
    });

    it("does not refetch on a downward drag that stops short of the trigger threshold", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      // 40px of raw travel, short of the 64px trigger.
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 140 }]);
      fireTouchEnd(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
    });

    it("does not refetch an armed pull ended by touchcancel", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 400 }]);
      fireTouchCancel(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
    });

    // A second finger landing mid-pull hands the gesture to `cancel()`, the
    // same unwind path `touchcancel` and effect cleanup use - never
    // `startRefresh`. Asserting the transform, not just the missing refetch,
    // is what catches a surface left translated with nothing left to release
    // it.
    it("cancels an armed pull when a second finger touches down, stranding no translate", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 400 }]);
      fireTouchStart(scroller, [
        { identifier: 1, clientX: 100, clientY: 400 },
        { identifier: 2, clientX: 200, clientY: 400 },
      ]);
      fireTouchEnd(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
      expect(scroller.style.transform).toBe("translate3d(0, 0px, 0)");
    });

    it("does not refetch a downward drag when the list is scrolled away from its top", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");
      scroller.scrollTop = 50;

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 400 }]);
      fireTouchEnd(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
    });

    it("does not refetch a downward drag while a text input is focused", async () => {
      renderPanel("page", "/");
      const scroller = await screen.findByTestId("mobile-history-scroller");
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      fireTouchStart(scroller, [{ identifier: 1, clientX: 100, clientY: 100 }]);
      fireTouchMove(scroller, [{ identifier: 1, clientX: 100, clientY: 400 }]);
      fireTouchEnd(scroller);

      expect(testState.refetch).not.toHaveBeenCalled();
    });
  });

  describe("row provenance", () => {
    it("renders the preserved-orphan provenance glyph with an export-oriented label", async () => {
      testState.items = [
        historyItem({
          title: "Orphaned epic",
          isPreservedOrphan: true,
        }),
      ];
      renderPanel("page", "/");

      const glyph = await screen.findByTestId(
        "epics-list-row-provenance-preserved-orphan-epic-from-history",
      );
      expect(glyph.getAttribute("aria-label")).toMatch(/export/i);
    });

    it("renders the local-only provenance glyph for a local-home row", async () => {
      testState.items = [
        historyItem({
          title: "Local only epic",
          isLocalHome: true,
        }),
      ];
      renderPanel("page", "/");

      expect(
        await screen.findByTestId(
          "epics-list-row-provenance-local-only-epic-from-history",
        ),
      ).not.toBeNull();
    });

    it("renders the local-only provenance label as text after the timestamp for a local-home row", async () => {
      testState.items = [
        historyItem({
          title: "Local only epic",
          isLocalHome: true,
        }),
      ];
      renderPanel("page", "/");

      const label = await screen.findByTestId(
        "epics-list-row-provenance-label-local-only",
      );
      expect(label.textContent).toBe("· Not synced");
      expect(label.className).toMatch(/\bshrink-0\b/);
      expect(label.closest(".truncate")).toBeNull();

      const metadataLine = label.parentElement;
      if (metadataLine === null) {
        throw new Error("expected the provenance label to have a parent");
      }
      expect(metadataLine.className).toMatch(/\bflex\b/);

      const timestamp = label.previousElementSibling;
      if (timestamp === null) {
        throw new Error("expected a preceding timestamp sibling span");
      }
      expect(timestamp.className).toMatch(/\btruncate\b/);
      expect(timestamp.textContent).toMatch(/^activity/);
    });

    it("renders the preserved-orphan provenance label with a destructive tint", async () => {
      testState.items = [
        historyItem({
          title: "Orphaned epic",
          isPreservedOrphan: true,
        }),
      ];
      renderPanel("page", "/");

      const label = await screen.findByTestId(
        "epics-list-row-provenance-label-preserved-orphan",
      );
      expect(label.textContent).toBe("· Deleted, edits kept");
      expect(label.className).toMatch(/text-destructive/);
      expect(label.className).toMatch(/\bshrink-0\b/);
      expect(label.closest(".truncate")).toBeNull();

      const metadataLine = label.parentElement;
      if (metadataLine === null) {
        throw new Error("expected the provenance label to have a parent");
      }
      expect(metadataLine.className).toMatch(/\bflex\b/);

      const timestamp = label.previousElementSibling;
      if (timestamp === null) {
        throw new Error("expected a preceding timestamp sibling span");
      }
      expect(timestamp.className).toMatch(/\btruncate\b/);
      expect(timestamp.textContent).toMatch(/^activity/);
    });

    it("renders neither provenance label for an ordinary row carrying no marker", async () => {
      renderPanel("page", "/");

      await screen.findByTestId("epics-list-row-card");
      expect(
        screen.queryByTestId("epics-list-row-provenance-label-local-only"),
      ).toBeNull();
      expect(
        screen.queryByTestId(
          "epics-list-row-provenance-label-preserved-orphan",
        ),
      ).toBeNull();
    });
  });

  describe("scope bar stays desktop-only", () => {
    it("shows no scope control and keeps the top chrome and task-only search on a phone", async () => {
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);
      renderPanel("page", "/");

      const input = await screen.findByRole("searchbox", {
        name: "Search tasks",
      });
      expect(input).not.toBeNull();
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryByRole("tab")).toBeNull();
      expect(
        screen.queryByRole("region", { name: /^Agent matches/ }),
      ).toBeNull();
      const chrome = screen.getByTestId("panel-chrome-bar");
      expect(
        within(chrome).getByRole("button", { name: "Refresh tasks" }),
      ).not.toBeNull();
      expect(
        within(chrome).getByRole("button", { name: "Select history items" }),
      ).not.toBeNull();
    });
  });

  describe("desktop untouched", () => {
    it("keeps the desktop row chrome at a desktop viewport width", async () => {
      setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
      renderPanel("page", "/");

      expect(await screen.findByTestId("epics-list-row-pin")).not.toBeNull();
      expect(screen.getByTestId("epics-list-row-delete")).not.toBeNull();
      expect(screen.queryByTestId("epics-list-row-tray")).toBeNull();
    });
  });

  describe("oldest sort timestamp", () => {
    it.each([
      ["phone", MOBILE_VIEWPORT_WIDTH],
      ["desktop", DESKTOP_VIEWPORT_WIDTH],
    ] as const)(
      "shows the updated timestamp on %s rows",
      async (_label, width) => {
        setViewportWidth(width);
        testState.items = [
          historyItem({
            recentAtMs: 1_700_000_100_000,
            recentLabel: "just now",
            updatedLabel: "about 2 hours ago",
          }),
        ];
        useHistorySearchStore.setState({
          search: { ...DEFAULT_HISTORY_SEARCH, sort: "oldest" },
        });

        renderPanel("page", "/");

        expect(
          await screen.findByText("updated about 2 hours ago"),
        ).not.toBeNull();
        expect(screen.queryByText("activity just now")).toBeNull();
      },
    );
  });

  describe("factory badge leading icon", () => {
    function rowForTitle(title: string): HTMLElement {
      const row = screen
        .getAllByTestId("epics-list-row")
        .find((el) => el.textContent.includes(title));
      if (row === undefined) throw new Error(`expected row for ${title}`);
      return row;
    }

    it("renders coloured and unset FactoryBadge on idle factories without Layers", async () => {
      testState.items = [
        historyItem({
          id: "history-factory-green",
          epicId: "factory-green",
          title: "Release Bot",
          kind: "factory",
          badgeColor: "green",
        }),
        historyItem({
          id: "history-factory-unset",
          epicId: "factory-unset",
          title: "Unset Bot",
          kind: "factory",
          badgeColor: null,
        }),
      ];
      renderPanel("page", "/");

      await screen.findByText("Release Bot");
      const greenRow = rowForTitle("Release Bot");
      const unsetRow = rowForTitle("Unset Bot");

      expect(requireFactoryBadge(greenRow).fill).toBe("#3fa66a");
      expect(greenRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(greenRow.querySelector('[role="status"]')).toBeNull();

      expect(requireFactoryBadge(unsetRow).fill).toBe("#7d8582");
      expect(unsetRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(unsetRow.querySelector('[role="status"]')).toBeNull();
    });

    it("keeps the FactoryBadge before the title and puts active marks after it", async () => {
      testState.items = [
        historyItem({
          id: "history-factory-running",
          epicId: "factory-running",
          title: "Running Bot",
          kind: "factory",
          badgeColor: "amber",
        }),
        historyItem({
          id: "history-factory-failed",
          epicId: "factory-failed",
          title: "Failed Bot",
          kind: "factory",
          badgeColor: "blue",
        }),
      ];
      __setAgentActivityStateForTests(
        { "factory-running": { working: ["agent"], turn: ["agent"] } },
        "local",
        "connected",
      );
      testState.notificationIndicatorsByEpicId = {
        "factory-failed": {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
        },
      };
      renderPanel("page", "/");

      const runningTitle = await screen.findByText("Running Bot");
      const runningRow = rowForTitle("Running Bot");
      const runningStatus = within(runningRow).getByTestId("side-tab-meter");
      const runningBadge = requireFactoryBadge(runningRow);
      expect(runningBadge.fill).toBe("#e0873f");
      expect(runningRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(
        runningBadge.svg.compareDocumentPosition(runningTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        runningTitle.compareDocumentPosition(runningStatus) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const failedTitle = screen.getByText("Failed Bot");
      const failedRow = rowForTitle("Failed Bot");
      const failedStatus = within(failedRow).getByTestId(
        "epics-list-row-failed-ping",
      );
      const failedBadge = requireFactoryBadge(failedRow);
      expect(failedBadge.fill).toBe("#3f82e0");
      expect(failedRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(
        failedBadge.svg.compareDocumentPosition(failedTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        failedTitle.compareDocumentPosition(failedStatus) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("keeps ordinary tasks free of Layers and leading activity glyphs on mobile History", async () => {
      testState.items = [
        historyItem({
          id: "history-idle-task",
          epicId: "idle-task",
          title: "Plain idle",
          kind: "task",
          badgeColor: null,
        }),
        historyItem({
          id: "history-busy-task",
          epicId: "busy-task",
          title: "Plain busy",
          kind: "task",
          badgeColor: null,
        }),
      ];
      __setAgentActivityStateForTests(
        { "busy-task": { working: ["agent"], turn: ["agent"] } },
        "local",
        "connected",
      );
      renderPanel("page", "/");

      await screen.findByText("Plain idle");
      const idleRow = rowForTitle("Plain idle");
      const busyRow = rowForTitle("Plain busy");

      expect(idleRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(findFactoryBadge(idleRow)).toBeNull();
      expect(within(idleRow).queryByTestId("epics-list-row-marks")).toBeNull();

      expect(within(busyRow).getByTestId("side-tab-meter")).not.toBeNull();
      expect(busyRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(findFactoryBadge(busyRow)).toBeNull();
    });

    it("marks an unread task title and exposes the unread word to assistive technology", async () => {
      testState.notificationIndicatorsByEpicId = {
        "epic-from-history": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
        },
      };
      renderPanel("page", "/");

      const title = await screen.findByText("Open from landing");
      expect(title.className).toContain("font-bold");
      expect(
        within(rowForTitle("Open from landing")).queryByText(", unread"),
      ).toBeNull();
    });

    it("describes unread state and both counts on the link, selection overlay and checkbox", async () => {
      testState.notificationFeedMode = "cloud";
      testState.notificationIndicatorsByEpicId = {
        "epic-from-history": {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
        },
      };
      const prompts = [
        cloudRow({
          entryId: "approval-one",
          at: 1_700_000_000_000,
          epicId: "epic-from-history",
          entry: { kind: "approval.requested", agentTitle: "First asks" },
        }),
        cloudRow({
          entryId: "approval-two",
          at: 1_700_000_000_001,
          epicId: "epic-from-history",
          entry: { kind: "approval.requested", agentTitle: "Second asks" },
        }),
      ];
      useCloudNotificationsStore.getState().applySnapshot({
        rows: prompts,
        summary: {
          totalCount: prompts.length,
          unreadCount: prompts.length,
          attentionCount: prompts.length,
        },
        version: 1,
      });
      act(() => {
        useCloudNotificationsStore.setState({ connectionState: "connected" });
      });
      renderPanel("page", "/");

      const link = await screen.findByRole("link", {
        name: "Open task Open from landing",
      });
      const descriptionOf = (target: HTMLElement): string =>
        (target.getAttribute("aria-describedby")?.split(" ") ?? [])
          .map((id) => {
            const described = document.getElementById(id);
            if (described === null) return "";
            if (described.hidden) return described.textContent;
            return [...described.querySelectorAll(".sr-only, [role='img']")]
              .filter((part) => {
                let ancestor: Element | null = part;
                while (ancestor !== null && ancestor !== described) {
                  if (ancestor.getAttribute("aria-hidden") === "true") {
                    return false;
                  }
                  ancestor = ancestor.parentElement;
                }
                return ancestor === described;
              })
              .map((part) =>
                part.matches("[role='img']")
                  ? part.getAttribute("aria-label")
                  : part.textContent,
              )
              .filter((text): text is string => text !== null && text !== "")
              .join(" ");
          })
          .join(" ");
      const linkDescription = descriptionOf(link);
      const expectedDescription = "Unread 2 need you Failed";
      expect(linkDescription).toBe(expectedDescription);

      fireEvent.click(
        screen.getByRole("button", { name: "Select history items" }),
      );
      const selectionOverlay = screen.getByRole("button", {
        name: "Toggle selection for Open from landing",
      });
      const checkbox = screen.getByRole("checkbox", {
        name: "Select Open from landing",
      });
      expect(descriptionOf(selectionOverlay)).toBe(expectedDescription);
      expect(descriptionOf(checkbox)).toBe(expectedDescription);
    });

    it("keeps the pending approval flag for an open task on the phone", async () => {
      useEpicCanvasStore
        .getState()
        .openEpicTab("epic-from-history", "Open from landing");
      expect(
        useEpicCanvasStore
          .getState()
          .openTabOrder.some(
            (tabId) =>
              useEpicCanvasStore.getState().tabsById[tabId]?.epicId ===
              "epic-from-history",
          ),
      ).toBe(true);
      testState.notificationIndicatorsByEpicId = {
        "epic-from-history": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
        },
      };
      renderPanel("page", "/");

      const title = await screen.findByText("Open from landing");
      const row = title.closest<HTMLElement>('[data-testid="epics-list-row"]');
      if (row === null) throw new Error("expected the task row");
      const ping = within(row).getByTestId("epics-list-row-needs-you-ping");
      expect(ping.getAttribute("data-ping-count")).toBe("1");
      expect(
        within(ping).getByText("Needs you", { selector: ".sr-only" }),
      ).not.toBeNull();
    });
  });

  describe("unsupported history filter", () => {
    it("renders the unsupported filter message and withholds rows on mobile", async () => {
      testState.items = [
        historyItem({
          id: "h-1",
          epicId: "epic-1",
          title: "Hidden Mobile Task",
        }),
      ];
      testState.filterUnsupported = "environment";
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, environmentIds: ["env-a"] },
      });
      renderPanel("page", "/");

      const banner = await screen.findByTestId("epics-list-filter-unsupported");
      expect(banner.getAttribute("data-reason")).toBe("environment");
      expect(screen.queryByText("Hidden Mobile Task")).toBeNull();
    });
  });
});
