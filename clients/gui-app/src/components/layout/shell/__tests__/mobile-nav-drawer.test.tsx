/// <reference types="vitest/jsdom" />
import {
  TaskEnvironmentContext,
  type TaskDirectory,
} from "@/components/environments/task-environment-context";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import "../../../../../__tests__/test-browser-apis";
import { useRef, useSyncExternalStore } from "react";

import type { HistoryItem } from "@/components/home/data/home-page.data";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { HistorySearchState } from "@/lib/history-search";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import type { NotificationBellState } from "@/stores/notifications/merged-notifications";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { cloudRow } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import {
  labelsView,
  organizationContextOf,
} from "@/__tests__/organization-label-fixtures";
import { historyWorktree } from "@/components/epics/__tests__/history-worktree-fixture";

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
  /**
   * What the notifications source answers for the drawer's epics, keyed by
   * epic id; anything unlisted has no indicator state.
   */
  indicators: SurfaceNotificationIndicators["epics"];
  /** Per-chat host answers supplied to open task readers in this suite. */
  chatIndicators: SurfaceNotificationIndicators["chats"];
  /** The epic-id sets the drawer asked the notifications source about. */
  indicatorEpicIdCalls: ReadonlyArray<string>[];
  /** Epics an agent is working on right now, per the agent-activity store. */
  workingEpicIds: ReadonlySet<string>;
  /** Rows `epic.getTaskContexts` can answer, keyed by epic id. */
  backfillTasks: ReadonlyMap<string, ListTaskLight>;
  /** The id lists the activity projection asked that batch about. */
  backfillIdCalls: ReadonlyArray<string>[];
  /** The search objects the task list passed to `useHistoryQuery`. */
  historyQuerySearches: HistorySearchState[];
  /** What the header's bell shows, which the Notifications row mirrors. */
  bellState: NotificationBellState;
  /** Whether the host has answered the open task's chat-indicator request. */
  chatAnswerFresh: boolean;
  /** Chats the host reports as failed for the drawer's open-task test. */
  failedChatIds: ReadonlySet<string>;
  fleetVersion: number;
  fleetListeners: Set<() => void>;
  needsReadingCalls: Record<string, number>;
  needsCountMapCalls: number;
  organizationContext: OrganizationContextValue | null;
  worktreesByEpicId: ReadonlyMap<string, ReadonlyArray<WorktreeHostEntryV12>>;
} = {
  items: [],
  signOut: () => Promise.resolve(true),
  openSettings: () => undefined,
  isPending: false,
  historyQueryMounts: 0,
  cloudPagePending: false,
  hostRequiresCloudToList: false,
  hasNextPage: false,
  indicators: {},
  chatIndicators: {},
  indicatorEpicIdCalls: [],
  workingEpicIds: new Set<string>(),
  backfillTasks: new Map<string, ListTaskLight>(),
  backfillIdCalls: [],
  historyQuerySearches: [],
  bellState: { kind: "clear" },
  chatAnswerFresh: false,
  failedChatIds: new Set<string>(),
  fleetVersion: 0,
  fleetListeners: new Set<() => void>(),
  needsReadingCalls: {},
  needsCountMapCalls: 0,
  organizationContext: null,
  worktreesByEpicId: new Map(),
};

const UNREAD_DONE: SurfaceNotificationIndicators["epics"][string] = {
  unreadFailure: false,
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadDone: true,
  unreadCount: 1,
  unreadWorthReading: true,
};

// A row's status sources. Live activity is the real agent-activity store,
// which a case fills with `workAgents`. The notifications source is asked ONCE
// for the ids on screen and reaches the rows through the drawer's own provider -
// the real context path, so a drawer mounted without that provider would fail
// these tests rather than pass them on a mocked hook.

vi.mock(
  "@/components/layout/tabs/side-strip/task-needs-you-reading",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout/tabs/side-strip/task-needs-you-reading")
      >();
    return {
      ...actual,
      useTaskNeedsYouReading: (
        epicId: string | null,
        indicator: Parameters<typeof actual.useTaskNeedsYouReading>[1],
      ) => {
        if (epicId !== null) {
          testState.needsReadingCalls[epicId] =
            (testState.needsReadingCalls[epicId] ?? 0) + 1;
        }
        return actual.useTaskNeedsYouReading(epicId, indicator);
      },
    };
  },
);

vi.mock(
  "@/components/layout/tabs/side-strip/task-needs-you-counts",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout/tabs/side-strip/task-needs-you-counts")
      >();
    return {
      ...actual,
      useTaskNeedsYouCounts: (
        ancestries: Parameters<typeof actual.useTaskNeedsYouCounts>[0],
      ) => {
        testState.needsCountMapCalls += 1;
        return actual.useTaskNeedsYouCounts(ancestries);
      },
    };
  },
);

vi.mock("@/hooks/epic/use-epic-activity-status", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-activity-status")
  >()),
  useEpicActivityStatus: () => "idle" as const,
  useEpicWaitingReason: () => null,
}));

vi.mock("@/hooks/epic/use-epic-open-assistant-mutation", () => ({
  useEpicOpenAssistant: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: (args: {
    readonly epicIds: ReadonlyArray<string>;
  }): SurfaceNotificationIndicators => {
    useSyncExternalStore(
      (listener) =>
        useCloudNotificationsStore.subscribe((state, previous) => {
          if (
            state.version !== previous.version ||
            state.connectionState !== previous.connectionState
          ) {
            listener();
          }
        }),
      () => useCloudNotificationsStore.getState().version,
      () => useCloudNotificationsStore.getState().version,
    );
    testState.indicatorEpicIdCalls.push(args.epicIds);
    return {
      epics: testState.indicators,
      chats: testState.chatIndicators,
    };
  },
}));

vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) => {
    const { useSyncExternalStore } = await import("react");
    const actual =
      await importOriginal<
        typeof import("@/hooks/notifications/use-fleet-notification-indicators")
      >();
    return {
      ...actual,
      useFleetNotificationIndicators: (
        input: Parameters<typeof actual.useFleetNotificationIndicators>[0],
      ) => {
        useSyncExternalStore(
          (listener) => {
            testState.fleetListeners.add(listener);
            return () => testState.fleetListeners.delete(listener);
          },
          () => testState.fleetVersion,
        );
        return input.scopes.map((scope) => ({
          hostId: scope.hostId,
          chatIds: scope.chatIds,
          asked: true,
          dead: false,
          reachable: true,
          data: {
            epics: {},
            chats: Object.fromEntries(
              scope.chatIds
                .filter((chatId) => testState.failedChatIds.has(chatId))
                .map((chatId) => [
                  chatId,
                  {
                    unreadFailure: true,
                    pendingApproval: false,
                    pendingInterview: false,
                    pendingFork: false,
                    unreadDone: false,
                    unreadCount: 1,
                    unreadWorthReading: false,
                  },
                ]),
            ),
            complete: true,
          },
          hasAnswer: testState.chatAnswerFresh,
          isPending: !testState.chatAnswerFresh,
          error: null,
        }));
      },
    };
  },
);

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
        worktreesByEpicId: testState.worktreesByEpicId,
      },
      hostId: "host-1",
      currentUserId: "u1",
      sort: params.search.sort,
      createdSortAvailable: true,
      isPending: testState.isPending,
      cloudPagePending: testState.cloudPagePending,
      isFetching: false,
      error: null,
      refetch,
      refetchOnScreen: () => Promise.resolve(),
      refetchTasks: () => Promise.resolve(),
      fetchNextPage,
      hasNextPage: testState.hasNextPage,
      isFetchingNextPage: false,
    };
  },
}));

// Mock the shared activity projection inputs at their boundaries: turn ids
// determine optimistic activity, and the by-id batch answers missing rows.
vi.mock("@/stores/use-own-turn-epic-ids", () => ({
  useOwnTurnEpicIds: (): ReadonlySet<string> => testState.workingEpicIds,
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: () => ({
    tasksById: new Map(),
    resolutionsById: new Map(),
    pendingTaskIds: new Set<string>(),
    homeAnsweredTaskIds: new Set<string>(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
  }),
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

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ prepareSignOut: () => testState.signOut }),
  useHostBinding: () => ({
    hostId: null,
    hostClient: rowMenuHostClient.client,
    directory: rowMenuHostClient.directory,
  }),
  useHostClient: () => rowMenuHostClient.client,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostId: null,
    hostClient: rowMenuHostClient.client,
    directory: rowMenuHostClient.directory,
  }),
}));

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => {
    throw new Error("no stream transport in this fixture");
  },
}));

vi.mock("@/components/settings/panels/use-worktree-task-titles", () => ({
  useWorktreeTaskTitles: () => new Map<string, string>(),
}));

vi.mock("@/lib/worktree/teardown-agent-names", () => ({
  useTeardownAgentNames: () => new Map<string, string>(),
}));

vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useHistoryRowLocalHomePinSupported: () => false,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    getActiveHostId: () => "host-1",
    onChange: () => () => undefined,
  }),
}));

vi.mock("@/components/task-bots/listed-task", () => ({
  useListedTask: () => ({
    row: null,
    reading: false,
    failed: false,
    hostId: null,
  }),
  useNextFactoryBadgeColor: () => "blue",
}));

// The Notifications row's mark and open path read the notification center's
// host state, which needs a host runtime this suite does not mount.
vi.mock(
  "@/stores/notifications/merged-notifications",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/stores/notifications/merged-notifications")
    >()),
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
// A nested agent group reads the needs-you activation, which needs a host
// runtime to mark a notification read. Nothing here presses one.
vi.mock("@/components/layout/tabs/side-strip/use-needs-you-activation", () => ({
  useNeedsYouActivation: () => () => undefined,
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
  useRunnerHostOrNull: () => rowMenuActionSpies.host,
}));

const rowSpies = vi.hoisted(() => ({
  openHistory: vi.fn(),
  openNotifications: vi.fn(),
  activateTabIntent: vi.fn<(navigate: unknown, intent: unknown) => void>(),
  startNewTask: vi.fn<(options: { readonly replace: boolean }) => void>(),
}));

const rowMenuActionSpies = vi.hoisted(() => ({
  host: null as { webAppBaseUrl: string } | null,
  rename: vi.fn(
    (input: {
      readonly epicDelta: { readonly id: string; readonly title?: string };
    }) => Promise.resolve(input),
  ),
  pin: vi.fn(
    (_input: {
      readonly epicId: string;
      readonly pinned: boolean;
      readonly isLocalHome: boolean;
      readonly hostId: string | null;
    }) => undefined,
  ),
  delete: vi.fn(
    (input: {
      readonly ids: readonly string[];
      readonly leftBehind?: {
        readonly titleOf: (epicId: string) => string | null;
        readonly onTryAgain: (epicIds: ReadonlyArray<string>) => boolean;
      };
    }) => input,
  ),
  sweep: vi.fn(),
  pendingPinnedIds: new Set<string>(),
}));

const rowMenuHostClient = vi.hoisted(() => {
  const directory = {
    list: () => Promise.resolve([]),
    getLocalEntry: () => null,
    getLocalHostId: () => null,
    findById: () => null,
    knownHostIds: () => [],
    awaitsFirstListing: () => false,
    hasConcludedDiscovery: () => true,
    hasFailedDiscovery: () => false,
    snapshot: () => [],
    onChange: () => ({ dispose: () => undefined }),
  };
  const client = {
    getActiveHostId: () => "host-1",
    getRequestContextUserId: () => "u1",
    resolveHostById: () => null,
    onChange: () => () => undefined,
    requestWithOptions: () => Promise.resolve(undefined),
    createRequesterForHostId: (hostId: string) =>
      hostId === "host-1" ? client : null,
  };
  return { client, directory };
});

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    isPending: false,
    mutateAsync: rowMenuActionSpies.rename,
  }),
}));

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: rowMenuActionSpies.pin }),
  usePendingSetPinnedEpicIds: () => rowMenuActionSpies.pendingPinnedIds,
}));

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: [],
    isError: false,
    isFetching: false,
  }),
}));

vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
    >()),
    useEpicBatchDelete: () => ({
      isPending: false,
      mutate: rowMenuActionSpies.delete,
    }),
  }),
);

vi.mock("@/hooks/epic/use-epic-sweep-worktree-candidates-query", () => ({
  useEpicSweepWorktreeCandidatesForClient: () => ({
    hostId: "host-1",
    rows: [],
    isPending: false,
    isError: false,
    checkedAt: null,
    canRefresh: true,
    refresh: () => Promise.resolve([]),
  }),
}));

vi.mock("@/hooks/epic/use-epic-sweep-worktrees-mutation", () => ({
  useEpicSweepWorktrees: () => ({
    isPending: false,
    mutate: rowMenuActionSpies.sweep,
  }),
  useSweepingWorktreePaths: () => new Set<string>(),
}));

vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    startNewTask: rowSpies.startNewTask,
  }),
);

vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import * as platform from "@/lib/keybindings/platform";
import { TestRouterProvider } from "../../../../__tests__/with-test-router";
import { SignOutConfirmDialog } from "@/components/auth/sign-out-confirm-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import {
  findFactoryBadge,
  requireFactoryBadge,
} from "@/components/task-bots/__tests__/factory-badge-probe";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import { takeHistoryDeleteRetries } from "@/components/epics/history-delete-retry";
import {
  MobileDrawerHistoryGateProvider,
  MobileDrawerVisibleTilePaintReporter,
} from "@/components/layout/shell/mobile-drawer-history-gate";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { setMobileApp, setWebApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
  type HistorySearchPatch,
} from "@/lib/history-search";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";

function historyItem(overrides: {
  readonly id: string;
  readonly title: string;
  readonly updatedAtMs: number;
  readonly recentAtMs?: number;
  readonly isPinned?: boolean;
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
    isPinned: overrides.isPinned ?? false,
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
function renderDrawerWithFeedMode(
  feedMode: "local" | "cloud",
  directory: TaskDirectory | null,
): HTMLElement {
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <OrganizationContext value={testState.organizationContext}>
        <NotificationFeedModeContext.Provider value={feedMode}>
          <MobileDrawerHistoryGateProvider>
            <LazyMotion features={domMax}>
              <TestRouterProvider>
                <TooltipProvider>
                  <TaskEnvironmentContext value={directory}>
                    <MobileNavDrawer />
                  </TaskEnvironmentContext>
                </TooltipProvider>
                <SignOutConfirmDialog />
              </TestRouterProvider>
            </LazyMotion>
          </MobileDrawerHistoryGateProvider>
        </NotificationFeedModeContext.Provider>
      </OrganizationContext>
    </QueryClientProvider>,
  );
  return container;
}

function renderDrawer(): HTMLElement {
  return renderDrawerWithFeedMode("local", null);
}

function renderCloudDrawer(): HTMLElement {
  return renderDrawerWithFeedMode("cloud", null);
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
                <TooltipProvider>
                  <MobileNavDrawer />
                </TooltipProvider>
              </PaneVisibilityContext.Provider>
            </TabBodySelectedContext.Provider>
          </TestRouterProvider>
        </LazyMotion>
      </MobileDrawerHistoryGateProvider>
    </QueryClientProvider>
  );
}

/** Puts agents to work in the activity plane the rows' meters read. */
function workAgents(
  byEpic: Readonly<
    Record<
      string,
      {
        readonly turn: ReadonlyArray<string>;
        readonly background: ReadonlyArray<string>;
      }
    >
  >,
): void {
  __setAgentActivityStateForTests(
    Object.fromEntries(
      Object.entries(byEpic).map(([epicId, agents]) => [
        epicId,
        {
          working: [...agents.turn, ...agents.background],
          turn: [...agents.turn],
        },
      ]),
    ),
    "local",
    "connected",
  );
}

function rowTitled(
  rows: ReadonlyArray<HTMLElement>,
  title: string,
): HTMLElement {
  const row = rows.find((candidate) => candidate.textContent.includes(title));
  if (row === undefined) throw new Error(`expected drawer row ${title}`);
  return row;
}

function ownedTask(id: string, title: string, isPinned: boolean): HistoryItem {
  return {
    ...historyItem({ id, title, updatedAtMs: NOW_MS, isPinned }),
    permissionRole: "owner",
  };
}

function prepareTaskMenuFixture(
  items: ReadonlyArray<HistoryItem>,
  worktreesByEpicId: ReadonlyMap<string, ReadonlyArray<WorktreeHostEntryV12>>,
): void {
  setMobileApp(true);
  setPhoneLayoutOnly(true);
  useAuthStore.setState({ status: "signed-in" });
  mountTestSelectionAuthority({
    localHostId: "host-1",
    hosts: [
      { hostId: "host-1", kind: "local", teamOwned: false, route: "direct" },
    ],
    readyComputers: ["host-1"],
  });
  testState.organizationContext = organizationContextOf(labelsView({}));
  testState.items = items;
  testState.worktreesByEpicId = worktreesByEpicId;
}

async function openTaskMenu(epicId: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId(`switcher-more-${epicId}`));
  return screen.findByRole("menu");
}

async function closeTaskMenu(): Promise<void> {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

function expectFollows(first: Node, second: Node): void {
  expect(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
}

/** An unread result: the name in bold, and ", unread" for a screen reader. */
function expectUnreadName(row: HTMLElement, title: string): void {
  const name = within(row).getByTestId("mobile-nav-task-name");
  expect(name.textContent).toBe(`${title}, unread`);
  expect(name.hasAttribute("data-unread")).toBe(true);
  expect(name.classList.contains("font-bold")).toBe(true);
}

function expectReadName(row: HTMLElement, title: string): void {
  const name = within(row).getByTestId("mobile-nav-task-name");
  expect(name.textContent).toBe(title);
  expect(name.hasAttribute("data-unread")).toBe(false);
  expect(name.classList.contains("font-bold")).toBe(false);
}

describe("MobileNavDrawer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW_MS);
    testState.items = [];
    useCloudNotificationsStore.getState().reset();
    __resetAgentActivityStoreForTests();
    useFirstTaskGuideStore.getState().prepare();
    testState.indicators = {};
    testState.chatIndicators = {};
    testState.indicatorEpicIdCalls = [];
    testState.workingEpicIds = new Set<string>();
    testState.backfillTasks = new Map<string, ListTaskLight>();
    testState.backfillIdCalls = [];
    testState.historyQuerySearches = [];
    testState.bellState = { kind: "clear" };
    testState.chatAnswerFresh = false;
    testState.failedChatIds = new Set<string>();
    testState.needsReadingCalls = {};
    testState.needsCountMapCalls = 0;
    testState.fleetVersion = 0;
    testState.fleetListeners.clear();
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    testState.signOut = () => Promise.resolve(true);
    testState.openSettings = () => undefined;
    testState.isPending = false;
    testState.historyQueryMounts = 0;
    testState.cloudPagePending = false;
    testState.hostRequiresCloudToList = false;
    testState.hasNextPage = false;
    testState.organizationContext = null;
    testState.worktreesByEpicId = new Map();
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
    rowMenuActionSpies.rename.mockClear();
    rowMenuActionSpies.pin.mockClear();
    rowMenuActionSpies.delete.mockClear();
    rowMenuActionSpies.sweep.mockClear();
    rowMenuActionSpies.pendingPinnedIds.clear();
    queryClient.clear();
  });
  afterEach(() => {
    const stopTakingRetries = takeHistoryDeleteRetries(() => true);
    stopTakingRetries();
    setSystemTabModalApi(null);
    cleanup();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    vi.useRealTimers();
    useMobileNavStore.setState({ open: false });
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
      shareableTeams: [],
    });
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    setMobileApp(false);
    setWebApp(false);
    vi.unstubAllGlobals();
    setPhoneLayoutOnly(false);
    useDesktopDialogStore.getState().close();
  });

  describe("rows in the strip's order", () => {
    beforeEach(() => {
      useAuthStore.setState({ status: "signed-in" });
      useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
      testState.items = [
        historyItem({ id: "t1", title: "First task", updatedAtMs: NOW_MS }),
      ];
    });
    afterEach(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    it("starts with the header's two buttons, then New task and the task list", async () => {
      renderDrawer();

      const rows = [
        await screen.findByTestId("mobile-nav-close"),
        screen.getByTestId("mobile-notifications-button"),
        screen.getByTestId("mobile-nav-new-task"),
        await screen.findByTestId("mobile-nav-task-list"),
      ];
      rows.slice(1).forEach((row, index) => {
        expect(
          rows[index].compareDocumentPosition(row) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).not.toBe(0);
      });
      expect(screen.queryByTestId("history-button")).toBeNull();
    });

    it("keeps the pool label out of the phone Tasks drawer while the pool serves", async () => {
      renderDrawer();
      await screen.findByTestId("mobile-nav-task-list");
      act(() => {
        mountTestSelectionAuthority({ hosts: [] });
      });

      expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
    });

    it("opens the notification center from the bell and closes the drawer", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByTestId("mobile-notifications-button"));

      expect(rowSpies.openNotifications).toHaveBeenCalledTimes(1);
      expect(useMobileNavStore.getState().open).toBe(false);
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

    // A text box given focus back calls up the keyboard; a button never does.
    // An iPad with a trackpad has touch points and a fine pointer.
    it.each([
      {
        closing: "a text box in a phone's browser",
        opener: "textarea",
        coarse: true,
        touchPoints: 5,
        returns: false,
      },
      {
        closing: "the menu button in a phone's browser",
        opener: "button",
        coarse: true,
        touchPoints: 5,
        returns: true,
      },
      {
        closing: "a text box on an iPad with a trackpad",
        opener: "textarea",
        coarse: false,
        touchPoints: 5,
        returns: true,
      },
      {
        closing: "a text box in a narrow window with a mouse",
        opener: "textarea",
        coarse: false,
        touchPoints: 0,
        returns: true,
      },
    ])(
      "gives focus back to $closing: $returns",
      async ({ opener, coarse, touchPoints, returns }) => {
        const real = window.matchMedia.bind(window);
        vi.stubGlobal("matchMedia", (query: string) =>
          query === "(pointer: coarse)"
            ? { ...real(query), matches: coarse }
            : real(query),
        );
        const mac = vi.spyOn(platform, "isMac").mockReturnValue(true);
        Object.defineProperty(navigator, "maxTouchPoints", {
          configurable: true,
          value: touchPoints,
        });
        onTestFinished(() => {
          Reflect.deleteProperty(navigator, "maxTouchPoints");
          mac.mockRestore();
        });
        setWebApp(true);
        const opening = document.body.appendChild(
          document.createElement(opener),
        );
        opening.focus();
        renderDrawer();

        fireEvent.click(await screen.findByTestId("mobile-nav-close"));
        // Radix hands focus back on a timer once the panel has unmounted.
        await act(() => vi.runOnlyPendingTimersAsync());

        expect(document.activeElement === opening).toBe(returns);
        opening.remove();
      },
    );

    it("closes from the button that stands where the menu button does", async () => {
      renderDrawer();

      fireEvent.click(await screen.findByTestId("mobile-nav-close"));

      expect(useMobileNavStore.getState().open).toBe(false);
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

    // The drawer alone must leave an edge drag to the underlying surface
    // and preserve focus when nothing opens.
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
      // Off the web app's own address there is no website to go back to.
      expect(screen.queryByTestId("mobile-nav-website")).toBeNull();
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

    it("opens the website from the web app's own address", async () => {
      const before = window.location.href;
      jsdom.reconfigure({ url: "https://app.dev.traycer.ai/" });
      onTestFinished(() => jsdom.reconfigure({ url: before }));
      renderDrawer();
      const row = await screen.findByRole("button", {
        name: "Traycer website",
      });
      // Said on screen, not only to a screen reader.
      expect(row.textContent).toBe("Traycer website");
      fireEvent.click(row);

      expect(openLink).toHaveBeenCalledExactlyOnceWith(
        "https://dev.traycer.ai/?from=app",
        "app",
        null,
      );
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
                <TooltipProvider>
                  <MobileNavDrawer />
                </TooltipProvider>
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

  describe("History's remembered search", () => {
    function rememberSearch(patch: HistorySearchPatch): void {
      useHistorySearchStore.setState({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, patch),
      });
    }

    it("keeps an older Default task inside its sorted group and removes labels under None", async () => {
      const initial = useSideTabStripStore.getState();
      try {
        rememberSearch({ sort: "title-asc", sortExplicit: true });
        useSideTabStripStore.setState({
          groupBy: "environment",
          foldedSectionKeys: [],
        });
        testState.items = [
          {
            ...historyItem({
              id: "old",
              title: "Earlier work",
              updatedAtMs: NOW_MS,
            }),
            ownerEnvironmentId: "default",
          },
          {
            ...historyItem({
              id: "shared",
              title: "Shared work",
              updatedAtMs: NOW_MS,
            }),
            ownerEnvironmentId: "outside",
            permissionAccessType: "direct",
            permissionUserId: "user-1",
            rawPermissionRole: "owner",
          },
        ];
        renderDrawerWithFeedMode("cloud", {
          joined: [
            {
              id: "default",
              owner: "Acme",
              ownerId: "team",
              name: "Default",
              role: "Editor",
              isDefault: true,
              personal: false,
              everyone: true,
              ownerCount: 2,
              generation: "1",
              capabilities: ["read"],
            },
          ],
          byTask: new Map(),
        });
        const heading = await screen.findByRole("button", {
          name: /Acme \/ Default.*1/,
        });
        expect(screen.getByText("Earlier work")).toBeTruthy();
        fireEvent.click(heading);
        expect(screen.queryByText("Earlier work")).toBeNull();
        expect(screen.getByText("Shared work")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /Shared.*1/ }));
        expect(screen.queryByText("Shared work")).toBeNull();
        await act(() => useSideTabStripStore.setState({ groupBy: "none" }));
        expect(screen.getByText("Earlier work")).toBeTruthy();
        expect(screen.queryByText("Acme / Default")).toBeNull();
      } finally {
        await act(() => useSideTabStripStore.setState(initial, true));
      }
    });

    it("asks History with the remembered search and sort, and again when they change", async () => {
      rememberSearch({
        query: "match",
        sort: "oldest",
        sortExplicit: true,
      });
      renderDrawer();

      const input = await screen.findByRole("searchbox", {
        name: "Search tasks",
      });
      expect(input.getAttribute("value")).toBe("match");
      expect(screen.getByRole("button", { name: /^Sort: / })).toBeTruthy();
      expect(testState.historyQuerySearches.at(-1)).toMatchObject({
        query: "match",
        sort: "oldest",
        sortExplicit: true,
      });

      act(() => {
        useHistorySearchStore.getState().update({
          query: "another",
          sort: "created-desc",
        });
      });

      expect(testState.historyQuerySearches.at(-1)).toMatchObject({
        query: "another",
        sort: "created-desc",
      });
    });

    it("keeps the order a narrowed list was answered in, with no running task lifted into it", async () => {
      testState.items = [
        historyItem({ id: "a", title: "listed", updatedAtMs: NOW_MS }),
      ];
      testState.workingEpicIds = new Set(["z"]);
      testState.backfillTasks = new Map([
        ["z", backfillTask({ id: "z", title: "running", updatedAtMs: NOW_MS })],
      ]);
      rememberSearch({ query: "listed" });
      renderDrawer();

      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain("listed");
    });

    it.each([
      { narrowing: "a search", patch: { query: "nothing like it" } },
      { narrowing: "a filter", patch: { repos: ["acme/web"] } },
    ])("says no tasks match when $narrowing leaves none", async (row) => {
      rememberSearch(row.patch);
      renderDrawer();

      expect(await screen.findByText("No tasks match")).toBeTruthy();
      expect(screen.queryByText("No tasks yet")).toBeNull();
    });

    it("marks the filter button only while filters narrow the list, with their count", async () => {
      rememberSearch({ query: "match" });
      renderDrawer();
      const button = await screen.findByTestId("sidebar-task-history-filter");

      expect(button.getAttribute("aria-label")).toBe("Filter");
      expect(button.hasAttribute("data-filtered")).toBe(false);
      expect(button.textContent).toBe("");

      act(() => {
        useHistorySearchStore.getState().update({
          repos: ["acme/web"],
          ownershipScopes: ["mine"],
        });
      });

      expect(button.getAttribute("aria-label")).toBe("Filter, 2 applied");
      expect(button.hasAttribute("data-filtered")).toBe(true);
      expect(button.textContent).toBe("2");
    });

    it("sets whether bots and threads nest under tasks from the sort menu", async () => {
      renderDrawer();
      const trigger = await screen.findByRole("button", {
        name: "Sort: Most recent",
      });
      const toggle = async (): Promise<void> => {
        fireEvent.keyDown(trigger, { key: "Enter" });
        fireEvent.click(
          await screen.findByRole("menuitemcheckbox", {
            name: "Show bots and threads",
          }),
        );
      };

      await toggle();
      expect(useLayoutStore.getState().arrangement.sideTabView).toBe("bots");

      await toggle();
      expect(useLayoutStore.getState().arrangement.sideTabView).toBe("tabs");
    });

    it("clears the filters from the filter surface, keeping the search and sort, and Done closes it", async () => {
      rememberSearch({
        query: "match",
        sort: "oldest",
        sortExplicit: true,
        repos: ["acme/web"],
        ownershipScopes: ["mine"],
      });
      renderDrawer();
      expect(screen.queryByTestId("sidebar-task-history-filters")).toBeNull();

      fireEvent.click(
        await screen.findByRole("button", { name: "Filter, 2 applied" }),
      );
      const filters = await screen.findByTestId("sidebar-task-history-filters");
      expect(within(filters).getByText("Filter tasks")).toBeTruthy();
      const clear = within(filters).getByRole("button", { name: "Clear" });

      fireEvent.click(clear);

      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "match",
        sort: "oldest",
        sortExplicit: true,
        repos: [],
        ownershipScopes: [],
      });
      expect(clear.hasAttribute("disabled")).toBe(true);

      fireEvent.click(within(filters).getByRole("button", { name: "Done" }));

      await waitFor(() => {
        expect(screen.queryByTestId("sidebar-task-history-filters")).toBeNull();
      });
    });
  });

  describe("the task on screen", () => {
    /** Tabs for tasks `a` and `b`, `b`'s in front. */
    function openTwoTaskTabs(): void {
      const refs = ["a", "b"].map((epicId): TabRef => {
        useEpicCanvasStore
          .getState()
          .seedEpic(epicId, { tabId: `tab-${epicId}`, name: epicId }, []);
        return { kind: "epic", id: `tab-${epicId}` };
      });
      useTabsStore.setState({
        version: 2,
        items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
        activeItemId: tabItemId({ kind: "epic", id: "tab-b" }),
        stripOrder: refs,
        systemTabs: { history: null, settings: null },
      });
    }

    it("marks its row and no other", async () => {
      testState.items = ["a", "b", "c"].map((id) =>
        historyItem({ id, title: id, updatedAtMs: NOW_MS }),
      );
      openTwoTaskTabs();
      renderDrawer();

      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(
        rows.map((row) => [
          row.getAttribute("aria-pressed"),
          row.hasAttribute("data-open-task"),
        ]),
      ).toEqual([
        [null, false],
        ["true", true],
        [null, false],
      ]);
    });

    it("omits Open in Background and Already open for an already-open task tab", async () => {
      testState.items = [
        historyItem({ id: "a", title: "a", updatedAtMs: NOW_MS }),
        historyItem({ id: "b", title: "b", updatedAtMs: NOW_MS }),
      ];
      openTwoTaskTabs();
      renderDrawer();
      fireEvent.click(await screen.findByTestId("switcher-more-a"));

      expect(
        await screen.findByRole("menuitem", { name: "Rename" }),
      ).not.toBeNull();
      expect(screen.queryByTestId("epics-list-row-open-background")).toBeNull();
      expect(screen.queryByText("Already open")).toBeNull();
    });
  });

  // The feed's order is pinned-first then `updatedAt`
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
    it("draws needs-you counts and failure flags in the real history rows", async () => {
      testState.items = [
        historyItem({
          id: "task-0",
          title: "Pinned task",
          updatedAtMs: NOW_MS,
          isPinned: true,
        }),
        historyItem({
          id: "task-3",
          title: "Three approvals",
          updatedAtMs: NOW_MS - 1,
        }),
        historyItem({
          id: "task-4",
          title: "Working task",
          updatedAtMs: NOW_MS - 2,
        }),
        historyItem({
          id: "task-5",
          title: "Failed task",
          updatedAtMs: NOW_MS - 3,
        }),
        historyItem({
          id: "task-6",
          title: "Both states",
          updatedAtMs: NOW_MS - 4,
        }),
        historyItem({
          id: "task-7",
          title: "Unread done task",
          updatedAtMs: NOW_MS - 5,
        }),
      ];
      workAgents({
        "task-4": { turn: ["agent-a"], background: [] },
        "task-6": { turn: ["agent-b"], background: [] },
      });
      testState.indicators = {
        "task-7": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
          unreadWorthReading: true,
        },
        "task-5": {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
        "task-6": {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "approval-0",
            at: 1000,
            epicId: "task-0",
            entry: { kind: "approval.requested", agentTitle: "Agent 0" },
          }),
          ...Array.from({ length: 3 }, (_, index) =>
            cloudRow({
              entryId: `approval-3-${String(index)}`,
              at: 999 - index,
              epicId: "task-3",
              entry: {
                kind: "approval.requested",
                agentTitle: `Agent ${String(index)}`,
              },
            }),
          ),
          ...Array.from({ length: 2 }, (_, index) =>
            cloudRow({
              entryId: `approval-6-${String(index)}`,
              at: 990 - index,
              epicId: "task-6",
              entry: {
                kind: "approval.requested",
                agentTitle: `Agent ${String(index)}`,
              },
            }),
          ),
        ],
        summary: { totalCount: 6, unreadCount: 6, attentionCount: 6 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });

      renderCloudDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");
      const row = (title: string): HTMLElement => {
        const found = rows.find((candidate) =>
          candidate.textContent.includes(title),
        );
        if (found === undefined) throw new Error(`missing task row ${title}`);
        return found;
      };
      const expectPing = (
        taskId: string,
        kind: "needs-you" | "failed",
        digit: string,
        words: string,
      ): void => {
        const ping = within(row(taskId)).getByTestId(
          `mobile-nav-task-${kind}-ping`,
        );
        expect(ping.querySelector("[aria-hidden]")?.textContent).toBe(digit);
        expect(ping.querySelector(".sr-only")?.textContent).toBe(words);
      };

      expectPing("Pinned task", "needs-you", "1", "1 needs you");
      expect(
        within(row("Pinned task")).getByTestId("mobile-nav-task-pin"),
      ).toBeTruthy();
      expectPing("Three approvals", "needs-you", "3", "3 need you");
      expect(
        within(row("Working task")).getByRole("img", { name: "1 running" }),
      ).toBeTruthy();
      expectPing("Failed task", "failed", "1", "Failed");
      expectPing("Both states", "needs-you", "2", "2 need you");
      expectPing("Both states", "failed", "1", "Failed");
      expectFollows(
        within(row("Both states")).getByTestId("side-tab-meter"),
        within(row("Both states")).getByTestId(
          "mobile-nav-task-needs-you-ping",
        ),
      );
      expectUnreadName(row("Unread done task"), "Unread done task");
      for (const id of ["Pinned task", "Three approvals", "Failed task"]) {
        expect(within(row(id)).queryByTestId("side-tab-meter")).toBeNull();
        expectReadName(row(id), id);
      }
    });

    it("does not count or flag a known archived bot worker on the phone menu", async () => {
      testState.items = [
        historyItem({
          id: "task-hidden",
          title: "Archived task",
          updatedAtMs: NOW_MS,
        }),
      ];
      testState.indicators = {
        "task-hidden": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 0,
          unreadWorthReading: false,
        },
      };
      warmEpic("task-hidden", [
        chatProjection("archived-bot", {
          chatKind: "bot",
          archivedAt: 1,
        }),
        chatProjection("chat-archived-worker", {
          chatKind: "agent",
          parentId: "archived-bot",
        }),
      ]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "archived-worker",
            at: 1000,
            epicId: "task-hidden",
            entry: {
              kind: "approval.requested",
              agentTitle: "Archived worker",
            },
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });

      try {
        renderCloudDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        expect(row.textContent).toContain("Archived task");
        expect(
          within(row).queryByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeNull();
      } finally {
        coolAllEpics();
      }
    });

    it("shows an unreadable request as a one-count flag on the phone menu", async () => {
      testState.items = [
        historyItem({
          id: "task-unreadable",
          title: "Unreadable task",
          updatedAtMs: NOW_MS,
        }),
      ];
      testState.indicators = {
        "task-unreadable": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 0,
          unreadWorthReading: false,
        },
      };

      renderCloudDrawer();

      const row = await screen.findByTestId("mobile-nav-task-row");
      const ping = within(row).getByTestId("mobile-nav-task-needs-you-ping");
      expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(ping.querySelector(".sr-only")?.textContent).toBe("Needs you");
    });

    it("updates only the phone menu row whose needs-you count changed", async () => {
      testState.items = [
        historyItem({ id: "task-a", title: "Task A", updatedAtMs: NOW_MS }),
        historyItem({ id: "task-b", title: "Task B", updatedAtMs: NOW_MS - 1 }),
      ];
      const rows = [
        cloudRow({
          entryId: "ask-a",
          at: 1000,
          epicId: "task-a",
          entry: { kind: "approval.requested", agentTitle: "A" },
        }),
        cloudRow({
          entryId: "ask-b",
          at: 999,
          epicId: "task-b",
          entry: { kind: "approval.requested", agentTitle: "B" },
        }),
      ];
      useCloudNotificationsStore.getState().applySnapshot({
        rows,
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      renderCloudDrawer();
      await screen.findAllByTestId("mobile-nav-task-row");
      const row = (title: string): HTMLElement => {
        const found = screen
          .getAllByTestId("mobile-nav-task-row")
          .find((candidate) => candidate.textContent.includes(title));
        if (found === undefined) throw new Error(`missing task row ${title}`);
        return found;
      };
      const rowA = row("Task A");
      const rowB = row("Task B");
      await within(rowA).findByTestId("mobile-nav-task-needs-you-ping");
      await within(rowB).findByTestId("mobile-nav-task-needs-you-ping");
      const rendersA = testState.needsReadingCalls["task-a"] ?? 0;
      const rendersB = testState.needsReadingCalls["task-b"] ?? 0;
      const mapCalls = testState.needsCountMapCalls;

      act(() => {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [
            ...rows,
            cloudRow({
              entryId: "ask-a-second",
              at: 1001,
              epicId: "task-a",
              entry: { kind: "approval.requested", agentTitle: "A again" },
            }),
          ],
          summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
          version: 2,
        });
      });
      await waitFor(() => {
        expect(
          within(rowA)
            .getByTestId("mobile-nav-task-needs-you-ping")
            .querySelector("[aria-hidden]")?.textContent,
        ).toBe("2");
      });

      expect(testState.needsReadingCalls["task-a"]).toBeGreaterThan(rendersA);
      expect(testState.needsReadingCalls["task-b"] ?? 0).toBe(rendersB);
      expect(testState.needsCountMapCalls - mapCalls).toBe(1);
      expect(rowA.isConnected).toBe(true);
      expect(rowB.isConnected).toBe(true);

      const alphaRendersAfterAdd = testState.needsReadingCalls["task-a"] ?? 0;
      const betaRendersAfterAdd = testState.needsReadingCalls["task-b"] ?? 0;
      const mapCallsAfterAdd = testState.needsCountMapCalls;
      act(() => {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: rows.slice(1),
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
          version: 3,
        });
      });
      await waitFor(() => {
        expect(
          within(rowA).queryByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeNull();
      });
      expect(testState.needsReadingCalls["task-a"]).toBeGreaterThan(
        alphaRendersAfterAdd,
      );
      expect(testState.needsReadingCalls["task-b"] ?? 0).toBe(
        betaRendersAfterAdd,
      );
      expect(testState.needsCountMapCalls - mapCallsAfterAdd).toBe(1);
    });

    it("updates the mounted row from a failure flag to two host failures and clears it", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Open task", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      testState.chatIndicators = {};
      warmEpic("a", [
        chatProjection("bot-a", { chatKind: "bot" }),
        chatProjection("bot-b", { chatKind: "bot" }),
      ]);
      const handle = __getOpenEpicRegistryForTests().peek("a");
      if (handle === null) throw new Error("the task session did not open");
      handle.store.setState({ chatRecordListAuthoritative: true });

      try {
        renderDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        let failed = within(row).getByTestId("mobile-nav-task-failed-ping");
        expect(failed.dataset["pingCount"]).toBe("1");
        expect(failed.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(failed.querySelector(".sr-only")?.textContent).toBe("Failed");
        expect(row.isConnected).toBe(true);

        act(() => {
          testState.chatAnswerFresh = true;
          testState.failedChatIds = new Set(["bot-a", "bot-b"]);
          testState.fleetVersion += 1;
          for (const listener of testState.fleetListeners) listener();
          handle.store.setState((state) => ({ chats: { ...state.chats } }));
        });
        await waitFor(() => {
          failed = within(row).getByTestId("mobile-nav-task-failed-ping");
          expect(failed.dataset["pingCount"]).toBe("2");
          expect(failed.querySelector("[aria-hidden]")?.textContent).toBe("2");
          expect(failed.querySelector(".sr-only")?.textContent).toBe(
            "2 failed",
          );
          expect(row.isConnected).toBe(true);
        });

        act(() => {
          testState.failedChatIds = new Set<string>();
          testState.fleetVersion += 1;
          for (const listener of testState.fleetListeners) listener();
          handle.store.setState((state) => ({ chats: { ...state.chats } }));
        });
        await waitFor(() => {
          expect(
            within(row).queryByTestId("mobile-nav-task-failed-ping"),
          ).toBeNull();
          expect(row.isConnected).toBe(true);
        });
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

    it("shows an amber flag for an unreadable approval", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Open task", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      testState.chatIndicators = {};
      renderDrawer();
      const row = await screen.findByTestId("mobile-nav-task-row");
      const needs = within(row).getByTestId("mobile-nav-task-needs-you-ping");
      expect(needs.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(needs.querySelector(".sr-only")?.textContent).toBe("Needs you");
    });

    it("does not show the stale approval flag after its live chat answers it", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Open task", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      testState.chatIndicators = {};
      warmEpic("a", [chatProjection("chat-live-a", { chatKind: "bot" })]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "live-a",
            at: 1000,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot A" },
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });
      try {
        renderCloudDrawer();
        const answered = await screen.findByTestId("mobile-nav-task-row");
        expect(
          within(answered).queryByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeNull();
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

    it("nests no waiting row for an open task's agent whose live chat already answered", async () => {
      useLayoutStore.setState({
        arrangement: {
          ...useLayoutStore.getState().arrangement,
          sideTabView: "bots",
        },
      });
      testState.items = [
        historyItem({ id: "a", title: "Two bots", updatedAtMs: NOW_MS }),
      ];
      const pending = {
        unreadFailure: false,
        pendingFork: false,
        pendingApproval: true,
        pendingInterview: false,
        unreadDone: false,
        unreadCount: 1,
        unreadWorthReading: false,
      };
      testState.indicators = { a: pending };
      testState.chatIndicators = {
        "chat-live-a": pending,
        "chat-waiting-b": pending,
      };
      useEpicCanvasStore
        .getState()
        .seedEpic("a", { tabId: "tab-a", name: "Two bots" }, []);
      const ref: TabRef = { kind: "epic", id: "tab-a" };
      useTabsStore.setState({
        version: 2,
        items: [{ kind: "tab", id: tabItemId(ref), ref }],
        activeItemId: tabItemId(ref),
        stripOrder: [ref],
        systemTabs: { history: null, settings: null },
      });
      warmEpic("a", [
        chatProjection("chat-live-a", { chatKind: "bot" }),
        chatProjection("chat-waiting-b", { chatKind: "bot" }),
      ]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "live-a",
            at: 1000,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot A" },
          }),
          cloudRow({
            entryId: "waiting-b",
            at: 999,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot B" },
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      try {
        renderCloudDrawer();
        const group = await screen.findByTestId("strip-agent-group");
        expect(
          within(group).getByTestId("strip-agent-chat-waiting-b"),
        ).toBeTruthy();
        expect(
          within(group).queryByTestId("strip-agent-chat-live-a"),
        ).toBeNull();
      } finally {
        cleanup();
        disposeAllChatSessions();
        coolAllEpics();
      }
    });

    it("counts a sibling bot when another bot answers live", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Two bots", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      warmEpic("a", [
        chatProjection("chat-live-a", { chatKind: "bot" }),
        chatProjection("chat-waiting-b", { chatKind: "bot" }),
      ]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "live-a",
            at: 1000,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot A" },
          }),
          cloudRow({
            entryId: "waiting-b",
            at: 999,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot B" },
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      try {
        renderCloudDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        const ping = within(row).getByTestId("mobile-nav-task-needs-you-ping");
        expect(ping.getAttribute("data-ping-count")).toBe("1");
        expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(ping.querySelector(".sr-only")?.textContent).toBe("1 needs you");
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

    it("keeps an unreadable sibling request flagged while another bot is live", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Two bots", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      warmEpic("a", [
        chatProjection("chat-live-a", { chatKind: "bot" }),
        chatProjection("chat-other-b", { chatKind: "bot" }),
      ]);
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      try {
        renderCloudDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        const ping = within(row).getByTestId("mobile-nav-task-needs-you-ping");
        expect(ping.getAttribute("data-ping-count")).toBe("1");
        expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(ping.querySelector(".sr-only")?.textContent).toBe("Needs you");
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

    it("counts the waiting sibling when a live bot answered its own request", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Two bots", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      warmEpic("a", [
        chatProjection("chat-live-a", { chatKind: "bot" }),
        chatProjection("chat-waiting-b", { chatKind: "bot" }),
      ]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "live-a",
            at: 1000,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot A" },
          }),
          cloudRow({
            entryId: "waiting-b",
            at: 999,
            epicId: "a",
            entry: { kind: "approval.requested", agentTitle: "Bot B" },
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      try {
        renderCloudDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        const ping = within(row).getByTestId("mobile-nav-task-needs-you-ping");
        expect(ping.getAttribute("data-ping-count")).toBe("1");
        expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(ping.querySelector(".sr-only")?.textContent).toBe("1 needs you");
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

    it("keeps the unreadable request flag when a sibling bot is live", async () => {
      testState.items = [
        historyItem({ id: "a", title: "Two bots", updatedAtMs: NOW_MS }),
      ];
      testState.indicators = {
        a: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      warmEpic("a", [
        chatProjection("chat-live-a", { chatKind: "bot" }),
        chatProjection("chat-other-b", { chatKind: "bot" }),
      ]);
      holdChatSession({
        epicId: "a",
        chatId: "chat-live-a",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      try {
        renderCloudDrawer();
        const row = await screen.findByTestId("mobile-nav-task-row");
        const ping = within(row).getByTestId("mobile-nav-task-needs-you-ping");
        expect(ping.getAttribute("data-ping-count")).toBe("1");
        expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(ping.querySelector(".sr-only")?.textContent).toBe("Needs you");
      } finally {
        cleanup();
        coolAllEpics();
      }
    });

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

    it("opens an owned task's menu in the exact drawer order", async () => {
      prepareTaskMenuFixture(
        [ownedTask("a", "hello", false)],
        new Map([["a", [historyWorktree("a")]]]),
      );
      renderDrawer();
      const trigger = await screen.findByTestId("switcher-more-a");

      fireEvent.click(trigger);

      const menu = screen.getByRole("menu");
      const orderedEntries = Array.from(
        menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]'),
        (item) => {
          if (item.getAttribute("data-testid") === "task-type-option-task-a") {
            return "Task";
          }
          if (
            item.getAttribute("data-testid") === "task-type-option-factory-a"
          ) {
            return "Factory";
          }
          return item.textContent.trim();
        },
      );
      expect(orderedEntries).toEqual([
        "Rename",
        "Pin",
        "Move to…",
        "Task",
        "Factory",
        "Labels",
        "Sweep Worktrees…",
        "Delete",
      ]);
      expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
      const separators = menu.querySelectorAll('[role="separator"]');
      const lastDivider = separators.item(separators.length - 1);
      const sweep = screen.getByTestId("epics-list-row-sweep-menu");
      expect(lastDivider.nextElementSibling).toBe(sweep);
      expect(lastDivider.previousElementSibling?.getAttribute("role")).not.toBe(
        "separator",
      );
    });

    it("copies the task address from the task list dropdown", async () => {
      rowMenuActionSpies.host = { webAppBaseUrl: "https://app.test" };
      const writeText = vi.fn(() => Promise.resolve());
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      try {
        prepareTaskMenuFixture(
          [ownedTask("copy-task", "To share", false)],
          new Map(),
        );
        renderDrawer();
        const menu = await openTaskMenu("copy-task");
        fireEvent.click(
          within(menu).getByRole("menuitem", { name: "Copy link" }),
        );
        expect(writeText).toHaveBeenCalledExactlyOnceWith(
          "https://app.test/task/copy-task",
        );
      } finally {
        rowMenuActionSpies.host = null;
        vi.unstubAllGlobals();
      }
    });

    it("renames from the row menu and returns focus after Save and Cancel", async () => {
      prepareTaskMenuFixture(
        [ownedTask("rename", "Old title", false)],
        new Map(),
      );
      renderDrawer();
      await screen.findByTestId("switcher-more-rename");

      await openTaskMenu("rename");
      fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
      const input = await screen.findByTestId("switcher-rename-input-rename");
      fireEvent.change(input, { target: { value: "New title" } });
      fireEvent.click(screen.getByTestId("switcher-rename-save-rename"));

      await waitFor(() => {
        expect(rowMenuActionSpies.rename).toHaveBeenCalledTimes(1);
      });
      expect(rowMenuActionSpies.rename.mock.calls[0]?.[0]).toMatchObject({
        epicDelta: { id: "rename", title: "New title" },
      });
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("data-testid")).toBe(
          "switcher-more-rename",
        ),
      );

      await openTaskMenu("rename");
      fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
      await screen.findByTestId("switcher-rename-dialog");
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() =>
        expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
      );
      expect(rowMenuActionSpies.rename).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("data-testid")).toBe(
          "switcher-more-rename",
        ),
      );
    });

    it("pins and unpins through the row menu, and disables Pin while pending", async () => {
      prepareTaskMenuFixture(
        [
          ownedTask("unPinned", "Not pinned", false),
          ownedTask("pinned", "Pinned", true),
          ownedTask("pending", "Pending", false),
        ],
        new Map(),
      );
      rowMenuActionSpies.pendingPinnedIds.add("pending");
      renderDrawer();

      await openTaskMenu("unPinned");
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
      expect(rowMenuActionSpies.pin).toHaveBeenCalledWith({
        epicId: "unPinned",
        pinned: true,
        isLocalHome: false,
        hostId: null,
      });

      await openTaskMenu("pinned");
      fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
      expect(rowMenuActionSpies.pin).toHaveBeenCalledWith({
        epicId: "pinned",
        pinned: false,
        isLocalHome: false,
        hostId: null,
      });

      await openTaskMenu("pending");
      expect(
        screen
          .getByRole("menuitem", { name: "Pin" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("offers Sweep only when the row owns worktrees here or lists a chat elsewhere", async () => {
      prepareTaskMenuFixture(
        [
          {
            ...ownedTask("localWorktree", "Local worktree", false),
            isLocalHome: true,
          },
          {
            ...ownedTask("remoteChats", "Remote chats", false),
            chatHostIds: ["host-elsewhere"],
          },
          { ...ownedTask("noSweep", "No worktree", false), chatHostIds: [] },
        ],
        new Map([["localWorktree", [historyWorktree("localWorktree")]]]),
      );
      renderDrawer();

      await openTaskMenu("localWorktree");
      expect(screen.getByTestId("epics-list-row-sweep-menu")).toBeTruthy();
      fireEvent.click(screen.getByTestId("epics-list-row-sweep-menu"));
      await screen.findByTestId("sweep-worktrees-dialog");
      fireEvent.click(screen.getByTestId("sweep-worktrees-cancel"));
      await waitFor(() =>
        expect(screen.queryByTestId("sweep-worktrees-dialog")).toBeNull(),
      );
      expect(rowMenuActionSpies.sweep).not.toHaveBeenCalled();

      await openTaskMenu("remoteChats");
      expect(screen.getByTestId("epics-list-row-sweep-menu")).toBeTruthy();
      await closeTaskMenu();

      await openTaskMenu("noSweep");
      expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
      expect(screen.queryByTestId("epics-list-row-sweep-menu")).toBeNull();
    });

    it("asks before deleting, then sends only the confirmed task id", async () => {
      prepareTaskMenuFixture(
        [ownedTask("delete", "Delete me", false)],
        new Map(),
      );
      renderDrawer();
      await screen.findByTestId("switcher-more-delete");

      await openTaskMenu("delete");
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      const cancelDialog = await screen.findByRole("alertdialog");
      fireEvent.click(
        within(cancelDialog).getByRole("button", { name: "Cancel" }),
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(rowMenuActionSpies.delete).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("data-testid")).toBe(
          "switcher-more-delete",
        ),
      );

      await openTaskMenu("delete");
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      const confirmDialog = await screen.findByRole("alertdialog");
      fireEvent.click(
        within(confirmDialog).getByRole("button", { name: "Delete task" }),
      );
      expect(rowMenuActionSpies.delete).toHaveBeenCalledTimes(1);
      expect(rowMenuActionSpies.delete.mock.calls[0]?.[0]).toMatchObject({
        ids: ["delete"],
      });
    });

    it("hands a failed-delete retry to History while the drawer is mounted", async () => {
      prepareTaskMenuFixture(
        [ownedTask("retry-delete", "Retry delete", false)],
        new Map(),
      );
      renderDrawer();
      const openHistory = vi.fn();
      const modalApi: SystemTabModalApi = {
        active: null,
        openSettings: () => undefined,
        openHistory,
        close: () => undefined,
        setSection: () => undefined,
        isOverlayActive: () => false,
      };
      setSystemTabModalApi(modalApi);

      await openTaskMenu("retry-delete");
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete task" }),
      );
      const leftBehind =
        rowMenuActionSpies.delete.mock.calls[0]?.[0].leftBehind;
      if (leftBehind === undefined)
        throw new Error("delete action has no retry handler");

      act(() => {
        expect(leftBehind.onTryAgain(["retry-delete"])).toBe(true);
      });
      expect(openHistory).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    it("disables Rename and Delete without edit access", async () => {
      prepareTaskMenuFixture(
        [
          ownedTask("owner", "Owner row", false),
          {
            ...historyItem({
              id: "no-access",
              title: "No access row",
              updatedAtMs: NOW_MS,
            }),
            ownership: "shared",
            permissionRole: null,
          },
        ],
        new Map(),
      );
      renderDrawer();

      await openTaskMenu("owner");
      expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
      expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
      await closeTaskMenu();

      await openTaskMenu("no-access");
      const rename = screen.getByRole("menuitem", { name: "Rename" });
      const deleteItem = screen.getByRole("menuitem", { name: /Delete/ });
      expect(rename.getAttribute("aria-disabled")).toBe("true");
      expect(deleteItem.getAttribute("aria-disabled")).toBe("true");
      expect(deleteItem.textContent).toContain(
        "You don't have permission to delete this task.",
      );
    });

    it("opens the menu by keyboard and assistive click, then returns focus to its trigger", async () => {
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS }),
      ];
      renderDrawer();
      const trigger = await screen.findByTestId("switcher-more-a");

      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      expect(await screen.findByRole("menu")).not.toBeNull();
      expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
      fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "switcher-more-a",
      );

      fireEvent.click(screen.getByTestId("switcher-more-a"));
      expect(await screen.findByRole("menu")).not.toBeNull();
    });

    it.each([
      ["local-only", { isLocalHome: true }],
      ["preserved", { isPreservedOrphan: true }],
    ] as const)(
      "omits organization entries on a %s row",
      async (_name, flags) => {
        setMobileApp(true);
        setPhoneLayoutOnly(true);
        testState.items = [
          {
            ...historyItem({
              id: "ordinary",
              title: "Ordinary",
              updatedAtMs: NOW_MS,
            }),
            permissionRole: "owner",
          },
          {
            ...historyItem({
              id: "special",
              title: "Special",
              updatedAtMs: NOW_MS,
            }),
            permissionRole: "owner",
            ...flags,
          },
        ];
        testState.organizationContext = organizationContextOf(labelsView({}));
        renderDrawer();
        fireEvent.click(await screen.findByTestId("switcher-more-ordinary"));
        expect(
          await screen.findByRole("menuitem", { name: "Move to…" }),
        ).not.toBeNull();
        expect(screen.queryAllByRole("menuitemradio")).toHaveLength(2);
        expect(
          await screen.findByRole("menuitem", { name: "Labels" }),
        ).not.toBeNull();
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Escape",
        });
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

        fireEvent.click(screen.getByTestId("switcher-more-special"));
        await screen.findByRole("menuitem", { name: "Rename" });

        expect(screen.queryByRole("menuitem", { name: "Move to…" })).toBeNull();
        expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
        expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();
      },
    );

    it("hides Type on an assistant task", async () => {
      setMobileApp(true);
      setPhoneLayoutOnly(true);
      const userId = "u1";
      const assistantTaskId = assistantTaskIdFor(userId);
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId,
          userName: "devansh",
          email: "traycer@example.com",
          avatarUrl: null,
        },
        contextMetadata: { userId, username: "devansh" },
      });
      testState.organizationContext = organizationContextOf(labelsView({}));
      testState.items = [
        {
          ...historyItem({
            id: "ordinary-assistant-test",
            title: "Ordinary",
            updatedAtMs: NOW_MS,
          }),
          permissionRole: "owner",
        },
        {
          ...historyItem({
            id: assistantTaskId,
            title: "Assistant",
            updatedAtMs: NOW_MS,
          }),
          permissionRole: "owner",
        },
      ];
      renderDrawer();
      fireEvent.click(
        await screen.findByTestId("switcher-more-ordinary-assistant-test"),
      );
      expect(
        await screen.findByRole("menuitem", { name: "Move to…" }),
      ).not.toBeNull();
      expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
      expect(
        await screen.findByRole("menuitem", { name: "Labels" }),
      ).not.toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      fireEvent.click(
        await screen.findByTestId(`switcher-more-${assistantTaskId}`),
      );
      await screen.findByRole("menuitem", { name: "Rename" });

      expect(
        await screen.findByRole("menuitem", { name: "Move to…" }),
      ).not.toBeNull();
      expect(
        await screen.findByRole("menuitem", { name: "Labels" }),
      ).not.toBeNull();
      expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
    });

    it("offers Delete on a phase row, but no menu on a task being deleted", async () => {
      setMobileApp(true);
      useAuthStore.setState({ status: "signed-in" });
      testState.items = [
        {
          ...historyItem({
            id: "ordinary",
            title: "Ordinary",
            updatedAtMs: NOW_MS,
          }),
          permissionRole: "owner",
        },
        {
          ...historyItem({ id: "phase", title: "Phase", updatedAtMs: NOW_MS }),
          taskType: "phase",
          permissionRole: "owner",
        },
        {
          ...historyItem({
            id: "deleting",
            title: "Deleting",
            updatedAtMs: NOW_MS,
          }),
          permissionRole: "owner",
        },
      ];
      renderDrawer();
      fireEvent.click(await screen.findByTestId("switcher-more-ordinary"));
      expect(await screen.findByRole("menu")).not.toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      const held = holdEpicBatchDelete(queryClient, ["deleting"]);
      const phase = rowTitled(
        await screen.findAllByTestId("mobile-nav-task-row"),
        "Phase",
      );

      fireEvent.click(screen.getByTestId("switcher-more-phase"));
      const phaseMenu = await screen.findByRole("menu");
      expect(within(phaseMenu).getAllByRole("menuitem")).toHaveLength(1);
      expect(
        within(phaseMenu).getByRole("menuitem", { name: "Delete" }),
      ).not.toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(screen.queryByTestId("switcher-more-deleting")).toBeNull();
      fireEvent.click(phase);
      expect(rowSpies.activateTabIntent.mock.calls.at(0)?.[1]).toMatchObject({
        kind: "open-phase-migration",
      });

      await act(async () => {
        await held.settle();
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

    it("renders no leading glyph, meter or bold name on an idle task row", async () => {
      // Every row is a task, so a default glyph would carry nothing and cost
      // the title width; an idle row with nothing unread shows none.
      testState.items = [
        historyItem({ id: "a", title: "hello", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(rows[0]?.querySelector("svg")).toBeNull();
      expect(within(rows[0]).queryByTestId("side-tab-meter")).toBeNull();
      expectReadName(rows[0], "hello");
    });

    it("shows a meter of the working agents on a task with agents at work", async () => {
      testState.items = [
        historyItem({ id: "a", title: "busy", updatedAtMs: NOW_MS - DAY_MS }),
        historyItem({ id: "b", title: "quiet", updatedAtMs: NOW_MS - DAY_MS }),
      ];
      workAgents({ a: { turn: ["agent-a"], background: ["agent-b"] } });
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const busyRow = rowTitled(rows, "busy");
      const meter = within(busyRow).getByRole("img", {
        name: "1 running, 1 background",
      });
      expect(
        Array.from(meter.querySelectorAll("[data-pip]"), (pip) =>
          pip.getAttribute("data-pip"),
        ),
      ).toEqual(["turn", "background"]);
      // Working is not unread: the name stays as it was.
      expectReadName(busyRow, "busy");
      expect(
        within(rowTitled(rows, "quiet")).queryByTestId("side-tab-meter"),
      ).toBeNull();
    });

    it("shows the pin before the name and the meter after it on a pinned running task", async () => {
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
      workAgents({ a: { turn: ["agent-a"], background: [] } });
      renderDrawer();
      const row = await screen.findByTestId("mobile-nav-task-row");

      const pin = within(row).getByTestId("mobile-nav-task-pin");
      const name = within(row).getByTestId("mobile-nav-task-name");
      const meter = within(row).getByRole("img", { name: "1 running" });
      expectFollows(pin, name);
      expectFollows(name, meter);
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
      expect(within(greenRow).queryByTestId("side-tab-meter")).toBeNull();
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

    it("renders Pin then coloured FactoryBadge before the name on pinned factories, with running as a meter and unread as a bold name", async () => {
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
      workAgents({ "f-running": { turn: ["agent-a"], background: [] } });
      testState.indicators = { "f-done": UNREAD_DONE };
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      const runningRow = rowTitled(rows, "Pinned running factory");
      const runningPin = within(runningRow).getByTestId("mobile-nav-task-pin");
      const runningBadge = requireFactoryBadge(runningRow);
      const runningName = within(runningRow).getByTestId(
        "mobile-nav-task-name",
      );
      const runningMeter = within(runningRow).getByRole("img", {
        name: "1 running",
      });
      expect(runningBadge.fill).toBe("#3fa66a");
      expectFollows(runningPin, runningBadge.svg);
      expectFollows(runningBadge.svg, runningName);
      expectFollows(runningName, runningMeter);
      expectReadName(runningRow, "Pinned running factory");

      const doneRow = rowTitled(rows, "Pinned unread factory");
      const donePin = within(doneRow).getByTestId("mobile-nav-task-pin");
      const doneBadge = requireFactoryBadge(doneRow);
      const doneName = within(doneRow).getByTestId("mobile-nav-task-name");
      expect(doneBadge.fill).toBe("#e0873f");
      expectFollows(donePin, doneBadge.svg);
      expectFollows(doneBadge.svg, doneName);
      expectUnreadName(doneRow, "Pinned unread factory");
      expect(within(doneRow).queryByTestId("side-tab-meter")).toBeNull();
    });

    it("says a local-home row is not synced in words, with no leading glyph", async () => {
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
      expect(rows[0]?.querySelector("svg")).toBeNull();
      expect(rows[0]?.querySelector('[role="status"]')).toBeNull();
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

    it("draws the name of a task with an unread result in bold and says unread, through its own provider", async () => {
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
      expectUnreadName(rowTitled(rows, "done"), "done");
      expectReadName(rowTitled(rows, "quiet"), "quiet");
    });

    it("never looks a phase up for live activity or notifications", async () => {
      // A phase is not an epic: its `epicId` is a phase id. Its row draws no
      // meter even when that id has agents at work, and the notification query
      // is asked about the epics beside it only.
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
      workAgents({ p: { turn: ["agent-a"], background: [] } });
      renderDrawer();
      const rows = await screen.findAllByTestId("mobile-nav-task-row");

      expect(
        within(rowTitled(rows, "Legacy phase")).queryByTestId("side-tab-meter"),
      ).toBeNull();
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
