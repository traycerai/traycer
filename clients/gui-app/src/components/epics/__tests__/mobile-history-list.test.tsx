import "./stub-sweep-dialog-host-hooks";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { EpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import type { HostNotificationsIndicatorState } from "@traycer/protocol/host/notifications/contracts";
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
import {
  EpicsListPanel,
  type EpicsListPanelVariant,
} from "@/components/epics/epics-list-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import type {
  ListTaskLight,
  ListTasksCompleteness,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  historyRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
  type HistorySearchState,
} from "@/lib/history-search";
import {
  __resetTabNavigationControllerForTesting,
  openPhaseMigrationIntent,
} from "@/lib/tab-navigation";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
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
  /** Tasks whose pin is being saved. */
  pinPending: new Set<string>() as ReadonlySet<string>,
  refetch: vi.fn<() => Promise<void>>(),
  fetchNextPage: vi.fn<() => void>(),
  /** No cloud verdict, and a computer that cannot list on its own. */
  hostRequiresCloudToList: false,
  /** Whether the list has pages it has not loaded. */
  hasUnloadedItems: false,
  /** Select all's walk through those pages; `null` when one failed. */
  fetchAllItems:
    vi.fn<(signal: AbortSignal) => Promise<readonly HistoryItem[] | null>>(),
  /** Epics an agent is working on right now, per the agent-activity store. */
  workingEpicIds: new Set<string>() as ReadonlySet<string>,
  /** Live agent activity status per epic id for leading-icon tests. */
  activityByEpicId: new Map<string, EpicActivityStatus>(),
  /** Notification indicator state per epic id for leading-icon tests. */
  notificationIndicatorsByEpicId: {} as SurfaceNotificationIndicators["epics"],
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
  /** The repositories the listed history names, which Filters offers. */
  repos: [] as ReadonlyArray<string>,
  /** The label names the whole history carries. */
  labelNames: [] as ReadonlyArray<string>,
  /** The search the list was last read with. */
  listedSearch: null as HistorySearchState | null,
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

// The one computer a filter names.
vi.mock(
  "@/hooks/host/use-host-directory-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-directory-list-query")
    >()),
    useHostDirectoryList: () => ({
      data: [
        {
          hostId: "host-laptop",
          label: "Work laptop",
          kind: "local",
          websocketUrl: null,
          version: null,
          transportDialability: "dialable",
        },
      ],
    }),
  }),
);

vi.mock("@/hooks/organization/use-organization-history-facets-query", () => ({
  useOrganizationHistoryFacetsQuery: () => ({
    data: { organizationFacets: { labelNames: testState.labelNames } },
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/home/use-history-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/home/use-history-query")>()),
  useHistoryQuery: (params: UseHistoryQueryParams) => {
    testState.listedSearch = params.search;
    return {
      data: {
        items: testState.items,
        availableRepos: testState.repos,
        availableWorkspaces: [],
        totalCount: testState.items.length,
        facets: { repos: [], workspaces: [], ownershipScopes: [] },
        worktreesByEpicId: new Map<string, readonly WorktreeHostEntryV12[]>(),
        completeness: testState.completeness,
        filterUnsupported: testState.filterUnsupported,
        hostRequiresCloudToList: testState.hostRequiresCloudToList,
      },
      sort: params.search.sort,
      createdSortAvailable: true,
      isPending: false,
      isFetching: false,
      error: null,
      hostId: testState.titleClient === null ? "host-test" : POOL_HOST_ID,
      refetch: testState.refetch,
      fetchNextPage: testState.fetchNextPage,
      fetchAllItems: testState.fetchAllItems,
      hasNextPage: testState.hasUnloadedItems,
      hasUnloadedItems: testState.hasUnloadedItems,
      isFetchingNextPage: false,
      cloudPagePending: testState.cloudPagePending,
      currentUserId:
        testState.titleClient === null ? "user-test" : TITLE_TEST_USER_ID,
    };
  },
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
    useEpicDeleteDestination: () => () => ({
      kind: "direct",
      hostId: "host-test",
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
  usePendingSetPinnedEpicIds: () => testState.pinPending,
}));

vi.mock("@/hooks/epic/use-epic-activity-status", () => ({
  useEpicActivityStatus: (epicId: string | null): EpicActivityStatus =>
    epicId === null
      ? "idle"
      : (testState.activityByEpicId.get(epicId) ?? "idle"),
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

// The row menu's Type is the real one. The computer it reads a task's kind from
// is not stood up here; its own cases are with the menu.
vi.mock("@/components/task-bots/listed-task", () => ({
  useListedTask: () => ({
    row: null,
    reading: false,
    failed: false,
    hostId: null,
  }),
  useNextFactoryBadgeColor: () => "blue",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
}));
vi.mock("@/hooks/epic/use-epic-set-task-kind-mutation", () => ({
  useEpicSetTaskKind: () => ({ mutateAsync: () => Promise.resolve() }),
}));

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
      <EpicsListPanel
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
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <HeaderActions />
        <Outlet />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** Where the app's phone header draws History's actions. */
function HeaderActions(): ReactNode {
  return useMobileHeaderStore((state) =>
    state.rightActionEntries.get(historyRightActionsKey("page")),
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
 * Drags a row card 80px left in one motion, past the half-tray commit
 * distance for the two-action tray (More and Delete, 68px each - 136px total,
 * so a 68px commit threshold), and releases. A single move is
 * enough: the classifier and the commit rule both key off cumulative travel
 * from the gesture's start, not the number of intermediate samples.
 */
function openTrayByDrag(card: Element): void {
  firePointerDown(card, 300, 100);
  firePointerMove(card, 220, 100);
  firePointerUp(card, 220, 100);
}

/**
 * The click a pointer leaves behind. After a hold it comes with no press of its
 * own, and History swallows it. A click from a key counts no presses.
 */
function pointerClick(element: Element): void {
  fireEvent.click(element, { detail: 1 });
}

/** A whole tap. */
function tap(element: Element): void {
  firePointerDown(element, 300, 100);
  firePointerUp(element, 300, 100);
  pointerClick(element);
}

/** Holds a row still until it starts selecting, then lifts. */
async function holdRow(card: Element): Promise<void> {
  vi.useFakeTimers();
  firePointerDown(card, 300, 100);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(460);
  });
  vi.useRealTimers();
  firePointerUp(card, 300, 100);
}

/** The row's menu, opened without a swipe. */
async function openRowMenu(title: string): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByRole("button", { name: `Actions for ${title}` }),
  );
  return screen.getByRole("menu");
}

/** The sheet that asks before the one task named is deleted. */
function deleteSheet(title: string): Promise<HTMLElement> {
  return screen.findByRole("alertdialog", { name: `Delete "${title}"?` });
}

function chooseFromRowMenu(name: string): void {
  fireEvent.click(screen.getByRole("menuitem", { name }));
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
    setViewportWidth(MOBILE_VIEWPORT_WIDTH);
    window.localStorage.clear();
    testState.items = [historyItem({})];
    testState.completeness = null;
    testState.filterUnsupported = null;
    testState.cloudPagePending = false;
    testState.mutate.mockReset();
    testState.titleClient = null;
    testState.setPinnedMutate.mockReset();
    testState.pinPending = new Set<string>();
    testState.fetchNextPage.mockReset();
    testState.hostRequiresCloudToList = false;
    testState.hasUnloadedItems = false;
    testState.fetchAllItems.mockReset();
    testState.refetch.mockReset();
    testState.refetch.mockResolvedValue(undefined);
    testState.workingEpicIds = new Set<string>();
    testState.activityByEpicId.clear();
    testState.notificationIndicatorsByEpicId = {};
    testState.backfillTasks = new Map<string, ListTaskLight>();
    testState.backfillIdCalls = [];
    testState.organization = null;
    testState.openOrganizationDialog.mockReset();
    testState.repos = [];
    testState.labelNames = [];
    testState.listedSearch = null;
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
    if (testState.titleClient !== null) resetTitleRequesterFixture();
    // Module-scope store: a staged status outlives this file in the worker.
    useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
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
    // the leftward one reversing. 80px clears half the 136px tray by distance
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

  describe("row actions", () => {
    it("asks before deleting from the tray's Delete", async () => {
      renderPanel("page", "/");
      openTrayByDrag(await screen.findByTestId("epics-list-row-card"));

      fireEvent.click(
        screen.getByRole("button", { name: "Delete Open from landing" }),
      );

      expect(await deleteSheet("Open from landing")).not.toBeNull();
      expect(testState.mutate).not.toHaveBeenCalled();
    });

    it("opens the row's menu from the tray's More, without a second Delete", async () => {
      renderPanel("page", "/");
      openTrayByDrag(await screen.findByTestId("epics-list-row-card"));

      fireEvent.click(
        screen.getByRole("button", {
          name: "More actions for Open from landing",
        }),
      );

      expect(screen.getByRole("menuitem", { name: "Rename" })).not.toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    });

    it("asks before deleting from the menu, without a swipe", async () => {
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      chooseFromRowMenu("Delete");

      expect(await deleteSheet("Open from landing")).not.toBeNull();
      expect(testState.mutate).not.toHaveBeenCalled();
    });

    it.each([
      [
        "a delete from its menu is cancelled",
        async () => {
          await openRowMenu("Open from landing");
          chooseFromRowMenu("Delete");
          await deleteSheet("Open from landing");
          fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        },
      ],
      [
        "a delete from its tray is cancelled",
        async () => {
          openTrayByDrag(await screen.findByTestId("epics-list-row-card"));
          fireEvent.click(
            screen.getByRole("button", { name: "Delete Open from landing" }),
          );
          await deleteSheet("Open from landing");
          fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        },
      ],
      [
        "its new title is given up",
        async () => {
          await openRowMenu("Open from landing");
          chooseFromRowMenu("Rename");
          fireEvent.keyDown(screen.getByTestId("epics-list-row-title-input"), {
            key: "Escape",
          });
        },
      ],
    ] as const)("has focus again after %s", async (_title, cancelIt) => {
      renderPanel("page", "/");

      await cancelIt();

      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByRole("link", { name: "Open task Open from landing" }),
        );
      });
    });

    it("pins from the menu, without a swipe", async () => {
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      chooseFromRowMenu("Pin");

      expect(testState.setPinnedMutate).toHaveBeenCalledWith({
        epicId: "epic-from-history",
        pinned: true,
        isLocalHome: false,
        hostId: null,
      });
    });

    it("keeps Pin off in the menu while that task's pin is being saved", async () => {
      testState.pinPending = new Set(["epic-from-history"]);
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      expect(
        screen
          .getByRole("menuitem", { name: "Pin" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("renames from the menu, without a swipe", async () => {
      const { client, messenger } = createTitleRequesterFixture();
      testState.titleClient = client;
      testState.items = [historyItem({ listedByPeerId: POOL_HOST_ID })];
      signInTaskTitleTestUser();
      mountPoolServingWithHomeOffline();
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      chooseFromRowMenu("Rename");
      const input = await screen.findByRole("textbox", {
        name: "Rename Open from landing",
      });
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

    it.each([
      [
        "a local-home",
        { isLocalHome: true },
        /^Pin.*needs a newer Traycer host/,
      ],
      [
        "a preserved-orphan",
        { isPreservedOrphan: true },
        /^Pin.*it can't be pinned/,
      ],
    ] as const)(
      "keeps %s row's pin unavailable, saying why",
      async (_title, overrides, name) => {
        testState.items = [historyItem(overrides)];
        renderPanel("page", "/");
        await openRowMenu("Open from landing");

        const pin = screen.getByRole("menuitem", { name });
        expect(pin.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(pin);

        expect(testState.setPinnedMutate).not.toHaveBeenCalled();
      },
    );

    it("offers no Delete beside More for a task the person may not delete, and says why in the menu", async () => {
      testState.items = [historyItem({ permissionRole: null })];
      renderPanel("page", "/");
      openTrayByDrag(await screen.findByTestId("epics-list-row-card"));
      expect(
        screen.queryByRole("button", { name: "Delete Open from landing" }),
      ).toBeNull();

      fireEvent.click(
        screen.getByRole("button", {
          name: "More actions for Open from landing",
        }),
      );

      const off = screen
        .getAllByRole("menuitem")
        .filter((choice) => choice.getAttribute("aria-disabled") === "true")
        .map((choice) => choice.textContent);
      expect(off).toEqual([
        "Rename",
        "Select",
        "DeleteYou don't have permission to delete this task.",
      ]);
    });

    it("starts selecting from the menu with that row picked", async () => {
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      chooseFromRowMenu("Select");

      expect(
        screen
          .getByRole("checkbox", { name: "Select Open from landing" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    });

    it("offers labels, type and Move to… for a task the account holds", async () => {
      testState.organization = supportedOrganization([]);
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      expect(
        screen.getByRole("menuitemradio", { name: "Task" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("menuitemradio", { name: /^Factory/ }),
      ).not.toBeNull();
      expect(screen.getByRole("menuitem", { name: "Move to…" })).not.toBeNull();
      expect(
        screen.queryByRole("menuitem", { name: "Manage labels…" }),
      ).toBeNull();
      chooseFromRowMenu("Labels");

      expect(testState.openOrganizationDialog).toHaveBeenCalledWith({
        kind: "task-labels-sheet",
        taskId: "epic-from-history",
        title: "Open from landing",
        rights: { kind: "row", canEdit: true },
      });
    });

    it("says to update the computer where it cannot organize tasks", async () => {
      testState.organization = {
        ...supportedOrganization([]),
        hostSupport: false,
        readView: () => undefined,
      };
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      expect(
        screen
          .getByRole("menuitem", {
            name: "Update this device to organize tasks",
          })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("still offers Move to… without organization data", async () => {
      renderPanel("page", "/");
      await openRowMenu("Open from landing");

      expect(screen.getByRole("menuitem", { name: "Move to…" })).not.toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();
    });
  });

  describe("pinned tasks", () => {
    const pinned = [1, 2, 3].map((nth) =>
      historyItem({
        id: `pinned-${String(nth)}`,
        epicId: `pinned-${String(nth)}`,
        title: `Pinned ${String(nth)}`,
        isPinned: true,
      }),
    );

    it("shows two until asked, and all of them in a search", async () => {
      testState.items = [...pinned, historyItem({})];
      testState.hasUnloadedItems = true;
      renderPanel("page", "/");
      fireEvent.click(
        await screen.findByRole("button", { name: "Show all 3" }),
      );
      expect(screen.getByText("Pinned 3")).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
      expect(screen.queryByText("Pinned 3")).toBeNull();

      act(() => {
        useHistorySearchStore.setState({
          search: { ...DEFAULT_HISTORY_SEARCH, query: "pinned" },
        });
      });

      expect(
        screen.getAllByRole("link", { name: /^Open task Pinned/ }),
      ).toHaveLength(3);
      expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
    });

    it("keeps the one whose tray is open when others move above it, until folded", async () => {
      testState.items = pinned;
      renderPanel("page", "/");
      const [, second] = await screen.findAllByTestId("epics-list-row-card");
      openTrayByDrag(second);

      testState.items = [pinned[0], pinned[2], pinned[1]];
      act(() => {
        useHistorySearchStore.setState((state) => ({
          search: { ...state.search },
        }));
      });

      const openTrays = () =>
        screen
          .getAllByTestId("epics-list-row")
          .filter((row) => row.getAttribute("data-tray-open") === "true")
          .map((row) => within(row).getByRole("link").ariaLabel);
      expect(openTrays()).toEqual(["Open task Pinned 2"]);

      fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
      expect(screen.queryByText("Pinned 2")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show all 3" }));
      expect(screen.getByText("Pinned 2")).not.toBeNull();
      expect(openTrays()).toEqual([]);
    });

    it("gives no number while more of them may follow", async () => {
      testState.items = pinned;
      testState.hasUnloadedItems = true;
      renderPanel("page", "/");

      expect(
        await screen.findByRole("button", { name: "Show all" }),
      ).not.toBeNull();
    });
  });

  // Each heading's tasks change as agents work, and a row that moved keeps what
  // the person was doing in it.
  describe("a title being typed", () => {
    const daysOld = (epicId: string, days: number, isPinned: boolean) =>
      historyItem({
        id: epicId,
        epicId,
        title: epicId,
        isPinned,
        updatedAtMs: Date.now() - days * 86_400_000,
      });

    it.each([
      ["another date", false],
      ["behind Show all", true],
    ] as const)(
      "is kept when its task moves to %s",
      async (_title, isPinned) => {
        const [first, second, typed] = [
          daysOld("first", 1, isPinned),
          daysOld("second", 2, isPinned),
          daysOld("typed", 3, isPinned),
        ];
        testState.items = isPinned
          ? [first, typed, second]
          : [first, second, typed];
        renderPanel("page", "/");
        await openRowMenu("typed");
        chooseFromRowMenu("Rename");
        fireEvent.change(screen.getByTestId("epics-list-row-title-input"), {
          target: { value: "A new name" },
        });

        testState.items = isPinned
          ? [second, first, typed]
          : [{ ...typed, updatedAtMs: Date.now() }, first, second];
        act(() => {
          useHistorySearchStore.setState((state) => ({
            search: { ...state.search },
          }));
        });

        expect(screen.getByDisplayValue("A new name")).not.toBeNull();
      },
    );
  });

  describe("unavailable and pending cloud page", () => {
    it("offers no Retry where reading again cannot bring the missing tasks", async () => {
      testState.completeness = {
        cloudPage: "settled",
        facets: "server",
        localRows: "suppressed-unprovable-filter",
        sort: "server",
      };
      renderPanel("page", "/");

      await screen.findByTestId("epics-list-reduced-coverage");

      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });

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
      const listBody = screen.getByTestId("mobile-history-scroller");
      expect(listBody.textContent).not.toMatch(/cloud/i);
      expect(listBody.textContent).not.toMatch(/device/i);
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
      pointerClick(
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

    it("offers no actions, and a swipe reveals nothing", async () => {
      seedDeletingAndLiveRows();
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findAllByTestId("epics-list-row-card");
      const deleting = cardTitled("Open from landing");

      openTrayByDrag(deleting);

      expect(
        screen.queryByRole("button", {
          name: "Actions for Open from landing",
        }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Delete Open from landing" }),
      ).toBeNull();
      expect(
        screen
          .getAllByTestId("epics-list-row")[0]
          .getAttribute("data-tray-open"),
      ).toBeNull();
      // The neighbour has both, so this is the row's own decision.
      expect(
        screen.getByRole("button", {
          name: "Actions for Second history item",
        }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Delete Second history item" }),
      ).not.toBeNull();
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
      expect(
        screen.getByRole("button", { name: "Actions for Open from landing" }),
      ).not.toBeNull();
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

      tap(checkbox);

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

      tap(viewerCheckbox);

      expect(viewerCheckbox.getAttribute("aria-checked")).toBe("false");
    });
  });

  describe("selection mode versus the swipe tray", () => {
    // A few px of drift is included because a hold rarely lands perfectly
    // still, and it stays under the hold's own 6px slop.
    it("enters selection mode from a long-press with slight drift, with the tray absent", async () => {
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

    it("does not open the tray on a leftward drag past the commit distance while in selection mode", async () => {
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
      expect(row.getAttribute("data-tray-open")).toBeNull();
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

      tap(screen.getByRole("button", { name: "Cancel" }));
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

      tap(screen.getByRole("button", { name: "Cancel" }));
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

  describe("filter chips", () => {
    function chips(): HTMLElement[] {
      return within(
        screen.getByRole("group", { name: "Filters" }),
      ).getAllByRole("button");
    }

    function chipNames(): string[] {
      return chips().map((chip) => chip.textContent);
    }

    it("puts every filter that is on first, turns one off with a tap, and keeps only those while selecting", async () => {
      testState.repos = ["acme/web", "acme/api"];
      testState.labelNames = ["Design", "Ops"];
      useHistorySearchStore.setState({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          labelNames: ["Ops"],
          ownershipScopes: ["shared"],
          chatHosts: ["host-laptop"],
          repos: ["acme/web"],
        }),
      });
      renderPanel("page", "/");
      await screen.findByRole("button", { name: "Filters, 4 on" });

      expect(chipNames()).toEqual([
        "Ops",
        "Shared with me",
        "Work laptop",
        "web",
        "Design",
      ]);
      expect(chips().map((chip) => chip.getAttribute("aria-pressed"))).toEqual([
        "true",
        "true",
        "true",
        "true",
        "false",
      ]);

      tap(screen.getByRole("button", { name: "web" }));

      expect(testState.listedSearch?.repos).toEqual([]);
      expect(
        screen.getByRole("button", { name: "Filters, 3 on" }),
      ).not.toBeNull();
      await holdRow(screen.getByTestId("epics-list-row-card"));
      expect(chipNames()).toEqual(["Ops", "Shared with me", "Work laptop"]);
    });
  });

  describe("Filters sheet", () => {
    async function openFilters(): Promise<HTMLElement> {
      fireEvent.click(await screen.findByRole("button", { name: /^Filters/ }));
      return screen.getByRole("dialog", { name: "Filters" });
    }

    function sectionOf(sheet: HTMLElement, name: string): HTMLElement {
      return within(sheet).getByRole("region", { name });
    }

    function pressEscape(): void {
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
    }

    it("changes the search with each tap, and offers Any / All from two picked", async () => {
      testState.repos = ["acme/web", "acme/api"];
      renderPanel("page", "/");
      const repositories = sectionOf(await openFilters(), "Repositories");
      const web = within(repositories).getByRole("button", { name: "web" });
      const matching = () =>
        within(repositories).queryByRole("group", {
          name: "Repositories to match",
        });

      fireEvent.click(web);

      expect(testState.listedSearch?.repos).toEqual(["acme/web"]);
      expect(web.getAttribute("aria-pressed")).toBe("true");
      expect(matching()).toBeNull();

      fireEvent.click(
        within(repositories).getByRole("button", { name: "api" }),
      );
      fireEvent.click(
        within(repositories).getByRole("button", { name: "All" }),
      );

      expect(matching()).not.toBeNull();
      expect(testState.listedSearch?.repoMode).toBe("all");
    });

    it("opens Sort over the sheet, and Escape steps back before it closes", async () => {
      renderPanel("page", "/");
      const sheet = await openFilters();
      const sort = within(sheet).getByRole("button", { name: /^Sort/ });

      fireEvent.click(sort);
      expect(document.activeElement).toBe(
        within(sheet).getByRole("button", { name: "Back" }),
      );
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Title A → Z" }),
      );
      expect(testState.listedSearch?.sort).toBe("title-asc");

      pressEscape();

      expect(within(sheet).queryByRole("button", { name: "Back" })).toBeNull();
      expect(document.activeElement).toBe(sort);

      pressEscape();

      expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull();
    });

    it("opens Browse all over the sheet, and Escape returns to what opened it", async () => {
      testState.repos = ["acme/a", "acme/b", "acme/c", "acme/d"];
      renderPanel("page", "/");
      const sheet = await openFilters();
      const browse = within(sectionOf(sheet, "Repositories")).getByRole(
        "button",
        { name: "Browse all" },
      );

      fireEvent.click(browse);
      // Now every repository is listed, and the button is still there.
      const search = within(sheet).getByRole("combobox");
      fireEvent.change(search, { target: { value: "acme/d" } });
      fireEvent.keyDown(search, { key: "Enter" });
      expect(testState.listedSearch?.repos).toEqual(["acme/d"]);

      pressEscape();

      expect(within(sheet).queryByRole("listbox")).toBeNull();
      expect(document.activeElement).toBe(browse);
    });

    it("goes back to the filters when the group it browses is gone", async () => {
      testState.repos = ["acme/a", "acme/b", "acme/c", "acme/d"];
      renderPanel("page", "/");
      const sheet = await openFilters();
      fireEvent.click(
        within(sectionOf(sheet, "Repositories")).getByRole("button", {
          name: "Browse all",
        }),
      );
      expect(within(sheet).getByRole("listbox")).not.toBeNull();

      testState.repos = [];
      act(() => useHistorySearchStore.getState().update({ query: "acme" }));

      expect(within(sheet).queryByRole("listbox")).toBeNull();
      expect(within(sheet).queryByRole("button", { name: "Back" })).toBeNull();
      expect(
        within(sheet).getByRole("button", { name: /^Sort/ }),
      ).not.toBeNull();
    });

    it.each([
      ["a task", [historyItem({})], "Show tasks"],
      ["nothing", [], "No matching tasks"],
    ] as const)(
      "names its closing button for a list holding %s",
      async (_title, items, name) => {
        testState.items = [...items];
        renderPanel("page", "/");
        const sheet = await openFilters();

        fireEvent.click(within(sheet).getByRole("button", { name }));

        expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull();
      },
    );

    // With no computer that combines them, a Type filter blocks adding labels.
    it.each<readonly [string, () => void]>([
      [
        "a filter could not be applied",
        () => {
          testState.filterUnsupported = "environment";
        },
      ],
      [
        "the cloud did not answer",
        () => {
          testState.completeness = {
            cloudPage: "unavailable",
            facets: "server",
            localRows: "none",
            sort: "server",
          };
        },
      ],
      [
        "there is more to load",
        () => {
          testState.hasUnloadedItems = true;
        },
      ],
      [
        "nothing was asked for",
        () => {
          testState.hostRequiresCloudToList = true;
        },
      ],
      [
        "the cloud page is loading",
        () => {
          testState.cloudPagePending = true;
        },
      ],
    ])("does not say nothing matches when %s", async (_title, stage) => {
      testState.items = [];
      stage();
      renderPanel("page", "/");

      const sheet = await openFilters();

      expect(
        within(sheet).getByRole("button", { name: "Show tasks" }),
      ).not.toBeNull();
    });

    it("disables what cannot be added, says why, and still turns off what is on", async () => {
      testState.labelNames = ["Design", "Ops"];
      useHistorySearchStore.setState({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          taskKinds: ["task"],
          labelNames: ["Ops"],
        }),
      });
      renderPanel("page", "/");
      const labels = sectionOf(await openFilters(), "Labels");
      const off = within(labels).getByRole("button", { name: "Design" });

      expect(off.hasAttribute("disabled")).toBe(true);
      expect(
        within(labels).getByText("Update to combine Type and Labels."),
      ).not.toBeNull();
      fireEvent.click(within(labels).getByRole("button", { name: "Ops" }));

      expect(testState.listedSearch?.labelNames ?? []).toEqual([]);
    });
  });

  describe("Select all", () => {
    it("counts pages as they load, stops, tries again after one fails, and then offers Deselect all", async () => {
      testState.items = [
        historyItem({}),
        historyItem({ id: "second", epicId: "second", title: "Second" }),
      ];
      testState.hasUnloadedItems = true;
      let answer: (items: readonly HistoryItem[] | null) => void = () =>
        undefined;
      testState.fetchAllItems.mockImplementation(
        (signal) =>
          new Promise((resolve) => {
            answer = resolve;
            signal.addEventListener("abort", () => resolve(null));
          }),
      );
      const tapButton = (name: string): void =>
        tap(screen.getByRole("button", { name }));
      const isOff = (name: string): boolean =>
        screen.getByRole("button", { name }).hasAttribute("disabled");
      const walks = (count: number): Promise<void> =>
        waitFor(() =>
          expect(testState.fetchAllItems).toHaveBeenCalledTimes(count),
        );
      const status = (): string | null =>
        screen.getByRole("status").textContent;
      renderPanel("page", "/");
      const [first] = await screen.findAllByTestId("epics-list-row-card");
      await holdRow(first);
      expect(status()).toBe("1 selected");

      tapButton("Select all");
      await walks(1);
      expect(status()).toContain("2 selected");
      expect(isOff("Delete")).toBe(true);

      tapButton("Stop");
      await waitFor(() => expect(isOff("Select all")).toBe(false));
      expect(status()).toBe("2 selected");
      expect(isOff("Delete")).toBe(false);

      tapButton("Select all");
      await walks(2);
      await act(async () => {
        answer(null);
        await Promise.resolve();
      });
      expect(status()).toBe("2 selectedSome tasks couldn't be loaded");

      tapButton("Try again");
      await walks(3);
      testState.hasUnloadedItems = false;
      await act(async () => {
        answer(testState.items);
        await Promise.resolve();
      });
      tapButton("Deselect all");
      expect(status()).toBe("0 selected");
    });
  });

  // A hold that starts selecting moves the list under the finger, so the click
  // that follows can land on something that was not there when it went down.
  describe("the click that follows a hold", () => {
    function selectedCount(): string | null {
      return screen.getByRole("status").textContent;
    }

    async function holdFirstOfTwo(): Promise<void> {
      testState.items = [
        historyItem({}),
        historyItem({ id: "second", epicId: "second", title: "Second" }),
      ];
      renderPanel("page", "/");
      const cards = await screen.findAllByTestId("epics-list-row-card");
      await holdRow(cards[0]);
    }

    it.each([
      ["checkbox", "checkbox", "Select Second"],
      ["row", "button", "Toggle selection for Second"],
    ] as const)(
      "does not pick another row by its %s",
      async (_title, role, name) => {
        await holdFirstOfTwo();

        pointerClick(screen.getByRole(role, { name }));

        expect(selectedCount()).toBe("1 selected");
        // The same control answers a press of its own.
        tap(screen.getByRole(role, { name }));
        expect(selectedCount()).toBe("2 selected");
      },
    );

    it("does not unpick the held row by its own checkbox", async () => {
      await holdFirstOfTwo();
      const checkbox = screen.getByRole("checkbox", {
        name: "Select Open from landing",
      });

      pointerClick(checkbox);

      expect(selectedCount()).toBe("1 selected");
      tap(checkbox);
      expect(selectedCount()).toBe("0 selected");
    });

    it("does not delete from the bottom bar", async () => {
      await holdFirstOfTwo();
      const remove = screen.getByRole("button", { name: "Delete" });

      pointerClick(remove);

      expect(screen.queryByRole("alertdialog")).toBeNull();
      tap(remove);
      expect(await deleteSheet("Open from landing")).not.toBeNull();
    });

    it("leaves a press from the keyboard alone", async () => {
      await holdFirstOfTwo();

      fireEvent.click(screen.getByRole("button", { name: "Select all" }));

      expect(selectedCount()).toBe("2 selected");
    });

    it("leaves the next press alone when the system took the hold's touch", async () => {
      await holdFirstOfTwo();
      const [card] = screen.getAllByTestId("epics-list-row-card");
      fireEvent.pointerCancel(card, {
        pointerId: TOUCH_POINTER_ID,
        pointerType: "touch",
        isPrimary: true,
      });

      pointerClick(screen.getByRole("button", { name: "Select all" }));

      expect(selectedCount()).toBe("2 selected");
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

    it.each([
      ["local-only", { isLocalHome: true }, "Not synced"],
      ["preserved-orphan", { isPreservedOrphan: true }, "Deleted, edits kept"],
    ] as const)(
      "spells out the %s provenance on the second line, never cut short",
      async (provenance, overrides, text) => {
        testState.items = [historyItem(overrides)];
        renderPanel("page", "/");

        const label = await screen.findByTestId(
          `epics-list-row-provenance-label-${provenance}`,
        );
        expect(label.textContent).toBe(text);
        expect(label.className).toMatch(/\bshrink-0\b/);
        expect(label.closest(".truncate")).toBeNull();
        expect(label.parentElement).toBe(
          screen.getByTestId("epics-list-row-details"),
        );
        expect(label.classList.contains("text-destructive")).toBe(
          provenance === "preserved-orphan",
        );
      },
    );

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
    it("shows no scope control and keeps search, Filters and the header menu on a phone", async () => {
      renderPanel("page", "/");

      expect(
        await screen.findByRole("searchbox", {
          name: "Search tasks and messages",
        }),
      ).not.toBeNull();
      expect(screen.getByRole("button", { name: "Filters" })).not.toBeNull();
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryByRole("tab")).toBeNull();
      expect(
        screen.queryByRole("region", { name: /^Agent matches/ }),
      ).toBeNull();
      fireEvent.keyDown(
        screen.getByRole("button", { name: "History actions" }),
        { key: "Enter" },
      );
      expect(screen.getByRole("menuitem", { name: "Refresh" })).not.toBeNull();
      chooseFromRowMenu("Select tasks");

      expect(screen.getByRole("status").textContent).toBe("0 selected");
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
    const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

    function seedOldest(updatedAtMs: number): void {
      testState.items = [
        historyItem({
          updatedAtMs,
          recentAtMs: updatedAtMs + TWO_HOURS_MS,
          recentLabel: "just now",
          updatedLabel: "about 2 hours ago",
        }),
      ];
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, sort: "oldest" },
      });
    }

    it("shows the updated time, short, on phone rows", async () => {
      const updatedAtMs = Date.now() - TWO_HOURS_MS;
      seedOldest(updatedAtMs);
      renderPanel("page", "/");

      const time = await screen.findByText("2h");
      expect(time.getAttribute("datetime")).toBe(
        new Date(updatedAtMs).toISOString(),
      );
    });

    it("shows the updated timestamp on desktop rows", async () => {
      setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
      seedOldest(Date.now() - TWO_HOURS_MS);
      renderPanel("page", "/");

      expect(await screen.findByText("2h")).not.toBeNull();
    });
  });

  describe("a row's icon and marks", () => {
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

    const QUIET: HostNotificationsIndicatorState = {
      unreadFailure: false,
      pendingFork: false,
      pendingApproval: false,
      pendingInterview: false,
      unreadDone: false,
      unreadCount: 0,
      unreadWorthReading: false,
    };

    it.each([
      {
        what: "a working factory",
        item: { kind: "factory", badgeColor: "amber" },
        activity: "turn",
        indicators: QUIET,
        name: "Task activity in progress",
        words: "",
      },
      {
        what: "a task waiting for the person",
        item: {},
        activity: "idle",
        indicators: { ...QUIET, pendingInterview: true },
        name: "Task waiting for your interview response",
        words: "Needs you",
      },
      {
        what: "a failed task",
        item: {},
        activity: "idle",
        indicators: { ...QUIET, unreadFailure: true, unreadCount: 1 },
        name: "Task needs attention",
        words: "Failed",
      },
      {
        what: "a finished task nobody has looked at",
        item: {},
        activity: "idle",
        indicators: { ...QUIET, unreadDone: true, unreadCount: 1 },
        name: "Unread",
        words: "",
      },
    ] as const)(
      "keeps the icon of $what and gives its status after the title",
      async ({ item, activity, indicators, name, words }) => {
        testState.items = [historyItem(item)];
        testState.activityByEpicId.set("epic-from-history", activity);
        testState.notificationIndicatorsByEpicId = {
          "epic-from-history": indicators,
        };
        renderPanel("page", "/");

        const row = await screen.findByTestId("epics-list-row");
        const icon =
          findFactoryBadge(row)?.svg ?? row.querySelector("svg.lucide-layers");
        const status = within(row).getByRole("status", { name });
        const [first, title, last] = [
          icon,
          screen.getByText("Open from landing"),
          status,
        ];
        expect(first?.compareDocumentPosition(title)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        expect(title.compareDocumentPosition(last)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        expect(status.textContent).toBe(words);
        const describedBy = screen
          .getByRole("link", { name: "Open task Open from landing" })
          .getAttribute("aria-describedby");
        expect(
          document.getElementById(describedBy ?? "")?.contains(status),
        ).toBe(true);
      },
    );

    it("says that a task is open, and whose it is", async () => {
      testState.items = [
        historyItem({ ownership: "shared" }),
        historyItem({
          id: "of-a-team",
          epicId: "of-a-team",
          title: "Of a team",
          teamId: "team-design",
        }),
      ];
      useAuthStore.setState({
        shareableTeams: [
          { teamId: "team-design", slug: "design", avatarUrl: null },
        ],
      });
      useEpicCanvasStore.setState({
        openTabOrder: ["tab-1"],
        tabsById: {
          "tab-1": {
            tabId: "tab-1",
            epicId: "epic-from-history",
            name: "Open from landing",
          },
        },
      });
      renderPanel("page", "/");

      const rows = await screen.findAllByTestId("epics-list-row");
      const lines = (row: HTMLElement) => [
        within(row).getByTestId("epics-list-row-marks").textContent,
        within(row).getByTestId("epics-list-row-details").textContent,
      ];
      expect(rows.map(lines)).toEqual([
        ["Open", "Shared"],
        ["", "design"],
      ]);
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
