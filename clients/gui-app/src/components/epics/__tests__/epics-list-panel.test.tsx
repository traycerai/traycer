import "./stub-sweep-dialog-host-hooks";

import userEvent from "@testing-library/user-event";
import type {
  ListTasksCompleteness,
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { TaskOrganization } from "@traycer/protocol/host/organization/schemas";
import type { ChatSearchMessageHitsStatus } from "@/hooks/chats/use-chat-search-message-hits";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import type { OrganizationDialog } from "@/components/organization/organization-dialogs";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import {
  findFactoryBadge,
  requireFactoryBadge,
} from "@/components/task-bots/__tests__/factory-badge-probe";

// The in-progress lift (`useInProgressHistoryItems`) backfills a running task
// no listed page carries through `epic.getTaskContexts`, which needs a host
// runtime this suite deliberately does not mount. Inert here: nothing is
// running in these fixtures, so the lift has nothing to lift either way.
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => {
  const emptyResult = () => ({
    tasksById: new Map(),
    resolutionsById: new Map(),
    pendingTaskIds: new Set<string>(),
    homeAnsweredTaskIds: new Set<string>(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  });
  return {
    useEpicGetTaskContexts: emptyResult,
    useEpicGetTaskContextsForClient: emptyResult,
  };
});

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

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
    readonly unaskedHostIds: ReadonlySet<string>;
  }) =>
    input.scopes.map((scope) => ({
      hostId: scope.hostId,
      chatIds: scope.chatIds,
      dead: false,
      reachable: true,
      asked: !input.unaskedHostIds.has(scope.hostId),
      data: {
        epics: {},
        chats: Object.fromEntries(
          scope.chatIds
            .filter((chatId) =>
              testState.failedChatIdsByHost[scope.hostId]?.includes(chatId),
            )
            .map((chatId) => [
              chatId,
              {
                unreadFailure: true,
                pendingApproval: false,
                pendingInterview: false,
                unreadDone: false,
              },
            ]),
        ),
      },
      hasAnswer: true,
      isPending: false,
      error: null,
    })),
}));

// Organization context is only present in tests that exercise its dialog.
const organizationState = vi.hoisted(() => ({
  value: null as {
    readonly supported: boolean;
    readonly userId: string | null;
    readonly readView: () => undefined;
    readonly subscribeView: (listener: () => void) => () => void;
    readonly openDialog: (dialog: OrganizationDialog) => void;
  } | null,
  openDialog: vi.fn<(dialog: OrganizationDialog) => void>(),
}));

const pullToRefreshTest = vi.hoisted(() => ({
  onRefresh: null as (() => Promise<unknown>) | null,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return {
    ...actual,
    useIsMobileViewport: () => testState.mobileViewport,
  };
});

vi.mock("@/components/epics/mobile/use-pull-to-refresh", () => ({
  PULL_INDICATOR_REST_PX: (128 * 64) / 192,
  usePullToRefresh: (args: { readonly onRefresh: () => Promise<unknown> }) => {
    pullToRefreshTest.onRefresh = args.onRefresh;
    return {
      pullPx: 0,
      isPulling: false,
      isRefreshing: false,
      isArmed: false,
    };
  },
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
    useOrganization: () => organizationState.value,
    useOrganizationTasks: () => null,
    ...organizationViewHookOverrides(
      () => organizationState.value?.readView(),
      actual.taskOrganization,
    ),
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
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useInlineRename } from "@/hooks/ui/use-inline-rename";
import { useCloudEpicTasksQueryForClient } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { ScopedEpicsListPanel } from "./scoped-panel-harness";
import {
  PickerEpicsListPanel,
  type EpicsListPanelVariant,
} from "@/components/epics/epics-list-panel";
import { EpicsListHostRequiresCloudToList } from "@/components/epics/epics-list-shared";
import { historyRowProvenanceLabel } from "@/components/epics/history-row-provenance";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { buildHistoryItemsFromTasks } from "@/components/home/data/home-page.data";
import type {
  HistoryFacets,
  UseHistoryQueryParams,
} from "@/hooks/home/use-history-query";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { harnessDisplayName } from "@/components/session-import/session-import-model";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import type { DesktopWindowsBridge } from "@/lib/windows/types";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@/lib/host";
import {
  __resetCloudEpicTasksClientsForTests,
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import {
  completeLocalHistoryRead,
  computerLocalHomeRow,
  computerPageWithLocalRowsAt16,
  pendingLocalFirstCachePage,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  historyReplicaAddress,
  historyReplicaService,
  rememberHistoryFirstPage,
} from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import type { EpicCanvasState, EpicViewTab } from "@/stores/epics/canvas/types";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { cloudRow } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";

import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import { ownTaskLabel } from "@/__tests__/organization-label-fixtures";
import { EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

/**
 * Light up the desktop "Open in New Window" path: both the renderer context
 * bridge (gates the menu item via `useWindowsBridge`) and the module-level
 * ownership bridge (gates `useEpicOpenInNewWindowFlow.isAvailable`) must be set.
 */
function enableDesktopBridge(): void {
  const bridge = stubWindowsBridge();
  testState.bridge = bridge;
  setDesktopEpicOwnershipBridge(bridge);
}

function stubWindowsBridge(): DesktopWindowsBridge {
  const disposable = { dispose: vi.fn() };
  return {
    windowId: "window-test",
    list: vi.fn(() => Promise.resolve([])),
    onChange: vi.fn(() => disposable),
    requestNew: vi.fn(() => Promise.resolve()),
    requestFocus: vi.fn(() => Promise.resolve()),
    requestClose: vi.fn(() => Promise.resolve()),
    requestOpenEpicInNewWindow: vi.fn(() =>
      Promise.resolve({ result: "focused", windowId: "window-test" } as const),
    ),
    ownership: {
      snapshot: vi.fn(() => Promise.resolve([])),
      claim: vi.fn(() => Promise.resolve({ ok: true } as const)),
      release: vi.fn(() => Promise.resolve()),
      onChange: vi.fn(() => disposable),
    },
    perWindowState: {
      get: vi.fn(() =>
        Promise.resolve({
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
        }),
      ),
      update: vi.fn(() => Promise.resolve()),
      onChange: vi.fn(() => disposable),
    },
    authSession: {
      get: vi.fn(() =>
        Promise.resolve({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
        } as const),
      ),
      set: vi.fn(() =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      ),
      onChange: vi.fn(() => disposable),
    },
  };
}

interface RenameEpicTitleVariables {
  readonly epicDelta: {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: number;
  };
}

interface SetEpicPinnedVariables {
  // Mirrors production's dispatch-side host. Declared locally here, which is
  // exactly why the compile cannot flag a drift - the assertions below are the
  // only thing that can, and only if they name the key.
  readonly hostId: string | null;
  readonly epicId: string;
  readonly pinned: boolean;
}

interface WorktreeCleanupCandidateStub {
  readonly worktreePath: string;
  readonly repoLabel: string;
  readonly branch: string | null;
  readonly uncommittedCount: number;
  readonly branchStatus: {
    readonly ahead: number | null;
    readonly behind: number | null;
    readonly mergedIntoDefault: boolean;
  } | null;
  readonly ownerEpicIds: ReadonlyArray<string>;
  // The shared-classifier verdict the hook computes (post-delete owners emptied);
  // it drives the default-checked state. Injected directly in these dialog tests.
  readonly provenRemovable: boolean;
}

interface DeleteEpicsVariables {
  readonly ids: string[];
  readonly isLocalHomedNow: (epicId: string) => boolean;
  readonly boundUserId: string | null;
  readonly worktreeCleanup: {
    readonly candidates: ReadonlyArray<{
      readonly worktreePath: string;
      readonly ownerEpicIds: ReadonlyArray<string>;
    }>;
  } | null;
}

interface MountedHistoryQueryAdapterValue {
  readonly items: ReadonlyArray<HistoryItem>;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly cloudPagePending: boolean;
  readonly isSettled: boolean;
  readonly error: Error | null;
  readonly hasNextPage: boolean;
  readonly hasUnloadedItems: boolean;
  readonly hostId: string;
  readonly currentUserId: string;
}

const mountedHistoryQueryAdapter = vi.hoisted(() => ({
  value: null as MountedHistoryQueryAdapterValue | null,
  listeners: new Set<() => void>(),
}));

function subscribeMountedHistoryQueryAdapter(listener: () => void): () => void {
  mountedHistoryQueryAdapter.listeners.add(listener);
  return () => mountedHistoryQueryAdapter.listeners.delete(listener);
}

function readMountedHistoryQueryAdapter(): MountedHistoryQueryAdapterValue | null {
  return mountedHistoryQueryAdapter.value;
}

function publishMountedHistoryQueryAdapter(
  value: MountedHistoryQueryAdapterValue,
): void {
  mountedHistoryQueryAdapter.value = value;
  for (const listener of mountedHistoryQueryAdapter.listeners) listener();
}

const testState = vi.hoisted(() => ({
  items: [] as HistoryItem[],
  rootContent: null as ReactNode | null,
  mountEpicAccessCoordinator: false,
  /** Rows the active-Task backfill adds on top of the durable pages. */
  backfillItems: [] as HistoryItem[],
  availableRepos: [] as string[],
  availableWorkspaces: [] as HistoryItem["linkedWorkspaces"],
  notificationIndicatorsByEpicId: {} as SurfaceNotificationIndicators["epics"],
  failedChatIdsByHost: {} as Record<string, ReadonlyArray<string>>,
  notificationFeedMode: null as "local" | "cloud" | null,
  facets: {
    repos: [] as HistoryFacets["repos"],
    workspaces: [] as HistoryFacets["workspaces"],
    ownershipScopes: [] as HistoryFacets["ownershipScopes"],
  },
  isFetching: false,
  isCountPending: false,
  chatHostFilterUnsupported: false,
  filterUnsupported: null as UnsupportedHistoryFilterReason | null,
  mobileViewport: false,
  cloudPagePending: false,
  completeness: null as ListTasksCompleteness | null,
  bridge: null as DesktopWindowsBridge | null,
  worktreeCandidates: [] as WorktreeCleanupCandidateStub[],
  worktreeCandidatesFetching: false,
  worktreesByEpicId: new Map<string, readonly WorktreeHostEntryV12[]>(),
  mutate: vi.fn<(variables: DeleteEpicsVariables) => void>(),
  renameMutate: vi.fn<(variables: RenameEpicTitleVariables) => void>(),
  setPinnedMutate: vi.fn<(variables: SetEpicPinnedVariables) => void>(),
  pendingSetPinnedEpicIds: new Set<string>(),
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  fetchAllItems:
    vi.fn<(signal: AbortSignal) => Promise<readonly HistoryItem[] | null>>(),
  hasNextPage: false,
  hasUnloadedItems: undefined as boolean | undefined,
  isFetchingNextPage: false,
  hostId: "host-test" as string | null,
  currentUserId: "user-test" as string | null,
  /**
   * The account the host client sends requests as. History's `currentUserId`
   * above is a separate reading of the identity (it drives the scope reset);
   * the delete is bound to THIS one, so a case moves it alone to switch the
   * account without History's identity changing.
   */
  requestUserId: "user-test" as string | null,
  /** `true` runs the real `useEpicBatchDelete` against the stub host client. */
  useRealBatchDelete: false,
  /** What the stub host client was asked to send, in order. */
  hostRequests: [] as { readonly method: string; readonly params: unknown }[],
  localContextMatchKey: "[]",
  createdSortAvailable: true,
  // The message-hit section's two inputs. A `null` client is the no-host-runtime
  // reading every case in this file predates, under which the section is not
  // mounted at all - so only the cases that set both see it.
  chatSearchClient: null as { readonly getActiveHostId: () => string } | null,
  chatSearchHits: { kind: "absent" } as ChatSearchMessageHitsStatus,
}));

const stubChatSearchHostClient = { getActiveHostId: () => "host-test" };

// The client `useHostClient()` hands the delete hooks: the account reader the
// panel binds a delete with, and, when a case asks for the real delete hook,
// the hook itself. A Task delete always carries a retry key, so it goes out
// through `requestWithOptions`, which never answers: a case only asks whether
// a request was sent.
const stubDeleteHostClient = {
  onChange: () => () => undefined,
  getActiveHostId: (): string => "host-test",
  getRequestContextUserId: (): string | null => testState.requestUserId,
  createRequesterForHostId: (hostId: string) => ({
    getActiveHostId: () => hostId,
    getRequestContextUserId: (): string | null => testState.requestUserId,
  }),
  requestWithOptions: (method: string, params: unknown): Promise<never> => {
    testState.hostRequests.push({ method, params });
    return new Promise<never>(() => undefined);
  },
};

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => {
    throw new Error("no stream transport in this fixture");
  },
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useOptionalHostClient: () => testState.chatSearchClient,
    useHostClient: () => stubDeleteHostClient,
    useHostBinding: () => ({ hostId: null, hostClient: stubDeleteHostClient }),
  };
});

vi.mock("@/hooks/chats/use-chat-search-message-hits", () => ({
  useChatSearchMessageHits: (): ChatSearchMessageHitsStatus =>
    testState.chatSearchHits,
}));

// Reads the cloud task list through `useHostClient()`, which this fixture has
// no provider for; the section's rows do not need a task name here.
vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () => new Map(),
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));

vi.mock(
  "@/hooks/home/use-optimistic-activity-history-items",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/home/use-optimistic-activity-history-items")
      >();
    return {
      ...actual,
      useOptimisticActivityHistoryItems: (
        input: Parameters<typeof actual.useOptimisticActivityHistoryItems>[0],
      ) => {
        const items = actual.useOptimisticActivityHistoryItems(input);
        return testState.backfillItems.length === 0
          ? items
          : [...testState.backfillItems, ...items];
      },
    };
  },
);

vi.mock("@/hooks/home/use-history-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHistoryQuery: (params: UseHistoryQueryParams) => {
      const mountedHistory = useSyncExternalStore(
        subscribeMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
      );
      const history = mountedHistory ?? {
        items: testState.items,
        isPending: false,
        isFetching: testState.isFetching,
        cloudPagePending: testState.cloudPagePending,
        isSettled: false,
        error: null,
        hasNextPage: testState.hasNextPage,
        hasUnloadedItems: testState.hasUnloadedItems ?? testState.hasNextPage,
        hostId: testState.hostId,
        currentUserId: testState.currentUserId,
      };
      return {
        data: {
          items: history.items,
          availableRepos: testState.availableRepos,
          availableWorkspaces: testState.availableWorkspaces,
          totalCount: history.items.length,
          facets: testState.facets,
          worktreesByEpicId: testState.worktreesByEpicId,
          completeness: testState.completeness,
          chatHostFilterUnsupported: testState.chatHostFilterUnsupported,
          filterUnsupported: testState.filterUnsupported,
        },
        isPending: history.isPending,
        isFetching: history.isFetching,
        isCountPending: testState.isCountPending,
        cloudPagePending: history.cloudPagePending,
        error: history.error,
        hostId: history.hostId,
        sort: params.search.sort,
        createdSortAvailable: testState.createdSortAvailable,
        currentUserId: history.currentUserId,
        localContextMatchKey: testState.localContextMatchKey,
        refetch: testState.refetch,
        refetchTasks: testState.refetch,
        fetchNextPage: testState.fetchNextPage,
        fetchAllItems: testState.fetchAllItems,
        hasUnloadedItems: history.hasUnloadedItems,
        hasNextPage: history.hasNextPage,
        isFetchingNextPage: testState.isFetchingNextPage,
      };
    },
  };
});

vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
      >();
    return {
      ...actual,
      // The real hook is always called (hooks stay unconditional); the flag
      // picks whose result the panel sees.
      useEpicBatchDelete: () => {
        const real = actual.useEpicBatchDelete();
        return testState.useRealBatchDelete
          ? real
          : { isPending: false, mutate: testState.mutate };
      },
    };
  },
);

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: testState.worktreeCandidates,
    isError: false,
    isFetching: testState.worktreeCandidatesFetching,
  }),
}));

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    isPending: false,
    mutate: testState.renameMutate,
  }),
}));

vi.mock("@/components/epics/history-title-rename", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/epics/history-title-rename")
    >();
  return {
    ...actual,
    useHistoryTitleRename: (item: HistoryItem, canEdit: boolean) => {
      const { startEditing, ...rename } = useInlineRename({
        value: item.title,
        canEdit,
        onCommit: (title) =>
          testState.renameMutate({
            epicDelta: { id: item.epicId, title, updatedAt: Date.now() },
          }),
      });
      return { ...rename, isPending: false, startEditing };
    },
  };
});

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({
    mutate: testState.setPinnedMutate,
  }),
  usePendingSetPinnedEpicIds: () => testState.pendingSetPinnedEpicIds,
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

/** A delete's variables without the live home reader, for exact matching. */
function deleteRequestShape(variables: DeleteEpicsVariables | undefined): {
  readonly ids: readonly string[] | undefined;
  readonly worktreeCleanup: DeleteEpicsVariables["worktreeCleanup"] | undefined;
} {
  return {
    ids: variables?.ids,
    worktreeCleanup: variables?.worktreeCleanup,
  };
}

const TEST_ACCESS_HOST_ID = "host-local-first-delete-race";
const TEST_ACCESS_USER_ID = "user-1";
const TEST_ACCESS_CANVAS: EpicCanvasState = createEmptyCanvas();

function openAccessSession(epicId: string): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
  return handle;
}

function signInAccessTestUser(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: TEST_ACCESS_USER_ID,
      userName: "Test User",
      email: "test@example.com",
      avatarUrl: null,
    },
    { userId: TEST_ACCESS_USER_ID, username: "test-user" },
    [],
  );
}

function seedAccessTabs(epicId: string, tabId: string): void {
  const tab: EpicViewTab = { tabId, epicId, name: "Epic One" };
  useEpicCanvasStore.setState({
    tabsById: { [tabId]: tab },
    canvasByTabId: { [tabId]: TEST_ACCESS_CANVAS },
    openTabOrder: [tabId],
    activeTabId: tabId,
    mostRecentTabIdByEpicId: { [epicId]: tabId },
    artifactTreeByEpicId: { [epicId]: [] },
  });
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "tab",
        id: `tab:epic:${tabId}`,
        ref: { kind: "epic", id: tabId },
      },
    ],
    activeItemId: `tab:epic:${tabId}`,
    stripOrder: [{ kind: "epic", id: tabId }],
    systemTabs: { history: null, settings: null },
  });
}

function accessListTask(epicId: string, title: string): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: TEST_ACCESS_USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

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
    recentAtMs: 1_700_000_000_000,
    recentLabel: "about 2 hours ago",
    recentBucket: "today",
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

/** A task with a label, so its row draws an organization chip. */
function labeledOrganization(taskId: string): TaskOrganization {
  return {
    labels: [ownTaskLabel("Backend", "#445566")],
    appearance: { taskId, version: "0", color: null, icon: null },
    group: null,
  };
}

function messageMatch(chatId: string): ChatSearchMessageMatch {
  return {
    epicId: "epic-from-history",
    ownerUserId: "user-1",
    chatId,
    title: `Chat ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1_700_000_000_000,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `${chatId}-m1`,
      tier: "assistant",
      createdAt: 1_700_000_000_000,
      interAgent: false,
      truncated: false,
      snippet: { text: "a matching line", highlights: [] },
    },
    messages: [],
  };
}

/**
 * Everything the message-hit section needs to be on screen: a host runtime to
 * ask, a query long enough to ask about, and an answer.
 */
function seedMessageHits(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  testState.chatSearchClient = stubChatSearchHostClient;
  testState.chatSearchHits = {
    kind: "ready",
    results: {
      chatMatches: [],
      messageMatches: messages,
      chatNextCursor: null,
      messageNextCursor: null,
    },
    expansionBase: {
      query: "matching",
      scope: { kind: "all-accessible-tasks" },
      tiers: null,
      roleFilter: "any",
      dateRange: null,
      harness: null,
      mode: "ranked",
    },
    requestKey: "matching",
    showMoreChats: () => {},
    showMoreMessages: () => {},
    loadingMore: false,
    loadMoreError: null,
    recheck: null,
  };
  useHistorySearchStore.setState({
    search: { ...DEFAULT_HISTORY_SEARCH, query: "matching" },
  });
}

function resetImportedUnseenStore(): void {
  act(() => {
    const state = useImportedUnseenStore.getState();
    for (const epicId of Object.keys(state.unseen)) state.markSeen(epicId);
  });
}

function historyWorktree(): WorktreeHostEntryV12 {
  return {
    worktreePath: "/worktrees/app/feature-history",
    repoLabel: "acme/app",
    repoIdentifier: { owner: "acme", repo: "app" },
    branch: "feature/history",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [
      {
        epicId: "epic-from-history",
        ownerKind: "chat",
        ownerId: "chat-1",
        updatedAt: 1,
      },
    ],
    branchStatus: { ahead: 1, behind: 0, mergedIntoDefault: false },
    createdAt: null,
    prState: "open",
    prNumber: 84,
    prUrl: "https://github.com/acme/app/pull/84",
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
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
  const oldEpicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => <div data-testid="old-epic-route" />,
  });
  const tabEpicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-tab-route" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, oldEpicRoute, tabEpicRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

/**
 * Like {@link renderPanel}, but also returns the Testing Library render
 * result - `rerender` and `unmount` - for tests that force a re-render (a
 * glyph swap mid focus-session) or need to observe teardown (a document
 * listener left behind by an unmounted row). No epic-tab routes: nothing
 * here navigates.
 */
function renderPanelView(variant: EpicsListPanelVariant, initialEntry: string) {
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
        onOpenItem={null}
        routeSearch={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return { router, ...render(<RouterProvider router={router} />) };
}

function renderPickerPanel() {
  const rootRoute = createRootRoute({
    component: () => <RootOutlet />,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <PickerEpicsListPanel
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

function RootOutlet(): ReactNode {
  const content = (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {testState.mountEpicAccessCoordinator ? (
          <EpicAccessCoordinator />
        ) : null}
        {testState.notificationFeedMode === null ? (
          <Outlet />
        ) : (
          <NotificationFeedModeContext.Provider
            value={testState.notificationFeedMode}
          >
            <Outlet />
          </NotificationFeedModeContext.Provider>
        )}
        {testState.rootContent}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
  if (testState.bridge === null) return content;
  return (
    <WindowsBridgeContext.Provider
      value={{ bridge: testState.bridge, hasHydrated: true }}
    >
      {content}
    </WindowsBridgeContext.Provider>
  );
}

describe("<EpicsListPanel />", () => {
  beforeEach(() => {
    __resetAgentActivityStoreForTests();
    useCloudNotificationsStore.getState().reset();
    testState.failedChatIdsByHost = {};
    testState.notificationFeedMode = null;
    window.localStorage.clear();
    testState.items = [historyItem({})];
    testState.rootContent = null;
    testState.mountEpicAccessCoordinator = false;
    mountedHistoryQueryAdapter.value = null;
    testState.availableRepos = [];
    testState.availableWorkspaces = [];
    testState.facets = {
      repos: [],
      workspaces: [],
      ownershipScopes: [],
    };
    testState.isFetching = false;
    testState.isCountPending = false;
    testState.chatHostFilterUnsupported = false;
    testState.filterUnsupported = null;
    testState.cloudPagePending = false;
    testState.mobileViewport = false;
    testState.completeness = null;
    testState.bridge = null;
    testState.worktreeCandidates = [];
    testState.worktreeCandidatesFetching = false;
    testState.worktreesByEpicId = new Map();
    setDesktopEpicOwnershipBridge(null);
    testState.mutate.mockReset();
    testState.renameMutate.mockReset();
    testState.setPinnedMutate.mockReset();
    testState.pendingSetPinnedEpicIds = new Set();
    testState.refetch.mockReset();
    testState.fetchNextPage.mockReset();
    testState.fetchAllItems.mockReset();
    testState.hasUnloadedItems = undefined;
    testState.hasNextPage = false;
    testState.isFetchingNextPage = false;
    testState.hostId = "host-test";
    testState.currentUserId = "user-test";
    testState.requestUserId = "user-test";
    testState.useRealBatchDelete = false;
    testState.hostRequests = [];
    testState.localContextMatchKey = "[]";
    testState.createdSortAvailable = true;
    testState.chatSearchClient = null;
    testState.chatSearchHits = { kind: "absent" };
    testState.notificationIndicatorsByEpicId = {};
    testState.backfillItems = [];
    organizationState.value = null;
    organizationState.openDialog.mockReset();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    queryClient.clear();
    // This fixture renders the panel without the application root bridge. The
    // bridge releases the controller's hydration gate in production, so make
    // that production precondition explicit here before exercising a row-open.
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    // Pin is a cloud CAPABILITY, so the control is admitted only for a session
    // holding a verdict. The store defaults to `signed-out`, under which every
    // pin assertion below would pass vacuously against a disabled control.
    useAuthStore.setState({ status: "signed-in" });
    resetImportedUnseenStore();
    resetLandingDraftRetirementsForTests();
  });

  it("lets a destination picker replace normal row navigation", async () => {
    const onOpenItem = vi.fn();
    const router = renderPanelWithOpenItem("page", "/", onOpenItem);

    fireEvent.click(
      await screen.findByRole("link", { name: "Open task Open from landing" }),
    );

    expect(onOpenItem).toHaveBeenCalledWith(testState.items[0]);
    expect(router.state.location.pathname).toBe("/");
  });

  it("hides the bulk select/delete flow in the read-only picker variant", async () => {
    renderPanel("picker", "/");

    await screen.findByRole("link", { name: "Open task Open from landing" });

    expect(
      screen.queryByRole("button", { name: "Select history items" }),
    ).toBeNull();
    // The per-row delete affordance stays rendered (matches the disabled
    // hover-reveal treatment used elsewhere) but must be inert: clicking it
    // must not open the destructive delete-confirmation flow.
    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    expect(screen.queryByText("This action cannot be undone.")).toBeNull();
  });

  // Deletion runs in the background and the dialog closes at kickoff, so the
  // row is back on screen with its controls while the host is still deleting
  // it. Nothing on the wire deduplicates a second `epic.batchDelete` for the
  // same id, so the row control, bulk selection and confirm must all refuse
  // an id whose delete is still pending.
  it("refuses a second delete of a Task whose deletion is still in flight", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    holdEpicBatchDelete(queryClient, ["epic-from-history"]);
    renderPanel("page", "/");

    await screen.findByRole("link", { name: "Open task Open from landing" });

    // The in-flight row shows its delete in progress where its delete control
    // sat (so there is no second delete to click); the other row stays live.
    expect(screen.getByTestId("epics-list-row-deleting")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cannot delete Open from landing" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete Open from landing" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete Second history item" }),
    ).not.toBeNull();

    // "Select all" skips it, so a bulk delete never re-submits it.
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(testState.mutate).toHaveBeenCalledTimes(1);
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected selected epic delete mutation call");
    }
    expect(deleteRequestShape(deleteCall[0])).toEqual({
      ids: ["epic-two"],
      worktreeCleanup: null,
    });
  });

  it("skips a moving Task in Select all, so a bulk delete never submits it", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    useTaskMoveDialogStore.getState().setFrozenTask("epic-from-history", {
      moveId: "move-1",
      toName: "Acme",
      line: "Moving to Acme",
    });
    renderPanel("page", "/");
    await screen.findByRole("link", { name: "Open task Open from landing" });

    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected selected epic delete mutation call");
    }
    expect(deleteRequestShape(deleteCall[0])).toEqual({
      ids: ["epic-two"],
      worktreeCleanup: null,
    });
    useTaskMoveDialogStore.getState().setFrozenTask("epic-from-history", null);
  });

  describe("a Task whose deletion is in flight", () => {
    function rowCardTitled(title: string): HTMLElement {
      const card = screen
        .getAllByTestId("epics-list-row-card")
        .find((el) => el.textContent.includes(title));
      if (card === undefined) throw new Error(`expected a row card: ${title}`);
      return card;
    }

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

    it("shows the delete in progress on its row and nothing else of the row's own actions", async () => {
      seedDeletingAndLiveRows();
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findByRole("link", { name: "Open task Open from landing" });

      const deleting = rowCardTitled("Open from landing");
      const live = rowCardTitled("Second history item");

      expect(deleting.getAttribute("data-deleting")).toBe("true");
      expect(deleting.getAttribute("aria-busy")).toBe("true");
      expect(live.getAttribute("data-deleting")).toBeNull();
      expect(live.getAttribute("aria-busy")).toBeNull();

      const indicator = within(deleting).getByRole("status", {
        name: "Deleting Open from landing",
      });
      expect(indicator.getAttribute("data-testid")).toBe(
        "epics-list-row-deleting",
      );
      expect(within(live).queryByTestId("epics-list-row-deleting")).toBeNull();
      expect(tooltipTextNear(indicator)).toBe("This task is being deleted.");

      // The controls a settled row has - proven present on the live neighbour
      // so their absence on the deleting row is not an artefact of the page.
      for (const testId of ["epics-list-row-delete", "epics-list-row-pin"]) {
        expect(within(live).queryByTestId(testId)).not.toBeNull();
        expect(within(deleting).queryByTestId(testId)).toBeNull();
      }
      for (const testId of [
        "epics-list-row-delete-disabled",
        "epics-list-row-sweep",
        "epics-list-row-sweep-disabled",
        "epics-list-row-sweep-menu",
      ]) {
        expect(within(deleting).queryByTestId(testId)).toBeNull();
      }
    });

    it("drops the sweep affordance with the rest of the row's controls", async () => {
      testState.worktreesByEpicId = new Map([
        ["epic-from-history", [historyWorktree()]],
      ]);
      renderPanel("page", "/");
      await screen.findByRole("link", { name: "Open task Open from landing" });
      // Control: a settled worktree-owning row offers the live sweep.
      expect(screen.queryByTestId("epics-list-row-sweep")).not.toBeNull();
      cleanup();

      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");
      await screen.findByRole("link", { name: "Open task Open from landing" });

      expect(screen.queryByTestId("epics-list-row-sweep")).toBeNull();
      expect(screen.queryByTestId("epics-list-row-sweep-disabled")).toBeNull();
      expect(screen.getByTestId("epics-list-row-deleting")).not.toBeNull();
    });

    it("does not open on a click, from a destination picker or by navigation", async () => {
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      const onOpenItem = vi.fn();
      const router = renderPanelWithOpenItem("page", "/", onOpenItem);

      const link = await screen.findByRole("link", {
        name: "Open task Open from landing",
      });
      expect(link.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(link);

      expect(onOpenItem).not.toHaveBeenCalled();
      expect(router.state.location.pathname).toBe("/");
    });

    it("does not navigate to the canonical epic tab route on a click", async () => {
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      const router = renderPanel("page", "/");

      fireEvent.click(
        await screen.findByRole("link", {
          name: "Open task Open from landing",
        }),
      );

      expect(router.state.location.pathname).toBe("/");
      expect(
        useEpicCanvasStore.getState().resolveTabIdForEpic("epic-from-history"),
      ).toBeNull();
    });

    it("does not open in the background on a middle-click, on the link or its status slot", async () => {
      testState.items = [
        historyItem({ title: "Local only epic", isLocalHome: true }),
      ];
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      const router = renderPanel("page", "/");

      const link = await screen.findByRole("link", {
        name: "Open task Local only epic",
      });
      const slot = (
        await screen.findByTestId(
          "epics-list-row-provenance-local-only-epic-from-history",
        )
      ).closest('[data-testid="epics-list-row-status-slot"]');
      if (slot === null) throw new Error("expected a status-slot ancestor");

      // A background open lands as a canvas tab (the sibling middle-click
      // cases above read it back the same way), so no tab is the proof.
      for (const target of [link, slot]) {
        fireEvent(
          target,
          new MouseEvent("auxclick", {
            bubbles: true,
            cancelable: true,
            button: 1,
          }),
        );
      }

      expect(
        useEpicCanvasStore.getState().resolveTabIdForEpic("epic-from-history"),
      ).toBeNull();
      expect(router.state.location.pathname).toBe("/");
    });

    it("mounts no context menu, so neither background nor new-window open is offered", async () => {
      enableDesktopBridge();
      holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      renderPanel("page", "/");

      fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));

      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByTestId("epics-list-row-open-background")).toBeNull();
      expect(screen.queryByTestId("epics-list-row-open-new-window")).toBeNull();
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
      organizationState.value = {
        supported: true,
        userId: "user-1",
        readView: () => undefined,
        subscribeView: () => () => undefined,
        openDialog: organizationState.openDialog,
      };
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
      await screen.findByRole("link", { name: "Open task Open from landing" });
      const chipOf = (title: string): HTMLElement =>
        within(rowCardTitled(title)).getByRole("button", {
          name: /^Task organization/,
        });

      fireEvent.click(chipOf("Second history item"));
      expect(organizationState.openDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-two",
        canEdit: true,
      });

      fireEvent.click(chipOf("Open from landing"));
      expect(organizationState.openDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-from-history",
        canEdit: false,
      });
      expect(organizationState.openDialog).toHaveBeenCalledTimes(2);

      await act(async () => {
        await held.settle();
      });

      await waitFor(() => {
        expect(screen.queryByTestId("epics-list-row-deleting")).toBeNull();
      });
      fireEvent.click(chipOf("Open from landing"));
      expect(organizationState.openDialog).toHaveBeenLastCalledWith({
        kind: "labels",
        taskId: "epic-from-history",
        canEdit: true,
      });
    });

    it("returns the row to normal once the delete settles", async () => {
      seedDeletingAndLiveRows();
      const held = holdEpicBatchDelete(queryClient, ["epic-from-history"]);
      const onOpenItem = vi.fn();
      renderPanelWithOpenItem("page", "/", onOpenItem);
      await screen.findByTestId("epics-list-row-deleting");

      await act(async () => {
        await held.settle();
      });

      await waitFor(() => {
        expect(screen.queryByTestId("epics-list-row-deleting")).toBeNull();
      });
      const card = rowCardTitled("Open from landing");
      expect(card.getAttribute("data-deleting")).toBeNull();
      expect(card.getAttribute("aria-busy")).toBeNull();
      expect(
        within(card).queryByTestId("epics-list-row-delete"),
      ).not.toBeNull();
      const link = screen.getByRole("link", {
        name: "Open task Open from landing",
      });
      expect(link.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(link);
      expect(onOpenItem).toHaveBeenCalledTimes(1);
    });
  });

  it("opens the organization chip read-only for a row with no granted role", async () => {
    organizationState.value = {
      supported: true,
      userId: "user-1",
      readView: () => undefined,
      subscribeView: () => () => undefined,
      openDialog: organizationState.openDialog,
    };
    testState.items = [
      historyItem({
        permissionRole: null,
        ownership: "shared",
        organization: labeledOrganization("epic-from-history"),
      }),
    ];
    renderPanel("page", "/");
    await screen.findByRole("link", { name: "Open task Open from landing" });

    fireEvent.click(screen.getByRole("button", { name: /^Task organization/ }));

    expect(organizationState.openDialog).toHaveBeenCalledWith({
      kind: "labels",
      taskId: "epic-from-history",
      canEdit: false,
    });
  });

  it("disables the row sweep affordance in the read-only picker variant", async () => {
    testState.worktreesByEpicId = new Map([
      ["epic-from-history", [historyWorktree()]],
    ]);
    renderPanel("picker", "/");

    await screen.findByRole("link", { name: "Open task Open from landing" });

    // A worktree-owning task normally renders the LIVE sweep button (not the
    // aria-disabled variant) - confirm the picker still shows the disabled
    // treatment instead of a live-looking control whose click is neutered.
    expect(screen.queryByTestId("epics-list-row-sweep")).toBeNull();
    expect(
      screen
        .getByTestId("epics-list-row-sweep-disabled")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  describe("PickerEpicsListPanel query ownership", () => {
    it("keeps its query independent of the ambient History store", async () => {
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, query: "ambient" },
      });
      renderPickerPanel();

      const input = await screen.findByRole("searchbox", {
        name: "Search tasks",
      });
      expect((input as HTMLInputElement).value).toBe("");

      fireEvent.change(input, { target: { value: "picked" } });

      expect((input as HTMLInputElement).value).toBe("picked");
      expect(useHistorySearchStore.getState().search.query).toBe("ambient");
    });

    it("clears only its own controller", async () => {
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, query: "ambient" },
      });
      renderPickerPanel();
      const input = await screen.findByRole("searchbox", {
        name: "Search tasks",
      });
      fireEvent.change(input, { target: { value: "picked" } });

      fireEvent.click(screen.getByRole("button", { name: "Clear" }));

      expect((input as HTMLInputElement).value).toBe("");
      expect(useHistorySearchStore.getState().search.query).toBe("ambient");
    });

    it("starts from the default search on every mount", async () => {
      const first = renderPickerPanel();
      fireEvent.change(
        await screen.findByRole("searchbox", { name: "Search tasks" }),
        { target: { value: "stale" } },
      );
      first.unmount();

      renderPickerPanel();

      const input = await screen.findByRole("searchbox", {
        name: "Search tasks",
      });
      expect((input as HTMLInputElement).value).toBe(
        DEFAULT_HISTORY_SEARCH.query,
      );
    });
  });

  afterEach(() => {
    cleanup();
    useCloudNotificationsStore.getState().reset();
    __getOpenEpicRegistryForTests().disposeAll();
    testState.rootContent = null;
    testState.mountEpicAccessCoordinator = false;
    mountedHistoryQueryAdapter.value = null;
    mountedHistoryQueryAdapter.listeners.clear();
    // Sonner's queue is module scope, same as the Zustand stores below - a
    // toast left showing here would still be queued for the next test's
    // fresh <Toaster />.
    toast.dismiss();
    // Zustand stores are module scope, so an auth status staged here outlives
    // this file inside the same worker.
    useAuthStore.setState({ status: "signed-out" });
    __resetTabNavigationControllerForTesting();
    setDesktopEpicOwnershipBridge(null);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    resetImportedUnseenStore();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    setLandingPlacementHostReader(null);
  });

  it("opens landing history rows through the canonical epic tab route", async () => {
    const router = renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("link", { name: /open task open from landing/i }),
    );

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
      expect(router.state.location.pathname).toBe(
        `/epics/epic-from-history/${tabId}`,
      );
    });
    expect(screen.queryByTestId("old-epic-route")).toBeNull();
  });

  it("keeps the production History row link interactive while its cloud page is revalidating", async () => {
    // The local-first query has already supplied this row, while the cloud
    // follow-up remains unresolved. Exercise the real panel's task-bound Link
    // rather than a test-only state button: refreshing must not turn a locally
    // usable row into a dead skeleton or disabled navigation affordance.
    testState.isFetching = true;
    testState.completeness = {
      cloudPage: "pending",
      facets: "partial",
      localRows: "present",
      sort: "loaded-union",
    };
    const router = renderPanel("page", "/");

    const rowLink = await screen.findByRole("link", {
      name: "Open task Open from landing",
    });
    expect(rowLink.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(rowLink);

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
      expect(router.state.location.pathname).toBe(
        `/epics/epic-from-history/${tabId}`,
      );
    });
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
    // RED before the fix: "No tasks yet" rendered under the notice, a claim
    // about an account whose tasks may all live on other devices.
    expect(screen.queryByTestId("epics-list-empty")).toBeNull();
    expect(unavailable.getAttribute("data-remedy")).toBe("retry");

    fireEvent.click(screen.getByTestId("epics-list-unavailable-retry"));
    expect(testState.refetch).toHaveBeenCalled();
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

    expect(await screen.findByTestId("epics-list-unavailable")).not.toBeNull();
    expect(screen.queryByTestId("epics-list-filtered-empty")).toBeNull();
    expect(screen.queryByTestId("epics-list-empty")).toBeNull();
  });

  it("shows the filtered empty state when the cloud page has settled", async () => {
    testState.items = [];
    testState.completeness = {
      cloudPage: "settled",
      facets: "server",
      localRows: "none",
      sort: "server",
    };
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "missing" },
    });
    renderPanel("page", "/");

    expect(
      await screen.findByTestId("epics-list-filtered-empty"),
    ).not.toBeNull();
    expect(screen.queryByTestId("epics-list-unavailable")).toBeNull();
  });

  it("shows the explicit cloud-pending state instead of an empty list", async () => {
    testState.items = [];
    testState.cloudPagePending = true;
    renderPanel("page", "/");

    expect(screen.queryByTestId("epics-list-empty")).toBeNull();
    expect(await screen.findByTestId("epics-list-loading")).not.toBeNull();
  });

  it("labels a task that is already open in the tab strip", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");

    renderPanel("page", "/");

    expect(
      (await screen.findByTestId("task-history-open-epic-from-history"))
        .textContent,
    ).toBe("Open");
  });

  it("unpins a pinned app history epic from the row control", async () => {
    testState.items = [historyItem({ isPinned: true })];
    renderPanel("page", "/");

    const unpin = await screen.findByRole("button", {
      name: "Unpin Open from landing from top",
    });
    expect(unpin.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("epics-list-row").dataset.pinned).toBe("true");
    fireEvent.click(unpin);
    expect(testState.setPinnedMutate).toHaveBeenCalledWith({
      epicId: "epic-from-history",
      pinned: false,
      isLocalHome: false,
      hostId: null,
    });
  });

  it("pins an unpinned app history epic", async () => {
    renderPanel("page", "/");

    const pin = await screen.findByRole("button", {
      name: "Pin Open from landing to top",
    });
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pin);
    expect(testState.setPinnedMutate).toHaveBeenCalledWith({
      epicId: "epic-from-history",
      pinned: true,
      isLocalHome: false,
      hostId: null,
    });
  });

  it("refuses to pin under an unverified session and says why", async () => {
    // History stays READABLE while unverified - the first page's cache is
    // infinite-lived and its user id still resolves - so settled cloud rows go
    // on rendering after the cloud verdict is withdrawn. Pin is not a read: it
    // spends a cloud capability on the account with a bearer the cloud has
    // stopped vouching for.
    useAuthStore.setState({ status: "unverified" });
    renderPanel("page", "/");

    const pin = await screen.findByRole("button", {
      name: "Pinning Open from landing needs a verified session; sign-in could not be confirmed",
    });
    fireEvent.click(pin);
    expect(testState.setPinnedMutate).not.toHaveBeenCalled();
  });

  it("clicks the pin control without triggering the row navigation layer", async () => {
    const router = renderPanel("page", "/");

    const pin = await screen.findByRole("button", {
      name: "Pin Open from landing to top",
    });
    fireEvent.click(pin);

    expect(testState.setPinnedMutate).toHaveBeenCalledWith({
      epicId: "epic-from-history",
      pinned: true,
      isLocalHome: false,
      hostId: null,
    });
    // The pin control sits alongside - not inside - the row's absolute <Link>
    // overlay. A regression that nested it inside the link, or dropped the
    // sibling stacking, would fire navigation on the same click.
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByTestId("epic-tab-route")).toBeNull();
  });

  it("keeps two independently pending pin rows disabled, without swapping their icons for a spinner", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
      historyItem({
        id: "history-epic-3",
        epicId: "epic-three",
        title: "Third history item",
      }),
    ];
    // Simulates two rows having each fired their own `epic.setPinned` call
    // concurrently: both must read as pending off the shared mutation
    // cache, independent of which one was clicked most recently. The pin
    // state itself is optimistic, so the icon keeps showing each row's
    // current state - pending only disables re-toggling, with no spinner.
    testState.pendingSetPinnedEpicIds = new Set([
      "epic-from-history",
      "epic-two",
    ]);
    renderPanel("page", "/");

    const pendingPinOne = await screen.findByRole("button", {
      name: "Pin Open from landing to top",
    });
    const pendingPinTwo = screen.getByRole("button", {
      name: "Pin Second history item to top",
    });
    const idlePin = screen.getByRole("button", {
      name: "Pin Third history item to top",
    });

    expect(pendingPinOne.hasAttribute("disabled")).toBe(true);
    expect(pendingPinTwo.hasAttribute("disabled")).toBe(true);
    expect(idlePin.hasAttribute("disabled")).toBe(false);

    expect(pendingPinOne.querySelector("svg")).not.toBeNull();
    expect(pendingPinTwo.querySelector("svg")).not.toBeNull();
    expect(screen.queryByTestId("epics-list-row-pin-spinner")).toBeNull();
  });

  it("shows no pin control for a phase row even when the raw task carries isPinned true", async () => {
    testState.items = [
      historyItem({
        id: "history-phase-pinned",
        epicId: "phase-pinned",
        taskType: "phase",
        title: "Phase somehow pinned",
        // A phase can never legitimately be pinned - the data layer always
        // projects `isPinned: false` for phases - but the row control must
        // stay defensive even if a stale/bad projection carried `true`
        // through.
        isPinned: true,
      }),
    ];
    renderPanel("page", "/");

    expect(await screen.findByText("Phase somehow pinned")).not.toBeNull();
    expect(screen.queryByTestId("epics-list-row-pin")).toBeNull();
  });

  it("lists a preserved orphan in its own section rather than mixed into the list", async () => {
    // Reachability is the claim (`s5-orphaned-epic-recovery`). Mixing the row
    // into the ordinary list under whatever sort is active is how an epic that
    // is technically listable stays effectively invisible - the one fact the
    // person needs is that the cloud copy is gone.
    testState.items = [
      historyItem({ id: "history-normal", epicId: "normal", title: "Normal" }),
      historyItem({
        id: "history-orphan",
        epicId: "orphan",
        title: "Preserved orphan",
        isPreservedOrphan: true,
      }),
    ];
    renderPanel("page", "/");

    const section = await screen.findByTestId("epics-list-preserved-section");
    expect(section.textContent).toContain("Deleted — unsynced edits kept");
    expect(section.textContent).toContain("Preserved orphan");
    // Arrangement fidelity: the ordinary list still rendered, and the orphan
    // is not in it - so this is a partition, not "everything moved".
    const rows = screen.getByTestId("epics-list-rows");
    expect(rows.textContent).toContain("Normal");
    expect(rows.textContent).not.toContain("Preserved orphan");
  });

  it("never tells the user which rows came from the cloud or the device", async () => {
    // The worst-case statement that used to render every line of the
    // completeness notice: an unavailable cloud page, partial facets,
    // a truncated local page and an order that is only a loaded union.
    testState.items = [
      historyItem({ id: "history-local", epicId: "local", title: "Local" }),
    ];
    testState.completeness = {
      cloudPage: "unavailable",
      facets: "partial",
      localRows: "truncated",
      sort: "loaded-union",
    };
    renderPanel("page", "/");

    const rows = await screen.findByTestId("epics-list-rows");
    expect(rows.textContent).toContain("Local");
    // The scope bar's count line and the reduced-coverage note are the two
    // status regions. The note says THAT tasks may be missing, never which
    // source did not answer.
    const coverageNote = screen.getByTestId("epics-list-reduced-coverage");
    expect(coverageNote.textContent).toBe(
      "Some tasks may be missing from this list.",
    );
    const statusText = screen
      .getAllByRole("status")
      .map((region) => region.textContent)
      .join(" ");
    expect(statusText).not.toMatch(/cloud|device|partial|truncated/i);
    // Scoped to the list body's own container rather than the whole
    // document: unrelated chrome (a filter chip label, for example) could
    // otherwise fail this assertion for a reason that has nothing to do with
    // the row or empty-state copy under test.
    const listBody = rows.closest("section");
    expect(listBody).not.toBeNull();
    expect(listBody?.textContent ?? "").not.toMatch(/cloud/i);
    expect(listBody?.textContent ?? "").not.toMatch(/device/i);
  });

  it("states that tasks may be missing for a host-only page when the pool did not answer", async () => {
    // The host-only page shape (composeHistoryPageWithoutPool): the host
    // answered completely, the pool did not.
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
    const coverageNote = screen.getByTestId("epics-list-reduced-coverage");
    expect(coverageNote.textContent).toBe(
      "Some tasks may be missing from this list.",
    );
    expect(coverageNote.getAttribute("role")).toBe("status");
  });

  it("disables pin mutation for a local-home epic and names the cloud-sync boundary", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
        isPinned: false,
      }),
    ];
    renderPanel("page", "/");

    const pin = await screen.findByRole("button", {
      name: "Pinning Local only epic needs a newer Traycer host",
    });
    // `aria-disabled`, not the native attribute: a natively disabled button is
    // unfocusable and swallows pointer events, so the tooltip below - the only
    // place the reason is stated - was reachable by mouse hover and by nothing
    // else. The mutation is still blocked, which the click asserts.
    expect(pin.getAttribute("aria-disabled")).toBe("true");
    expect(pin.hasAttribute("disabled")).toBe(false);
    expect(pin.getAttribute("data-local-home-pin-unavailable")).toBe("true");
    fireEvent.click(pin);
    expect(testState.setPinnedMutate).not.toHaveBeenCalled();
    // Copy states the condition instead of promising a sync that a free-tier
    // account never gets and a stale row has already had - see
    // `HistoryPinControl`.
    expect(tooltipTextNear(pin)).toBe(
      "Pinning this task needs a newer Traycer host version. Update the host that serves it.",
    );
  });

  it("disables pinning for a preserved orphan, whose cloud task no longer exists", async () => {
    // `preservation: "orphaned-local-edits"` is a CLOUD-homed row - so
    // `isLocalHome` is false and the cloud-only gate let it through. The
    // server has already deleted the task, so the optimistic flip fired
    // `epic.setPinned` at nothing.
    testState.items = [
      historyItem({
        title: "Orphaned epic",
        isLocalHome: false,
        isPreservedOrphan: true,
        isPinned: false,
      }),
    ];
    renderPanel("page", "/");

    const pin = await screen.findByRole("button", {
      name: "Pinning Orphaned epic is unavailable; the task was deleted and only its unsynced edits remain",
    });
    expect(pin.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pin);
    expect(testState.setPinnedMutate).not.toHaveBeenCalled();
    expect(tooltipTextNear(pin)).toBe(
      "This task was deleted. Its unsynced edits are kept, but it can't be pinned.",
    );
  });

  it("never names the cloud or the device on the preserved-orphan section or its pin control", async () => {
    testState.items = [
      historyItem({
        title: "Orphaned epic",
        isLocalHome: false,
        isPreservedOrphan: true,
        isPinned: false,
      }),
    ];
    renderPanel("page", "/");

    const section = await screen.findByTestId("epics-list-preserved-section");
    const heading = section.querySelector("h2");
    expect(heading).not.toBeNull();
    expect(heading?.textContent).toBe("Deleted — unsynced edits kept");
    expect(section.textContent).not.toMatch(/cloud/i);
    expect(section.textContent).not.toMatch(/device/i);

    const provenanceGlyph = await screen.findByTestId(
      "epics-list-row-provenance-preserved-orphan-epic-from-history",
    );
    expect(provenanceGlyph.getAttribute("aria-label")).not.toMatch(/cloud/i);
    expect(provenanceGlyph.getAttribute("aria-label")).not.toMatch(/device/i);

    const pin = await screen.findByRole("button", {
      name: /Pinning Orphaned epic/,
    });
    const pinAccessibleName = pin.getAttribute("aria-label") ?? "";
    expect(pinAccessibleName).not.toMatch(/cloud/i);
    expect(pinAccessibleName).not.toMatch(/device/i);
    const tooltip = tooltipTextNear(pin);
    expect(tooltip).not.toBeNull();
    expect(tooltip ?? "").not.toMatch(/cloud/i);
    expect(tooltip ?? "").not.toMatch(/device/i);
  });

  it("shows the preserved-orphan provenance glyph with its deleted/export tooltip", async () => {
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
    expect(glyph.getAttribute("role")).toBe("status");
    expect(glyph.getAttribute("aria-label")).toMatch(/deleted/i);
    expect(glyph.getAttribute("aria-label")).toMatch(/export/i);
    expect(glyph.getAttribute("aria-label")).not.toMatch(/cloud|device/i);
  });

  it("shows the local-only provenance glyph telling a signed-in viewer to open the task to sync", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    expect(glyph.getAttribute("aria-label")).toMatch(/open this task to sync/i);

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });
    const glyphSlot = glyph.closest(
      '[data-testid="epics-list-row-status-slot"]',
    );
    if (glyphSlot === null) {
      throw new Error(
        "expected the provenance glyph to have a status slot parent",
      );
    }
    expect(link.getAttribute("aria-describedby")?.split(" ")).toContain(
      glyphSlot.id,
    );
  });

  it("shows the local-only provenance glyph telling an unverified viewer it can't sync until the sign-in is confirmed", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    useAuthStore.setState({ status: "unverified" });
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    expect(glyph.getAttribute("aria-label")).toMatch(/can't sync for now/i);
    expect(glyph.getAttribute("aria-label")).not.toMatch(/will sync/i);
    expect(glyph.getAttribute("aria-label")).not.toMatch(/sign in again/i);
  });

  it("shows no provenance glyph for an ordinary row carrying neither marker", async () => {
    renderPanel("page", "/");

    await screen.findByRole("link", { name: "Open task Open from landing" });

    expect(
      screen.queryByTestId(
        "epics-list-row-provenance-preserved-orphan-epic-from-history",
      ),
    ).toBeNull();
    expect(
      screen.queryByTestId(
        "epics-list-row-provenance-local-only-epic-from-history",
      ),
    ).toBeNull();
  });

  it("prints the phone's provenance label on the desktop row for coarse pointers only", async () => {
    testState.items = [
      historyItem({
        id: "history-local",
        epicId: "local-epic",
        title: "Local only epic",
        isLocalHome: true,
      }),
      historyItem({
        id: "history-orphan",
        epicId: "orphan-epic",
        title: "Orphaned epic",
        isPreservedOrphan: true,
      }),
      historyItem({
        id: "history-ordinary",
        epicId: "ordinary-epic",
        title: "Ordinary epic",
      }),
    ];
    renderPanel("page", "/");

    await screen.findByRole("link", { name: "Open task Ordinary epic" });

    const localLabel = screen.getByTestId(
      "epics-list-row-coarse-provenance-label-local-only",
    );
    expect(localLabel.textContent.trim()).toBe(
      `· ${historyRowProvenanceLabel("local-only")}`,
    );
    expect(localLabel.classList.contains("hidden")).toBe(true);
    expect(localLabel.classList.contains("pointer-coarse:inline")).toBe(true);
    expect(localLabel.classList.contains("text-destructive")).toBe(false);

    const orphanLabel = screen.getByTestId(
      "epics-list-row-coarse-provenance-label-preserved-orphan",
    );
    expect(orphanLabel.textContent.trim()).toBe(
      `· ${historyRowProvenanceLabel("preserved-orphan")}`,
    );
    expect(orphanLabel.classList.contains("text-destructive")).toBe(true);
    expect(orphanLabel.classList.contains("hidden")).toBe(true);
    expect(orphanLabel.classList.contains("pointer-coarse:inline")).toBe(true);

    expect(
      screen.getAllByTestId(/^epics-list-row-coarse-provenance-label-/).length,
    ).toBe(2);

    const localRow = localLabel.closest("li");
    if (localRow === null) {
      throw new Error(
        "expected the local-only label to sit inside its row's <li>",
      );
    }
    expect(localRow.textContent).toContain("Local only epic");

    const orphanRow = orphanLabel.closest("li");
    if (orphanRow === null) {
      throw new Error(
        "expected the preserved-orphan label to sit inside its row's <li>",
      );
    }
    expect(orphanRow.textContent).toContain("Orphaned epic");
  });

  it("keeps the provenance dot and shows live activity in row marks", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    __setAgentActivityStateForTests(
      { "epic-from-history": { working: ["agent"], turn: ["agent"] } },
      "local",
      "connected",
    );
    renderPanel("page", "/");

    expect(await screen.findByTestId("side-tab-meter")).not.toBeNull();
    expect(
      screen.getByTestId(
        "epics-list-row-provenance-local-only-epic-from-history",
      ),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("epics-list-row-activity-epic-from-history"),
    ).toBeNull();
  });

  it("keeps the status glyph's tooltip reachable above the row's pointer-events-none content layer", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const slot = glyph.closest('[data-testid="epics-list-row-status-slot"]');
    expect(slot).not.toBeNull();
    if (slot === null) throw new Error("expected a status-slot ancestor");
    expect(slot.className).toMatch(/pointer-events-auto/);

    // The slot's opt-in has to sit INSIDE the row's opted-out content layer
    // for the fix to matter - an ancestor further up carries
    // `pointer-events-none`.
    const contentLayer = slot.closest('[class~="pointer-events-none"]');
    expect(contentLayer).not.toBeNull();

    expect(tooltipTextNear(glyph)).toMatch(/not synced yet/i);
  });

  it("opens the provenance glyph's tooltip when the row's overlay link gets keyboard focus, and closes it on blur", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);

    act(() => {
      link.blur();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("dismisses a held-open status tooltip on Escape and keeps it closed until focus returns", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);

    // Radix's Escape dismissal listens on the document.
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });

    // A second Escape, with nothing else changing, is a no-op - the tooltip
    // stays closed for the rest of this focus session.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Blur then focus again is a NEW focus session, so the hold reopens.
    act(() => {
      link.blur();
    });
    act(() => {
      link.focus();
    });

    const reopenedTooltips = await screen.findAllByRole("tooltip");
    expect(
      reopenedTooltips.some(
        (tooltip) => tooltip.textContent === expectedTooltip,
      ),
    ).toBe(true);
  });

  it("suppresses the provenance glyph's tooltip when the overlay link is focused after a pointer press on the row, and restores it once the press is forgotten on pointer-up", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const card = await screen.findByTestId("epics-list-row-card");
    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    // A focus arriving during a pointer press is pointer focus, not keyboard
    // focus - the tooltip must stay closed.
    fireEvent.pointerDown(card);
    act(() => {
      link.focus();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });

    // Pointer-up forgets the press, so the next focus on the same target is
    // read as keyboard focus again.
    fireEvent.pointerUp(card);
    act(() => {
      link.blur();
    });
    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);
  });

  it("forwards a plain click on the status glyph to the row, so the glyph stays part of the row's click surface", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const router = renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const slot = glyph.closest('[data-testid="epics-list-row-status-slot"]');
    expect(slot).not.toBeNull();
    if (slot === null) throw new Error("expected a status-slot ancestor");

    fireEvent.click(slot);

    // Read the selection state before the navigation below unmounts the
    // panel - the row's checkbox would otherwise no longer be in the DOM to
    // query.
    expect(
      screen
        .getByRole("checkbox", { name: /select local only epic/i })
        .getAttribute("aria-checked"),
    ).toBe("false");

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
      expect(router.state.location.pathname).toBe(
        `/epics/epic-from-history/${tabId}`,
      );
    });
  });

  it("forwards a ctrl/meta-click on the status glyph as a selection toggle, exactly like the row", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const router = renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const slot = glyph.closest('[data-testid="epics-list-row-status-slot"]');
    expect(slot).not.toBeNull();
    if (slot === null) throw new Error("expected a status-slot ancestor");

    fireEvent.click(slot, { metaKey: true });

    expect(router.state.location.pathname).toBe("/");
    expect(
      screen
        .getByRole("checkbox", { name: /select local only epic/i })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByTestId("epics-list-delete-selected").matches(":disabled"),
    ).toBe(false);
  });

  it("forwards a middle-click on the status slot to the row as a background open", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const router = renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const slot = glyph.closest('[data-testid="epics-list-row-status-slot"]');
    expect(slot).not.toBeNull();
    if (slot === null) throw new Error("expected a status-slot ancestor");

    fireEvent(
      slot,
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
    });
    // Background, not foreground: the route never left the history list.
    expect(router.state.location.pathname).toBe("/");
  });

  it("ignores a right-button auxclick on the status slot", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const router = renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const slot = glyph.closest('[data-testid="epics-list-row-status-slot"]');
    expect(slot).not.toBeNull();
    if (slot === null) throw new Error("expected a status-slot ancestor");

    fireEvent(
      slot,
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 2,
      }),
    );

    expect(
      useEpicCanvasStore.getState().resolveTabIdForEpic("epic-from-history"),
    ).toBeNull();
    expect(router.state.location.pathname).toBe("/");
  });

  it("opens the row in the background on a middle-click of the overlay link itself", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const router = renderPanel("page", "/");

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    fireEvent(
      link,
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
    });
    expect(router.state.location.pathname).toBe("/");
  });

  it("drops the row of a task that left the refreshed list, with no toast and no tab", async () => {
    renderPanelView("page", "/");
    await screen.findByRole("link", { name: "Open task Open from landing" });

    // The list refetch lands: the host no longer lists the task.
    testState.items = [
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    act(() => {
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH },
      });
    });
    await screen.findByRole("link", { name: "Open task Second history item" });

    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "Open task Open from landing" }),
        "the row of the task that left the list is still listed",
      ).toBeNull(),
    );
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("shows a neutral toast instead of opening a duplicate tab when middle-clicking an already-open task", async () => {
    // Foreground-open first, exactly like a real "already open" task: this
    // also pins down the tab as the active one so the assertions below can
    // prove the guard leaves it untouched.
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");
    const { activeTabId, openTabOrder, tabsById } =
      useEpicCanvasStore.getState();
    const openInBackgroundSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "openEpicTabInBackground",
    );

    const router = renderPanel("page", "/");

    const link = await screen.findByRole("link", {
      name: "Open task Open from landing",
    });

    fireEvent(
      link,
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );

    const toastEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-sonner-toast]");
      if (el === null) throw new Error("expected a toast");
      return el;
    });
    expect(within(toastEl).getByText("Task already open")).not.toBeNull();
    expect(within(toastEl).getByText("Open from landing")).not.toBeNull();

    expect(openInBackgroundSpy).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(openTabOrder);
    expect(useEpicCanvasStore.getState().tabsById).toEqual(tabsById);
    expect(useEpicCanvasStore.getState().activeTabId).toBe(activeTabId);
    expect(router.state.location.pathname).toBe("/");
  });

  it("hides the imported-unseen status slot when there is nothing to show, so the title keeps no stray gap", async () => {
    renderPanel("page", "/");

    const link = await screen.findByRole("link", {
      name: "Open task Open from landing",
    });
    const row = link.closest("li");
    if (row === null) throw new Error("expected the row's <li> ancestor");

    const slots = row.querySelectorAll(
      '[data-testid="epics-list-row-status-slot"]',
    );
    expect(slots.length).toBe(3);

    // The leading slot is empty for an ordinary row with no provenance.
    const leadingSlot = Array.from(slots).at(0);
    if (leadingSlot === undefined) throw new Error("expected a leading slot");
    expect(leadingSlot.childElementCount).toBe(0);
    expect(leadingSlot.className).toMatch(/\bempty:hidden\b/);

    // The last slot is the imported-unseen dot, which renders nothing for
    // this ordinary (never-imported) row. `empty:hidden` is jsdom-invisible as
    // computed style, so the class plus emptiness together are what prove the
    // fix's mechanism is actually wired to this slot.
    const importedSlot = Array.from(slots).at(-1);
    if (importedSlot === undefined)
      throw new Error("expected the imported slot");
    expect(importedSlot.childElementCount).toBe(0);
    expect(importedSlot.textContent).toBe("");
    expect(importedSlot.className).toMatch(/\bempty:hidden\b/);

    expect(screen.queryByTestId("imported-unseen-dot")).toBeNull();
  });

  it("fills the imported-unseen status slot once the task is a seeded imported-unseen row", async () => {
    act(() => {
      useImportedUnseenStore
        .getState()
        .markImported("epic-from-history", "claude");
    });
    renderPanel("page", "/");

    const link = await screen.findByRole("link", {
      name: "Open task Open from landing",
    });
    const row = link.closest("li");
    if (row === null) throw new Error("expected the row's <li> ancestor");

    const slots = row.querySelectorAll(
      '[data-testid="epics-list-row-status-slot"]',
    );
    expect(slots.length).toBe(3);

    const importedSlot = Array.from(slots).at(-1);
    if (importedSlot === undefined)
      throw new Error("expected the imported slot");
    expect(importedSlot.childElementCount).toBe(1);
    expect(
      importedSlot.querySelector('[data-testid="imported-unseen-dot"]'),
    ).not.toBeNull();
  });

  it("describes the row link by the leading status slot, so keyboard users get the provenance sentence without a tab stop", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });
    const describedById = link.getAttribute("aria-describedby");
    if (describedById === null) {
      throw new Error("expected the row link to carry aria-describedby");
    }
    expect(describedById.length).toBeGreaterThan(0);

    // The leading status slot is the first description; marks and the
    // imported-unseen slot follow it.
    const leadingDescribedById = describedById.split(" ").at(0);
    if (leadingDescribedById === undefined) {
      throw new Error("expected aria-describedby to name the leading slot");
    }
    const describedByElement = document.getElementById(leadingDescribedById);
    if (describedByElement === null) {
      throw new Error("expected the described element to exist in the DOM");
    }
    expect(describedByElement.getAttribute("data-testid")).toBe(
      "epics-list-row-status-slot",
    );

    const glyph = describedByElement.querySelector(
      '[data-testid^="epics-list-row-provenance-local-only-"]',
    );
    if (glyph === null) {
      throw new Error(
        "expected the provenance glyph inside the described slot",
      );
    }
    expect(glyph.getAttribute("aria-label")).toMatch(/not synced yet/i);

    const row = link.closest("li");
    if (row === null) throw new Error("expected the row's <li> ancestor");
    const slots = row.querySelectorAll(
      '[data-testid="epics-list-row-status-slot"]',
    );
    expect(slots.length).toBe(3);
    const importedUnseenSlot = Array.from(slots).at(-1);
    if (importedUnseenSlot === undefined) {
      throw new Error("expected a second slot");
    }
    // The imported-unseen slot is named in the row description, but its
    // tooltip is never held open on screen.
    expect(describedById.split(" ")).toContain(importedUnseenSlot.id);
  });

  it("describes the selection-mode toggle by the same status slot", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );

    const toggle = await screen.findByRole("button", {
      name: "Toggle selection for Local only epic",
    });
    const describedById = toggle.getAttribute("aria-describedby");
    if (describedById === null) {
      throw new Error(
        "expected the selection toggle to carry aria-describedby",
      );
    }
    expect(describedById.length).toBeGreaterThan(0);

    // The leading status slot remains first in the row description.
    const leadingDescribedById = describedById.split(" ").at(0);
    if (leadingDescribedById === undefined) {
      throw new Error("expected aria-describedby to name the leading slot");
    }
    const describedByElement = document.getElementById(leadingDescribedById);
    if (describedByElement === null) {
      throw new Error("expected the described element to exist in the DOM");
    }
    expect(describedByElement.getAttribute("data-testid")).toBe(
      "epics-list-row-status-slot",
    );

    const glyph = describedByElement.querySelector(
      '[data-testid^="epics-list-row-provenance-local-only-"]',
    );
    if (glyph === null) {
      throw new Error(
        "expected the provenance glyph inside the described slot",
      );
    }
    expect(glyph.getAttribute("aria-label")).toMatch(/not synced yet/i);
  });

  it("opens the provenance glyph's tooltip when the selection-mode toggle gets keyboard focus", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const toggle = await screen.findByRole("button", {
      name: "Toggle selection for Local only epic",
    });

    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      toggle.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);

    act(() => {
      toggle.blur();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("reads the next keyboard focus correctly after a press that started on the row was released outside it", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const card = await screen.findByTestId("epics-list-row-card");
    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    // A press that starts on the row but releases OUTSIDE it (not on the
    // card) must still be forgotten - the release listener lives on the
    // card's `ownerDocument`, not the card element itself, so a release
    // anywhere in the document is what forgets the press.
    fireEvent.pointerDown(card);
    fireEvent.pointerUp(document.body);

    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);
  });

  it("consumes the pointer press on the focus that reads it, so a lost release cannot suppress the next keyboard focus", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedTooltip = glyph.getAttribute("aria-label");
    expect(expectedTooltip).not.toBeNull();

    const card = await screen.findByTestId("epics-list-row-card");
    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    fireEvent.pointerDown(card);
    act(() => {
      link.focus();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });

    // No pointerup/pointercancel ever fires here - the earlier focus already
    // consumed the press on read, so this next focus (with nothing left to
    // release) must not be misread as pointer-driven again.
    act(() => {
      link.blur();
    });
    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === expectedTooltip),
    ).toBe(true);
  });

  it("closes a hover-open tooltip elsewhere in the row when a keyboard-focus hold begins beside it", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    // Local-home pin support is fixed at `false` in this file (see the
    // `use-epic-pin-local-home-support` mock above), so this control is
    // permanently `aria-disabled` but still focusable/hoverable - and it
    // carries its own, ordinary (uncontrolled) tooltip via `Tooltip` /
    // `TooltipTrigger`, unlike the status glyph's controlled one.
    const pin = await screen.findByRole("button", {
      name: "Pinning Local only epic needs a newer Traycer host",
    });
    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });
    const glyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const expectedGlyphTooltip = glyph.getAttribute("aria-label");
    expect(expectedGlyphTooltip).not.toBeNull();

    expect(screen.queryByRole("tooltip")).toBeNull();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Radix's tooltip trigger opens on `pointermove` (not `pointerenter`),
      // behind the provider's 500ms open delay. This open is driven purely
      // by the pointer, so - unlike a focus-opened tooltip - it survives an
      // unrelated focus move elsewhere in the row.
      fireEvent.pointerMove(pin, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      const hoveredTooltips = screen.getAllByRole("tooltip");
      expect(
        hoveredTooltips.some(
          (tooltip) =>
            tooltip.textContent ===
            "Pinning this task needs a newer Traycer host version. Update the host that serves it.",
        ),
      ).toBe(true);

      // Keyboard-focus the row's activation target - no pointer event -
      // which starts the row's own hold over the status glyph's tooltip.
      act(() => {
        link.focus();
      });

      const tooltipsAfterHold = screen.getAllByRole("tooltip");
      const distinctTexts = new Set(
        tooltipsAfterHold.map((tooltip) => tooltip.textContent),
      );
      // The hover-opened pin tooltip closed: the hold sends Radix's own
      // exclusivity signal (`closeOpenTooltips`) before it opens, so only
      // the status glyph's sentence remains.
      expect(distinctTexts.size).toBe(1);
      expect(
        tooltipsAfterHold.every(
          (tooltip) => tooltip.textContent === expectedGlyphTooltip,
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes its document pointerup/pointercancel listeners when the row unmounts mid-press", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    const { unmount } = renderPanelView("page", "/");

    const card = await screen.findByTestId("epics-list-row-card");

    const removeEventListenerSpy = vi.spyOn(document, "removeEventListener");
    try {
      // Starts a press with nothing to release it: the row's own pending
      // listeners (`pointerup` / `pointercancel` on `document`) are what a
      // row unmounted mid-press (the list re-sorting under a drag) must not
      // leave behind to fire at some later release.
      fireEvent.pointerDown(card);

      unmount();

      const removedTypes = removeEventListenerSpy.mock.calls.map((call) =>
        call.at(0),
      );
      expect(removedTypes).toContain("pointerup");
      expect(removedTypes).toContain("pointercancel");
    } finally {
      removeEventListenerSpy.mockRestore();
    }
  });

  it("exposes the imported-unseen dot through the row's description but holds only the leading mark's tooltip open on keyboard focus", async () => {
    testState.items = [
      historyItem({
        title: "Local only epic",
        isLocalHome: true,
      }),
    ];
    act(() => {
      useImportedUnseenStore
        .getState()
        .markImported("epic-from-history", "claude");
    });
    renderPanel("page", "/");

    const provenanceGlyph = await screen.findByTestId(
      "epics-list-row-provenance-local-only-epic-from-history",
    );
    const provenanceTooltip = provenanceGlyph.getAttribute("aria-label");
    expect(provenanceTooltip).not.toBeNull();

    const importedDot = await screen.findByTestId("imported-unseen-dot");
    const importedTooltip = `Imported from ${harnessDisplayName("claude")} - not opened yet`;

    const link = await screen.findByRole("link", {
      name: "Open task Local only epic",
    });

    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      link.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    expect(
      tooltips.some((tooltip) => tooltip.textContent === provenanceTooltip),
    ).toBe(true);
    expect(
      tooltips.some((tooltip) => tooltip.textContent === importedTooltip),
    ).toBe(false);
    // Radix can render a visually-hidden duplicate of the same open tooltip's
    // content alongside the positioned one - dedupe by text so that harmless
    // duplication cannot be misread as a second, distinct tooltip being open.
    const distinctTooltipTexts = new Set(
      tooltips.map((tooltip) => tooltip.textContent),
    );
    expect(distinctTooltipTexts.size).toBe(1);

    const describedById = link.getAttribute("aria-describedby");
    if (describedById === null) {
      throw new Error("expected the link to carry aria-describedby");
    }
    const describedByIds = describedById.split(" ");
    expect(describedByIds.length).toBe(4);
    const statusId = describedByIds[0];

    const statusElement = document.getElementById(statusId);
    if (statusElement === null) {
      throw new Error("expected the leading status slot to exist");
    }
    expect(statusElement.contains(provenanceGlyph)).toBe(true);

    const importedElement = Array.from(
      document.querySelectorAll('[data-testid="epics-list-row-status-slot"]'),
    ).find((slot) => slot.querySelector('[data-testid="imported-unseen-dot"]'));
    if (importedElement === undefined) {
      throw new Error("expected the imported-unseen slot to exist");
    }
    expect(importedElement.contains(importedDot)).toBe(true);

    act(() => {
      link.blur();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("opens only the selection toggle's own tooltip when a row that cannot be selected gets keyboard focus in selection mode", async () => {
    // A row alongside the orphan CAN be selected - `canSelect` (and so the
    // "Select history items" affordance) requires at least one deletable
    // item, and a preserved orphan is never one.
    testState.items = [
      historyItem({
        id: "history-orphan",
        epicId: "orphan",
        title: "Orphaned epic",
        isPreservedOrphan: true,
      }),
      historyItem({}),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );

    const provenanceGlyph = await screen.findByTestId(
      "epics-list-row-provenance-preserved-orphan-orphan",
    );
    const provenanceTooltip = provenanceGlyph.getAttribute("aria-label");
    expect(provenanceTooltip).not.toBeNull();

    const toggle = await screen.findByRole("button", {
      name: "Cannot select Orphaned epic",
    });

    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      toggle.focus();
    });

    const tooltips = await screen.findAllByRole("tooltip");
    const deleteDisabledTooltip =
      "This task was already deleted. Only its unsynced edits remain, so there is nothing left to delete.";
    expect(
      tooltips.some((tooltip) => tooltip.textContent === deleteDisabledTooltip),
    ).toBe(true);
    expect(
      tooltips.some((tooltip) => tooltip.textContent === provenanceTooltip),
    ).toBe(false);
    const distinctTooltipTexts = new Set(
      tooltips.map((tooltip) => tooltip.textContent),
    );
    expect(distinctTooltipTexts.size).toBe(1);

    act(() => {
      toggle.blur();
    });

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("never names the cloud or the device when the host requires cloud access to list", () => {
    render(<EpicsListHostRequiresCloudToList />);

    const node = screen.getByTestId("epics-list-host-requires-cloud-to-list");
    expect(node.textContent).toContain("Couldn't load your tasks");
    expect(node.textContent).not.toMatch(/cloud/i);
    expect(node.textContent).not.toMatch(/device/i);
  });

  // The Sweep control keeps its slot in every task row rather than appearing
  // and disappearing per row: enabled when the task owns worktrees, faded and
  // non-actionable when it does not.
  it("renders the row Sweep action when the task owns worktrees", async () => {
    testState.worktreesByEpicId = new Map([
      ["epic-from-history", [historyWorktree()]],
    ]);
    renderPanel("page", "/");

    const sweep = await screen.findByRole("button", {
      name: /^sweep worktrees for /i,
    });
    expect(sweep.getAttribute("aria-disabled")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^no worktrees to sweep for /i }),
    ).toBeNull();
  });

  it("keeps a disabled Sweep action on a task with no worktrees", async () => {
    testState.worktreesByEpicId = new Map();
    // Provenance that names only THIS host adds nothing: the listing above is
    // this host's, and it is empty.
    testState.items = [historyItem({ chatHostIds: ["host-test"] })];
    renderPanel("page", "/");

    const disabled = await screen.findByRole("button", {
      name: /^no worktrees to sweep for /i,
    });
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.queryByRole("button", { name: /^sweep worktrees for /i }),
    ).toBeNull();
  });

  it("keeps the row Sweep action live when the task's chats ran on another host", async () => {
    // `worktreesByEpicId` is THIS host's listing, so it is silent about a Task
    // whose agents ran elsewhere. Gating on it alone made the host picker
    // unreachable for exactly the multi-host Tasks it exists for.
    testState.worktreesByEpicId = new Map();
    testState.items = [historyItem({ chatHostIds: ["host-elsewhere"] })];
    renderPanel("page", "/");

    const sweep = await screen.findByRole("button", {
      name: /^sweep worktrees for /i,
    });
    expect(sweep.getAttribute("aria-disabled")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^no worktrees to sweep for /i }),
    ).toBeNull();
  });

  it("keeps the row Sweep action faded when the row cannot answer at all", async () => {
    // `null` is a serving peer that predates `chatHostIds` - silence, not
    // evidence of another machine. It must not enable the affordance on its
    // own, or every row on an older peer would claim a multi-host Task.
    testState.worktreesByEpicId = new Map();
    testState.items = [historyItem({ chatHostIds: null })];
    renderPanel("page", "/");

    const disabled = await screen.findByRole("button", {
      name: /^no worktrees to sweep for /i,
    });
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows task PR pills without replacing the row navigation layer", async () => {
    testState.worktreesByEpicId = new Map([
      ["epic-from-history", [historyWorktree()]],
    ]);
    renderPanel("page", "/");

    const pr = await screen.findByRole("link", { name: "Open PR #84 Open" });
    expect(pr.getAttribute("href")).toBe("https://github.com/acme/app/pull/84");
    const pills = screen.getByTestId("task-history-prs-epic-from-history");
    expect(pills.className).toContain("opacity-0");
    expect(pills.className).toContain("group-hover/list-row:opacity-100");
    expect(pills.className).toContain(
      "group-focus-within/list-row:opacity-100",
    );
    expect(
      screen.getByRole("link", { name: /open task open from landing/i }),
    ).not.toBeNull();
  });

  it("collapses excess History PR pills into an overflow control", async () => {
    testState.worktreesByEpicId = new Map([
      [
        "epic-from-history",
        [
          {
            ...historyWorktree(),
            submodules: [
              {
                repoIdentifier: { owner: "acme", repo: "shared" },
                branch: "feature/shared-history",
                prState: "merged",
                prNumber: 85,
                prUrl: "https://github.com/acme/shared/pull/85",
                mergedHeadShaMatches: true,
                mergedIntoDefault: true,
                atPinnedCommit: true,
                unmergedCommitCount: null,
                unmergedCommitSubjects: null,
              },
              {
                repoIdentifier: { owner: "acme", repo: "docs" },
                branch: "feature/docs-history",
                prState: "open",
                prNumber: 86,
                prUrl: "https://github.com/acme/docs/pull/86",
                mergedHeadShaMatches: false,
                mergedIntoDefault: false,
                atPinnedCommit: false,
                unmergedCommitCount: null,
                unmergedCommitSubjects: null,
              },
            ],
          },
        ],
      ],
    ]);
    renderPanel("page", "/");

    const overflow = await screen.findByRole("button", {
      name: "Show 2 more pull requests",
    });
    expect(overflow.textContent).toBe("+2");
    expect(
      screen.queryByRole("link", { name: "Open docs PR #86 Open" }),
    ).toBeNull();

    fireEvent.click(overflow);

    expect(
      await screen.findByRole("link", { name: "Open docs PR #86 Open" }),
    ).not.toBeNull();
  });

  it("keeps the activity timestamp visible when a task has no PR pills", async () => {
    renderPanel("page", "/");

    const updated = await screen.findByText("activity about 2 hours ago");
    expect(updated.className).not.toContain("group-hover/list-row:opacity-0");
    expect(updated.className).not.toContain(
      "group-focus-within/list-row:opacity-0",
    );
  });

  it("offers both context-menu actions for an epic row", async () => {
    enableDesktopBridge();
    renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));

    expect(
      await screen.findByTestId("epics-list-row-open-background"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("epics-list-row-open-new-window"),
    ).not.toBeNull();
  });

  it("disables Open in Background with an 'Already open' hint for an already-open task, keeping Open in New Window available", async () => {
    enableDesktopBridge();
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");

    renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));

    const backgroundItem = await screen.findByTestId(
      "epics-list-row-open-background",
    );
    expect(backgroundItem.hasAttribute("data-disabled")).toBe(true);
    expect(within(backgroundItem).getByText("Already open")).not.toBeNull();
    expect(
      screen.queryByTestId("epics-list-row-open-new-window"),
    ).not.toBeNull();
  });

  it("hides Open in Background for phase rows, keeping Open in New Window", async () => {
    // A phase only opens through its migration route (migrationSource=phase),
    // which a plain background canvas tab can't carry - so background-open is
    // suppressed while the route-based New Window action stays available.
    enableDesktopBridge();
    testState.items = [
      historyItem({
        id: "history-phase-1",
        epicId: "phase-1",
        taskType: "phase",
        title: "Phase from history",
      }),
    ];
    renderPanel("page", "/");

    expect(screen.queryByTestId("epics-list-row-pin")).toBeNull();

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));

    expect(
      await screen.findByTestId("epics-list-row-open-new-window"),
    ).toBeDefined();
    expect(screen.queryByTestId("epics-list-row-open-background")).toBeNull();
  });

  it("mounts no context menu for a phase row in browser mode (no windows bridge)", async () => {
    // Browser build: no windows bridge, so Open in New Window is unavailable and
    // the phase row already suppresses Open in Background. With no action left,
    // the row must not wrap itself in a context menu - right-click must never
    // pop an empty menu.
    testState.items = [
      historyItem({
        id: "history-phase-web",
        epicId: "phase-web",
        taskType: "phase",
        title: "Phase in browser",
      }),
    ];
    renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByTestId("epics-list-row-open-background")).toBeNull();
    expect(screen.queryByTestId("epics-list-row-open-new-window")).toBeNull();
  });

  it("shows a live agent meter instead of a leading running glyph", async () => {
    __setAgentActivityStateForTests(
      { "epic-from-history": { working: ["agent"], turn: ["agent"] } },
      "local",
      "connected",
    );
    renderPanel("page", "/");

    expect(await screen.findByTestId("side-tab-meter")).not.toBeNull();
    expect(
      screen.queryByTestId("epics-list-row-activity-epic-from-history"),
    ).toBeNull();
  });

  it("shows a live meter for background agents without a leading clock glyph", async () => {
    __setAgentActivityStateForTests(
      { "epic-from-history": { working: ["agent"], turn: [] } },
      "local",
      "connected",
    );
    renderPanel("page", "/");

    expect(await screen.findByTestId("side-tab-meter")).not.toBeNull();
    expect(
      screen.queryByTestId(
        "epics-list-row-background-activity-epic-from-history",
      ),
    ).toBeNull();
  });

  it("selects a history row from the outside checkbox without opening the epic", async () => {
    const router = renderPanel("page", "/");

    const checkbox = await screen.findByRole("checkbox", {
      name: /select open from landing/i,
    });
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(checkbox);

    expect(router.state.location.pathname).toBe("/");
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByTestId("epics-list-delete-selected").matches(":disabled"),
    ).toBe(false);
  });

  it("selects a history row with ctrl-click without opening the epic", async () => {
    const router = renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("link", {
        name: /open task open from landing/i,
      }),
      { ctrlKey: true },
    );

    expect(router.state.location.pathname).toBe("/");
    expect(
      screen
        .getByRole("checkbox", { name: /select open from landing/i })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByTestId("epics-list-delete-selected").matches(":disabled"),
    ).toBe(false);
  });

  it("drops the Rename menu entry in selection mode", async () => {
    renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));
    expect(
      await screen.findByRole("menuitem", { name: "Rename" }),
    ).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull(),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.contextMenu(screen.getByTestId("epics-list-row-card"));

    expect(
      await screen.findByTestId("epics-list-row-open-background"),
    ).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
  });

  it("keeps bulk Sweep closed for a selection where no task owns a worktree", async () => {
    // The row control is already gated this way, so a selection of only
    // worktree-less tasks must not open a Sweep dialog with nothing in it.
    testState.items = [historyItem({ chatHostIds: ["host-test"] })];
    testState.worktreesByEpicId = new Map();
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(
      screen.getByTestId("epics-list-sweep-selected").matches(":disabled"),
    ).toBe(true);
  });

  it("opens bulk Sweep when a selected task's chats ran on another host", async () => {
    // The same multi-host clause as the row control, asked of the SELECTION:
    // nothing in this selection owns a worktree HERE, and the picker behind
    // the button is the only way to reach the machine that does.
    testState.items = [
      historyItem({ chatHostIds: ["host-test"] }),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
        chatHostIds: ["host-elsewhere"],
      }),
    ];
    testState.worktreesByEpicId = new Map();
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(
      screen.getByTestId("epics-list-sweep-selected").matches(":disabled"),
    ).toBe(false);
  });

  it("opens bulk Sweep as soon as one selected task owns a worktree", async () => {
    // Mixed selections still sweep: the whole selection is the unit, so the
    // worktree-less members ride along rather than closing the affordance.
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    testState.worktreesByEpicId = new Map([["epic-two", [historyWorktree()]]]);
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(
      screen.getByTestId("epics-list-sweep-selected").matches(":disabled"),
    ).toBe(false);
  });

  it("selects all visible history rows and cancels selection mode", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    expect(
      screen.getByTestId("epics-list-delete-selected").matches(":disabled"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(
      screen
        .getAllByRole("checkbox")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "true"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen
        .getAllByTestId("epics-list-row-select")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(screen.queryByTestId("epics-list-delete-selected")).toBeNull();
  });

  it("toggles Select all to Deselect all once every row is selected", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );

    expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(
      screen
        .getAllByRole("checkbox")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "true"),
    ).toBe(true);
    // All selected: the button flips to "Deselect all".
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Deselect all" }));

    // Back to nothing selected, still in selection mode (delete control stays),
    // and the button reverts to "Select all".
    expect(
      screen
        .getAllByTestId("epics-list-row-select")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(screen.queryByTestId("epics-list-delete-selected")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Select all" })).not.toBeNull();
  });

  it("disables Select all when retained cloud pages cannot be fetched", async () => {
    testState.items = [historyItem({ isLocalHome: true })];
    testState.hasUnloadedItems = true;
    testState.hasNextPage = false;
    useAuthStore.setState({ status: "unverified" });
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    const selectAll = screen.getByRole("button", { name: "Select all" });
    expect(selectAll.matches(":disabled")).toBe(true);

    expect(testState.fetchAllItems).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("epics-list-row-select"));
    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("enables the real panel Select all after local-first History settles across deletion", async () => {
    signInAccessTestUser();
    const handle = openAccessSession("epic-1");
    handleHostIds.set(handle, TEST_ACCESS_HOST_ID);
    handle.store.setState({ durabilityStatus: null });
    seedAccessTabs("epic-1", "tab-1");

    const hostId = TEST_ACCESS_HOST_ID;
    const hostEntry = { ...mockLocalHostEntry, hostId };
    const localRow = computerLocalHomeRow({
      id: "epic-local",
      title: "Still on this computer",
      recentAt: 10,
      pinned: false,
      userId: TEST_ACCESS_USER_ID,
      createdAt: 1,
      updatedAt: 2,
    });
    const queryKey = cloudEpicTasksQueryKey(
      hostId,
      TEST_ACCESS_USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const revalidationResponse = Promise.withResolvers<ListTasksResponse>();
    const revalidationStarted = Promise.withResolvers<void>();
    const revalidationHandlerReturned = Promise.withResolvers<void>();
    const primaryListResponse = Promise.withResolvers<ListTasksResponse>();
    const primaryListStarted = Promise.withResolvers<void>();
    const primaryListHandlerReturned = Promise.withResolvers<void>();
    const pendingHistoryRendered = Promise.withResolvers<void>();
    const settledHistoryRendered = Promise.withResolvers<void>();
    const staleRevalidationPage = computerPageWithLocalRowsAt16(
      [
        accessListTask("epic-1", "Epic One"),
        accessListTask("epic-2", "Epic Two"),
      ],
      [localRow],
      { hasMore: false, nextCursor: undefined },
      TEST_ACCESS_USER_ID,
    );
    const freshPage = computerPageWithLocalRowsAt16(
      [accessListTask("epic-2", "Epic Two")],
      [localRow],
      { hasMore: false, nextCursor: undefined },
      TEST_ACCESS_USER_ID,
    );
    let revalidationHandlerCompletion: Promise<void> | undefined;
    let primaryListDispatchCount = 0;
    let deletionSignaled = false;
    let primaryListStartedAfterDeletion = false;
    const lateRevalidationSettled = Promise.withResolvers<void>();
    let stopWatchingRevalidation = (): void => {};
    let stopWatchingTabs = (): void => {};
    let stopWatchingRouter = (): void => {};
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epics-list-panel-local-first-delete-race",
      handlers: {
        "epic.listTasks": (params) => {
          if (params.localFirstPhase === "revalidate") {
            revalidationHandlerCompletion = revalidationHandlerReturned.promise;
            revalidationStarted.resolve();
            return revalidationResponse.promise.then((page) => {
              revalidationHandlerReturned.resolve();
              return page;
            });
          }
          primaryListDispatchCount += 1;
          if (primaryListDispatchCount === 1) {
            primaryListStartedAfterDeletion = deletionSignaled;
            primaryListStarted.resolve();
            return primaryListResponse.promise.then((page) => {
              primaryListHandlerReturned.resolve();
              return page;
            });
          }
          return freshPage;
        },
        "epic.localHistory.read": () =>
          completeLocalHistoryRead([localRow], [], []),
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (requestedHostId) =>
        requestedHostId === hostId ? hostEntry : null,
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: TEST_ACCESS_USER_ID,
          username: TEST_ACCESS_USER_ID,
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    const requester = client.createRequester(hostEntry);

    function MountedLocalFirstHistoryPanel(): ReactNode {
      const history = useCloudEpicTasksQueryForClient(
        requester,
        LIST_CLOUD_TASKS_REQUEST,
        { enabled: true },
      );
      const adapterValue = useMemo(
        (): MountedHistoryQueryAdapterValue => ({
          items: buildHistoryItemsFromTasks(
            history.tasks,
            1_700_000_000_000,
            TEST_ACCESS_USER_ID,
            new Set(["epic-local"]),
          ),
          isPending: history.query.isPending,
          isFetching: history.query.isFetching,
          cloudPagePending: history.isCloudPagePending,
          isSettled:
            history.query.status === "success" &&
            !history.query.isFetching &&
            !history.isCloudPagePending,
          error: history.firstPageError,
          hasNextPage: false,
          hasUnloadedItems: false,
          hostId,
          currentUserId: TEST_ACCESS_USER_ID,
        }),
        [
          history.isCloudPagePending,
          history.firstPageError,
          history.query.isFetching,
          history.query.isPending,
          history.query.status,
          history.tasks,
        ],
      );
      const panelHistory = useSyncExternalStore(
        subscribeMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
      );
      useEffect(() => {
        publishMountedHistoryQueryAdapter(adapterValue);
      }, [adapterValue]);
      useEffect(() => {
        const taskIds = panelHistory?.items.map((item) => item.epicId) ?? [];
        if (
          panelHistory?.cloudPagePending === true &&
          taskIds.includes("epic-local")
        ) {
          pendingHistoryRendered.resolve();
        }
        if (
          panelHistory?.isSettled === true &&
          taskIds.includes("epic-local") &&
          taskIds.includes("epic-2") &&
          !taskIds.includes("epic-1")
        ) {
          settledHistoryRendered.resolve();
        }
      }, [panelHistory]);
      return (
        <ScopedEpicsListPanel
          initialScope="all"
          onScopeSpy={null}
          variant="page"
          className={undefined}
          onSelectEpic={null}
          onOpenItem={null}
          routeSearch={null}
          historyNowMs={null}
          autoFocusSearch={false}
        />
      );
    }

    testState.mountEpicAccessCoordinator = true;
    testState.rootContent = <MountedLocalFirstHistoryPanel />;
    queryClient.setQueryData(queryKey, pendingLocalFirstCachePage([localRow]));
    stopWatchingRevalidation = queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query.queryHash.startsWith(
            JSON.stringify([
              "cloud-epic-tasks-local-first-revalidation",
              hostId,
            ]).slice(0, -1),
          ) &&
          event.query.state.status === "success" &&
          event.query.state.fetchStatus === "idle"
        ) {
          stopWatchingRevalidation();
          lateRevalidationSettled.resolve();
        }
      });
    const rootRoute = createRootRoute({ component: () => <RootOutlet /> });
    const landingRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div data-testid="landing" />,
    });
    const epicRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      component: () => <div data-testid="epic" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([landingRoute, epicRoute]),
      history: createMemoryHistory({
        initialEntries: ["/epics/epic-1/tab-1"],
      }),
    });
    try {
      render(<RouterProvider router={router} />);
      await act(async () => router.load());
      await revalidationStarted.promise;
      await pendingHistoryRendered.promise;

      const tabClosed = Promise.withResolvers<void>();
      const landingResolved = Promise.withResolvers<void>();
      stopWatchingTabs = useEpicCanvasStore.subscribe((state) => {
        if (state.openTabOrder.length === 0) {
          stopWatchingTabs();
          tabClosed.resolve();
        }
      });
      stopWatchingRouter = router.subscribe("onResolved", () => {
        if (router.state.location.pathname === "/") {
          stopWatchingRouter();
          landingResolved.resolve();
        }
      });
      deletionSignaled = true;
      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await Promise.all([tabClosed.promise, landingResolved.promise]);
      await primaryListStarted.promise;
      expect(primaryListStartedAfterDeletion).toBe(true);

      await act(async () => {
        primaryListResponse.resolve(freshPage);
        await primaryListHandlerReturned.promise;
      });
      await settledHistoryRendered.promise;
      fireEvent.click(
        screen.getByRole("button", { name: "Select history items" }),
      );
      expect(
        screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
      ).toBe(false);
      const visibleRows = screen.getByTestId("epics-list-rows").textContent;
      expect(visibleRows).toContain("Still on this computer");
      expect(visibleRows).toContain("Epic Two");

      const settledPage = queryClient.getQueryData<ListTasksResponse>(queryKey);
      if (settledPage === undefined) {
        throw new Error("Expected the mounted History query to settle");
      }
      try {
        await act(async () => {
          revalidationResponse.resolve(staleRevalidationPage);
          await Promise.all([
            revalidationHandlerReturned.promise,
            lateRevalidationSettled.promise,
          ]);
        });
      } finally {
        stopWatchingRevalidation();
      }
      await settledHistoryRendered.promise;
      expect(screen.getByTestId("epics-list-rows").textContent).not.toContain(
        "Epic One",
      );
      expect(screen.getByTestId("epics-list-rows").textContent).toContain(
        "Epic Two",
      );
      expect(
        screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
      ).toBe(false);
      expect(queryClient.getQueryData<ListTasksResponse>(queryKey)).toEqual(
        settledPage,
      );
    } finally {
      revalidationResponse.resolve(staleRevalidationPage);
      primaryListResponse.resolve(freshPage);
      stopWatchingTabs();
      stopWatchingRouter();
      await revalidationHandlerCompletion;
      if (primaryListDispatchCount > 0) {
        await primaryListHandlerReturned.promise;
      }
      stopWatchingRevalidation();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it("keeps a sibling host's same-id History row through local-first deletion", async () => {
    signInAccessTestUser();
    const handle = openAccessSession("epic-1");
    const deleteHostId = "host-local-first-delete-source";
    handleHostIds.set(handle, deleteHostId);
    handle.store.setState({ durabilityStatus: null });
    seedAccessTabs("epic-1", "tab-1");

    const hostId = "host-local-first-sibling-history";
    const hostEntry = { ...mockLocalHostEntry, hostId };
    const localRow = computerLocalHomeRow({
      id: "epic-local",
      title: "Still on this computer",
      recentAt: 10,
      pinned: false,
      userId: TEST_ACCESS_USER_ID,
      createdAt: 1,
      updatedAt: 2,
    });
    const queryKey = cloudEpicTasksQueryKey(
      hostId,
      TEST_ACCESS_USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const revalidationResponse = Promise.withResolvers<ListTasksResponse>();
    const revalidationStarted = Promise.withResolvers<void>();
    const revalidationHandlerReturned = Promise.withResolvers<void>();
    const primaryListResponse = Promise.withResolvers<ListTasksResponse>();
    const primaryListStarted = Promise.withResolvers<void>();
    const primaryListHandlerReturned = Promise.withResolvers<void>();
    const pendingHistoryRendered = Promise.withResolvers<void>();
    const settledSiblingHistoryRendered = Promise.withResolvers<void>();
    const pendingPage = pendingLocalFirstCachePage([localRow]);
    const staleRevalidationPage = computerPageWithLocalRowsAt16(
      [
        accessListTask("epic-1", "Sibling Epic One"),
        accessListTask("epic-2", "Sibling Epic Two"),
      ],
      [localRow],
      { hasMore: false, nextCursor: undefined },
      TEST_ACCESS_USER_ID,
    );
    const freshPage = computerPageWithLocalRowsAt16(
      [
        accessListTask("epic-1", "Sibling Epic One"),
        accessListTask("epic-2", "Sibling Epic Two"),
      ],
      [localRow],
      { hasMore: false, nextCursor: undefined },
      TEST_ACCESS_USER_ID,
    );
    const previousReplicaPage = computerPageWithLocalRowsAt16(
      [accessListTask("epic-replica", "Previous replica row")],
      [localRow],
      { hasMore: false, nextCursor: undefined },
      TEST_ACCESS_USER_ID,
    );
    const replicaAddress = historyReplicaAddress(
      TEST_ACCESS_USER_ID,
      hostId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (replicaAddress === null) {
      throw new Error(
        "Expected the sibling History page to have a replica address",
      );
    }
    let revalidationHandlerCompletion: Promise<void> | undefined;
    let primaryListDispatchCount = 0;
    let deletionSignaled = false;
    let primaryListStartedAfterDeletion = false;
    const lateRevalidationSettled = Promise.withResolvers<void>();
    let stopWatchingRevalidation = (): void => {};
    let stopWatchingTabs = (): void => {};
    let stopWatchingRouter = (): void => {};
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epics-list-panel-sibling-local-first-delete-race",
      handlers: {
        "epic.listTasks": (params) => {
          if (params.localFirstPhase === "revalidate") {
            revalidationHandlerCompletion = revalidationHandlerReturned.promise;
            revalidationStarted.resolve();
            return revalidationResponse.promise.then((page) => {
              revalidationHandlerReturned.resolve();
              return page;
            });
          }
          primaryListDispatchCount += 1;
          if (primaryListDispatchCount === 1) {
            primaryListStartedAfterDeletion = deletionSignaled;
            primaryListStarted.resolve();
            return primaryListResponse.promise.then((page) => {
              primaryListHandlerReturned.resolve();
              return page;
            });
          }
          return freshPage;
        },
        "epic.localHistory.read": () =>
          completeLocalHistoryRead([localRow], [], []),
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (requestedHostId) =>
        requestedHostId === hostId ? hostEntry : null,
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: TEST_ACCESS_USER_ID,
          username: TEST_ACCESS_USER_ID,
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    await viewReplicaStore.warm(TEST_ACCESS_USER_ID);
    rememberHistoryFirstPage({
      accountId: TEST_ACCESS_USER_ID,
      hostId,
      request: LIST_CLOUD_TASKS_REQUEST,
      page: previousReplicaPage,
      observedAt: Date.now(),
    });
    const requester = client.createRequester(hostEntry);

    function MountedSiblingHistoryPanel(): ReactNode {
      const history = useCloudEpicTasksQueryForClient(
        requester,
        LIST_CLOUD_TASKS_REQUEST,
        { enabled: true },
      );
      const adapterValue = useMemo(
        (): MountedHistoryQueryAdapterValue => ({
          items: buildHistoryItemsFromTasks(
            history.tasks,
            1_700_000_000_000,
            TEST_ACCESS_USER_ID,
            new Set(["epic-local"]),
          ),
          isPending: history.query.isPending,
          isFetching: history.query.isFetching,
          cloudPagePending: history.isCloudPagePending,
          isSettled:
            history.query.status === "success" &&
            !history.query.isFetching &&
            !history.isCloudPagePending,
          error: history.firstPageError,
          hasNextPage: false,
          hasUnloadedItems: false,
          hostId,
          currentUserId: TEST_ACCESS_USER_ID,
        }),
        [
          history.isCloudPagePending,
          history.firstPageError,
          history.query.isFetching,
          history.query.isPending,
          history.query.status,
          history.tasks,
        ],
      );
      const panelHistory = useSyncExternalStore(
        subscribeMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
        readMountedHistoryQueryAdapter,
      );
      useEffect(() => {
        publishMountedHistoryQueryAdapter(adapterValue);
      }, [adapterValue]);
      useEffect(() => {
        const taskIds = panelHistory?.items.map((item) => item.epicId) ?? [];
        if (
          panelHistory?.cloudPagePending === true &&
          taskIds.includes("epic-local")
        ) {
          pendingHistoryRendered.resolve();
        }
        if (
          panelHistory?.isSettled === true &&
          taskIds.length === 3 &&
          taskIds.includes("epic-local") &&
          taskIds.includes("epic-1") &&
          taskIds.includes("epic-2")
        ) {
          settledSiblingHistoryRendered.resolve();
        }
      }, [panelHistory]);
      return (
        <ScopedEpicsListPanel
          initialScope="all"
          onScopeSpy={null}
          variant="page"
          className={undefined}
          onSelectEpic={null}
          onOpenItem={null}
          routeSearch={null}
          historyNowMs={null}
          autoFocusSearch={false}
        />
      );
    }

    testState.mountEpicAccessCoordinator = true;
    testState.rootContent = <MountedSiblingHistoryPanel />;
    queryClient.setQueryData(queryKey, pendingPage);
    stopWatchingRevalidation = queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query.queryHash.startsWith(
            JSON.stringify([
              "cloud-epic-tasks-local-first-revalidation",
              hostId,
            ]).slice(0, -1),
          ) &&
          event.query.state.status === "success" &&
          event.query.state.fetchStatus === "idle"
        ) {
          stopWatchingRevalidation();
          lateRevalidationSettled.resolve();
        }
      });
    const rootRoute = createRootRoute({ component: () => <RootOutlet /> });
    const landingRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div data-testid="landing" />,
    });
    const epicRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      component: () => <div data-testid="epic" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([landingRoute, epicRoute]),
      history: createMemoryHistory({
        initialEntries: ["/epics/epic-1/tab-1"],
      }),
    });
    try {
      render(<RouterProvider router={router} />);
      await act(async () => router.load());
      await revalidationStarted.promise;
      await pendingHistoryRendered.promise;

      const tabClosed = Promise.withResolvers<void>();
      const landingResolved = Promise.withResolvers<void>();
      stopWatchingTabs = useEpicCanvasStore.subscribe((state) => {
        if (state.openTabOrder.length === 0) {
          stopWatchingTabs();
          tabClosed.resolve();
        }
      });
      stopWatchingRouter = router.subscribe("onResolved", () => {
        if (router.state.location.pathname === "/") {
          stopWatchingRouter();
          landingResolved.resolve();
        }
      });
      deletionSignaled = true;
      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await Promise.all([tabClosed.promise, landingResolved.promise]);
      await primaryListStarted.promise;
      expect(primaryListStartedAfterDeletion).toBe(true);

      await act(async () => {
        revalidationResponse.resolve(staleRevalidationPage);
        await Promise.all([
          revalidationHandlerReturned.promise,
          lateRevalidationSettled.promise,
        ]);
      });
      stopWatchingRevalidation();
      expect(primaryListDispatchCount).toBe(1);
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
      expect(queryClient.getQueryData<ListTasksResponse>(queryKey)).toEqual(
        pendingPage,
      );
      const pendingRows = screen.getByTestId("epics-list-rows");
      expect(
        pendingRows.querySelectorAll('[data-testid="epics-list-row"]'),
      ).toHaveLength(1);
      expect(pendingRows.textContent).toContain("Still on this computer");
      expect(pendingRows.textContent).not.toContain("Sibling Epic One");
      expect(pendingRows.textContent).not.toContain("Sibling Epic Two");
      expect(
        viewReplicaStore
          .read(historyReplicaService, replicaAddress)
          ?.page.tasks.map((task) => task.epic?.light?.id),
      ).toEqual(["epic-local", "epic-1", "epic-2"]);

      await act(async () => {
        primaryListResponse.resolve(freshPage);
        await primaryListHandlerReturned.promise;
      });
      await settledSiblingHistoryRendered.promise;
      const finalRows = screen.getByTestId("epics-list-rows");
      expect(
        finalRows.querySelectorAll('[data-testid="epics-list-row"]'),
      ).toHaveLength(3);
      expect(finalRows.textContent).toContain("Still on this computer");
      expect(finalRows.textContent).toContain("Sibling Epic One");
      expect(finalRows.textContent).toContain("Sibling Epic Two");
      const finalTaskIds = queryClient
        .getQueryData<ListTasksResponse>(queryKey)
        ?.tasks.map((task) => task.epic?.light?.id)
        .filter((id) => id !== undefined)
        .sort();
      expect(finalTaskIds).toEqual(["epic-1", "epic-2", "epic-local"]);
      fireEvent.click(
        screen.getByRole("button", { name: "Select history items" }),
      );
      expect(
        screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
      ).toBe(false);
    } finally {
      revalidationResponse.resolve(staleRevalidationPage);
      primaryListResponse.resolve(freshPage);
      stopWatchingTabs();
      stopWatchingRouter();
      await revalidationHandlerCompletion;
      if (primaryListDispatchCount > 0) {
        await primaryListHandlerReturned.promise;
      }
      stopWatchingRevalidation();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it("loads every history page before selecting all matching tasks", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = renderPanelView("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    await waitFor(() => {
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
      ).toBe(true);
    });
    const showMore = screen.getByTestId("epics-list-show-more");
    expect(showMore.matches(":disabled")).toBe(true);
    fireEvent.click(showMore);
    expect(testState.fetchNextPage).not.toHaveBeenCalled();

    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    testState.hasNextPage = false;
    view.rerender(<RouterProvider router={view.router} />);
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen
          .getAllByTestId("epics-list-row-select")
          .every(
            (checkbox) => checkbox.getAttribute("aria-checked") === "true",
          ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    expect(testState.mutate).toHaveBeenCalledTimes(1);
    expect(deleteRequestShape(testState.mutate.mock.calls[0]?.[0])).toEqual({
      ids: ["epic-from-history", "epic-two"],
      worktreeCleanup: null,
    });
  });

  it("does not select a task whose deletion starts during Select all", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    let resolveDelete: (() => void) | undefined;
    const pendingDelete = queryClient
      .getMutationCache()
      .build(queryClient, {
        mutationKey: epicMutationKeys.batchDelete(),
        mutationFn: () =>
          new Promise<void>((resolve) => {
            resolveDelete = resolve;
          }),
      })
      .execute({ ids: ["epic-from-history"] });
    await waitFor(() => expect(resolveDelete).toBeDefined());

    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });

    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("false");
    await act(async () => {
      resolveDelete?.();
      await pendingDelete;
    });
  });

  it("does not restore selection when Select all finishes after Cancel", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPanel("page", "/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("false");
    expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true);
  });

  it("aborts Select all when a history refresh starts", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    testState.isFetching = true;
    useAuthStore.setState({ status: "unverified" });
    await waitFor(() =>
      expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true),
    );

    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });
    useAuthStore.setState({ status: "signed-in" });
    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("false");
  });
  it("keeps Select all available when only the loaded page is selected", async () => {
    testState.hasNextPage = true;
    renderPanel("page", "/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByTestId("epics-list-row-select"));
    expect(
      screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
    ).toBe(false);
    expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();
  });

  it("keeps Select all available when only later pages may contain eligible items", async () => {
    testState.items = [];
    testState.hasNextPage = true;
    testState.fetchAllItems.mockResolvedValue([]);
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    const selectAll = screen.getByRole("button", { name: "Select all" });
    expect(selectAll.matches(":disabled")).toBe(false);

    fireEvent.click(selectAll);
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );
  });

  it("aborts bulk selection when refresh starts", async () => {
    testState.mobileViewport = true;
    testState.hasNextPage = true;
    testState.refetch.mockResolvedValue(undefined);
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );
    const refresh = pullToRefreshTest.onRefresh;
    expect(refresh).not.toBeNull();

    await act(async () => {
      await refresh?.();
    });

    expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true);
    expect(testState.refetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });
    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("aborts Select all when local worktree matches change", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPanelView("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    const firstItem = testState.items[0];
    testState.items = [
      firstItem,
      historyItem({
        id: "history-local-match",
        epicId: "epic-local-match",
        title: "New local worktree match",
      }),
    ];
    testState.localContextMatchKey = '["epic-local-match"]';
    act(() => useAuthStore.setState({ status: "unverified" }));

    await waitFor(() =>
      expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true),
    );
    await act(async () => {
      complete?.([firstItem]);
      await Promise.resolve();
    });
    act(() => useAuthStore.setState({ status: "signed-in" }));
    expect(
      screen
        .getAllByTestId("epics-list-row-select")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "false"),
    ).toBe(true);
  });

  it.each(["search changes", "unmount"])(
    "aborts bulk selection when %s",
    async (transition) => {
      testState.hasNextPage = true;
      let complete: ((items: readonly HistoryItem[]) => void) | undefined;
      testState.fetchAllItems.mockImplementation(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      const view = renderPanelView("page", "/");
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      await waitFor(() =>
        expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
      );
      if (transition === "unmount") view.unmount();
      else
        fireEvent.change(
          screen.getByRole("searchbox", {
            name: "Search by title, repo, branch, or PR",
          }),
          {
            target: { value: "different query" },
          },
        );
      expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true);
      await act(async () => {
        complete?.(testState.items);
        await Promise.resolve();
      });
      if (transition !== "unmount") {
        expect(
          screen
            .getByTestId("epics-list-row-select")
            .getAttribute("aria-checked"),
        ).toBe("false");
      }
    },
  );

  it("keeps Select all running and the selection when only the sort changes", async () => {
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = renderPanelView("page", "/");
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    await user.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    // Selection mode hides the sort menu, so a re-sort arrives through the
    // History search store another History surface shares. The re-sorted
    // request is a new query key, so the hook reports it fetching with its
    // count pending until the new first page lands.
    testState.isFetching = true;
    testState.isCountPending = true;
    await act(async () => {
      useHistorySearchStore.setState({
        search: {
          ...DEFAULT_HISTORY_SEARCH,
          sort: "oldest",
          sortExplicit: true,
        },
      });
      await Promise.resolve();
    });
    expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(false);
    testState.isFetching = false;
    testState.isCountPending = false;

    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    testState.hasNextPage = false;
    view.rerender(<RouterProvider router={view.router} />);
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });

    await waitFor(() => {
      const checkboxes = screen.getAllByTestId("epics-list-row-select");
      expect(checkboxes).toHaveLength(2);
      expect(
        checkboxes.every(
          (checkbox) => checkbox.getAttribute("aria-checked") === "true",
        ),
      ).toBe(true);
    });

    await act(async () => {
      useHistorySearchStore.setState({
        search: {
          ...DEFAULT_HISTORY_SEARCH,
          sort: "title-asc",
          sortExplicit: true,
        },
      });
      await Promise.resolve();
    });
    expect(
      screen
        .getAllByTestId("epics-list-row-select")
        .every((checkbox) => checkbox.getAttribute("aria-checked") === "true"),
    ).toBe(true);
    expect(screen.getByTestId("epics-list-delete-selected")).toBeTruthy();
  });

  it("aborts Select all when the same request's search contexts refetch", async () => {
    testState.hasNextPage = true;
    testState.fetchAllItems.mockImplementation(
      () => new Promise<readonly HistoryItem[] | null>(() => undefined),
    );
    renderPanelView("page", "/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    // What the hook reports for a context or PR-activity refetch: fetching,
    // count provisional, the request (sort included) unchanged.
    testState.isFetching = true;
    testState.isCountPending = true;
    // Same search values, new object: re-renders the panel without changing
    // the request.
    await act(async () => {
      useHistorySearchStore.setState({ search: { ...DEFAULT_HISTORY_SEARCH } });
      await Promise.resolve();
    });

    expect(testState.fetchAllItems.mock.calls[0]?.[0].aborted).toBe(true);
  });

  it("selects the visible active-Task backfill rows when Select all lands", async () => {
    testState.hasNextPage = true;
    testState.backfillItems = [
      historyItem({
        id: "history-backfill",
        epicId: "epic-backfill",
        title: "Active, not yet listed",
      }),
    ];
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = renderPanelView("page", "/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    testState.hasNextPage = false;
    view.rerender(<RouterProvider router={view.router} />);
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });

    await waitFor(() => {
      const checkboxes = screen.getAllByTestId("epics-list-row-select");
      expect(checkboxes).toHaveLength(2);
      expect(
        checkboxes.every(
          (checkbox) => checkbox.getAttribute("aria-checked") === "true",
        ),
      ).toBe(true);
    });
  });

  it("offers no selection while an unsupported chat-host filter withholds its rows", async () => {
    // What the hook answers for that filter: no rows, the unfiltered listing's
    // pagination still reported.
    testState.items = [];
    testState.hasNextPage = true;
    testState.chatHostFilterUnsupported = true;
    renderPanel("page", "/");

    const select = await screen.findByRole("button", {
      name: "Select history items",
    });
    expect(select.matches(":disabled")).toBe(true);
    fireEvent.click(select);
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
    expect(testState.fetchAllItems).not.toHaveBeenCalled();
  });

  it("names the task count and the rows off screen when deleting a bulk selection", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));

    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    expect(
      screen.getByText(
        "This deletes every selected task, including any not on screen. This action cannot be undone.",
      ),
    ).toBeTruthy();
  });

  it("retains manual selection when loading all pages fails", async () => {
    testState.hasNextPage = true;
    testState.fetchAllItems.mockResolvedValue(null);
    renderPanel("page", "/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByTestId("epics-list-row-select"));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
      ).toBe(false),
    );
    expect(
      screen.getByTestId("epics-list-row-select").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("skips no-role rows during history select all and disables them in selection mode", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "viewer-history-epic",
        epicId: "viewer-epic",
        title: "Viewer history item",
        ownership: "shared",
        permissionRole: null,
      }),
    ];
    renderPanel("page", "/");

    const viewerCheckbox = await screen.findByRole("checkbox", {
      name: /select viewer history item/i,
    });
    expect(viewerCheckbox.className).toContain("opacity-0");
    expect(viewerCheckbox.className).toContain(
      "group-hover/list-row:opacity-50",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    const checkboxes = screen.getAllByTestId("epics-list-row-select");
    expect(checkboxes[0].getAttribute("aria-checked")).toBe("false");
    expect(checkboxes[0].getAttribute("aria-disabled")).toBe("true");
    expect(checkboxes[1].getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getAllByTestId("epics-list-row-card")[0]
        .getAttribute("data-selection-disabled"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(testState.mutate).toHaveBeenCalledTimes(1);
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected selected epic delete mutation call");
    }
    const [variables] = deleteCall;
    expect(deleteRequestShape(variables)).toEqual({
      ids: ["epic-from-history"],
      worktreeCleanup: null,
    });
  });

  it("allows selecting all when a later page contains the only deletable task", async () => {
    const viewer = historyItem({
      ownership: "shared",
      permissionRole: null,
    });
    const laterTask = historyItem({
      id: "history-later-task",
      epicId: "epic-later-task",
      title: "Later deletable task",
    });
    testState.items = [viewer];
    testState.hasNextPage = true;
    let complete: ((items: readonly HistoryItem[]) => void) | undefined;
    testState.fetchAllItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = renderPanelView("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    expect(
      screen.getByRole("button", { name: "Select all" }).matches(":disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    await waitFor(() =>
      expect(testState.fetchAllItems).toHaveBeenCalledTimes(1),
    );

    testState.items = [viewer, laterTask];
    testState.hasNextPage = false;
    view.rerender(<RouterProvider router={view.router} />);
    await act(async () => {
      complete?.(testState.items);
      await Promise.resolve();
    });

    expect(
      screen
        .getByRole("checkbox", { name: "Select Open from landing" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("checkbox", { name: "Select Later deletable task" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
  it("disables history selection when every visible row has no granted role", async () => {
    testState.items = [
      historyItem({
        ownership: "shared",
        permissionRole: null,
      }),
    ];
    renderPanel("page", "/");

    const selectButton = await screen.findByRole("button", {
      name: "Select history items",
    });
    expect(selectButton.matches(":disabled")).toBe(true);
    expect(screen.getByTestId("epics-list-row-select").className).toContain(
      "opacity-0",
    );
  });

  it.each(["search changes", "host changes", "user changes"])(
    "closes an open delete target and clears its overrides when %s",
    async (transition) => {
      testState.worktreeCandidates = [
        {
          worktreePath: "/wt/proven",
          repoLabel: "owner/repo",
          branch: "feat/proven",
          uncommittedCount: 0,
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
          ownerEpicIds: ["epic-from-history"],
          provenRemovable: true,
        },
      ];
      renderPanelView("page", "/");

      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      await screen.findByTestId("delete-tasks-worktree-cleanup");
      const checkbox = screen.getByTestId("delete-tasks-worktree-checkbox");
      expect(checkbox.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(checkbox);
      expect(checkbox.getAttribute("aria-checked")).toBe("false");

      if (transition === "search changes") {
        useHistorySearchStore.setState({
          search: { ...DEFAULT_HISTORY_SEARCH, query: "new scope" },
        });
      } else if (transition === "host changes") {
        testState.hostId = "another-host";
        useAuthStore.setState({ status: "unverified" });
      } else {
        testState.currentUserId = "another-user";
        useAuthStore.setState({ status: "unverified" });
      }

      await waitFor(() => {
        expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull();
        expect(
          screen.queryByTestId("delete-tasks-worktree-checkbox"),
        ).toBeNull();
      });
      expect(screen.queryByTestId("epics-list-delete-selected")).toBeNull();
      expect(testState.mutate).not.toHaveBeenCalled();

      useAuthStore.setState({ status: "signed-in" });
      fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
      expect(
        screen
          .getByTestId("delete-tasks-worktree-checkbox")
          .getAttribute("aria-checked"),
      ).toBe("true");
    },
  );

  it("closes an open Sweep target when the current user changes", async () => {
    testState.worktreesByEpicId = new Map([
      ["epic-from-history", [historyWorktree()]],
    ]);
    renderPanelView("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-sweep-selected"));
    expect(screen.getByTestId("sweep-worktrees-dialog")).not.toBeNull();

    testState.currentUserId = "another-user";
    useAuthStore.setState({ status: "unverified" });

    await waitFor(() =>
      expect(screen.queryByTestId("sweep-worktrees-dialog")).toBeNull(),
    );
  });

  describe("the account a delete is chosen under", () => {
    async function selectAllAndOpenDelete(): Promise<void> {
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      await screen.findByTestId("delete-tasks-dialog");
    }

    function sentVariables(): DeleteEpicsVariables {
      const call = testState.mutate.mock.calls.at(0);
      if (call === undefined) throw new Error("expected a delete mutation");
      return call[0];
    }

    it("binds the delete to the account the selection was made under, not the one signed in at confirm", async () => {
      testState.requestUserId = "user-a";
      renderPanel("page", "/");
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));

      testState.requestUserId = "user-b";
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(testState.mutate).toHaveBeenCalledTimes(1);
      expect(sentVariables().boundUserId).toBe("user-a");
    });

    it("binds a row's own delete to the account signed in when it is chosen", async () => {
      testState.requestUserId = "user-a";
      renderPanel("page", "/");
      await screen.findByTestId("epics-list-row-delete");

      testState.requestUserId = "user-b";
      fireEvent.click(screen.getByTestId("epics-list-row-delete"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(sentVariables().boundUserId).toBe("user-b");
    });

    it.each(["before the dialog opens", "while the dialog is open"])(
      "sends nothing and says why when the request account changes %s, with History's account unchanged",
      async (when) => {
        testState.useRealBatchDelete = true;
        testState.requestUserId = "user-a";
        renderPanel("page", "/");

        fireEvent.click(
          await screen.findByRole("button", { name: "Select history items" }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Select all" }));
        // Only the client's identity moves. History's `currentUserId` stays,
        // so the scope reset does not close the dialog or clear the selection.
        expect(testState.currentUserId).toBe("user-test");
        if (when === "before the dialog opens") {
          testState.requestUserId = "user-b";
        }
        fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
        await screen.findByTestId("delete-tasks-dialog");
        testState.requestUserId = "user-b";
        fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

        expect(
          await screen.findByText(EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE),
        ).not.toBeNull();
        expect(testState.hostRequests).toEqual([]);
      },
    );

    // Select all over unloaded pages awaits a walk. The selection it lands was
    // started by whoever pressed Select all, so the account is read at the
    // click, not when the walk comes back.
    async function pressSelectAllAndHoldWalk(): Promise<{
      readonly landWalk: () => Promise<void>;
    }> {
      testState.hasNextPage = true;
      let complete: ((items: readonly HistoryItem[]) => void) | undefined;
      testState.fetchAllItems.mockImplementation(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      await waitFor(() => {
        expect(testState.fetchAllItems).toHaveBeenCalledTimes(1);
      });
      return {
        landWalk: async () => {
          await act(async () => {
            complete?.(testState.items);
            await Promise.resolve();
          });
          await waitFor(() => {
            expect(
              screen
                .getAllByTestId("epics-list-row-select")
                .every(
                  (checkbox) =>
                    checkbox.getAttribute("aria-checked") === "true",
                ),
            ).toBe(true);
          });
        },
      };
    }

    it("binds a Select all that walks unloaded pages to the account signed in when it was pressed, not when the walk lands", async () => {
      testState.requestUserId = "user-a";
      renderPanel("page", "/");
      const walk = await pressSelectAllAndHoldWalk();

      // Only the client's identity moves, while the walk is still pending.
      // History's `currentUserId` stays, so the selection is not reset.
      testState.requestUserId = "user-b";
      expect(testState.currentUserId).toBe("user-test");
      await walk.landWalk();
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(testState.mutate).toHaveBeenCalledTimes(1);
      expect(sentVariables().boundUserId).toBe("user-a");
    });

    it("sends nothing and says why when the account changed while Select all was walking unloaded pages", async () => {
      testState.useRealBatchDelete = true;
      testState.requestUserId = "user-a";
      renderPanel("page", "/");
      const walk = await pressSelectAllAndHoldWalk();

      testState.requestUserId = "user-b";
      await walk.landWalk();
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(
        await screen.findByText(EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE),
      ).not.toBeNull();
      expect(testState.hostRequests).toEqual([]);
    });

    it("keeps a row-by-row selection bound to the account its first row was chosen under", async () => {
      testState.items = [
        historyItem({}),
        historyItem({
          id: "history-epic-2",
          epicId: "epic-two",
          title: "Second history item",
        }),
      ];
      testState.requestUserId = "user-a";
      renderPanel("page", "/");

      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      const rows = screen.getAllByTestId("epics-list-row-select");
      expect(rows).toHaveLength(2);
      const [firstRow, secondRow] = rows;
      fireEvent.click(firstRow);

      testState.requestUserId = "user-b";
      fireEvent.click(secondRow);
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(testState.mutate).toHaveBeenCalledTimes(1);
      expect(sentVariables().ids).toHaveLength(2);
      expect(sentVariables().boundUserId).toBe("user-a");
    });

    it("sends the delete when the account at confirm is the one the selection was made under", async () => {
      testState.useRealBatchDelete = true;
      testState.requestUserId = "user-a";
      renderPanel("page", "/");

      await selectAllAndOpenDelete();
      fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

      await waitFor(() => {
        expect(testState.hostRequests).toHaveLength(1);
      });
      expect(testState.hostRequests.map((request) => request.method)).toEqual([
        "epic.batchDelete",
      ]);
      expect(
        screen.queryByText(EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE),
      ).toBeNull();
    });

    it("binds a selection made with no account signed in to no account, not to the one that signs in before the dialog opens", async () => {
      testState.requestUserId = null;
      renderPanel("page", "/");
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));

      testState.requestUserId = "user-b";
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));

      expect(testState.mutate).toHaveBeenCalledTimes(1);
      expect(sentVariables().boundUserId).toBeNull();
    });

    it("sends nothing and says why when a selection made with no account signed in is confirmed after signing in", async () => {
      testState.useRealBatchDelete = true;
      testState.requestUserId = null;
      renderPanel("page", "/");
      fireEvent.click(
        await screen.findByRole("button", { name: "Select history items" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));

      testState.requestUserId = "user-b";
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      await screen.findByTestId("delete-tasks-dialog");
      fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

      expect(
        await screen.findByText(EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE),
      ).not.toBeNull();
      expect(testState.hostRequests).toEqual([]);
    });
  });
  it("deletes selected history rows from selection mode", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-two",
        title: "Second history item",
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(testState.mutate).toHaveBeenCalledTimes(1);
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected selected epic delete mutation call");
    }
    const [variables] = deleteCall;
    expect(deleteRequestShape(variables)).toEqual({
      ids: ["epic-two", "epic-from-history"],
      worktreeCleanup: null,
    });
    // Deletion runs in the background off the mutation cache, like a Sweep:
    // the dialog and selection mode are gone at confirm, before the host
    // answers, and no per-call callback is what closes them.
    expect(deleteCall.length).toBe(1);
    expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull();
    expect(screen.queryByTestId("epics-list-delete-selected")).toBeNull();
  });

  // The delete confirmation is an unbounded pause with a human in it, so
  // `handleConfirmDelete` re-reads the verdict from the store rather than
  // trusting the render that opened the dialog. A mixed pending set must
  // re-filter, not refuse wholesale: the cloud row drops out, the local-home
  // row - which spends nothing - survives.
  it("re-filters the pending delete set when the session goes unverified while the dialog is open", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-local",
        epicId: "epic-local",
        title: "Local-home item",
        isLocalHome: true,
      }),
    ];
    renderPanel("page", "/");

    fireEvent.click(
      await screen.findByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));

    // The verdict is withdrawn while the confirmation sits open, before
    // confirming.
    useAuthStore.setState({ status: "unverified" });
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(testState.mutate).toHaveBeenCalledTimes(1);
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected the local-home-only delete mutation call");
    }
    const [variables] = deleteCall;
    // The cloud row ("epic-from-history") was NOT dispatched; the local-home
    // row STILL was.
    expect(deleteRequestShape(variables)).toEqual({
      ids: ["epic-local"],
      worktreeCleanup: null,
    });
    // Its row says local-homed when the request is built.
    expect(variables.isLocalHomedNow("epic-local")).toBe(true);
  });

  it("checks only PROVEN-removable rows by default (unproven and dirty stay unchecked)", async () => {
    testState.worktreeCandidates = [
      {
        // Proven: clean + non-null status (merged) -> checked.
        worktreePath: "/wt/proven",
        repoLabel: "owner/repo",
        branch: "feat/proven",
        uncommittedCount: 0,
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: true,
      },
      {
        // Clean but branch status unavailable (null) -> UNPROVEN -> unchecked.
        worktreePath: "/wt/unproven",
        repoLabel: "owner/repo",
        branch: "feat/unproven",
        uncommittedCount: 0,
        branchStatus: null,
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
      {
        worktreePath: "/wt/dirty",
        repoLabel: "owner/repo",
        branch: "feat/dirty",
        uncommittedCount: 3,
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
    ];
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    expect(
      await screen.findByTestId("delete-tasks-worktree-cleanup"),
    ).not.toBeNull();

    const checkboxes = screen.getAllByTestId("delete-tasks-worktree-checkbox");
    expect(checkboxes[0].getAttribute("aria-checked")).toBe("true");
    expect(checkboxes[1].getAttribute("aria-checked")).toBe("false");
    expect(checkboxes[2].getAttribute("aria-checked")).toBe("false");

    // Only the proven (checked) worktree is approved for removal by default.
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected epic delete mutation call");
    }
    expect(deleteRequestShape(deleteCall[0])).toEqual({
      ids: ["epic-from-history"],
      worktreeCleanup: {
        candidates: [
          { worktreePath: "/wt/proven", ownerEpicIds: ["epic-from-history"] },
        ],
      },
    });
  });

  it("does not delete the task while its worktree cleanup choices are still loading", async () => {
    testState.worktreeCandidatesFetching = true;
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    const confirm = await screen.findByTestId("delete-tasks-confirm");

    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(testState.mutate).not.toHaveBeenCalled();
  });

  it("names local-only commits and leaves a clean-ahead candidate unchecked by default", async () => {
    testState.worktreeCandidates = [
      {
        worktreePath: "/wt/ahead",
        repoLabel: "owner/repo",
        branch: "feat/ahead",
        uncommittedCount: 0,
        branchStatus: { ahead: 3, behind: 0, mergedIntoDefault: false },
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
    ];
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    const checkbox = await screen.findByTestId(
      "delete-tasks-worktree-checkbox",
    );
    // Unmerged local-only commits are not proven-removable -> default unchecked,
    // and the concrete loss is named.
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    screen.getByText(/3 commits not on the default branch/i);
  });

  it("names never-pushed local-only commits and leaves the row unchecked by default", async () => {
    testState.worktreeCandidates = [
      {
        worktreePath: "/wt/never-pushed",
        repoLabel: "owner/repo",
        branch: "feat/never-pushed",
        uncommittedCount: 0,
        // No upstream (ahead null) and not contained in the default branch:
        // must stay unchecked and carry the honest local-only hint, not the
        // generic "unverified" note.
        branchStatus: { ahead: null, behind: null, mergedIntoDefault: false },
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
    ];
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    const checkbox = await screen.findByTestId(
      "delete-tasks-worktree-checkbox",
    );
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    screen.getByText(/local-only commits not on the default branch/i);
  });

  it("includes a dirty worktree once its warning row is checked", async () => {
    testState.worktreeCandidates = [
      {
        worktreePath: "/wt/dirty",
        repoLabel: "owner/repo",
        branch: "feat/dirty",
        uncommittedCount: 2,
        branchStatus: null,
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
    ];
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    const checkbox = await screen.findByTestId(
      "delete-tasks-worktree-checkbox",
    );
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(checkbox);

    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    const deleteCall = testState.mutate.mock.calls.at(0);
    if (deleteCall === undefined) {
      throw new Error("expected epic delete mutation call");
    }
    expect(deleteCall[0].worktreeCleanup).toEqual({
      candidates: [
        { worktreePath: "/wt/dirty", ownerEpicIds: ["epic-from-history"] },
      ],
    });
  });

  it("surfaces a detached-HEAD warning even when branchStatus is populated", async () => {
    testState.worktreeCandidates = [
      {
        worktreePath: "/wt/detached",
        repoLabel: "owner/repo",
        // Detached HEAD (no branch ref) can still carry a probed branchStatus
        // (e.g. against the workspace's default branch) - the detached hint
        // must win regardless, since removal can orphan the commit.
        branch: null,
        uncommittedCount: 0,
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        ownerEpicIds: ["epic-from-history"],
        provenRemovable: false,
      },
    ];
    renderPanel("page", "/");

    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    const checkbox = await screen.findByTestId(
      "delete-tasks-worktree-checkbox",
    );
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    screen.getByText(/detached head — commits could be orphaned/i);
  });

  it("omits the worktree cleanup section when there are no candidates", async () => {
    renderPanel("page", "/");
    fireEvent.click(await screen.findByTestId("epics-list-row-delete"));
    expect(await screen.findByTestId("delete-tasks-dialog")).not.toBeNull();
    expect(screen.queryByTestId("delete-tasks-worktree-cleanup")).toBeNull();
  });

  it("edits an epic title from a history row's Rename menu entry without opening the epic", async () => {
    const router = renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByRole("textbox", {
      name: /rename open from landing/i,
    });
    expect(router.state.location.pathname).toBe("/");
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: "Edited from history" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(testState.renameMutate).toHaveBeenCalledTimes(1);
    const variables = testState.renameMutate.mock.calls[0][0];
    expect(variables.epicDelta.id).toBe("epic-from-history");
    expect(variables.epicDelta.title).toBe("Edited from history");
    expect(typeof variables.epicDelta.updatedAt).toBe("number");
    expect(router.state.location.pathname).toBe("/");
  });

  it("disables the Rename menu entry for a row with no granted role", async () => {
    testState.items = [
      historyItem({ ownership: "shared", permissionRole: null }),
    ];

    renderPanel("page", "/");

    fireEvent.contextMenu(await screen.findByTestId("epics-list-row-card"));
    const rename = await screen.findByRole("menuitem", { name: "Rename" });
    expect(rename.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(rename);
    expect(screen.queryByTestId("epics-list-row-title-input")).toBeNull();
  });

  it("opens the filter popover and live-applies selections to typed route search", async () => {
    testState.availableRepos = ["traycer/gui-app"];
    testState.availableWorkspaces = [
      { hostId: "host-test", workspacePath: "/Users/me/gui-app" },
    ];
    testState.facets = {
      repos: [{ label: "traycer/gui-app", count: 2 }],
      workspaces: [
        {
          workspace: {
            hostId: "host-test",
            workspacePath: "/Users/me/gui-app",
          },
          count: 2,
        },
      ],
      ownershipScopes: [
        { value: "mine", count: 3 },
        { value: "shared", count: 1 },
      ],
    };
    renderPanel("page", "/");

    fireEvent.click(await screen.findByRole("button", { name: /filter/i }));
    expect(await screen.findByTestId("epics-filter-popover")).not.toBeNull();
    expect(screen.getByText("Folders")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: /shared/i }));
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search).toMatchObject({
        ownershipScopes: ["shared"],
      });
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: /traycer\/gui-app/i }),
    );
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search).toMatchObject({
        ownershipScopes: ["shared"],
        repos: ["traycer/gui-app"],
      });
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: /\/Users\/me\/gui-app/i }),
    );
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search).toMatchObject({
        ownershipScopes: ["shared"],
        repos: ["traycer/gui-app"],
        workspaces: [
          { hostId: "host-test", workspacePath: "/Users/me/gui-app" },
        ],
      });
    });
  });

  it("disambiguates same-path workspace filters by host identity", async () => {
    const workspacePath = "/Users/me/traycer";
    testState.availableWorkspaces = [
      { hostId: "host-a", workspacePath },
      { hostId: "host-b", workspacePath },
    ];
    testState.facets = {
      repos: [],
      workspaces: [
        {
          workspace: { hostId: "host-a", workspacePath },
          count: 3,
        },
        {
          workspace: { hostId: "host-b", workspacePath },
          count: 22,
        },
      ],
      ownershipScopes: [],
    };
    renderPanel("page", "/");

    fireEvent.click(await screen.findByRole("button", { name: /filter/i }));

    const workspaceOptions = screen
      .getAllByRole("checkbox")
      .filter((option) => option.textContent.includes(workspacePath));
    expect(workspaceOptions).toHaveLength(2);
    expect(workspaceOptions.map((option) => option.textContent)).toEqual([
      expect.stringContaining("host-a"),
      expect.stringContaining("host-b"),
    ]);

    fireEvent.click(screen.getByRole("checkbox", { name: /host-b/i }));
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search).toMatchObject({
        workspaces: [{ hostId: "host-b", workspacePath }],
      });
    });
  });

  it("preserves spaces typed into the page search box", async () => {
    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });

    fireEvent.change(input, { target: { value: "hello " } });

    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe("hello ");
      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "hello ",
      });
    });
  });

  it("renders the picker search in the filters toolbar", async () => {
    renderPanel("picker", "/");

    const input = await screen.findByRole("searchbox", {
      name: "Search tasks",
    });
    // Picker mode puts the search inside the chrome bar rather than as a
    // page-level block above it. Assert against the bar itself instead of
    // walking parentElement hops from the filter button - the bar's internal
    // wrapper nesting is layout detail (it changes when the row gains
    // responsive wrapping) and not what this test is about.
    const toolbar = screen.getByTestId("panel-chrome-bar");

    expect(toolbar.contains(input)).toBe(true);
    fireEvent.change(input, { target: { value: "logging" } });
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search.query).toBe("logging");
    });
  });

  it("keeps the filtered empty state pending while a filter request is still fetching", async () => {
    testState.items = [];
    testState.isFetching = true;
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "missing" },
    });

    renderPanel("page", "/");

    expect(
      await screen.findByTestId("epics-list-filter-loading"),
    ).not.toBeNull();
    expect(screen.queryByTestId("epics-list-filtered-empty")).toBeNull();
  });

  it("shows the filtered empty state after the filter request settles", async () => {
    testState.items = [];
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "missing" },
    });

    renderPanel("page", "/");

    expect(
      await screen.findByTestId("epics-list-filtered-empty"),
    ).not.toBeNull();
    expect(screen.queryByTestId("epics-list-filter-loading")).toBeNull();
  });

  it("cycles the matches with the arrow keys and returns to the query", async () => {
    testState.items = [
      historyItem({}),
      historyItem({
        id: "history-epic-2",
        epicId: "epic-second",
        title: "Second match",
      }),
    ];

    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });
    // Equal activity keys use the same descending task-id tie-break as the
    // paged Recent query. Walk the order the user actually sees.
    const first = screen.getByRole("link", { name: "Open task Second match" });
    const second = screen.getByRole("link", {
      name: "Open task Open from landing",
    });
    input.focus();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);

    // The last row is the floor - Down there holds rather than wrapping around
    // to the top, so a held key settles on the end of the list.
    fireEvent.keyDown(second, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);

    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);

    // Up off the first row is the way back to refining the query.
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });

  it("walks preserved-orphan rows in the same arrow sequence as ordinary ones", async () => {
    // The preserved section is a second `<ul>` ABOVE the results, so a
    // traversal scoped to the ordinary list skipped every preserved row on the
    // way down and answered nothing to an arrow pressed ON one - the rows were
    // visible, reachable by mouse, and dead to the keyboard.
    testState.items = [
      historyItem({
        id: "history-orphan",
        epicId: "orphan",
        title: "Preserved orphan",
        isPreservedOrphan: true,
      }),
      historyItem({ id: "history-normal", epicId: "normal", title: "Normal" }),
    ];

    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });
    const orphan = screen.getByRole("link", {
      name: "Open task Preserved orphan",
    });
    const normal = screen.getByRole("link", { name: "Open task Normal" });
    input.focus();

    // DOM order, which is also visual order: the preserved section renders
    // first, so it is the first thing ArrowDown reaches.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(orphan);

    fireEvent.keyDown(orphan, { key: "ArrowDown" });
    expect(document.activeElement).toBe(normal);

    fireEvent.keyDown(normal, { key: "ArrowUp" });
    expect(document.activeElement).toBe(orphan);

    fireEvent.keyDown(orphan, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });

  it("enters a page whose ONLY rows are preserved orphans", async () => {
    // The worst arm of the same defect: with no ordinary rows the traversal
    // found zero targets, declined the key, and left the results unreachable
    // from the search box entirely.
    testState.items = [
      historyItem({
        id: "history-orphan",
        epicId: "orphan",
        title: "Preserved orphan",
        isPreservedOrphan: true,
      }),
    ];

    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });
    const orphan = screen.getByRole("link", {
      name: "Open task Preserved orphan",
    });
    input.focus();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(orphan);
  });

  it("leaves ArrowDown to the caret when the query matches nothing", async () => {
    testState.items = [];
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "no-such-task" },
    });

    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });
    input.focus();

    const event = createEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent(input, event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("carries the arrow sequence off the last task row into the message hits", async () => {
    // The hits are the TAIL of one list, not a second list beside it: the
    // section renders inside the same scroll container, so DOM order carries
    // the traversal straight off the last task row and back.
    seedMessageHits([messageMatch("chat-hit")]);

    renderPanel("page", "/");
    const input = await screen.findByRole("searchbox", {
      name: "Search tasks and messages",
    });
    const taskRow = screen.getByRole("link", {
      name: "Open task Open from landing",
    });
    const hitRow = screen.getByRole("button", { name: /Chat chat-hit/ });
    input.focus();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(taskRow);

    fireEvent.keyDown(taskRow, { key: "ArrowDown" });
    expect(document.activeElement).toBe(hitRow);

    fireEvent.keyDown(hitRow, { key: "ArrowUp" });
    expect(document.activeElement).toBe(taskRow);
  });

  it("marks message hits as not filtered when the History labels filter is active", async () => {
    seedMessageHits([messageMatch("chat-hit")]);
    useHistorySearchStore.setState({
      search: {
        ...DEFAULT_HISTORY_SEARCH,
        query: "matching",
        labelNames: ["Review"],
      } satisfies HistorySearchState,
    });

    renderPanel("page", "/");
    fireEvent.click(await screen.findByRole("tab", { name: /^Messages/ }));

    const messageRegion = await screen.findByRole("region", {
      name: /Agent matches/,
    });
    expect(
      within(messageRegion).getByText("Filters apply to tasks only."),
    ).toBeTruthy();
  });

  it("includes Factory in the filter badge count, marks message hits as unfiltered for taskKinds alone, and clears taskKinds on Clear", async () => {
    seedMessageHits([messageMatch("chat-hit")]);
    useHistorySearchStore.setState({
      search: {
        ...DEFAULT_HISTORY_SEARCH,
        query: "matching",
        taskKinds: ["factory"],
      } satisfies HistorySearchState,
    });

    renderPanel("page", "/");
    const filterButton = await screen.findByRole("button", {
      name: /filter/i,
    });
    expect(within(filterButton).getByText("1")).toBeTruthy();

    fireEvent.click(await screen.findByRole("tab", { name: /^Messages/ }));
    const messageRegion = await screen.findByRole("region", {
      name: /Agent matches/,
    });
    expect(
      within(messageRegion).getByText("Filters apply to tasks only."),
    ).toBeTruthy();

    act(() => {
      useHistorySearchStore.setState({
        search: {
          ...useHistorySearchStore.getState().search,
          labelNames: ["Review"],
        },
      });
    });
    expect(await within(filterButton).findByText("2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => {
      expect(useHistorySearchStore.getState().search).toMatchObject({
        taskKinds: [],
        labelNames: [],
      });
    });
    expect(within(filterButton).queryByText("2")).toBeNull();
    expect(within(filterButton).queryByText("1")).toBeNull();
  });

  it("does not mark message hits as filtered for the query alone", async () => {
    seedMessageHits([messageMatch("chat-hit")]);
    renderPanel("page", "/");
    fireEvent.click(await screen.findByRole("tab", { name: /^Messages/ }));

    const messageRegion = await screen.findByRole("region", {
      name: /Agent matches/,
    });
    expect(
      within(messageRegion).queryByText("Filters apply to tasks only."),
    ).toBeNull();
  });

  it("withholds the message hits while tasks are being selected", async () => {
    // Select acts on tasks. A message row is not one, cannot be checked, and
    // would sit inside a selection the bulk actions could never include.
    seedMessageHits([messageMatch("chat-hit")]);

    renderPanel("page", "/");
    expect(
      await screen.findByRole("button", { name: /Chat chat-hit/ }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );

    expect(screen.queryByRole("button", { name: /Chat chat-hit/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /^Agent matches/ })).toBeNull();
  });

  describe("factory badge leading icon", () => {
    function rowForTitle(title: string): HTMLElement {
      const row = screen
        .getAllByTestId("epics-list-row")
        .find((el) => el.textContent.includes(title));
      if (row === undefined) throw new Error(`expected row for ${title}`);
      return row;
    }

    it("renders coloured and unset FactoryBadge on idle factories without the grey Layers icon", async () => {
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
          title: "Draft Bot",
          kind: "factory",
          badgeColor: null,
        }),
      ];
      renderPanel("page", "/");

      await screen.findByText("Release Bot");
      const greenRow = rowForTitle("Release Bot");
      const unsetRow = rowForTitle("Draft Bot");

      const greenBadge = requireFactoryBadge(greenRow);
      expect(greenBadge.fill).toBe("#3fa66a");
      expect(greenRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(greenRow.querySelector('[role="status"]')).toBeNull();

      const unsetBadge = requireFactoryBadge(unsetRow);
      expect(unsetBadge.fill).toBe("#7d8582");
      expect(unsetRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(unsetRow.querySelector('[role="status"]')).toBeNull();
    });

    it.each([
      {
        label: "live agent meter",
        itemOverrides: {},
        activity: "turn" as const,
        indicator: null,
        markTestId: "side-tab-meter",
      },
      {
        label: "needs-you approval notification",
        itemOverrides: {},
        activity: null,
        indicator: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
        },
        markTestId: "epics-list-row-needs-you-ping",
      },
      {
        label: "unread done notification",
        itemOverrides: {},
        activity: null,
        indicator: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
        },
        markTestId: "epics-list-row-marks",
      },
      {
        label: "failed notification",
        itemOverrides: {},
        activity: null,
        indicator: {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
        },
        markTestId: "epics-list-row-failed-ping",
      },
      {
        label: "preserved-orphan provenance dot",
        itemOverrides: { isPreservedOrphan: true },
        activity: null,
        indicator: null,
        markTestId: "epics-list-row-provenance-preserved-orphan-factory-active",
      },
      {
        label: "local-only provenance dot",
        itemOverrides: { isLocalHome: true },
        activity: null,
        indicator: null,
        markTestId: "epics-list-row-provenance-local-only-factory-active",
      },
    ])(
      "keeps the FactoryBadge and $label in its row",
      async ({ itemOverrides, activity, indicator, markTestId }) => {
        testState.items = [
          historyItem({
            id: "history-factory-active",
            epicId: "factory-active",
            title: "Active Bot",
            kind: "factory",
            badgeColor: "green",
            ...itemOverrides,
          }),
        ];
        if (activity !== null) {
          __setAgentActivityStateForTests(
            {
              "factory-active": {
                working: ["agent"],
                turn: ["agent"],
              },
            },
            "local",
            "connected",
          );
        }
        if (indicator !== null) {
          testState.notificationIndicatorsByEpicId = {
            "factory-active": indicator,
          };
        }
        renderPanel("page", "/");

        const titleEl = await screen.findByText("Active Bot");
        const row = rowForTitle("Active Bot");
        const badge = requireFactoryBadge(row);

        expect(badge.fill).toBe("#3fa66a");
        expect(row.querySelector("svg.lucide-layers")).toBeNull();
        if (markTestId === "epics-list-row-marks") {
          expect(titleEl.className).toContain("font-bold");
        } else {
          expect(within(row).getByTestId(markTestId)).not.toBeNull();
        }
        if (markTestId === "epics-list-row-needs-you-ping") {
          expect(
            within(row).getByText("Needs you", { selector: ".sr-only" }),
          ).not.toBeNull();
          expect(
            within(row).getByTestId(markTestId).getAttribute("data-ping-count"),
          ).toBe("1");
        }
        if (markTestId === "epics-list-row-failed-ping") {
          expect(
            within(row).getByText("Failed", { selector: ".sr-only" }),
          ).not.toBeNull();
        }
        expect(
          badge.svg.compareDocumentPosition(titleEl) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
          within(row).queryByTestId("epics-list-row-activity-factory-active"),
        ).toBeNull();
      },
    );

    it("keeps ordinary tasks and phases free of leading glyphs and marks", async () => {
      testState.items = [
        historyItem({
          id: "history-idle-task",
          epicId: "idle-task",
          title: "Idle task",
          kind: "task",
          badgeColor: null,
        }),
        historyItem({
          id: "history-busy-task",
          epicId: "busy-task",
          title: "Busy task",
          kind: "task",
          badgeColor: null,
        }),
        historyItem({
          id: "phase-legacy",
          epicId: "phase-legacy",
          taskType: "phase",
          title: "Legacy phase",
          kind: "factory",
          badgeColor: "green",
        }),
      ];
      __setAgentActivityStateForTests(
        { "busy-task": { working: ["agent"], turn: ["agent"] } },
        "local",
        "connected",
      );
      renderPanel("page", "/");

      await screen.findByText("Idle task");
      const idleRow = rowForTitle("Idle task");
      const busyRow = rowForTitle("Busy task");
      const phaseRow = rowForTitle("Legacy phase");

      expect(idleRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(findFactoryBadge(idleRow)).toBeNull();
      expect(within(idleRow).queryByTestId("epics-list-row-marks")).toBeNull();
      expect(
        idleRow.querySelector('[data-testid="epics-list-row-status-slot"]')
          ?.childElementCount,
      ).toBe(0);

      expect(within(busyRow).getByTestId("side-tab-meter")).not.toBeNull();
      expect(busyRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(findFactoryBadge(busyRow)).toBeNull();

      expect(phaseRow.querySelector("svg.lucide-layers")).toBeNull();
      expect(findFactoryBadge(phaseRow)).toBeNull();
      expect(within(phaseRow).queryByTestId("epics-list-row-marks")).toBeNull();
    });
  });

  it("uses bold titles and an accessible Unread description only for unread tasks", async () => {
    testState.items = [
      historyItem({
        id: "history-unread",
        epicId: "unread-task",
        title: "Unread task",
      }),
      historyItem({
        id: "history-read",
        epicId: "read-task",
        title: "Read task",
      }),
    ];
    testState.notificationIndicatorsByEpicId = {
      "unread-task": {
        unreadFailure: false,
        pendingFork: false,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: true,
        unreadCount: 1,
      },
    };
    renderPanel("page", "/");

    const unreadTitle = await screen.findByText("Unread task");
    const readTitle = screen.getByText("Read task");
    expect(unreadTitle.className).toContain("font-bold");
    expect(readTitle.className).not.toContain("font-bold");
    expect(readTitle.className).not.toContain("font-medium");

    const describedText = (title: HTMLElement): string => {
      const link = title
        .closest("li")
        ?.querySelector("a[data-history-row-target]");
      const ids = link?.getAttribute("aria-describedby")?.split(" ") ?? [];
      return ids
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    };
    expect(describedText(unreadTitle)).toContain("Unread");
    expect(describedText(readTitle)).not.toContain("Unread");
  });

  it("does not flag an open task when pending approval has no filed prompt", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");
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

    const row = (await screen.findByText("Open from landing")).closest("li");
    if (row === null) throw new Error("expected the task row");
    expect(
      within(row).getByTestId("task-history-open-epic-from-history")
        .textContent,
    ).toBe("Open");
    expect(
      within(row).queryByTestId("epics-list-row-needs-you-ping"),
    ).toBeNull();
  });

  it("shows an open task's filed approval prompt as a counted Needs you ping", async () => {
    testState.notificationFeedMode = "cloud";
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");
    const session = openAccessSession("epic-from-history");
    const chat = chatProjection("chat-prompt-one", {
      chatKind: "bot",
      hostId: "host-a",
    });
    act(() => {
      session.store.setState({
        chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
        chatRecordListAuthoritative: true,
      });
    });
    const prompt = cloudRow({
      entryId: "prompt-one",
      at: 1_700_000_000_000,
      epicId: "epic-from-history",
      entry: { kind: "approval.requested", agentTitle: "Asks" },
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [prompt],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    act(() => {
      useCloudNotificationsStore.setState({ connectionState: "connected" });
    });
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

    const row = (await screen.findByText("Open from landing")).closest("li");
    if (row === null) throw new Error("expected the task row");
    const ping = within(row).getByTestId("epics-list-row-needs-you-ping");
    expect(ping.getAttribute("data-ping-count")).toBe("1");
    expect(
      within(ping).getByText("1 needs you", { selector: ".sr-only" }),
    ).not.toBeNull();
  });

  it("keeps the pending approval flag for a task not open in this window", async () => {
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

    const row = (await screen.findByText("Open from landing")).closest("li");
    if (row === null) throw new Error("expected the task row");
    const ping = within(row).getByTestId("epics-list-row-needs-you-ping");
    expect(ping.getAttribute("data-ping-count")).toBe("1");
    expect(
      within(ping).getByText("Needs you", { selector: ".sr-only" }),
    ).not.toBeNull();
  });

  it("shows an unread non-terminal failure as a red Failed ping without a leading failure glyph", async () => {
    testState.notificationIndicatorsByEpicId = {
      "epic-from-history": {
        unreadFailure: true,
        pendingFork: false,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: false,
        unreadCount: 1,
      },
    };
    renderPanel("page", "/");

    const row = (await screen.findByText("Open from landing")).closest("li");
    if (row === null) throw new Error("expected the task row");
    expect(
      within(row).getByTestId("epics-list-row-failed-ping"),
    ).not.toBeNull();
    expect(
      within(row).getByText("Failed", { selector: ".sr-only" }),
    ).not.toBeNull();
    expect(within(row).queryByTestId(/epics-list-row-failure-/)).toBeNull();
  });

  it("counts a failed worker reported only by its second host in the open task scope", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTab("epic-from-history", "Open from landing");
    const session = openAccessSession("epic-from-history");
    const chats = [
      chatProjection("bot-a", { chatKind: "bot", hostId: "host-a" }),
      chatProjection("worker-b", {
        chatKind: "agent",
        parentId: "bot-a",
        hostId: "host-b",
      }),
    ];
    act(() => {
      session.store.setState({
        chats: {
          allIds: chats.map((chat) => chat.id),
          byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
        },
        chatRecordListAuthoritative: true,
      });
    });
    testState.failedChatIdsByHost = { "host-b": ["worker-b"] };
    testState.notificationIndicatorsByEpicId = {
      "epic-from-history": {
        unreadFailure: false,
        pendingFork: false,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: false,
        unreadCount: 0,
      },
    };
    renderPanel("page", "/");

    const row = (await screen.findByText("Open from landing")).closest("li");
    if (row === null) throw new Error("expected the task row");
    const ping = within(row).getByTestId("epics-list-row-failed-ping");
    expect(ping.getAttribute("data-ping-count")).toBe("1");
    expect(
      within(ping).getByText("1 failed", { selector: ".sr-only" }),
    ).not.toBeNull();
  });

  it("does not render task marks on legacy phase rows", async () => {
    testState.items = [
      historyItem({
        id: "phase-with-flags",
        epicId: "phase-with-flags",
        taskType: "phase",
        title: "Phase with flags",
      }),
    ];
    __setAgentActivityStateForTests(
      { "phase-with-flags": { working: ["agent"], turn: ["agent"] } },
      "local",
      "connected",
    );
    testState.notificationIndicatorsByEpicId = {
      "phase-with-flags": {
        unreadFailure: true,
        pendingFork: false,
        pendingApproval: true,
        pendingInterview: false,
        unreadDone: false,
        unreadCount: 1,
      },
    };
    renderPanel("page", "/");

    const row = (await screen.findByText("Phase with flags")).closest("li");
    if (row === null) throw new Error("expected the phase row");
    expect(within(row).queryByTestId("epics-list-row-marks")).toBeNull();
    expect(within(row).queryByTestId("side-tab-meter")).toBeNull();
    expect(
      within(row).queryByTestId("epics-list-row-needs-you-ping"),
    ).toBeNull();
    expect(within(row).queryByTestId("epics-list-row-failed-ping")).toBeNull();
  });

  it("opens the task when its Needs you ping is clicked", async () => {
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
    const router = renderPanel("page", "/");
    fireEvent.click(await screen.findByTestId("epics-list-row-needs-you-ping"));

    await waitFor(() => {
      const tabId = useEpicCanvasStore
        .getState()
        .resolveTabIdForEpic("epic-from-history");
      expect(tabId).not.toBeNull();
      expect(router.state.location.pathname).toBe(
        `/epics/epic-from-history/${tabId}`,
      );
    });
  });

  describe("environment filter selection reset and unsupported refusal", () => {
    it("clears destructive selection and closes the delete dialog when environmentIds change, while keeping selection on sort-only changes", async () => {
      testState.items = [
        historyItem({ id: "h-1", epicId: "epic-1", title: "Task One" }),
        historyItem({ id: "h-2", epicId: "epic-2", title: "Task Two" }),
      ];
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, environmentIds: ["env-a"] },
      });
      renderPanel("page", "/");

      const taskOne = await screen.findByRole("checkbox", {
        name: "Select Task One",
      });
      fireEvent.click(taskOne);
      await waitFor(() => {
        expect(taskOne.getAttribute("aria-checked")).toBe("true");
        expect(screen.getByTestId("epics-list-delete-selected")).toBeTruthy();
      });

      // Sort-only change keeps the selection intact.
      act(() => {
        useHistorySearchStore.setState({
          search: {
            ...DEFAULT_HISTORY_SEARCH,
            environmentIds: ["env-a"],
            sort: "created-desc",
          },
        });
      });
      expect(
        screen
          .getByRole("checkbox", { name: "Select Task One" })
          .getAttribute("aria-checked"),
      ).toBe("true");

      // Open the delete confirmation dialog, then change environmentIds.
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      await screen.findByTestId("delete-tasks-confirm");

      act(() => {
        useHistorySearchStore.setState({
          search: {
            ...DEFAULT_HISTORY_SEARCH,
            environmentIds: ["env-b"],
            sort: "created-desc",
          },
        });
      });

      await waitFor(() => {
        expect(screen.queryByTestId("delete-tasks-confirm")).toBeNull();
        expect(screen.queryByTestId("epics-list-delete-selected")).toBeNull();
        expect(
          screen
            .getAllByTestId("epics-list-row-select")
            .every((cb) => cb.getAttribute("aria-checked") === "false"),
        ).toBe(true);
      });
    });

    it("renders the unsupported filter state and withholds rows and pagination when filterUnsupported is set", async () => {
      testState.items = [
        historyItem({ id: "h-1", epicId: "epic-1", title: "Hidden Task" }),
      ];
      testState.hasNextPage = true;
      testState.filterUnsupported = "environment";
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, environmentIds: ["env-a"] },
      });
      renderPanel("page", "/");

      const banner = await screen.findByTestId("epics-list-filter-unsupported");
      expect(banner.getAttribute("data-reason")).toBe("environment");
      expect(screen.queryByText("Hidden Task")).toBeNull();
      expect(screen.queryByRole("button", { name: /Show more/i })).toBeNull();
    });
  });
});
