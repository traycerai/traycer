import "../../../../../__tests__/test-browser-apis";
import { useRef } from "react";

import type { HistoryItem } from "@/components/home/data/home-page.data";
import type { HistorySearchState } from "@/lib/history-search";
import type { EpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import type { NotificationBellState } from "@/stores/notifications/merged-notifications";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Fixed "now" so the bucketed timestamp labels are deterministic. The rows read
// `updatedAtMs`, so each fixture is expressed as an offset from this.
const NOW_MS = Date.UTC(2026, 6, 30, 12, 0, 0);

const testState: {
  items: ReadonlyArray<HistoryItem>;
  signOut: () => Promise<boolean>;
  openSettings: () => void;
  isPending: boolean;
  historyQueryMounts: number;
  cloudPagePending: boolean;
  hostRequiresCloudToList: boolean;
  hasNextPage: boolean;
  /** Live agent activity per epic id; anything unlisted is idle. */
  activity: Readonly<Record<string, EpicActivityStatus>>;
  /**
   * What the notifications source answers for the drawer's epics, keyed by
   * epic id; anything unlisted has no indicator state.
   */
  indicators: SurfaceNotificationIndicators["epics"];
  /** The epic-id sets the drawer asked the notifications source about. */
  indicatorEpicIdCalls: ReadonlyArray<string>[];
  /** Epics an agent is working on right now, per the agent-activity store. */
  workingEpicIds: ReadonlySet<string>;
  /** Rows `epic.getTaskContexts` can answer, keyed by epic id. */
  backfillTasks: ReadonlyMap<string, ListTaskLight>;
  /** The id lists the activity projection asked that batch about. */
  backfillIdCalls: ReadonlyArray<string>[];
  /** The search objects `DrawerTaskList` passed to `useHistoryQuery`. */
  historyQuerySearches: HistorySearchState[];
  /** What the header's bell shows, which the Notifications row mirrors. */
  bellState: NotificationBellState;
} = {
  items: [],
  signOut: () => Promise.resolve(true),
  openSettings: () => undefined,
  isPending: false,
  historyQueryMounts: 0,
  cloudPagePending: false,
  hostRequiresCloudToList: false,
  hasNextPage: false,
  activity: {},
  indicators: {},
  indicatorEpicIdCalls: [],
  workingEpicIds: new Set<string>(),
  backfillTasks: new Map<string, ListTaskLight>(),
  backfillIdCalls: [],
  historyQuerySearches: [],
  bellState: { kind: "clear" },
};

const UNREAD_DONE: SurfaceNotificationIndicators["epics"][string] = {
  unreadFailure: false,
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadDone: true,
  unreadCount: 1,
};

// The two status sources behind the shared row indicator. Live activity is
// asked per row, about ITS epic id (`null` for a phase, which has none). The
// notifications source is asked ONCE for the ids on screen and reaches the
// rows through the drawer's own provider - the real context path, so a drawer
// mounted without that provider would fail these tests rather than pass them
// on a mocked hook.
vi.mock("@/hooks/epic/use-epic-activity-status", () => ({
  useEpicActivityStatus: (epicId: string | null): EpicActivityStatus =>
    epicId === null ? "idle" : (testState.activity[epicId] ?? "idle"),
}));

vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: (args: {
    readonly epicIds: ReadonlyArray<string>;
  }): SurfaceNotificationIndicators => {
    testState.indicatorEpicIdCalls.push(args.epicIds);
    return { epics: testState.indicators, chats: {} };
  },
}));

const openLink = vi.hoisted(() => vi.fn());
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

const trackMock = vi.hoisted(() => vi.fn());

const refetch = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const fetchNextPage = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: (params: UseHistoryQueryParams) => {
    const hasMountedQuery = useRef(false);
    testState.historyQuerySearches.push(params.search);
    if (!hasMountedQuery.current) {
      hasMountedQuery.current = true;
      testState.historyQueryMounts += 1;
    }
    return {
      data: {
        items: testState.items,
        totalCount: testState.items.length,
        hostRequiresCloudToList: testState.hostRequiresCloudToList,
      },
      sort: params.search.sort,
      createdSortAvailable: true,
      isPending: testState.isPending,
      cloudPagePending: testState.cloudPagePending,
      isFetching: false,
      error: null,
      refetch,
      refetchTasks: () => Promise.resolve(),
      fetchNextPage,
      hasNextPage: testState.hasNextPage,
      isFetchingNextPage: false,
      currentUserId: "u1",
    };
  },
}));

// Mock the shared activity projection inputs at their boundaries: turn ids
// determine optimistic activity, and the by-id batch answers missing rows.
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

vi.mock("@/lib/analytics", () => ({
  AnalyticsEvent: {
    SettingsOpened: "SettingsOpened",
    SubscriptionManagementOpened: "SubscriptionManagementOpened",
    SignOutRequested: "SignOutRequested",
  },
  Analytics: { getInstance: () => ({ track: trackMock }) },
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({ prepareSignOut: () => testState.signOut }),
}));

// The Notifications row's mark and open path read the notification center's
// host state, which needs a host runtime this suite does not mount.
vi.mock(
  "@/stores/notifications/merged-notifications",
  async (importOriginal) => ({
    notificationBellAccessibleLabel: (
      await importOriginal<
        typeof import("@/stores/notifications/merged-notifications")
      >()
    ).notificationBellAccessibleLabel,
    useNotificationBellState: () => testState.bellState,
  }),
);
vi.mock("@/hooks/notifications/use-open-mobile-notification-center", () => ({
  useOpenMobileNotificationCenter: () => rowSpies.openNotifications,
}));
vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({ hostIds: [], resolved: true }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "https://authn.test",
    // The platform origin comes from `signInUrl`, which every shell already
    // composes from its configured cloud-UI base.
    signInUrl: "https://platform.test/sign-in",
  }),
  // The Notifications row's count follows this device's counted severities,
  // which a shell with no push permission leaves to the settings store.
  useRunnerHostOrNull: () => null,
}));

const rowSpies = vi.hoisted(() => ({
  openHistory: vi.fn(),
  openNotifications: vi.fn(),
  activateTabIntent: vi.fn<(navigate: unknown, intent: unknown) => void>(),
  startNewTask: vi.fn<(options: { readonly replace: boolean }) => void>(),
}));

vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    startNewTask: rowSpies.startNewTask,
  }),
);

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: () => testState.openSettings(),
    openHistory: rowSpies.openHistory,
  }),
}));

vi.mock("@/lib/commands/actions/new-epic", () => ({
  openNewEpicDraft: () => ({ kind: "draft" }),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  draftTabIntent: (value: unknown) => value,
  navigateToTabIntent: () => undefined,
  activateTabIntent: rowSpies.activateTabIntent,
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { domMax, LazyMotion } from "motion/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "../../../../__tests__/with-test-router";
import { SignOutConfirmDialog } from "@/components/auth/sign-out-confirm-dialog";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import {
  findFactoryBadge,
  requireFactoryBadge,
} from "@/components/task-bots/__tests__/factory-badge-probe";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import {
  resetSkillBell,
  seedSkillBell,
} from "@/components/notifications/__tests__/skill-bell-fixtures";
import {
  MobileDrawerHistoryGateProvider,
  MobileDrawerVisibleTilePaintReporter,
} from "@/components/layout/shell/mobile-drawer-history-gate";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { setMobileApp } from "@/lib/mobile-app";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
} from "@/lib/history-search";

function historyItem(overrides: {
  readonly id: string;
  readonly title: string;
  readonly updatedAtMs: number;
  readonly recentAtMs?: number;
}): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: overrides.id,
    epicId: overrides.id,
    taskType: "epic",
    title: overrides.title,
    initialUserPrompt: "",
    createdAtMs: overrides.updatedAtMs,
    updatedAtMs: overrides.updatedAtMs,
    recentAtMs: overrides.recentAtMs,
    updatedLabel: "about 1 month ago",
    updatedBucket: "earlier",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    worktreeBranches: [],
    worktreePaths: [],
    pullRequestNumbers: [],
    ownership: "mine",
    permissionRole: null,
    isPinned: false,
  };
}

/**
 * A row as `epic.getTaskContexts` hands it back - the shape the in-progress
 * lift backfills a running epic from when no history page listed it.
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
        createdBy: "u1",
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

// The drawer asks the mutation cache whether a row's task is being deleted
// (`useEpicDeleteInFlightReader`) when a row is tapped, so it mounts in a client.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

/**
 * Returns the Testing Library container, which is a direct child of the
 * document body and therefore stands in for "the rest of the app" when the
 * modal containment tests below check what got sealed off.
 *
 * `LazyMotion` is what the installed-app branch's panel needs to exist at all:
 * it is a lazily-featured motion element, and without the feature bundle in
 * context it renders with no drag and no transform.
 */
function renderDrawer(): HTMLElement {
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <MobileDrawerHistoryGateProvider>
        <LazyMotion features={domMax}>
          <TestRouterProvider>
            <MobileNavDrawer />
            <SignOutConfirmDialog />
          </TestRouterProvider>
        </LazyMotion>
      </MobileDrawerHistoryGateProvider>
    </QueryClientProvider>,
  );
  return container;
}

function drawerWithVisibleTileReporter(props: {
  readonly metadataReady: boolean;
  readonly selectedContentReporterMounted: boolean;
  readonly selectedContentReady: boolean;
  readonly selected: boolean;
  readonly paneVisible: boolean;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <MobileDrawerHistoryGateProvider>
        <LazyMotion features={domMax}>
          <TestRouterProvider>
            {props.metadataReady ? (
              <span data-testid="epic-metadata-ready" />
            ) : null}
            <TabBodySelectedContext.Provider value={props.selected}>
              <PaneVisibilityContext.Provider value={props.paneVisible}>
                {props.selectedContentReporterMounted ? (
                  <MobileDrawerVisibleTilePaintReporter
                    ready={props.selectedContentReady}
                  />
                ) : null}
                <MobileNavDrawer />
              </PaneVisibilityContext.Provider>
            </TabBodySelectedContext.Provider>
          </TestRouterProvider>
        </LazyMotion>
      </MobileDrawerHistoryGateProvider>
    </QueryClientProvider>
  );
}

describe("MobileNavDrawer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW_MS);
    testState.items = [];
    testState.activity = {};
    useFirstTaskGuideStore.getState().prepare();
    testState.indicators = {};
    testState.indicatorEpicIdCalls = [];
    testState.workingEpicIds = new Set<string>();
    testState.backfillTasks = new Map<string, ListTaskLight>();
    testState.backfillIdCalls = [];
    testState.historyQuerySearches = [];
    testState.bellState = { kind: "clear" };
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    testState.signOut = () => Promise.resolve(true);
    testState.openSettings = () => undefined;
    testState.isPending = false;
    testState.historyQueryMounts = 0;
    testState.cloudPagePending = false;
    testState.hostRequiresCloudToList = false;
    testState.hasNextPage = false;
    openLink.mockClear();
    refetch.mockClear();
    fetchNextPage.mockClear();
    trackMock.mockClear();
    useMobileNavStore.setState({ open: true });
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.setState({
      profile: {
        userId: "u1",
        userName: "devansh",
        email: "devansh@traycer.ai",
        avatarUrl: null,
      },
    });
    useDesktopDialogStore.getState().close();
    rowSpies.openHistory.mockClear();
    rowSpies.openNotifications.mockClear();
    rowSpies.activateTabIntent.mockClear();
    rowSpies.startNewTask.mockClear();
    queryClient.clear();
  });
  afterEach(() => {
    cleanup();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    vi.useRealTimers();
    useMobileNavStore.setState({ open: false });
    useAuthStore.setState({ profile: null, shareableTeams: [] });
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    setMobileApp(false);
    useDesktopDialogStore.getState().close();
  });

  describe("rows in the strip's order", () => {
    beforeEach(() => {
      useAuthStore.setState({ status: "signed-in" });
      useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      testState.items = [
        historyItem({ id: "t1", title: "First task", updatedAtMs: NOW_MS }),
      ];
    });
    afterEach(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    it("lists Notifications, All tasks, Home, New task, then the task list", async () => {
      renderDrawer();

      const rows = [
        await screen.findByTestId("mobile-nav-notifications"),
        screen.getByTestId("mobile-nav-all-tasks"),
        screen.getByTestId("mobile-nav-home"),
        screen.getByTestId("mobile-nav-new-task"),
        await screen.findByTestId("mobile-nav-task-list"),
      ];
      rows.slice(1).forEach((row, index) => {
        expect(
          rows[index].compareDocumentPosition(row) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).not.toBe(0);
      });
    });

    it("keeps the pool label out of the phone Tasks drawer while the pool serves", async () => {
      renderDrawer();
      await screen.findByTestId("mobile-nav-task-list");
      act(() => {
        mountTestSelectionAuthority({ hosts: [] });
      });

      expect(screen.getByTestId("mobile-nav-all-tasks")).toBeTruthy();
      expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
    });

    it("opens the notification center from the Notifications row and closes the drawer", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByTestId("mobile-nav-notifications"));

      expect(rowSpies.openNotifications).toHaveBeenCalledTimes(1);
      expect(useMobileNavStore.getState().open).toBe(false);
    });

    it("counts what needs attention on the Notifications row, as the bell does", async () => {
      testState.bellState = { kind: "attention", count: 3 };
      renderDrawer();

      const row = await screen.findByRole("button", {
        name: "Notifications, 3 notifications need attention",
      });
      const count = within(row).getByTestId(
        "mobile-nav-notifications-attention-count",
      );
      expect(count.textContent).toBe("3");
      // Neutral, as the strip's row draws its count: not an error's red.
      expect(count.getAttribute("data-variant")).toBe("muted");
      expect(
        within(row).queryByTestId("mobile-nav-notifications-quiet-dot"),
      ).toBeNull();
    });

    it("draws a dot and no count on the Notifications row for unread activity alone", async () => {
      testState.bellState = { kind: "quietDot" };
      renderDrawer();

      const row = await screen.findByRole("button", {
        name: "Notifications, unread activity",
      });
      expect(
        within(row).getByTestId("mobile-nav-notifications-quiet-dot"),
      ).toBeTruthy();
      expect(
        within(row).queryByTestId("mobile-nav-notifications-attention-count"),
      ).toBeNull();
    });

    it("draws no mark on the Notifications row while the status is unavailable, as the phone's bell draws none", async () => {
      testState.bellState = { kind: "unknown" };
      renderDrawer();

      const row = await screen.findByRole("button", {
        name: "Notifications, status unavailable",
      });
      expect(row.textContent).toBe("Notifications");
      expect(row.querySelectorAll("[aria-hidden]:not(svg)")).toHaveLength(0);
    });

    describe("over waiting skill rows and changed-without-approval lines", () => {
      beforeEach(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "u1", username: "devansh" },
        });
      });
      afterEach(() => {
        resetSkillBell();
        useAuthStore.setState({ contextMetadata: null });
      });

      it.each([
        {
          mix: "waiting rows only",
          decisions: 1,
          notices: 0,
          failures: 0,
          label: "Notifications, unread activity",
          red: null,
          quietDot: true,
        },
        {
          mix: "waiting rows and failures",
          decisions: 1,
          notices: 0,
          failures: 2,
          label: "Notifications, 2 notifications need attention",
          red: "2",
          quietDot: false,
        },
        {
          mix: "lines only",
          decisions: 0,
          notices: 2,
          failures: 0,
          label: "Notifications, unread activity",
          red: null,
          quietDot: true,
        },
        {
          mix: "waiting rows, lines and a failure",
          decisions: 1,
          notices: 2,
          failures: 1,
          label: "Notifications, 1 notification needs attention",
          red: "1",
          quietDot: false,
        },
        {
          mix: "none",
          decisions: 0,
          notices: 0,
          failures: 0,
          label: "Notifications",
          red: null,
          quietDot: false,
        },
      ])(
        "$mix: says $label, no amber, red $red and a quiet dot $quietDot",
        async ({ decisions, notices, failures, label, red, quietDot }) => {
          seedSkillBell("u1", { decisions, notices });
          testState.bellState =
            failures === 0
              ? { kind: "clear" }
              : { kind: "attention", count: failures };
          renderDrawer();

          const row = await screen.findByRole("button", { name: label });
          // The phone counts no tasks, and no line makes a number.
          expect(
            within(row).queryByTestId(
              "mobile-nav-notifications-needs-you-count",
            ),
          ).toBeNull();
          const redCount = within(row).queryByTestId(
            "mobile-nav-notifications-attention-count",
          );
          expect(redCount?.textContent ?? null).toBe(red);
          expect(
            within(row).queryByTestId("mobile-nav-notifications-quiet-dot") !==
              null,
          ).toBe(quietDot);
        },
      );
    });

    it("starts a new task from the New task row, as every New task control does, and closes the drawer", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByTestId("mobile-nav-new-task"));

      expect(rowSpies.startNewTask).toHaveBeenCalledTimes(1);
      expect(rowSpies.startNewTask).toHaveBeenCalledWith({
        replace: false,
      });
      // It does not open a plain draft of its own.
      expect(rowSpies.activateTabIntent).not.toHaveBeenCalled();
      expect(useMobileNavStore.getState().open).toBe(false);
    });

    it("opens History from the All tasks row and closes the drawer", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByTestId("mobile-nav-all-tasks"));

      expect(rowSpies.openHistory).toHaveBeenCalledTimes(1);
      expect(useMobileNavStore.getState().open).toBe(false);
    });

    it("draws no Notifications row while signed out", async () => {
      useAuthStore.setState({ status: "signed-out" });
      renderDrawer();

      await screen.findByTestId("mobile-nav-all-tasks");
      expect(screen.queryByTestId("mobile-nav-notifications")).toBeNull();
    });
  });

  it("loads the task list when the drawer opens before the first task paint", async () => {
    testState.items = [
      historyItem({
        id: "cold-task",
        title: "Task opened before paint",
        updatedAtMs: NOW_MS,
      }),
    ];
    setMobileApp(true);
    useMobileNavStore.setState({ open: false });
    renderDrawer();

    await screen.findByTestId("mobile-nav-drawer");
    expect(testState.historyQueryMounts).toBe(0);
    expect(screen.queryByText("Task opened before paint")).toBeNull();

    // The hamburger's one opening gesture commits the nav store before the
    // landing route has reported its first task paint. That request alone must
    // mount and load the list; opening it a second time must not be necessary.
    act(() => {
      useMobileNavStore.getState().setOpen(true);
    });

    expect(await screen.findByText("Task opened before paint")).not.toBeNull();
    expect(testState.historyQueryMounts).toBe(1);

    // The request stays latched while the selected content is still pending.
    // Closing and reopening keeps the task list mounted and does not issue a
    // second query.
    act(() => {
      useMobileNavStore.getState().setOpen(false);
    });
    expect(testState.historyQueryMounts).toBe(1);
    expect(screen.queryByText("Task opened before paint")).not.toBeNull();

    act(() => {
      useMobileNavStore.getState().setOpen(true);
    });
    expect(await screen.findByText("Task opened before paint")).not.toBeNull();
    expect(testState.historyQueryMounts).toBe(1);
  });

  it.each([
    { label: "selected chat transcript", reporterMounted: false },
    { label: "selected artifact editor", reporterMounted: true },
  ] as const)(
    "waits for the $label reporter after epic metadata is ready",
    async ({ reporterMounted }) => {
      testState.items = [
        historyItem({
          id: "metadata-ready-task",
          title: "Task content ready",
          updatedAtMs: NOW_MS,
        }),
      ];
      setMobileApp(true);
      useMobileNavStore.setState({ open: false });
      const renderTree = (selectedContentReady: boolean) =>
        drawerWithVisibleTileReporter({
          metadataReady: true,
          selectedContentReporterMounted:
            reporterMounted || selectedContentReady,
          selectedContentReady,
          selected: true,
          paneVisible: true,
        });
      const view = render(renderTree(false));

      await screen.findByTestId("mobile-nav-drawer");
      expect(screen.getByTestId("epic-metadata-ready")).not.toBeNull();
      expect(testState.historyQueryMounts).toBe(0);

      // Chat's reporter mounts only when its transcript does; the artifact's
      // reporter stays mounted while its editor is still pending. Neither a
      // ready Epic snapshot nor an unready selected-content reporter counts as
      // the first paint. The gate opens when that surface's reporter commits.
      view.rerender(renderTree(true));
      expect(testState.historyQueryMounts).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(testState.historyQueryMounts).toBe(1);
    },
  );

  it.each([
    { label: "unselected tab", selected: false, paneVisible: true },
    { label: "hidden pane", selected: true, paneVisible: false },
  ] as const)(
    "does not release the gate for a $label even when ready is true",
    async ({ selected, paneVisible }) => {
      testState.items = [
        historyItem({
          id: "unreleased-task",
          title: "Task content ready",
          updatedAtMs: NOW_MS,
        }),
      ];
      setMobileApp(true);
      useMobileNavStore.setState({ open: false });
      render(
        drawerWithVisibleTileReporter({
          metadataReady: true,
          selectedContentReporterMounted: true,
          selectedContentReady: true,
          selected,
          paneVisible,
        }),
      );

      await screen.findByTestId("mobile-nav-drawer");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });

      // The reporter's own `ready` prop is true, but it is not the SELECTED,
      // VISIBLE tile - an unselected tab or a hidden pane must not count as
      // the first paint, so the gate stays closed and history stays unmounted.
      expect(testState.historyQueryMounts).toBe(0);
      expect(screen.queryByText("Task content ready")).toBeNull();
    },
  );

  describe("platform branch", () => {
    // Distinguished by markers neither branch sets by hand: the Sheet path
    // carries the shadcn primitive's own `data-slot`, and the installed-app
    // path carries none because nothing wraps its panel. Proof the branch
    // really swapped surfaces rather than only a class name.
    it("renders the motion-owned surface when installed as the mobile app", async () => {
      setMobileApp(true);
      renderDrawer();

      const drawer = await screen.findByTestId("mobile-nav-drawer");

      expect(drawer.getAttribute("role")).toBe("dialog");
      expect(drawer.hasAttribute("data-slot")).toBe(false);
      expect(drawer.hasAttribute("data-vaul-drawer")).toBe(false);
      // The layer sits directly under the body rather than inside the app
      // tree, which is the arrangement that lets the containment inert
      // everything beside it without inerting the drawer too.
      expect(screen.getByTestId("mobile-nav-drawer-layer").parentElement).toBe(
        document.body,
      );
    });

    it("renders the radix Sheet primitive outside the installed app", async () => {
      setMobileApp(false);
      renderDrawer();

      const drawer = await screen.findByTestId("mobile-nav-drawer");

      expect(drawer.getAttribute("data-slot")).toBe("sheet-content");
      expect(screen.queryByTestId("mobile-nav-drawer-layer")).toBeNull();
    });

    // The panel outlives the open state because the drag engine can only start
    // a gesture against a component that has already subscribed - so a closed
    // drawer is a mounted one, parked off screen. `inert` is what keeps that
    // from becoming a menu a keyboard user can tab into while it is invisible.
    it("keeps the panel mounted but sealed off while the drawer is closed", async () => {
      setMobileApp(true);
      useMobileNavStore.setState({ open: false });
      renderDrawer();

      const drawer = await screen.findByTestId("mobile-nav-drawer");

      expect(drawer.hasAttribute("inert")).toBe(true);
      expect(drawer.getAttribute("aria-hidden")).toBe("true");
      expect(drawer.getAttribute("aria-modal")).toBe("false");
      expect(drawer.getAttribute("data-overlay-surface")).toBe("closed");
    });

    // Visual state and semantic state are decoupled: the transform is
    // continuous and the modality is a boolean that flips only at a settled
    // endpoint. This pins the semantic half - a half-dragged panel may still
    // spring back, and assistive technology has no mid-drag state to be told
    // about.
    it("takes on modal semantics only while the drawer is open", async () => {
      setMobileApp(true);
      renderDrawer();

      const drawer = await screen.findByTestId("mobile-nav-drawer");

      expect(drawer.hasAttribute("inert")).toBe(false);
      expect(drawer.getAttribute("aria-hidden")).toBe("false");
      expect(drawer.getAttribute("aria-modal")).toBe("true");
      // Same endpoint, stated where the first-task guide's overlay list can
      // read it: this panel carries no shadcn slot, so the attribute is how a
      // coachmark knows to pause under it and to lift over it.
      expect(drawer.getAttribute("data-overlay-surface")).toBe("open");
    });

    // The rest of the document goes inert for as long as the drawer is modal,
    // which is one attribute standing in for a focus trap, a scroll lock and an
    // aria-hidden sweep. Prior state is restored on the way out rather than
    // blanket-cleared.
    it("seals the rest of the document off while open, and gives it back", async () => {
      setMobileApp(true);
      const container = renderDrawer();
      await screen.findByTestId("mobile-nav-drawer");

      expect(container.inert).toBe(true);

      act(() => {
        useMobileNavStore.setState({ open: false });
      });
      await waitFor(() => {
        expect(container.inert).toBe(false);
      });
    });

    // Focus entry is explicit here rather than a primitive's default: the
    // panel is focused at the settled-open endpoint, so a keyboard or
    // switch-control user lands inside the menu instead of being stranded on
    // an obscured trigger behind it.
    it("moves focus into the drawer content when opened as the installed app", async () => {
      setMobileApp(true);
      renderDrawer();

      const drawer = await screen.findByTestId("mobile-nav-drawer");

      await waitFor(() => {
        expect(drawer.contains(document.activeElement)).toBe(true);
      });
    });

    it("dismisses on Escape while open", async () => {
      setMobileApp(true);
      renderDrawer();
      await screen.findByTestId("mobile-nav-drawer");

      fireEvent.keyDown(document, { key: "Escape" });

      expect(useMobileNavStore.getState().open).toBe(false);
    });
  });

  /**
   * The settle is what separates "asked for" from "true", so these need a panel
   * with somewhere to travel. jsdom lays nothing out and reports `offsetWidth`
   * 0, which collapses both endpoints onto the same coordinate and makes every
   * request reconcile instantly - the one case that cannot show the gap. A
   * stubbed width gives the panel 300px to cross.
   */
  describe("settled state versus requested state", () => {
    // jsdom defines `offsetWidth` on the prototype itself, so the stub has to
    // put the real descriptor back rather than delete it - dropping it would
    // leave every later test in this file reading `undefined` for a width.
    const nativeOffsetWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetWidth",
    );

    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        value: 300,
        configurable: true,
      });
      setMobileApp(true);
      useMobileNavStore.setState({ open: false });
    });
    afterEach(() => {
      if (nativeOffsetWidth === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
        return;
      }
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetWidth",
        nativeOffsetWidth,
      );
    });

    // The bug this pins: keying modality off the request means a hamburger tap
    // announces a dialog and traps focus into a panel that is still off screen,
    // and a close hands the app back while the drawer is still covering it.
    it("does not take on modal semantics the moment the drawer is requested", async () => {
      const container = renderDrawer();
      const drawer = await screen.findByTestId("mobile-nav-drawer");

      act(() => {
        useMobileNavStore.setState({ open: true });
      });

      expect(drawer.getAttribute("aria-modal")).toBe("false");
      expect(drawer.getAttribute("aria-hidden")).toBe("true");
      expect(container.inert).toBeFalsy();
    });

    // An interrupted settle decides nothing. Whatever overtook it - here a
    // second request - owns the outcome, so the semantics must still be sitting
    // where they started rather than half-way through a flip.
    it("flips nothing when a settle is overtaken before it arrives", async () => {
      const container = renderDrawer();
      const drawer = await screen.findByTestId("mobile-nav-drawer");

      act(() => {
        useMobileNavStore.setState({ open: true });
      });
      act(() => {
        useMobileNavStore.setState({ open: false });
      });

      expect(drawer.getAttribute("aria-modal")).toBe("false");
      expect(drawer.getAttribute("aria-hidden")).toBe("true");
      expect(container.inert).toBeFalsy();
    });

    // Deferring the flip must not be the same thing as dropping it, so this
    // pins that the request left a settle RUNNING rather than going nowhere.
    // `inert` is the tell: a closed panel is inert only once it is also at
    // rest, so an open request that armed nothing would show up here as an
    // inert panel rather than a travelling one.
    //
    // Arrival itself is asserted where it can be observed without an animation
    // clock - the sibling describe, whose panel has no width to cross, so both
    // endpoints are the same coordinate and the same reconcile path runs
    // synchronously. Waiting on a real spring here would bind the test to
    // whether the frame loop advances under faked timers, which says nothing
    // about the drawer.
    it("arms a settle rather than dropping the request", async () => {
      renderDrawer();
      const drawer = await screen.findByTestId("mobile-nav-drawer");

      expect(drawer.hasAttribute("inert")).toBe(true);

      act(() => {
        useMobileNavStore.setState({ open: true });
      });

      expect(drawer.hasAttribute("inert")).toBe(false);
      expect(drawer.getAttribute("aria-modal")).toBe("false");
    });
  });

  /**
   * The entries into the drag that this file can reach without a real
   * compositor: the document-level close recognizer, whose listeners are plain
   * DOM ones, and the scrim, whose pointer handling replaced a click handler.
   * jsdom lays nothing out, so what is asserted here is the handoff and its
   * side effects - the tracking itself only exists on a device.
   */
  describe("gesture entry points", () => {
    beforeEach(() => {
      setMobileApp(true);
    });

    /**
     * Builds the events the recognizer reads. jsdom ships no usable
     * `PointerEvent` constructor, so this is a plain `Event` wearing the fields
     * the listeners actually touch, matching the approach in the shell-gesture
     * suite.
     */
    function dispatchPointer(
      type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
      options: {
        readonly clientX: number;
        readonly clientY: number;
        readonly target: EventTarget;
        readonly timeStamp: number;
        // Explicit rather than assumed: the helper under test binds itself to
        // the pointer that armed it, so a test that could not name a second
        // finger could not reach that boundary at all.
        readonly pointerId: number;
        readonly isPrimary: boolean;
      },
    ): void {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clientX", {
        value: options.clientX,
        configurable: true,
      });
      Object.defineProperty(event, "clientY", {
        value: options.clientY,
        configurable: true,
      });
      Object.defineProperty(event, "pointerId", {
        value: options.pointerId,
        configurable: true,
      });
      Object.defineProperty(event, "isPrimary", {
        value: options.isPrimary,
        configurable: true,
      });
      Object.defineProperty(event, "timeStamp", {
        value: options.timeStamp,
        configurable: true,
      });
      act(() => {
        options.target.dispatchEvent(event);
      });
    }

    // The hamburger is the only way in. A rightward drag from the screen's
    // leading edge belongs to whatever surface is underneath it - a chat
    // timeline, the canvas, a terminal - and the drawer must take no part of
    // it: the panel stays parked, the store stays shut, and a focused field
    // keeps its caret rather than being blurred by a gesture that opened
    // nothing.
    it("leaves the drawer shut on a rightward drag from the screen edge", async () => {
      useMobileNavStore.setState({ open: false });
      renderDrawer();
      await screen.findByTestId("mobile-nav-drawer");
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      dispatchPointer("pointerdown", {
        clientX: 20,
        clientY: 100,
        target: document.body,
        timeStamp: 0,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointermove", {
        clientX: 90,
        clientY: 100,
        target: document.body,
        timeStamp: 100,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointerup", {
        clientX: 200,
        clientY: 100,
        target: document.body,
        timeStamp: 200,
        pointerId: 1,
        isPrimary: true,
      });

      expect(useMobileNavStore.getState().open).toBe(false);
      expect(document.activeElement).toBe(input);
      expect(
        screen.getByTestId("mobile-nav-drawer").hasAttribute("inert"),
      ).toBe(true);
    });

    /**
     * The release cannot ask the drag engine whether the pointer moved. Moves
     * are batched to the next frame and the pending one is cancelled the
     * instant the pointer lifts, so a gesture that begins and ends inside a
     * single frame reports nothing at all - indistinguishable, from the
     * engine's side, from a press that never travelled. These two pin the
     * coordinates being tracked independently, which is the only thing that
     * tells the cases apart.
     */
    it("does not close on a press that travelled but outran the drag engine", async () => {
      renderDrawer();
      const scrim = await screen.findByTestId("mobile-nav-drawer-scrim");

      dispatchPointer("pointerdown", {
        clientX: 300,
        clientY: 400,
        target: scrim,
        timeStamp: 0,
        pointerId: 1,
        isPrimary: true,
      });
      // Rightward, into the drawer: this gesture asked for it to STAY open.
      dispatchPointer("pointermove", {
        clientX: 360,
        clientY: 400,
        target: window,
        timeStamp: 4,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointerup", {
        clientX: 360,
        clientY: 400,
        target: window,
        timeStamp: 8,
        pointerId: 1,
        isPrimary: true,
      });

      expect(useMobileNavStore.getState().open).toBe(true);
    });

    // A cancelled pointer is never a tap however little it travelled - the
    // system took the gesture away, which is not a decision the user made.
    it("does not close when the system cancels a scrim press", async () => {
      renderDrawer();
      const scrim = await screen.findByTestId("mobile-nav-drawer-scrim");

      dispatchPointer("pointerdown", {
        clientX: 300,
        clientY: 400,
        target: scrim,
        timeStamp: 0,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointercancel", {
        clientX: 300,
        clientY: 400,
        target: window,
        timeStamp: 8,
        pointerId: 1,
        isPrimary: true,
      });

      expect(useMobileNavStore.getState().open).toBe(true);
    });

    // The helper is bound to the pointer that armed it. A second finger is
    // somebody else's gesture: its release says nothing about this one, and the
    // hand that started the drag is still on the glass when it lands.
    it("ignores a second finger lifting while the arming pointer is still down", async () => {
      renderDrawer();
      const scrim = await screen.findByTestId("mobile-nav-drawer-scrim");

      dispatchPointer("pointerdown", {
        clientX: 300,
        clientY: 400,
        target: scrim,
        timeStamp: 0,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointerup", {
        clientX: 100,
        clientY: 100,
        target: window,
        timeStamp: 8,
        pointerId: 2,
        isPrimary: false,
      });

      expect(useMobileNavStore.getState().open).toBe(true);

      // And the arming pointer's own release still decides, so the binding
      // narrows the tracker rather than deafening it.
      dispatchPointer("pointerup", {
        clientX: 300,
        clientY: 400,
        target: window,
        timeStamp: 20,
        pointerId: 1,
        isPrimary: true,
      });

      expect(useMobileNavStore.getState().open).toBe(false);
    });

    // Tap and drag enter through the same pointerdown on the scrim, so only the
    // release can tell them apart: a pointer that never travelled is a tap to
    // close. Dismissal rides that release rather than a click, which would
    // otherwise fire a second time after every drag ending on the scrim.
    it("closes on a scrim press that never travels", async () => {
      renderDrawer();
      const scrim = await screen.findByTestId("mobile-nav-drawer-scrim");

      dispatchPointer("pointerdown", {
        clientX: 300,
        clientY: 400,
        target: scrim,
        timeStamp: 0,
        pointerId: 1,
        isPrimary: true,
      });
      dispatchPointer("pointerup", {
        clientX: 300,
        clientY: 400,
        target: window,
        timeStamp: 40,
        pointerId: 1,
        isPrimary: true,
      });

      expect(useMobileNavStore.getState().open).toBe(false);
    });
  });

  describe("identity row", () => {
    it("reaches both account actions in one tap", async () => {
      renderDrawer();

      expect(
        await screen.findByTestId("mobile-nav-manage-subscription"),
      ).not.toBeNull();
      expect(screen.queryByTestId("mobile-nav-sign-out")).not.toBeNull();
      // Settings stays pinned in the footer rather than joining the identity
      // row's icon pair.
      expect(screen.queryByTestId("mobile-nav-settings")).not.toBeNull();
    });

    // Both controls are icon-only, and Radix tooltips never open on touch - the
    // accessible name is the only label a phone user's screen reader gets.
    it("names both icon-only controls", async () => {
      renderDrawer();

      expect(
        (
          await screen.findByTestId("mobile-nav-manage-subscription")
        ).getAttribute("aria-label"),
      ).toBe("Manage subscription");
      expect(
        screen.getByTestId("mobile-nav-sign-out").getAttribute("aria-label"),
      ).toBe("Sign out");
    });

    it("opens the subscription page through openLink and tracks it synchronously", async () => {
      renderDrawer();
      fireEvent.click(
        await screen.findByTestId("mobile-nav-manage-subscription"),
      );

      // The origin is that of the shell's own `signInUrl`, so this tracks
      // whatever deployment is configured rather than rewriting a hostname
      // label; the path is the Billing page, since the origin's root is the
      // marketing homepage.
      expect(openLink).toHaveBeenCalledExactlyOnceWith(
        "https://platform.test/billing",
        "account",
        null,
      );
      // Analytics fires unconditionally alongside the open, not gated on any
      // promise settling.
      expect(trackMock).toHaveBeenCalledExactlyOnceWith(
        "SubscriptionManagementOpened",
        { source: "direct_ui" },
      );
      expect(useMobileNavStore.getState().open).toBe(false);
    });

    it("opens the selected team's Billing page", async () => {
      useAuthStore.setState({
        shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
      });
      useAccountContextStore.setState({
        accountContext: { type: "TEAM", teamId: "team-1" },
      });
      renderDrawer();
      fireEvent.click(
        await screen.findByTestId("mobile-nav-manage-subscription"),
      );

      expect(openLink).toHaveBeenCalledExactlyOnceWith(
        "https://platform.test/team/acme/billing",
        "account",
        null,
      );
    });

    it("confirms before signing out, then closes the drawer", async () => {
      let signedOut = 0;
      testState.signOut = () => {
        signedOut += 1;
        return Promise.resolve(true);
      };
      renderDrawer();
      fireEvent.click(await screen.findByTestId("mobile-nav-sign-out"));

      // The tap only asks. Unlike its neighbours this control leaves the
      // drawer open, so cancelling returns the user where they were.
      expect(signedOut).toBe(0);
      expect(useMobileNavStore.getState().open).toBe(true);

      fireEvent.click(await screen.findByTestId("confirm-action"));
      await waitFor(() =>
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
      );
      expect(useMobileNavStore.getState().open).toBe(false);
      expect(signedOut).toBe(1);
    });

    it("clears its open flag when a form change unmounts it", async () => {
      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <MobileDrawerHistoryGateProvider>
            <LazyMotion features={domMax}>
              <TestRouterProvider>
                <MobileNavDrawer />
              </TestRouterProvider>
            </LazyMotion>
          </MobileDrawerHistoryGateProvider>
        </QueryClientProvider>,
      );
      await screen.findByTestId("mobile-nav-sign-out");

      unmount();

      expect(useMobileNavStore.getState().open).toBe(false);
    });

    it("keeps the session and the drawer when the confirm is cancelled", async () => {
      let signedOut = 0;
      testState.signOut = () => {
        signedOut += 1;
        return Promise.resolve(true);
      };
      renderDrawer();
      fireEvent.click(await screen.findByTestId("mobile-nav-sign-out"));
      fireEvent.click(await screen.findByTestId("confirm-cancel"));

      await waitFor(() => {
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      });
      expect(signedOut).toBe(0);
      expect(useMobileNavStore.getState().open).toBe(true);
    });

    // App Store review guideline 3.1.1: the installed app must not link out
    // to a subscription that cannot be bought through Apple, and this icon
    // opened exactly that page. It stays on the OTHER shell this drawer
    // renders in - a narrow desktop window - which is why the branch reads the
    // product flag rather than the viewport, and why the test above still
    // finds the icon.
    it("withholds the billing link in the installed mobile app", async () => {
      setMobileApp(true);
      renderDrawer();
      await screen.findByTestId("mobile-nav-new-task");

      expect(screen.queryByTestId("mobile-nav-manage-subscription")).toBeNull();
      expect(screen.queryByLabelText("Manage subscription")).toBeNull();
      // The rest of the identity row is untouched.
      expect(screen.queryByTestId("mobile-nav-sign-out")).not.toBeNull();
      expect(screen.queryByTestId("mobile-nav-settings")).not.toBeNull();
    });

    it("draws the profile's picture under an unverified session", async () => {
      stubImmediateImage();
      try {
        useAuthStore.getState().setUnverifiedSession(
          {
            userId: "u1",
            userName: "devansh",
            email: "devansh@traycer.ai",
            avatarUrl: "https://example.com/devansh.png",
          },
          { userId: "u1", username: "devansh" },
        );
        renderDrawer();

        const avatar = await screen.findByTestId("person-avatar");
        await waitFor(() => {
          expect(avatar.querySelector("img")?.getAttribute("src")).toBe(
            "https://example.com/devansh.png",
          );
        });
      } finally {
        vi.unstubAllGlobals();
        useAuthStore.setState(useAuthStore.getInitialState(), true);
      }
    });

    // Notifications live in the header now (`MobileNotificationsButton`), so
    // an unresolved profile simply drops the whole account block, actions
    // included.
    it("drops the account block when no profile has resolved", async () => {
      useAuthStore.setState({ profile: null });
      renderDrawer();
      await screen.findByTestId("mobile-nav-new-task");

      expect(screen.queryByTestId("mobile-nav-manage-subscription")).toBeNull();
      expect(screen.queryByTestId("mobile-nav-sign-out")).toBeNull();
    });
  });

  // H10: the same avatar-menu Drafts item, mirrored here since this drawer
  // mirrors the desktop menu's items.
  describe("Drafts row", () => {
    it("opens the Drafts dialog through the real store and closes the drawer", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByRole("button", { name: "Drafts" }));

      expect(useDesktopDialogStore.getState().activeDialog).toBe("drafts");
      expect(useMobileNavStore.getState().open).toBe(false);
    });
  });

  describe("independent of All tasks search and filters", () => {
    it("always queries all tasks sorted by activity regardless of All tasks search, filters, or sort", async () => {
      testState.items = [
        historyItem({
          id: "older",
          title: "Older task",
          updatedAtMs: NOW_MS - DAY_MS,
          recentAtMs: NOW_MS - HOUR_MS,
        }),
      ];
      testState.workingEpicIds = new Set(["z"]);
      testState.backfillTasks = new Map([
        [
          "z",
          backfillTask({
            id: "z",
            title: "running",
            updatedAtMs: NOW_MS - 90 * DAY_MS,
          }),
        ],
      ]);
      testState.activity = { z: "turn" };
      useHistorySearchStore.setState({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "match",
          repos: ["acme/web"],
          chatHosts: ["host-a"],
          ownershipScopes: ["mine"],
          labelNames: ["bug"],
          sort: "oldest",
          sortExplicit: true,
        }),
      });

      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(testState.historyQuerySearches.length).toBeGreaterThan(0);
      for (const search of testState.historyQuerySearches) {
        expect(search).toEqual(DEFAULT_HISTORY_SEARCH);
      }
      expect(rows.length).toBe(2);
      expect(rows[0]?.textContent).toContain("running");
      expect(rows[1]?.textContent).toContain("1h ago");
      expect(rows[1]?.textContent).not.toContain("Yesterday");
      expect(testState.backfillIdCalls.at(-1)).toContain("z");

      const callsBefore = testState.historyQuerySearches.length;
      act(() => {
        useHistorySearchStore.getState().update({
          query: "another filter",
          sort: "created-desc",
          sortExplicit: true,
        });
      });
      // The drawer does not subscribe to the All tasks search store.
      expect(testState.historyQuerySearches.length).toBe(callsBefore);
    });
  });

  // The phone's replacement for Home's "In progress" group, which the mobile
  // shell never mounts. The feed's order is pinned-first then `updatedAt`
  // descending, and agent activity never touches `updatedAt` - so without this
  // the one task the user is watching sits wherever it last happened to be.
  describe("in-progress lift", () => {
    it("puts a running task no history page listed at the top of the list", async () => {
      testState.items = [
        historyItem({ id: "a", title: "stale", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({
          id: "b",
          title: "older",
          updatedAtMs: NOW_MS - 30 * DAY_MS,
        }),
      ];
      // Deep in the feed, so far down that no loaded page carries it.
      testState.workingEpicIds = new Set(["z"]);
      testState.backfillTasks = new Map([
        [
          "z",
          backfillTask({
            id: "z",
            title: "running",
            updatedAtMs: NOW_MS - 90 * DAY_MS,
          }),
        ],
      ]);
      testState.activity = { z: "turn" };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows.length).toBe(3);
      expect(rows[0]?.textContent).toContain("running");
      // Asked about exactly the running epic the page did not carry, and
      // nothing else - the lift never re-fetches a row it already has.
      expect(testState.backfillIdCalls.at(-1)).toEqual(["z"]);
    });

    it("moves a listed turn-active task to the top without duplicating it", async () => {
      testState.items = [
        historyItem({
          id: "a",
          title: "recent",
          updatedAtMs: NOW_MS - HOUR_MS,
        }),
        historyItem({ id: "b", title: "middle", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({
          id: "c",
          title: "running",
          updatedAtMs: NOW_MS - 30 * DAY_MS,
        }),
      ];
      testState.workingEpicIds = new Set(["c"]);
      testState.activity = { c: "turn" };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows.length).toBe(3);
      expect(rows[0]?.textContent).toContain("running");
      expect(
        rows.filter((row) => row.textContent.includes("running")).length,
      ).toBe(1);
      // The projection may ask for an older pending active row, but never
      // fetches the already-listed task a second time.
      expect(testState.backfillIdCalls.at(-1)).not.toContain("c");
    });
  });

  describe("task rows", () => {
    it("labels rows with the compact bucketed timestamp, not the verbose one", async () => {
      testState.items = [
        historyItem({
          id: "a",
          title: "hello",
          updatedAtMs: NOW_MS - 2 * HOUR_MS,
        }),
        historyItem({
          id: "b",
          title: "neww",
          updatedAtMs: NOW_MS - 30 * DAY_MS,
        }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows.length).toBe(2);
      expect(rows[0]?.textContent).toContain("2h ago");
      // The shared verbose label stays on the item for the landing list / tray;
      // this surface must not render it.
      expect(rows[1]?.textContent).not.toContain("about 1 month ago");
    });

    it("opens a row's task as a manual list open", async () => {
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      fireEvent.click(rows[0]);

      expect(rowSpies.activateTabIntent.mock.calls.at(0)?.[1]).toMatchObject({
        kind: "open-epic",
        epicId: "a",
      });
    });

    it("finishes an active first-task guide when a row opens a task", async () => {
      // The end of the mobile "your tasks" branch: the guide asked the user to
      // pick up where they left off, and this row is them doing it.
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      useFirstTaskGuideStore.getState().activate();
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      fireEvent.click(rows[0]);

      expect(useFirstTaskGuideStore.getState().status).toBe("finished");
    });

    // The drawer lists the same tasks History does, so a delete confirmed there
    // and still running refuses the open here too: the drawer stays up and the
    // first-task guide is not finished by a tap that opened nothing.
    it("refuses to open a task whose deletion is in flight, and opens it again once that settles", async () => {
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({ id: "b", title: "other", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      useFirstTaskGuideStore.getState().activate();
      const held = holdEpicBatchDelete(queryClient, ["a"]);
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");
      const rowA = rows.find((row) => row.textContent.includes("hello"));
      if (rowA === undefined)
        throw new Error("expected the deleting task's row");

      fireEvent.click(rowA);

      expect(useMobileNavStore.getState().open).toBe(true);
      expect(useFirstTaskGuideStore.getState().status).toBe("active");

      await act(async () => {
        await held.settle();
      });
      fireEvent.click(rowA);

      expect(useMobileNavStore.getState().open).toBe(false);
      expect(useFirstTaskGuideStore.getState().status).toBe("finished");
    });

    it("opens a task other than the one being deleted", async () => {
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({ id: "b", title: "other", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      useFirstTaskGuideStore.getState().activate();
      void holdEpicBatchDelete(queryClient, ["a"]);
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");
      const rowB = rows.find((row) => row.textContent.includes("other"));
      if (rowB === undefined) throw new Error("expected the other task's row");

      fireEvent.click(rowB);

      expect(useFirstTaskGuideStore.getState().status).toBe("finished");
    });

    it("leaves a guide that was never active alone", async () => {
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      fireEvent.click(rows[0]);

      expect(useFirstTaskGuideStore.getState().status).toBe("inactive");
    });

    it("renders no leading glyph on an idle task row", async () => {
      // Every row is a task, so a default glyph would carry nothing and cost
      // the title width; an idle row with nothing unread shows none.
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows[0]?.querySelector("svg")).toBeNull();
      expect(rows[0]?.querySelector('[role="status"]')).toBeNull();
    });

    it("shows the running indicator on a task an agent is working on", async () => {
      // The same indicator the desktop list and the history page render: an
      // in-progress task is information the row must carry, unlike a glyph
      // repeated on every row.
      testState.items = [
        historyItem({ id: "a", title: "busy", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({ id: "b", title: "quiet", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      testState.activity = { a: "turn" };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const busyRow = rows.find((row) => row.textContent.includes("busy"));
      const quietRow = rows.find((row) => row.textContent.includes("quiet"));
      const status = busyRow?.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-label")).toBe(
        "Task activity in progress",
      );
      expect(screen.getByTestId("mobile-nav-task-activity-a")).toBeTruthy();
      expect(quietRow?.querySelector('[role="status"]')).toBeNull();
    });

    it("shows the pin and then the running indicator on a pinned running task", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "a",
            title: "pinned and busy",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isPinned: true,
        },
      ];
      testState.activity = { a: "turn" };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const pin = screen.getByTestId("mobile-nav-task-pin");
      const activity = screen.getByTestId("mobile-nav-task-activity-a");
      expect(rows[0]?.contains(pin)).toBe(true);
      expect(rows[0]?.contains(activity)).toBe(true);
      expect(
        pin.compareDocumentPosition(activity) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("shows the coloured factory badge before the title on idle factories while keeping ordinary tasks and phases icon-free", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "plain",
            title: "Ordinary task",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          kind: "task",
          badgeColor: null,
        },
        {
          ...historyItem({
            id: "factory-green",
            title: "Release Bot",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          kind: "factory",
          badgeColor: "green",
        },
        {
          ...historyItem({
            id: "factory-unset",
            title: "Unset Bot",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          kind: "factory",
          badgeColor: null,
        },
        {
          ...historyItem({
            id: "phase-factory",
            title: "Legacy phase",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          taskType: "phase",
          kind: "factory",
          badgeColor: "green",
        },
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");
      const rowByTitle = (title: string): HTMLElement => {
        const row = rows.find((el) => el.textContent.includes(title));
        if (row === undefined) throw new Error(`expected drawer row ${title}`);
        return row;
      };

      const plainRow = rowByTitle("Ordinary task");
      expect(plainRow.querySelector("svg")).toBeNull();

      const greenRow = rowByTitle("Release Bot");
      const greenBadge = requireFactoryBadge(greenRow);
      const greenTitle = within(greenRow).getByText("Release Bot");
      expect(greenBadge.fill).toBe("#3fa66a");
      expect(greenRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(greenRow.querySelector('[role="status"]')).toBeNull();
      expect(
        greenBadge.svg.compareDocumentPosition(greenTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const unsetRow = rowByTitle("Unset Bot");
      const unsetBadge = requireFactoryBadge(unsetRow);
      const unsetTitle = within(unsetRow).getByText("Unset Bot");
      expect(unsetBadge.fill).toBe("#7d8582");
      expect(
        unsetBadge.svg.compareDocumentPosition(unsetTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const phaseRow = rowByTitle("Legacy phase");
      expect(findFactoryBadge(phaseRow)).toBeNull();
    });

    it("renders Pin, status indicator, and coloured FactoryBadge in order before the title on a pinned active factory", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "f-running",
            title: "Pinned running factory",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isPinned: true,
          kind: "factory",
          badgeColor: "green",
        },
        {
          ...historyItem({
            id: "f-done",
            title: "Pinned unread factory",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isPinned: true,
          kind: "factory",
          badgeColor: "amber",
        },
      ];
      testState.activity = { "f-running": "turn" };
      testState.indicators = { "f-done": UNREAD_DONE };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");
      const rowByTitle = (title: string): HTMLElement => {
        const row = rows.find((el) => el.textContent.includes(title));
        if (row === undefined) throw new Error(`expected drawer row ${title}`);
        return row;
      };

      const runningRow = rowByTitle("Pinned running factory");
      const runningPin = within(runningRow).getByTestId("mobile-nav-task-pin");
      const runningStatus = within(runningRow).getByTestId(
        "mobile-nav-task-activity-f-running",
      );
      const runningBadge = requireFactoryBadge(runningRow);
      const runningTitle = within(runningRow).getByText(
        "Pinned running factory",
      );
      expect(runningBadge.fill).toBe("#3fa66a");
      expect(
        runningPin.compareDocumentPosition(runningStatus) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        runningStatus.compareDocumentPosition(runningBadge.svg) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        runningBadge.svg.compareDocumentPosition(runningTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const doneRow = rowByTitle("Pinned unread factory");
      const donePin = within(doneRow).getByTestId("mobile-nav-task-pin");
      const doneStatus = within(doneRow).getByTestId(
        "mobile-nav-task-done-f-done",
      );
      const doneBadge = requireFactoryBadge(doneRow);
      const doneTitle = within(doneRow).getByText("Pinned unread factory");
      expect(doneBadge.fill).toBe("#e0873f");
      expect(
        donePin.compareDocumentPosition(doneStatus) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        doneStatus.compareDocumentPosition(doneBadge.svg) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        doneBadge.svg.compareDocumentPosition(doneTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("shows the local-only provenance status for a local-home row", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "a",
            title: "local only",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isLocalHome: true,
        },
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const status = rows[0]?.querySelector(
        '[data-testid="mobile-nav-task-provenance-local-only-a"]',
      );
      expect(status).not.toBeNull();
      expect(status?.getAttribute("role")).toBe("status");
    });

    it("shows the local-only provenance text label for a local-home row", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "a",
            title: "local only",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isLocalHome: true,
        },
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const label = rows[0]?.querySelector(
        '[data-testid="mobile-nav-task-provenance-label-local-only"]',
      );
      expect(label?.textContent).toBe("Not synced");
    });

    it("shows the preserved-orphan provenance text label for a deleted-with-edits-kept row", async () => {
      testState.items = [
        {
          ...historyItem({
            id: "a",
            title: "orphaned",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          isPreservedOrphan: true,
        },
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const label = rows[0]?.querySelector(
        '[data-testid="mobile-nav-task-provenance-label-preserved-orphan"]',
      );
      expect(label?.textContent).toBe("Deleted, edits kept");
    });

    it("shows neither provenance text label for an ordinary row carrying no marker", async () => {
      testState.items = [
        historyItem({
          id: "a",
          title: "ordinary",
          updatedAtMs: NOW_MS - DAY_MS,
        }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(
        rows[0]?.querySelector(
          '[data-testid="mobile-nav-task-provenance-label-local-only"]',
        ),
      ).toBeNull();
      expect(
        rows[0]?.querySelector(
          '[data-testid="mobile-nav-task-provenance-label-preserved-orphan"]',
        ),
      ).toBeNull();
    });

    it("shows the indicator for a task with an unread result, through its own provider", async () => {
      // No live activity, only notification state: this is the case that
      // needs the drawer to supply indicators itself, since the shell mounts
      // it outside the providers the tab strip and the list panel put around
      // their own rows.
      testState.items = [
        historyItem({ id: "a", title: "done", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({ id: "b", title: "quiet", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      testState.indicators = { a: UNREAD_DONE };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      // Asked about exactly the ids on screen, epic ids only.
      expect(testState.indicatorEpicIdCalls.at(-1)).toEqual(
        expect.arrayContaining(["a", "b"]),
      );
      const doneRow = rows.find((row) => row.textContent.includes("done"));
      const quietRow = rows.find((row) => row.textContent.includes("quiet"));
      const status = doneRow?.querySelector('[role="status"]');
      expect(status).not.toBeNull();
      expect(
        status?.querySelector('[data-testid^="mobile-nav-task-"]'),
      ).not.toBeNull();
      expect(quietRow?.querySelector('[role="status"]')).toBeNull();
    });

    it("never looks a phase up for live activity or notifications", async () => {
      // A phase is not an epic: its `epicId` is a phase id. The activity
      // source is asked with `null` for it, so even an id that happens to be
      // marked busy renders no status, and the notification query is asked
      // about the epics beside it only.
      testState.items = [
        {
          ...historyItem({
            id: "p",
            title: "Legacy phase",
            updatedAtMs: NOW_MS - DAY_MS,
          }),
          taskType: "phase",
        },
        historyItem({ id: "a", title: "epic", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      testState.activity = { p: "turn" };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows[0]?.querySelector('[role="status"]')).toBeNull();
      expect(testState.indicatorEpicIdCalls.at(-1)).toEqual(["a"]);
    });

    it("keeps loading while the local-first cloud page is pending", async () => {
      testState.items = [];
      testState.isPending = false;
      testState.cloudPagePending = true;
      renderDrawer();

      expect(
        await screen.findByTestId("mobile-nav-task-list-loading"),
      ).not.toBeNull();
      expect(screen.queryByText("No tasks yet")).toBeNull();
    });

    // A refused initial leg (no cloud verdict, host too old to list locally)
    // is a SETTLED refusal, not a load in progress - `isPending: false` is
    // what makes that true, and it is also exactly what makes "No tasks yet"
    // reachable for a session that was simply never asked. Both false
    // statements must be absent at once, or the fix for one just becomes the
    // other.
    it("says sign-in must be confirmed instead of loading forever or claiming there are no tasks", async () => {
      testState.items = [];
      testState.isPending = false;
      testState.hostRequiresCloudToList = true;
      renderDrawer();

      const notice = await screen.findByTestId(
        "mobile-nav-task-list-host-requires-cloud",
      );
      expect(notice.textContent).toContain(
        "Tasks can't be listed until your sign-in is confirmed",
      );
      expect(screen.queryByTestId("mobile-nav-task-list-loading")).toBeNull();
      expect(screen.queryByText("No tasks yet")).toBeNull();
    });
  });

  // The installed app is the shell that has a finger to pull with; the drawer
  // shares History's gesture, so the same drag past the trigger refetches.
  it("refetches the task list on a pull down from the top of the drawer list", async () => {
    setMobileApp(true);
    renderDrawer();
    const scroller = await screen.findByTestId("mobile-nav-task-scroller");

    fireTouch(scroller, "touchstart", [{ clientX: 100, clientY: 100 }]);
    fireTouch(scroller, "touchmove", [{ clientX: 100, clientY: 130 }]);
    fireTouch(scroller, "touchmove", [{ clientX: 100, clientY: 164 }]);
    fireTouch(scroller, "touchend", []);

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows Show more when History has another page and pressing it fetches the next page", async () => {
    testState.items = [
      historyItem({ id: "t1", title: "First task", updatedAtMs: NOW_MS }),
    ];
    testState.hasNextPage = true;
    renderDrawer();

    const showMore = await screen.findByTestId(
      "mobile-nav-task-list-show-more",
    );
    fireEvent.click(showMore);

    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });
});

/**
 * jsdom has no usable `Touch`/`TouchList` constructor, so a touch is a plain
 * `Event` wearing the `touches` shape the pull listener reads (indexable and
 * `.item()`), as in the History pull tests.
 */
function fireTouch(
  target: Element,
  type: "touchstart" | "touchmove" | "touchend",
  points: ReadonlyArray<{ readonly clientX: number; readonly clientY: number }>,
): void {
  const touches = points.map((point) => ({ identifier: 1, ...point }));
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", {
    value: Object.assign(touches, {
      item: (index: number) => touches[index] ?? null,
    }),
  });
  target.dispatchEvent(event);
}
