import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  getChatSessionRegistry,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  type InvalidateQueryFilters,
} from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type AnyRouter,
} from "@tanstack/react-router";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  useCloudEpicTasksQueryForClient,
  type CloudEpicTasksQueryResult,
} from "@/hooks/epics/use-cloud-epic-tasks-query";
import {
  useEpicGetTaskContextsForClient,
  type EpicTaskContexts,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { taskReferenceLookupKey } from "@/lib/query-keys/__tests__/task-reference-lookup-key";
import {
  historyReplicaAddress,
  historyReplicaService,
  rememberHistoryFirstPage,
} from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  __resetCloudEpicTasksClientsForTests,
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { DELETED_EPIC_NOTIFICATION_STORAGE_KEY } from "@/lib/epics/deleted-epic-events";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import {
  deletedCloudEpicTasksPageEpicIdsForScope,
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  registerCloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import {
  clearSessionCreatedEpics,
  CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS,
  markEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  setDraftTargetsGoneListener,
  type DraftTargetsGone,
} from "@/lib/drafts/draft-local-edits";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import type { EpicCanvasState, EpicViewTab } from "@/stores/epics/canvas/types";
import { useTabsStore } from "@/stores/tabs/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { flattenLayoutRefs } from "@/stores/tabs/layout";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import type { TabRef } from "@/stores/tabs/types";
import {
  createLaneSessionDriver,
  laneTask,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

const NOOP_CANVAS: EpicCanvasState = createEmptyCanvas();
const TEST_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
// Arbitrary fixed host: these tests exercise clearEpicRunSettings's ACROSS-
// HOST clearing, not host scoping itself, so any single consistent id works.
const TEST_HOST_ID = "host-1";

function openSession(epicId: string): OpenedStoreForTest {
  return openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
}

function signInTestUser(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "user-1",
      userName: "Test User",
      email: "test@example.com",
      avatarUrl: null,
    },
    { userId: "user-1", username: "test-user" },
    [],
  );
}

function registerSession(epicId: string): OpenedStoreForTest {
  const handle = openSession(epicId);
  __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
  return handle;
}

/** Swaps the mounted handle in place, as a re-point of an open epic does. */
function replaceSession(
  epicId: string,
  outgoing: OpenedStoreForTest,
): OpenedStoreForTest {
  const registry = __getOpenEpicRegistryForTests();
  const successor = openSession(epicId);
  act(() => {
    registry.replaceMounted(epicId, outgoing, successor, {
      hostStamp: TEST_HOST_ID,
      ownerIdentityKey: "owner-1",
    });
  });
  expect(registry.peek(epicId)).toBe(successor);
  return successor;
}

function seedTabs(
  tabs: ReadonlyArray<{ tabId: string; epicId: string; name: string }>,
  activeTabId: string,
): void {
  const tabsById: Record<string, EpicViewTab> = {};
  const canvasByTabId: Record<string, EpicCanvasState> = {};
  const mostRecent: Record<string, string> = {};
  const trees: Record<string, []> = {};
  for (const tab of tabs) {
    tabsById[tab.tabId] = {
      tabId: tab.tabId,
      epicId: tab.epicId,
      name: tab.name,
    };
    canvasByTabId[tab.tabId] = NOOP_CANVAS;
    mostRecent[tab.epicId] = tab.tabId;
    trees[tab.epicId] = [];
  }
  useEpicCanvasStore.setState({
    tabsById,
    canvasByTabId,
    openTabOrder: tabs.map((tab) => tab.tabId),
    activeTabId,
    mostRecentTabIdByEpicId: mostRecent,
    artifactTreeByEpicId: trees,
  });
  // `handleEpicAccessLoss` derives its affected refs from the coordinator's
  // OWN layout (`useTabsStore`), not from the canvas store - keep the two in
  // sync here exactly as `installSourceReconciliation` keeps them in sync in
  // the real app, or the access-loss command finds nothing to do.
  const refs: ReadonlyArray<TabRef> = tabs.map((tab) => ({
    kind: "epic",
    id: tab.tabId,
  }));
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: `tab:${ref.kind}:${ref.id}`,
      ref,
    })),
    activeItemId: `tab:epic:${activeTabId}`,
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/** Pairs two epic refs into one split item spanning the whole strip. */
function seedSplitOfEpics(
  left: TabRef,
  right: TabRef,
  focusedRef: TabRef,
): void {
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "split",
        id: "split-shared",
        left: { kind: "tab", ref: left },
        right: { kind: "tab", ref: right },
        focusedSide: focusedRef.id === left.id ? "left" : "right",
        routeBackingSide: focusedRef.id === left.id ? "left" : "right",
        leftRatio: 0.5,
      },
    ],
    activeItemId: "split-shared",
    stripOrder: [left, right],
    systemTabs: { history: null, settings: null },
  });
}

/**
 * The key `useEpicChatRecords` reads an epic's chat records under: the host
 * method key plus the viewer and session-generation identity elements the hook
 * appends after it.
 */
function chatRecordsQueryKey(epicId: string) {
  return [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TEST_HOST_ID,
      "epic.listChatRecords",
      { epicId, hasDocReplica: false, knownRevision: null },
    ),
    "user-1",
    1,
  ] as const;
}

const FORBIDDEN_ERROR = {
  code: "FORBIDDEN" as const,
  message: "access to this epic was removed",
  upgradeGuidance: null,
};

async function failChatRecordsRead(
  queryClient: QueryClient,
  epicId: string,
): Promise<void> {
  await expect(
    queryClient.fetchQuery({
      queryKey: chatRecordsQueryKey(epicId),
      queryFn: () => Promise.reject(new Error("host unreachable")),
      retry: false,
    }),
  ).rejects.toThrow("host unreachable");
}

async function succeedChatRecordsRead(
  queryClient: QueryClient,
  epicId: string,
): Promise<void> {
  await queryClient.fetchQuery({
    queryKey: chatRecordsQueryKey(epicId),
    queryFn: () => Promise.resolve([]),
    retry: false,
  });
}

function renderCoordinatorAt(pathname: string) {
  return renderCoordinatorWithContent(pathname, null, undefined);
}

function renderCoordinatorWithContent(
  pathname: string,
  rootContent: ReactNode | null,
  seedQueryClient: ((queryClient: QueryClient) => void) | undefined,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  seedQueryClient?.(queryClient);
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <EpicAccessCoordinator />
        <Outlet />
        {rootContent}
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="landing" />,
  });
  const epicListRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    component: () => <div data-testid="epic-list" />,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/task/$epicId/$tabId",
    component: () => <div data-testid="epic" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicListRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: [pathname] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { queryClient, router };
}

function observeCoordinatorClose(router: AnyRouter): {
  readonly completed: Promise<void>;
  dispose(): void;
} {
  const tabClosed = Promise.withResolvers<void>();
  const landingResolved = Promise.withResolvers<void>();
  let unsubscribeCanvas = (): void => {};
  let unsubscribeRouter = (): void => {};
  unsubscribeCanvas = useEpicCanvasStore.subscribe((state) => {
    if (state.openTabOrder.length === 0) {
      unsubscribeCanvas();
      tabClosed.resolve();
    }
  });
  unsubscribeRouter = router.subscribe("onResolved", () => {
    if (router.state.location.pathname === "/") {
      unsubscribeRouter();
      landingResolved.resolve();
    }
  });
  return {
    completed: Promise.all([tabClosed.promise, landingResolved.promise]).then(
      () => undefined,
    ),
    dispose: () => {
      unsubscribeCanvas();
      unsubscribeRouter();
    },
  };
}

function observeEpicTabRemoval(tabId: string): {
  readonly completed: Promise<void>;
  dispose(): void;
} {
  const completed = Promise.withResolvers<void>();
  let unsubscribe = (): void => {};
  unsubscribe = useEpicCanvasStore.subscribe((state) => {
    if (!Object.hasOwn(state.tabsById, tabId)) {
      unsubscribe();
      completed.resolve();
    }
  });
  return { completed: completed.promise, dispose: () => unsubscribe() };
}

function observeLandingRoute(router: AnyRouter): {
  readonly completed: Promise<void>;
  dispose(): void;
} {
  const completed = Promise.withResolvers<void>();
  let unsubscribe = (): void => {};
  unsubscribe = router.subscribe("onResolved", () => {
    if (router.state.location.pathname === "/") {
      unsubscribe();
      completed.resolve();
    }
  });
  return { completed: completed.promise, dispose: () => unsubscribe() };
}

function observeQueryInactiveAndIdle(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): { readonly completed: Promise<void>; dispose(): void } {
  const completed = Promise.withResolvers<void>();
  let unsubscribe = (): void => {};
  unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const query = event.query;
    if (
      JSON.stringify(query.queryKey) === JSON.stringify(queryKey) &&
      query.getObserversCount() === 0 &&
      query.state.fetchStatus === "idle"
    ) {
      unsubscribe();
      completed.resolve();
    }
  });
  return { completed: completed.promise, dispose: () => unsubscribe() };
}

function historyEpicIds(tasks: CloudEpicTasksQueryResult["tasks"]): string[] {
  return tasks
    .map((task) => historyEpicId(task))
    .filter((id) => id !== undefined);
}

function replicaEpicIds(tasks: ListTasksResponse["tasks"]): string[] {
  return tasks
    .map((task) => task.epic?.light?.id)
    .filter((id) => id !== undefined);
}

function historyEpicId(
  task: CloudEpicTasksQueryResult["tasks"][number],
): string | undefined {
  return task.epic?.light?.id;
}

function historyEpicTitle(
  task: CloudEpicTasksQueryResult["tasks"][number] | undefined,
): string | undefined {
  return task?.epic?.light?.title;
}

function listTaskEpicTitle(
  task: ListTaskLight | undefined,
): string | undefined {
  return task?.epic?.light?.title;
}

function findHistoryEpic(
  tasks: CloudEpicTasksQueryResult["tasks"],
  epicId: string,
): CloudEpicTasksQueryResult["tasks"][number] | undefined {
  return tasks.find((task) => task.epic?.light?.id === epicId);
}

function historyErrorText(history: CloudEpicTasksQueryResult): string {
  return history.firstPageError?.message ?? "none";
}

function siblingHistoryShowsEpicOneTitle(
  history: CloudEpicTasksQueryResult,
  title: string,
): boolean {
  return historyEpicTitle(findHistoryEpic(history.tasks, "epic-1")) === title;
}

function taskContextEpicId(task: HistoryListedTask): string | undefined {
  return task.epic?.light?.id;
}

function taskContextsShowFoundRows(contexts: EpicTaskContexts): boolean {
  return (
    !contexts.isPending &&
    contexts.tasksById.has("epic-1") &&
    contexts.tasksById.has("epic-2") &&
    contexts.error === null
  );
}

function taskContextsShowDeletionAndSibling(
  contexts: EpicTaskContexts,
): boolean {
  return (
    !contexts.isPending &&
    contexts.resolutionsById.get("epic-1")?.status === "confirmed-absent" &&
    contexts.tasksById.has("epic-2") &&
    contexts.error === null
  );
}

function requireTestValue<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) {
    throw new Error(message);
  }
  return value;
}

function resolveTestSignalWhen(
  condition: boolean,
  signal: { resolve: () => void },
): void {
  if (condition) signal.resolve();
}

async function awaitTestPromiseWhen(
  condition: boolean,
  completion: Promise<unknown>,
): Promise<void> {
  if (condition) await completion;
}

async function awaitTestPromiseIfPresent(
  completion: Promise<unknown> | undefined,
): Promise<void> {
  if (completion !== undefined) await completion;
}

function findSiblingHistoryHost(
  requestedHostId: string,
  siblingHostId: string,
  siblingHostEntry: typeof mockLocalHostEntry,
): typeof mockLocalHostEntry | null {
  return requestedHostId === siblingHostId ? siblingHostEntry : null;
}

function isPredicateInvalidation(
  filters: InvalidateQueryFilters | undefined,
): boolean {
  return filters?.predicate !== undefined;
}

function isExactQueryInvalidation(
  filters: InvalidateQueryFilters | undefined,
  queryKey: readonly unknown[],
): boolean {
  return (
    filters?.exact === true &&
    JSON.stringify(filters.queryKey) === JSON.stringify(queryKey)
  );
}

function siblingHeldPageIsRendered(
  history: CloudEpicTasksQueryResult,
  released: boolean,
): boolean {
  return (
    released &&
    history.query.status === "success" &&
    siblingHistoryShowsEpicOneTitle(history, "Epic One from held sibling read")
  );
}

function siblingFreshPageIsRendered(
  history: CloudEpicTasksQueryResult,
  released: boolean,
): boolean {
  return (
    released &&
    history.query.status === "success" &&
    !history.query.isFetching &&
    siblingHistoryShowsEpicOneTitle(history, "Epic One after sibling refetch")
  );
}

function historyHasSettledWithoutEpicOne(
  history: CloudEpicTasksQueryResult,
): boolean {
  return (
    history.query.status === "success" &&
    !history.query.isFetching &&
    !history.tasks.some((task) => historyEpicId(task) === "epic-1")
  );
}

function taskContextBatchIsFetching(contexts: EpicTaskContexts): boolean {
  return contexts.isFetching && taskContextsShowFoundRows(contexts);
}

function taskContextDeletionPatchIsFetching(
  contexts: EpicTaskContexts,
): boolean {
  return contexts.isFetching && taskContextsShowDeletionAndSibling(contexts);
}

function taskContextDeletionPatchIsSettled(
  contexts: EpicTaskContexts,
): boolean {
  return !contexts.isFetching && taskContextsShowDeletionAndSibling(contexts);
}

describe("EpicAccessCoordinator", () => {
  /** The tasks whose drafts were named as gone. */
  const goneDrafts: DraftTargetsGone[] = [];
  beforeEach(() => {
    goneDrafts.length = 0;
    setDraftTargetsGoneListener((targets) => {
      goneDrafts.push(targets);
    });
    window.localStorage.clear();
    useCloudEpicTasksPagesStore.setState(
      useCloudEpicTasksPagesStore.getInitialState(),
      true,
    );
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useAuthStore.getState().setSignedOut();
    useComposerRunSettingsStore.getState().resetForTests();
    useTaskLossRegister.setState({ byUserId: {} });
    __getOpenEpicRegistryForTests().disposeAll();
    clearSessionCreatedEpics();
    toastInfo.mockClear();
  });

  afterEach(() => {
    setDraftTargetsGoneListener(null);
    cleanup();
    useCloudEpicTasksPagesStore.setState(
      useCloudEpicTasksPagesStore.getInitialState(),
      true,
    );
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useComposerRunSettingsStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    clearSessionCreatedEpics();
    vi.restoreAllMocks();
  });

  it("keeps another host's settings when the local session reports deletion before the broadcast", async () => {
    signInTestUser();
    const handle = registerSession("epic-1");
    handleHostIds.set(handle, "host-local");
    handle.store.setState({ durabilityStatus: "local" });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    const settings = useComposerRunSettingsStore.getState();
    settings.setEpicRunSettings("epic-1", "host-local", TEST_SETTINGS, 1);
    settings.setEpicRunSettings("epic-1", "host-sibling", TEST_SETTINGS, 1);
    const { router } = renderCoordinatorAt("/epics/epic-1/tab-1");
    await act(async () => router.load());

    const closed = observeCoordinatorClose(router);
    act(() => {
      handle.store.setState({
        epicDeleted: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      });
    });
    await closed.completed;
    closed.dispose();
    expect(settings.getEpicRunSettings("epic-1", "host-local")).toBeNull();
    expect(settings.getEpicRunSettings("epic-1", "host-sibling")).toEqual(
      TEST_SETTINGS,
    );

    dispatchScopedDeletedEpicStorageEvent({
      hostId: "host-local",
      epicIds: ["epic-1"],
      hostScopedEpicIds: ["epic-1"],
      sequence: 40,
    });
    expect(settings.getEpicRunSettings("epic-1", "host-sibling")).toEqual(
      TEST_SETTINGS,
    );
  });

  it("force-closes the active tab and redirects to landing when the epic is deleted", async () => {
    const handle = registerSession("epic-1");
    handle.store.setState({ durabilityStatus: "cloud" });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-1", TEST_HOST_ID, TEST_SETTINGS, 1);

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({
      epicDeleted: {
        deletedByDisplayName: "Alice",
        deletedByTraycerUserId: "user-alice",
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-1", TEST_HOST_ID),
    ).toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      'Task "Epic One" was deleted by Alice',
      { id: "epic-access:epic-1", cancel: null },
    );
    expect(
      ["epic-1", "epic-2"].map((epicId) =>
        goneDrafts.some((targets) =>
          targets.includes({ epicId, chatId: null, blockId: null }, null),
        ),
      ),
    ).toEqual([true, false]);
  });

  it.each([
    {
      home: "cloud",
      durabilityStatus: "cloud" as const,
      hasFreshCloudSyncStatus: false,
      durabilityLegsNegotiated: false,
      unstampedHost: false,
      localRows: [],
      siblingRows: [],
      expectedAccountTombstone: true,
      expectedLocalTombstone: true,
      expectedStaleLists: false,
      expectedPagesReset: true,
      expectedSiblingPagesReset: true,
      expectedGoneHostId: null,
    },
    {
      home: "offline cloud",
      durabilityStatus: "offline" as const,
      hasFreshCloudSyncStatus: false,
      durabilityLegsNegotiated: false,
      unstampedHost: false,
      localRows: [],
      siblingRows: [],
      expectedAccountTombstone: true,
      expectedLocalTombstone: true,
      expectedStaleLists: false,
      expectedPagesReset: true,
      expectedSiblingPagesReset: true,
      expectedGoneHostId: null,
    },
    {
      home: "pre-1.6 cloud peer (fresh sync, no durability legs)",
      durabilityStatus: null,
      hasFreshCloudSyncStatus: true,
      durabilityLegsNegotiated: false,
      unstampedHost: false,
      localRows: [],
      siblingRows: [],
      expectedAccountTombstone: true,
      expectedLocalTombstone: true,
      expectedStaleLists: false,
      expectedPagesReset: true,
      expectedSiblingPagesReset: true,
      expectedGoneHostId: null,
    },
    {
      home: "local",
      durabilityStatus: "local" as const,
      hasFreshCloudSyncStatus: false,
      durabilityLegsNegotiated: false,
      unstampedHost: false,
      localRows: [],
      siblingRows: ["epic-1"],
      expectedAccountTombstone: false,
      expectedLocalTombstone: true,
      expectedStaleLists: false,
      expectedPagesReset: true,
      expectedSiblingPagesReset: false,
      expectedGoneHostId: "host-local",
    },
    {
      home: "unstated with a known host",
      durabilityStatus: null,
      hasFreshCloudSyncStatus: false,
      durabilityLegsNegotiated: false,
      unstampedHost: false,
      localRows: [],
      siblingRows: ["epic-1"],
      expectedAccountTombstone: false,
      expectedLocalTombstone: true,
      expectedStaleLists: true,
      expectedPagesReset: true,
      expectedSiblingPagesReset: false,
      expectedGoneHostId: "host-local",
    },
    {
      home: "@1.6 unknown peer (fresh sync, durability legs negotiated)",
      durabilityStatus: null,
      hasFreshCloudSyncStatus: true,
      durabilityLegsNegotiated: true,
      unstampedHost: false,
      localRows: [],
      siblingRows: ["epic-1"],
      expectedAccountTombstone: false,
      expectedLocalTombstone: true,
      expectedStaleLists: true,
      expectedPagesReset: true,
      expectedSiblingPagesReset: false,
      expectedGoneHostId: "host-local",
    },
    {
      home: "local without a host stamp",
      durabilityStatus: "local" as const,
      hasFreshCloudSyncStatus: false,
      durabilityLegsNegotiated: false,
      unstampedHost: true,
      localRows: ["epic-1"],
      siblingRows: ["epic-1"],
      expectedAccountTombstone: false,
      expectedLocalTombstone: false,
      expectedStaleLists: false,
      expectedPagesReset: false,
      expectedSiblingPagesReset: false,
      expectedGoneHostId: null,
    },
  ])(
    "closes a deleted $home task and applies its History scope without admitting a pending page",
    async ({
      durabilityStatus,
      hasFreshCloudSyncStatus,
      durabilityLegsNegotiated,
      localRows,
      siblingRows,
      expectedAccountTombstone,
      expectedLocalTombstone,
      expectedStaleLists,
      expectedPagesReset,
      expectedSiblingPagesReset,
      expectedGoneHostId,
      unstampedHost,
    }) => {
      signInTestUser();
      const handle = registerSession("epic-1");
      handleHostIds.set(handle, unstampedHost ? null : "host-local");
      expect(getEpicSessionHandleHostId(handle)).toBe(
        unstampedHost ? null : "host-local",
      );
      handle.store.setState({
        durabilityStatus,
        hasFreshCloudSyncStatus,
        durabilityLegsNegotiated,
      });
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const { queryClient, router } = renderCoordinatorAt("/task/epic-1/tab-1");

      const localKey = cloudEpicTasksQueryKey(
        "host-local",
        "user-1",
        LIST_CLOUD_TASKS_REQUEST,
      );
      const siblingKey = cloudEpicTasksQueryKey(
        "host-sibling",
        "user-1",
        LIST_CLOUD_TASKS_REQUEST,
      );
      queryClient.setQueryData<ListTasksResponse>(localKey, {
        tasks: [taskLight("epic-1", "Epic One", "traycer/gui-app")],
        hasMore: false,
      });
      queryClient.setQueryData<ListTasksResponse>(siblingKey, {
        tasks: [taskLight("epic-1", "Epic One on sibling", "traycer/server")],
        hasMore: false,
      });

      const identities = [
        cloudEpicTasksPageIdentity(
          "host-local",
          "user-1",
          LIST_CLOUD_TASKS_REQUEST,
        ),
        cloudEpicTasksPageIdentity(
          "host-sibling",
          "user-1",
          LIST_CLOUD_TASKS_REQUEST,
        ),
      ];
      const pendingGenerations = identities.map((identity) => {
        registerCloudEpicTasksPageIdentity(identity);
        const generation = cloudEpicTasksPageGeneration(identity);
        useCloudEpicTasksPagesStore
          .getState()
          .appendPage(identity, generation, {
            tasks: [listTaskLight("epic-1"), listTaskLight("epic-tail")],
            hasMore: true,
          });
        return generation;
      });
      await act(async () => router.load());
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");

      const closed = observeCoordinatorClose(router);

      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await closed.completed;
      closed.dispose();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(router.state.location.pathname).toBe("/");
      expect(toastInfo).toHaveBeenCalledExactlyOnceWith(
        'Task "Epic One" was deleted by Alice',
        { id: "epic-access:epic-1", cancel: null },
      );

      expect(
        queryClient
          .getQueryData<ListTasksResponse>(localKey)
          ?.tasks.map((task) => task.epic?.light?.id),
      ).toEqual(localRows);
      expect(
        queryClient
          .getQueryData<ListTasksResponse>(siblingKey)
          ?.tasks.map((task) => task.epic?.light?.id),
      ).toEqual(siblingRows);
      expect(
        deletedCloudEpicTasksPageEpicIdsForScope(null, "user-1").has("epic-1"),
      ).toBe(expectedAccountTombstone);
      expect(
        deletedCloudEpicTasksPageEpicIdsForScope("host-local", "user-1").has(
          "epic-1",
        ),
      ).toBe(expectedLocalTombstone);
      expect(
        deletedCloudEpicTasksPageEpicIdsForScope("host-sibling", "user-1").has(
          "epic-1",
        ),
      ).toBe(expectedAccountTombstone);
      expect(goneDrafts.map(({ hostId }) => hostId)).toEqual([
        expectedGoneHostId,
      ]);
      expect(
        ["host-local", "host-sibling", "host-other"].map((computer) =>
          goneDrafts.some((targets) =>
            targets.includes(
              { epicId: "epic-1", chatId: null, blockId: null },
              computer,
            ),
          ),
        ),
      ).toEqual([
        expectedLocalTombstone,
        expectedAccountTombstone,
        expectedAccountTombstone,
      ]);

      for (const [index, identity] of identities.entries()) {
        useCloudEpicTasksPagesStore
          .getState()
          .appendPage(identity, pendingGenerations[index], {
            tasks: [listTaskLight("epic-1"), listTaskLight("epic-late")],
            hasMore: false,
          });
        const pages =
          useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity];
        const pagesReset =
          index === 0 ? expectedPagesReset : expectedSiblingPagesReset;
        if (pagesReset) {
          expect(pages).toBeUndefined();
        } else {
          expect(pages).toHaveLength(2);
          expect(pages[1].tasks.map((task) => task.epic?.light?.id)).toEqual([
            "epic-1",
            "epic-late",
          ]);
        }
      }

      expect(queryClient.getQueryState(localKey)?.isInvalidated).toBe(
        expectedStaleLists,
      );
      expect(queryClient.getQueryState(siblingKey)?.isInvalidated).toBe(
        expectedStaleLists,
      );
    },
  );

  it("keeps sibling rows across two held ambiguous deletes with one refetch", async () => {
    signInTestUser();
    const handle = registerSession("epic-1");
    const secondHandle = registerSession("epic-3");
    handleHostIds.set(handle, "host-local");
    handleHostIds.set(secondHandle, "host-local");
    handle.store.setState({ durabilityStatus: null });
    secondHandle.store.setState({ durabilityStatus: null });
    seedTabs(
      [
        { tabId: "tab-1", epicId: "epic-1", name: "Epic One" },
        { tabId: "tab-3", epicId: "epic-3", name: "Epic Three" },
      ],
      "tab-1",
    );

    const siblingHostId = "host-history-delete-race";
    const siblingHostEntry = { ...mockLocalHostEntry, hostId: siblingHostId };
    const siblingKey = cloudEpicTasksQueryKey(
      siblingHostId,
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const localHistory: LocalHistoryReadResponse = {
      complete: true,
      willComplete: true,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [],
      localRows: "none",
    };
    const firstPageResponse = Promise.withResolvers<ListTasksResponse>();
    const firstPageStarted = Promise.withResolvers<void>();
    const firstPageHandlerReturned = Promise.withResolvers<void>();
    const freshPageResponse = Promise.withResolvers<ListTasksResponse>();
    const freshPageStarted = Promise.withResolvers<void>();
    const freshPageHandlerReturned = Promise.withResolvers<void>();
    const freshHistoryRendered = Promise.withResolvers<void>();
    let firstPageResponseReleased = false;
    let freshPageResponseReleased = false;
    let listDispatchCount = 0;
    const cachedPage: ListTasksResponse = {
      tasks: [
        taskLight("epic-1", "Cached sibling task", "traycer/server"),
        taskLight("epic-2", "Epic Two on sibling", "traycer/server"),
        taskLight("epic-3", "Cached third sibling task", "traycer/server"),
      ],
      hasMore: false,
    };
    const stalePage: ListTasksResponse = {
      tasks: [
        taskLight(
          "epic-1",
          "Epic One from held sibling read",
          "traycer/server",
        ),
        taskLight("epic-2", "Epic Two on sibling", "traycer/server"),
        taskLight(
          "epic-3",
          "Epic Three from held sibling read",
          "traycer/server",
        ),
      ],
      hasMore: false,
    };
    const freshPage: ListTasksResponse = {
      tasks: [
        taskLight("epic-1", "Epic One after sibling refetch", "traycer/server"),
        taskLight("epic-2", "Epic Two on sibling", "traycer/server"),
        taskLight(
          "epic-3",
          "Epic Three after sibling refetch",
          "traycer/server",
        ),
      ],
      hasMore: false,
    };
    const replicaPage: ListTasksResponse = {
      tasks: [
        taskLight("replica-kept", "Previously settled", "traycer/server"),
      ],
      hasMore: false,
    };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epic-access-deleted-history-race",
      handlers: {
        "epic.listTasks": () => {
          listDispatchCount += 1;
          if (listDispatchCount === 1) {
            firstPageStarted.resolve();
            return firstPageResponse.promise.then((page) => {
              firstPageHandlerReturned.resolve();
              return page;
            });
          }
          freshPageStarted.resolve();
          return freshPageResponse.promise.then((page) => {
            freshPageHandlerReturned.resolve();
            return page;
          });
        },
        "epic.localHistory.read": () => localHistory,
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: {
        invalidateHostScope: () => {},
      },
      findHostById: (hostId) =>
        findSiblingHistoryHost(hostId, siblingHostId, siblingHostEntry),
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    let mountedHistory: CloudEpicTasksQueryResult | undefined;
    const heldSiblingPageRendered = Promise.withResolvers<void>();
    function MountedSiblingHistory(): ReactNode {
      const history = useCloudEpicTasksQueryForClient(
        client.createRequester(siblingHostEntry),
        LIST_CLOUD_TASKS_REQUEST,
        { enabled: true },
      );
      mountedHistory = history;
      useEffect(() => {
        resolveTestSignalWhen(
          siblingHeldPageIsRendered(history, firstPageResponseReleased),
          heldSiblingPageRendered,
        );
        resolveTestSignalWhen(
          siblingFreshPageIsRendered(history, freshPageResponseReleased),
          freshHistoryRendered,
        );
      }, [history]);
      return (
        <>
          <div data-testid="sibling-history-error">
            {historyErrorText(history)}
          </div>
          <div data-testid="sibling-history-rows">
            {historyEpicIds(history.tasks).join(",")}
          </div>
          <div data-testid="sibling-history-epic-one-title">
            {historyEpicTitle(findHistoryEpic(history.tasks, "epic-1")) ??
              "missing"}
          </div>
        </>
      );
    }

    const { queryClient, router } = renderCoordinatorWithContent(
      "/task/epic-1/tab-1",
      <MountedSiblingHistory />,
      (currentQueryClient) =>
        currentQueryClient.setQueryData(siblingKey, cachedPage),
    );
    await act(async () => router.load());
    expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
    await viewReplicaStore.warm("user-1");
    const replicaAddress = historyReplicaAddress(
      "user-1",
      siblingHostId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const requiredReplicaAddress = requireTestValue(
      replicaAddress,
      "Expected the unfiltered History page to have a replica address",
    );
    rememberHistoryFirstPage({
      accountId: "user-1",
      hostId: siblingHostId,
      request: LIST_CLOUD_TASKS_REQUEST,
      page: replicaPage,
      observedAt: Date.now(),
    });
    let initialRefresh: Promise<void> | undefined;
    let stopWatchingTabs = (): void => {};
    let stopWatchingRouter = (): void => {};
    try {
      act(() => {
        const query = requireTestValue(
          requireTestValue(mountedHistory, "Mounted sibling History is missing")
            .query,
          "Mounted sibling History query is not ready",
        );
        initialRefresh = query.refetch().then(() => undefined);
      });
      await firstPageStarted.promise;
      expect(screen.getByTestId("sibling-history-rows").textContent).toBe(
        "epic-1,epic-2,epic-3",
      );
      expect(
        screen.getByTestId("sibling-history-epic-one-title").textContent,
      ).toBe("Cached sibling task");
      const firstTabClosed = observeEpicTabRemoval("tab-1");
      const secondTabClosed = observeEpicTabRemoval("tab-3");
      const landingResolved = observeLandingRoute(router);
      stopWatchingTabs = () => {
        firstTabClosed.dispose();
        secondTabClosed.dispose();
      };
      stopWatchingRouter = () => landingResolved.dispose();

      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await Promise.all([firstTabClosed.completed, landingResolved.completed]);
      act(() => {
        secondHandle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await secondTabClosed.completed;
      expect(
        requireTestValue(
          queryClient.getQueryState<ListTasksResponse>(siblingKey),
          "Sibling History query state is missing",
        ).isInvalidated,
      ).toBe(true);
      expect(screen.getByTestId("sibling-history-rows").textContent).toBe(
        "epic-1,epic-2,epic-3",
      );
      expect(
        screen.getByTestId("sibling-history-epic-one-title").textContent,
      ).toBe("Cached sibling task");
      expect(screen.getByTestId("sibling-history-error").textContent).toBe(
        "none",
      );
      expect(
        requireTestValue(mountedHistory, "Mounted History query is missing")
          .query.isError,
      ).toBe(false);

      firstPageResponseReleased = true;
      await act(async () => {
        firstPageResponse.resolve(stalePage);
        await firstPageHandlerReturned.promise;
        await initialRefresh;
      });
      expect(
        replicaEpicIds(
          requireTestValue(
            queryClient.getQueryData<ListTasksResponse>(siblingKey),
            "Sibling History cache entry is missing",
          ).tasks,
        ),
      ).toEqual(["epic-1", "epic-2", "epic-3"]);
      expect(
        listTaskEpicTitle(
          requireTestValue(
            queryClient.getQueryData<ListTasksResponse>(siblingKey),
            "Sibling History cache entry is missing",
          ).tasks[0],
        ),
      ).toBe("Epic One from held sibling read");
      await heldSiblingPageRendered.promise;
      expect(screen.getByTestId("sibling-history-rows").textContent).toBe(
        "epic-1,epic-2,epic-3",
      );
      expect(
        screen.getByTestId("sibling-history-epic-one-title").textContent,
      ).toBe("Epic One from held sibling read");
      expect(
        replicaEpicIds(
          requireTestValue(
            viewReplicaStore.read(
              historyReplicaService,
              requiredReplicaAddress,
            ),
            "Sibling History replica is missing",
          ).page.tasks,
        ),
      ).toEqual(["epic-1", "epic-2", "epic-3"]);
      await freshPageStarted.promise;
      expect(listDispatchCount).toBe(2);
      const activeSiblingQuery = requireTestValue(
        queryClient.getQueryState<ListTasksResponse>(siblingKey),
        "Sibling History query state is missing",
      );
      expect(activeSiblingQuery.isInvalidated).toBe(true);
      expect(activeSiblingQuery.fetchStatus).toBe("fetching");
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.listTasks")
          .map((call) => call.authority.abortSignal.aborted),
      ).toEqual([false, false]);
      freshPageResponseReleased = true;
      await act(async () => {
        freshPageResponse.resolve(freshPage);
        await freshPageHandlerReturned.promise;
      });
      await freshHistoryRendered.promise;

      const state = requireTestValue(
        queryClient.getQueryState<ListTasksResponse>(siblingKey),
        "Sibling History query state is missing",
      );
      expect(state.isInvalidated).toBe(false);
      expect(state.status).toBe("success");
      expect(state.error).toBeNull();
      expect(
        replicaEpicIds(
          requireTestValue(state.data, "Sibling History query data is missing")
            .tasks,
        ),
      ).toEqual(["epic-1", "epic-2", "epic-3"]);
      expect(screen.getByTestId("sibling-history-rows").textContent).toBe(
        "epic-1,epic-2,epic-3",
      );
      expect(screen.getByTestId("sibling-history-error").textContent).toBe(
        "none",
      );
      expect(
        screen.getByTestId("sibling-history-epic-one-title").textContent,
      ).toBe("Epic One after sibling refetch");
      expect(
        requireTestValue(mountedHistory, "Mounted History query is missing")
          .query.isError,
      ).toBe(false);
      expect(
        replicaEpicIds(
          requireTestValue(
            viewReplicaStore.read(
              historyReplicaService,
              requiredReplicaAddress,
            ),
            "Sibling History replica is missing",
          ).page.tasks,
        ),
      ).toEqual(["epic-1", "epic-2", "epic-3"]);
      stopWatchingTabs();
      stopWatchingRouter();
    } finally {
      firstPageResponse.resolve(stalePage);
      freshPageResponse.resolve(freshPage);
      await firstPageHandlerReturned.promise;
      await awaitTestPromiseWhen(
        listDispatchCount > 1,
        freshPageHandlerReturned.promise,
      );
      stopWatchingTabs();
      stopWatchingRouter();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it("keeps an ambiguous History invalidation after its last observer cancels", async () => {
    signInTestUser();
    const handle = registerSession("epic-1");
    handleHostIds.set(handle, "host-local");
    handle.store.setState({ durabilityStatus: null });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");

    const historyHostId = "host-history-last-observer-close";
    const historyHostEntry = {
      ...mockLocalHostEntry,
      hostId: historyHostId,
    };
    const queryKey = cloudEpicTasksQueryKey(
      historyHostId,
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const localHistory: LocalHistoryReadResponse = {
      complete: true,
      willComplete: true,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [],
      localRows: "none",
    };
    const firstPageResponse = Promise.withResolvers<ListTasksResponse>();
    const firstPageStarted = Promise.withResolvers<void>();
    const firstHandlerReturned = Promise.withResolvers<void>();
    const freshPageResponse = Promise.withResolvers<ListTasksResponse>();
    const freshPageStarted = Promise.withResolvers<void>();
    const freshHandlerReturned = Promise.withResolvers<void>();
    const freshHistoryRendered = Promise.withResolvers<void>();
    const cachedPage: ListTasksResponse = {
      tasks: [
        taskLight("epic-1", "Cached deleted task", "traycer/server"),
        taskLight("epic-2", "Sibling task", "traycer/server"),
      ],
      hasMore: false,
    };
    const deletedPage: ListTasksResponse = {
      tasks: [taskLight("epic-2", "Sibling task", "traycer/server")],
      hasMore: false,
    };
    let listDispatchCount = 0;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epic-access-last-observer-cancel-race",
      handlers: {
        "epic.listTasks": () => {
          listDispatchCount += 1;
          if (listDispatchCount === 1) {
            firstPageStarted.resolve();
            return firstPageResponse.promise.then((page) => {
              firstHandlerReturned.resolve();
              return page;
            });
          }
          freshPageStarted.resolve();
          return freshPageResponse.promise.then((page) => {
            freshHandlerReturned.resolve();
            return page;
          });
        },
        "epic.localHistory.read": () => localHistory,
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (requestedHostId) =>
        findSiblingHistoryHost(
          requestedHostId,
          historyHostId,
          historyHostEntry,
        ),
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );

    let mountedHistory: CloudEpicTasksQueryResult | undefined;
    let setHistoryMounted: ((mounted: boolean) => void) | undefined;
    const firstHistoryRequestFetching = Promise.withResolvers<void>();
    function MountedHistory(): ReactNode {
      const history = useCloudEpicTasksQueryForClient(
        client.createRequester(historyHostEntry),
        LIST_CLOUD_TASKS_REQUEST,
        { enabled: true },
      );
      mountedHistory = history;
      useEffect(() => {
        resolveTestSignalWhen(
          history.query.isFetching,
          firstHistoryRequestFetching,
        );
        resolveTestSignalWhen(
          historyHasSettledWithoutEpicOne(history),
          freshHistoryRendered,
        );
      }, [history]);
      return (
        <div data-testid="last-observer-history-rows">
          {historyEpicIds(history.tasks).join(",")}
        </div>
      );
    }
    function HistoryMountHarness(): ReactNode {
      const [mounted, setMounted] = useState(true);
      setHistoryMounted = setMounted;
      return mounted ? <MountedHistory /> : null;
    }

    const { queryClient, router } = renderCoordinatorWithContent(
      "/task/epic-1/tab-1",
      <HistoryMountHarness />,
      (currentQueryClient) =>
        currentQueryClient.setQueryData(queryKey, cachedPage),
    );
    await act(async () => router.load());
    let initialRefresh: Promise<void> | undefined;
    let disposeCancellationWatch = (): void => {};
    let disposeCloseWatch = (): void => {};
    try {
      act(() => {
        const query = requireTestValue(
          mountedHistory,
          "Mounted History is missing",
        ).query;
        initialRefresh = query.refetch().then(() => undefined);
      });
      await Promise.all([
        firstPageStarted.promise,
        firstHistoryRequestFetching.promise,
      ]);

      const closed = observeCoordinatorClose(router);
      disposeCloseWatch = () => closed.dispose();
      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await closed.completed;
      closed.dispose();
      disposeCloseWatch = (): void => {};
      expect(
        requireTestValue(
          queryClient.getQueryState<ListTasksResponse>(queryKey),
          "History query state is missing",
        ).isInvalidated,
      ).toBe(true);

      const pendingQuery = requireTestValue(
        queryClient.getQueryCache().find({ queryKey, exact: true }),
        "Mounted History query is missing",
      );
      const pendingRead = requireTestValue(
        pendingQuery.promise,
        "In-flight History query promise is missing",
      );
      const pendingReadSettledAfterInvalidation = pendingRead.then(
        () => undefined,
        () => undefined,
      );
      const inactiveIdle = observeQueryInactiveAndIdle(queryClient, queryKey);
      disposeCancellationWatch = () => inactiveIdle.dispose();
      act(() => {
        requireTestValue(
          setHistoryMounted,
          "History mount control is missing",
        )(false);
      });
      await inactiveIdle.completed;
      await pendingReadSettledAfterInvalidation;
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.listTasks")
          .map((call) => call.authority.abortSignal.aborted),
      ).toEqual([true]);
      expect(
        requireTestValue(
          queryClient.getQueryState<ListTasksResponse>(queryKey),
          "History query state is missing after cancellation",
        ).isInvalidated,
      ).toBe(true);

      act(() => {
        requireTestValue(
          setHistoryMounted,
          "History mount control is missing",
        )(true);
      });
      await freshPageStarted.promise;
      expect(listDispatchCount).toBe(2);
      await act(async () => {
        freshPageResponse.resolve(deletedPage);
        await freshHandlerReturned.promise;
      });
      await freshHistoryRendered.promise;
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.listTasks")
          .map((call) => call.authority.abortSignal.aborted),
      ).toEqual([true, false]);
      expect(screen.getByTestId("last-observer-history-rows").textContent).toBe(
        "epic-2",
      );
      expect(
        replicaEpicIds(
          requireTestValue(
            queryClient.getQueryData<ListTasksResponse>(queryKey),
            "Refetched History page is missing",
          ).tasks,
        ),
      ).toEqual(["epic-2"]);
    } finally {
      firstPageResponse.resolve(cachedPage);
      freshPageResponse.resolve(deletedPage);
      await awaitTestPromiseIfPresent(initialRefresh);
      await firstHandlerReturned.promise;
      await awaitTestPromiseWhen(
        listDispatchCount > 1,
        freshHandlerReturned.promise,
      );
      disposeCancellationWatch();
      disposeCloseWatch();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it("coalesces two ambiguous deletes while one automatic History refetch is held", async () => {
    signInTestUser();
    const firstHandle = registerSession("epic-1");
    const secondHandle = registerSession("epic-3");
    handleHostIds.set(firstHandle, "host-local");
    handleHostIds.set(secondHandle, "host-local");
    firstHandle.store.setState({ durabilityStatus: null });
    secondHandle.store.setState({ durabilityStatus: null });
    seedTabs(
      [
        { tabId: "tab-1", epicId: "epic-1", name: "Epic One" },
        { tabId: "tab-3", epicId: "epic-3", name: "Epic Three" },
      ],
      "tab-1",
    );

    const hostId = "host-ambiguous-double-delete";
    const hostEntry = { ...mockLocalHostEntry, hostId };
    const queryKey = cloudEpicTasksQueryKey(
      hostId,
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const localHistory: LocalHistoryReadResponse = {
      complete: true,
      willComplete: true,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [],
      localRows: "none",
    };
    const initialResponse = Promise.withResolvers<ListTasksResponse>();
    const initialRequestStarted = Promise.withResolvers<void>();
    const initialHandlerReturned = Promise.withResolvers<void>();
    const automaticResponse = Promise.withResolvers<ListTasksResponse>();
    const automaticRequestStarted = Promise.withResolvers<void>();
    const automaticHandlerReturned = Promise.withResolvers<void>();
    const page: ListTasksResponse = {
      tasks: [taskLight("epic-2", "Unrelated sibling task", "traycer/server")],
      hasMore: false,
    };
    let listDispatchCount = 0;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epic-access-double-ambiguous-delete-refetch",
      handlers: {
        "epic.listTasks": () => {
          listDispatchCount += 1;
          if (listDispatchCount === 1) {
            initialRequestStarted.resolve();
            return initialResponse.promise.then((response) => {
              initialHandlerReturned.resolve();
              return response;
            });
          }
          if (listDispatchCount === 2) {
            automaticRequestStarted.resolve();
            return automaticResponse.promise.then((response) => {
              automaticHandlerReturned.resolve();
              return response;
            });
          }
          return page;
        },
        "epic.localHistory.read": () => localHistory,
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
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    let mountedHistory: CloudEpicTasksQueryResult | undefined;
    function MountedHistory(): null {
      mountedHistory = useCloudEpicTasksQueryForClient(
        client.createRequester(hostEntry),
        LIST_CLOUD_TASKS_REQUEST,
        { enabled: true },
      );
      return null;
    }

    const { queryClient, router } = renderCoordinatorWithContent(
      "/task/epic-1/tab-1",
      <MountedHistory />,
      (currentQueryClient) => currentQueryClient.setQueryData(queryKey, page),
    );
    await act(async () => router.load());
    const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");
    let initialRefresh: Promise<void> | undefined;
    let stopWatchingTabs = (): void => {};
    let stopWatchingRouter = (): void => {};
    try {
      act(() => {
        const query = requireTestValue(
          mountedHistory?.query,
          "Mounted History query is not ready",
        );
        initialRefresh = query.refetch().then(() => undefined);
      });
      const requiredInitialRefresh = requireTestValue(
        initialRefresh,
        "Expected the initial History refresh to start",
      );
      await initialRequestStarted.promise;

      const firstTabClosed = observeEpicTabRemoval("tab-1");
      const secondTabClosed = observeEpicTabRemoval("tab-3");
      const landingResolved = observeLandingRoute(router);
      stopWatchingTabs = () => {
        firstTabClosed.dispose();
        secondTabClosed.dispose();
      };
      stopWatchingRouter = () => landingResolved.dispose();
      act(() => {
        firstHandle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await Promise.all([firstTabClosed.completed, landingResolved.completed]);
      expect(toastInfo).toHaveBeenCalledTimes(1);
      expect(toastInfo).toHaveBeenCalledWith(
        'Task "Epic One" was deleted by Alice',
        { id: "epic-access:epic-1", cancel: null },
      );
      expect(
        invalidateQueriesSpy.mock.calls.filter(([filters]) =>
          isPredicateInvalidation(filters),
        ),
      ).toHaveLength(1);
      act(() => {
        secondHandle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await secondTabClosed.completed;
      expect(toastInfo).toHaveBeenCalledTimes(2);
      expect(toastInfo).toHaveBeenCalledWith(
        'Task "Epic Three" was deleted by Alice',
        { id: "epic-access:epic-3", cancel: null },
      );
      expect(
        invalidateQueriesSpy.mock.calls.filter(([filters]) =>
          isPredicateInvalidation(filters),
        ),
      ).toHaveLength(2);
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
      const pendingHistoryRead = requireTestValue(
        queryClient.getQueryCache().find({ queryKey, exact: true })?.promise,
        "Expected the held History read to expose its promise",
      );
      // Register after both deletes so this continuation runs after every
      // coordinator continuation already attached to the same held read.
      const pendingHistoryReadSettledAfterRechecks = pendingHistoryRead.then(
        () => undefined,
      );

      await act(async () => {
        initialResponse.resolve(page);
        await Promise.all([
          initialHandlerReturned.promise,
          requiredInitialRefresh,
          pendingHistoryReadSettledAfterRechecks,
        ]);
      });
      expect(
        invalidateQueriesSpy.mock.calls.filter(([filters]) =>
          isExactQueryInvalidation(filters, queryKey),
        ),
      ).toHaveLength(1);
      await automaticRequestStarted.promise;
      expect(listDispatchCount).toBe(2);
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.listTasks")
          .map((call) => call.authority.abortSignal.aborted),
      ).toEqual([false, false]);
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
    } finally {
      initialResponse.resolve(page);
      automaticResponse.resolve(page);
      await awaitTestPromiseIfPresent(initialRefresh);
      await awaitTestPromiseWhen(
        listDispatchCount > 0,
        initialHandlerReturned.promise,
      );
      await awaitTestPromiseWhen(
        listDispatchCount > 1,
        automaticHandlerReturned.promise,
      );
      stopWatchingTabs();
      stopWatchingRouter();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it("keeps another task usable in a mounted task-context batch after deletion", async () => {
    signInTestUser();
    const handle = registerSession("epic-1");
    handleHostIds.set(handle, "host-local");
    handle.store.setState({ durabilityStatus: null });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");

    const heldResponse = Promise.withResolvers<GetTaskContextsResponse>();
    const batchStarted = Promise.withResolvers<void>();
    const batchHandlerReturned = Promise.withResolvers<void>();
    const taskContextBatchFetchingRendered = Promise.withResolvers<void>();
    const deletionPatchRendered = Promise.withResolvers<void>();
    const taskContextConsumerSettled = Promise.withResolvers<void>();
    let batchHandlerCompletion: Promise<void> | undefined;
    const localHostEntry = { ...mockLocalHostEntry, hostId: "host-local" };
    const taskContextsKey = hostQueryKeys.epicTaskContexts(
      "host-local",
      "user-1",
      ["epic-1", "epic-2"],
    );
    const cachedTaskContexts: GetTaskContextsResponse = {
      tasks: {
        "epic-1": { status: "found", task: listTaskLight("epic-1") },
        "epic-2": { status: "found", task: listTaskLight("epic-2") },
      },
    };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epic-access-task-context-delete-race",
      handlers: {
        "epic.getTaskContexts": async () => {
          batchHandlerCompletion = batchHandlerReturned.promise;
          batchStarted.resolve();
          const response = await heldResponse.promise;
          batchHandlerReturned.resolve();
          return response;
        },
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (hostId) =>
        hostId === localHostEntry.hostId ? localHostEntry : null,
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    const requester = client.createRequester(localHostEntry);
    let mountedContexts: EpicTaskContexts | undefined;
    function MountedTaskContexts(): null {
      const contexts = useEpicGetTaskContextsForClient(
        requester,
        ["epic-1", "epic-2"],
        "user-1",
        { enabled: true },
      );
      mountedContexts = contexts;
      useEffect(() => {
        resolveTestSignalWhen(
          taskContextBatchIsFetching(contexts),
          taskContextBatchFetchingRendered,
        );
        resolveTestSignalWhen(
          taskContextDeletionPatchIsFetching(contexts),
          deletionPatchRendered,
        );
        resolveTestSignalWhen(
          taskContextDeletionPatchIsSettled(contexts),
          taskContextConsumerSettled,
        );
      }, [contexts]);
      return null;
    }

    let disposeCloseWatch = (): void => {};

    try {
      const { queryClient, router } = renderCoordinatorWithContent(
        "/task/epic-1/tab-1",
        <MountedTaskContexts />,
        (currentQueryClient) =>
          currentQueryClient.setQueryData(taskContextsKey, cachedTaskContexts),
      );
      await act(async () => router.load());
      let batchRefresh: Promise<void> | undefined;
      act(() => {
        const batch = requireTestValue(
          requireTestValue(mountedContexts, "Mounted task contexts are missing")
            .refetchBatches[0],
          "Mounted task-context batch is not ready",
        );
        batchRefresh = batch.refetch();
      });
      const requiredBatchRefresh = requireTestValue(
        batchRefresh,
        "Expected the mounted task-context batch to refresh",
      );
      await batchStarted.promise;
      await taskContextBatchFetchingRendered.promise;
      expect(
        requireTestValue(mountedContexts, "Mounted task contexts are missing")
          .isFetching,
      ).toBe(true);
      const closed = observeCoordinatorClose(router);
      disposeCloseWatch = () => closed.dispose();
      act(() => {
        handle.store.setState({
          epicDeleted: {
            deletedByDisplayName: "Alice",
            deletedByTraycerUserId: "user-alice",
          },
        });
      });
      await closed.completed;
      closed.dispose();
      disposeCloseWatch = (): void => {};

      const patchedCache = requireTestValue(
        queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey),
        "Task-context query cache entry is missing",
      );
      expect(patchedCache.tasks["epic-1"]).toEqual({
        status: "confirmed-absent",
      });
      expect(patchedCache.tasks["epic-2"]).toEqual(
        cachedTaskContexts.tasks["epic-2"],
      );
      expect(
        requireTestValue(
          queryClient.getQueryState<GetTaskContextsResponse>(taskContextsKey),
          "Task-context query state is missing",
        ).fetchStatus,
      ).toBe("fetching");
      await deletionPatchRendered.promise;
      const patchedContexts = requireTestValue(
        mountedContexts,
        "Mounted task contexts are missing",
      );
      expect(
        requireTestValue(
          patchedContexts.resolutionsById.get("epic-1"),
          "Deleted task resolution is missing",
        ).status,
      ).toBe("confirmed-absent");
      const siblingTaskDuringFetch = requireTestValue(
        patchedContexts.tasksById.get("epic-2"),
        "Sibling task context is missing",
      );
      expect(taskContextEpicId(siblingTaskDuringFetch)).toBe("epic-2");
      expect(patchedContexts.isFetching).toBe(true);

      await act(async () => {
        heldResponse.resolve({
          tasks: {
            "epic-1": {
              status: "found",
              task: listTaskLight("epic-1"),
            },
            "epic-2": {
              status: "found",
              task: listTaskLight("epic-2"),
            },
          },
        });
        await batchHandlerReturned.promise;
      });
      await requiredBatchRefresh;
      await taskContextConsumerSettled.promise;

      const settledContexts = requireTestValue(
        mountedContexts,
        "Mounted task contexts are missing",
      );
      expect(settledContexts.tasksById.has("epic-1")).toBe(false);
      expect(
        requireTestValue(
          settledContexts.resolutionsById.get("epic-1"),
          "Deleted task resolution is missing",
        ).status,
      ).toBe("confirmed-absent");
      const settledSiblingTask = requireTestValue(
        settledContexts.tasksById.get("epic-2"),
        "Sibling task context is missing",
      );
      expect(taskContextEpicId(settledSiblingTask)).toBe("epic-2");
      expect(settledContexts.isPending).toBe(false);
      expect(settledContexts.error).toBeNull();
      expect(
        requireTestValue(
          queryClient.getQueryData<GetTaskContextsResponse>(taskContextsKey),
          "Task-context query cache entry is missing",
        ).tasks,
      ).toEqual({
        "epic-1": { status: "confirmed-absent" },
        "epic-2": cachedTaskContexts.tasks["epic-2"],
      });
    } finally {
      heldResponse.resolve({
        tasks: {
          "epic-1": {
            status: "found",
            task: listTaskLight("epic-1"),
          },
          "epic-2": {
            status: "found",
            task: listTaskLight("epic-2"),
          },
        },
      });
      await batchHandlerCompletion;
      disposeCloseWatch();
      __resetCloudEpicTasksClientsForTests();
    }
  });

  it.each([
    {
      reason: "access revoked",
      signal: (handle: OpenedStoreForTest) =>
        handle.store.setState({ accessLost: true }),
    },
    {
      reason: "unavailable on open",
      signal: (handle: OpenedStoreForTest) =>
        handle.store.setState({
          snapshotFetchError: {
            code: "NOT_FOUND",
            message: "room is unavailable",
            upgradeGuidance: null,
          },
        }),
    },
  ])(
    "does not prune History for a non-deleted $reason close",
    async ({ signal }) => {
      signInTestUser();
      const handle = registerSession("epic-1");
      handle.store.setState({ snapshotLoaded: true });
      handleHostIds.set(handle, "host-local");
      handle.store.setState({ durabilityStatus: "cloud" });
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const { queryClient, router } = renderCoordinatorAt("/task/epic-1/tab-1");
      const queryKey = cloudEpicTasksQueryKey(
        "host-local",
        "user-1",
        LIST_CLOUD_TASKS_REQUEST,
      );
      queryClient.setQueryData<ListTasksResponse>(queryKey, {
        tasks: [taskLight("epic-1", "Epic One", "traycer/gui-app")],
        hasMore: false,
      });

      await act(async () => router.load());
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
      const closed = observeCoordinatorClose(router);
      act(() => signal(handle));
      await closed.completed;
      closed.dispose();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(
        queryClient
          .getQueryData<ListTasksResponse>(queryKey)
          ?.tasks.map((task) => task.epic?.light?.id),
      ).toEqual(["epic-1"]);
      expect(
        deletedCloudEpicTasksPageEpicIdsForScope(null, "user-1").has("epic-1"),
      ).toBe(false);
      expect(toastInfo).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        id: "epic-access:epic-1",
        cancel: null,
      });
      // The text is this person's, whatever they can open now.
      expect(goneDrafts).toEqual([]);
    },
  );

  it.each([
    { signal: "accessLost", taskHost: TEST_HOST_ID, allHosts: false },
    { signal: "epicDeleted", taskHost: TEST_HOST_ID, allHosts: false },
    { signal: "accessLost", taskHost: POOL_HOST_ID, allHosts: true },
    { signal: "epicDeleted", taskHost: POOL_HOST_ID, allHosts: true },
    { signal: "cloud deletion", taskHost: TEST_HOST_ID, allHosts: true },
    { signal: "unavailable", taskHost: TEST_HOST_ID, allHosts: false },
  ])(
    "scopes pending shared chats on $signal at $taskHost",
    async ({ signal, taskHost, allHosts }) => {
      signInTestUser();
      const epicId = "epic-1";
      const task = openStoreForTestAtHost(
        {
          epicId,
          userId: "user-1",
          factories: silentLaneFactories(),
          writeCommand: null,
        },
        taskHost,
      );
      // A task that was open here: one refused on its first open is looked for
      // instead of closed.
      task.store.setState({ snapshotLoaded: true });
      __getOpenEpicRegistryForTests().acquire(epicId, () => task);
      seedTabs([{ tabId: "tab-1", epicId, name: "Test" }], "tab-1");
      useEpicCanvasStore.getState().openTileInTab("tab-1", {
        type: "chat",
        id: "chat-1",
        instanceId: "saved-tile",
        hostId: "saved-host",
        name: "Saved",
      });
      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
      );
      const registry = getChatSessionRegistry();
      function pending(chatId: string, hostId: string, userId: string) {
        const identity = {
          epicId,
          hostId,
          snapshotHostId: hostId,
          chatId,
          userId,
        };
        const current = createLegacyChatSessionHarness(identity);
        const handle = registry.acquire(
          { ...identity, scopeKey: userId },
          () => current.handle,
        );
        const callbacks = current.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        expect(handle.store.getState().snapshotLoaded).toBe(false);
        return {
          handle,
          closeCount: () => current.closeCount(),
          reply() {
            act(() =>
              emitLegacySnapshot(callbacks, identity, {
                pendingFallback: undefined,
                pendingReturn: undefined,
              }),
            );
            expect(current.callbacks()).toBe(callbacks);
          },
        };
      }
      const active = pending("chat-1", TEST_HOST_ID, "user-1");
      const warm = pending("chat-1", "host-2", "user-1");
      registry.releaseHandle(epicId, "chat-1", "host-2", warm.handle);
      const saved = pending("chat-1", "saved-host", "user-1");
      const listed = pending("same-id", "listed-host", "user-1");
      const projected = pending("same-id", "projected-host", "user-1");
      const unrelated = pending("same-id", "separate-host", "user-1");
      registry.releaseHandle(epicId, "same-id", "listed-host", listed.handle);
      const other = pending("chat-2", TEST_HOST_ID, "user-2");
      try {
        act(() => {
          if (signal !== "accessLost") {
            const record = chatProjection("same-id", {
              hostId: "projected-host",
            });
            task.store.setState((state) => ({
              chatRecords: {
                byId: { [record.id]: record },
                allIds: [record.id],
              },
              chatRecordRefs: {
                ...state.chatRecordRefs,
                byKey: {
                  listed: {
                    chatId: "same-id",
                    hostId: "listed-host",
                    ownerUserId: "user-1",
                    ownerEpoch: 0,
                    title: "Listed",
                    publicId: null,
                    pendingMove: false,
                    listedHarnessId: null,
                    runSettingsSummary: null,
                    deltaSeq: null,
                  },
                },
              },
            }));
          }
          if (signal === "cloud deletion")
            task.store.setState({ durabilityStatus: "cloud" });
          if (signal === "accessLost")
            task.store.setState({ accessLost: true });
          else if (signal === "epicDeleted" || signal === "cloud deletion")
            task.store.setState({
              epicDeleted: {
                deletedByDisplayName: null,
                deletedByTraycerUserId: null,
              },
            });
          else
            task.store.setState({
              snapshotFetchError: {
                code: "NOT_FOUND",
                message: "room unavailable",
                upgradeGuidance: null,
              },
            });
        });
        await waitFor(() =>
          expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
        );
        await waitFor(() => expect(router.state.location.pathname).toBe("/"));
        expect(other.closeCount()).toBe(0);
        expect(registry.listHandles()).toContain(other.handle);
        const definite = signal !== "unavailable";
        expect.soft(saved.closeCount()).toBe(definite ? 1 : 0);
        const ownsListed = allHosts || signal === "epicDeleted";
        expect.soft(listed.closeCount()).toBe(ownsListed ? 1 : 0);
        expect.soft(projected.closeCount()).toBe(ownsListed ? 1 : 0);
        expect.soft(unrelated.closeCount()).toBe(allHosts ? 1 : 0);
        expect.soft(warm.closeCount()).toBe(allHosts ? 1 : 0);
        expect.soft(active.closeCount()).toBe(signal === "unavailable" ? 0 : 1);
        registry.releaseHandle(epicId, "chat-1", TEST_HOST_ID, active.handle);
        active.reply();
        expect(active.handle.store.getState().snapshotLoaded).toBe(
          signal === "unavailable",
        );
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      } finally {
        disposeAllChatSessions();
      }
    },
  );

  it("force-closes the active tab and redirects to landing on a full revoke", async () => {
    const handle = registerSession("epic-1");
    handle.store.setState({ snapshotLoaded: true });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-1", TEST_HOST_ID, TEST_SETTINGS, 1);

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({ accessLost: true });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-1", TEST_HOST_ID),
    ).toEqual(TEST_SETTINGS);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer have access"),
      { id: "epic-access:epic-1", cancel: null },
    );
  });

  it("closes the tab on a revoke published by the session that replaced the one it opened with", async () => {
    const opened = registerSession("epic-1");
    opened.store.setState({ snapshotLoaded: true });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );
    const successor = replaceSession("epic-1", opened);

    act(() => {
      successor.store.setState({ accessLost: true });
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("no longer have access"),
      { id: "epic-access:epic-1", cancel: null },
    );
  });

  it("keeps the tab open on a revoke published by a session that was replaced", async () => {
    const opened = registerSession("epic-1");
    const bystander = registerSession("epic-2");
    seedTabs(
      [
        { tabId: "tab-1", epicId: "epic-1", name: "Epic One" },
        { tabId: "tab-2", epicId: "epic-2", name: "Epic Two" },
      ],
      "tab-1",
    );
    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );
    replaceSession("epic-1", opened);

    // Deferred closes run in the order their signals asked for them, so once
    // the later revoke has closed its tab, a close for the retired session's
    // signal would have run too.
    act(() => {
      opened.store.setState({ accessLost: true });
      bystander.store.setState({ accessLost: true });
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).not.toContain("tab-2"),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
    expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
    expect(toastInfo).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("no longer have access"),
      { id: "epic-access:epic-2", cancel: null },
    );
  });

  it("has the title lookups that named a task whose session lost access read it again, settling nothing", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    const handle = registerSession("epic-1");
    handle.store.setState({ snapshotLoaded: true });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    const { queryClient } = renderCoordinatorAt("/task/epic-1/tab-1");
    const lookupKey = taskReferenceLookupKey(TEST_HOST_ID, "user-1", "epic-1");
    queryClient.setQueryData<GetTaskContextsResponse>(lookupKey, {
      tasks: {
        "epic-1": { status: "found", task: listTaskLight("epic-1") },
      },
    });

    // A moved room or a failed sign-in raises this as a revoke does.
    handle.store.setState({ accessLost: true });

    await waitFor(() =>
      expect(queryClient.getQueryState(lookupKey)?.isInvalidated).toBe(true),
    );
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(lookupKey)?.tasks,
    ).toEqual({});
    expect(
      taskLossFor(useTaskLossRegister.getState(), "user-1", null, "epic-1")
        ?.loss,
    ).toBe("recheck");
  });

  it("silently closes a deleted background tab without leaving the active epic", async () => {
    const background = registerSession("epic-bg");
    registerSession("epic-active");
    seedTabs(
      [
        { tabId: "tab-active", epicId: "epic-active", name: "Active" },
        { tabId: "tab-bg", epicId: "epic-bg", name: "Background" },
      ],
      "tab-active",
    );

    const { router } = renderCoordinatorAt("/task/epic-active/tab-active");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/task/epic-active/tab-active",
      ),
    );

    background.store.setState({
      epicDeleted: { deletedByDisplayName: null, deletedByTraycerUserId: null },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
        "tab-active",
      ]),
    );
    // The background close must NOT navigate the user away from what they are
    // viewing.
    expect(router.state.location.pathname).toBe("/task/epic-active/tab-active");
    expect(toastInfo).toHaveBeenCalledWith('Task "Background" was deleted', {
      id: "epic-access:epic-bg",
      cancel: null,
    });
  });

  it.each(["FORBIDDEN", "NOT_FOUND"] as const)(
    "closes the mounted task when a refusal probe reports %s before its lead",
    async (code) => {
      const lanes = createLaneSessionDriver({
        unaries: absentLaneUnaries(),
        onLanesOpened: null,
      });
      let missingArtifact = false;
      const handle = openStoreForTestAtHost(
        {
          epicId: "epic-1",
          userId: null,
          writeCommand: null,
          factories: {
            laneSelection: {
              ...lanes.factories.laneSelection,
              support: (method) =>
                missingArtifact && method === "artifact.subscribe"
                  ? "unsupported"
                  : "supported",
            },
          },
        },
        TEST_HOST_ID,
      );
      __getOpenEpicRegistryForTests().acquire("epic-1", () => handle);
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      renderCoordinatorAt("/task/epic-1/tab-1");
      await act(async () => {
        lanes.serve(laneTask({ permissionRole: "editor" }));
        await handle.flush();
      });
      expect(handle.store.getState().permissionRole).toBe("editor");

      const initial = lanes.statusCallbacks();
      await act(async () => {
        missingArtifact = true;
        initial.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "INCOMPATIBLE",
              reason: "Required task lane unavailable",
              incompatibleMethods: null,
              upgradeGuidance: {
                clientShouldUpgrade: false,
                hostShouldUpgrade: true,
              },
            },
          },
          null,
          null,
        );
        await handle.flush();
        handle.requestFreshSnapshot();
        await handle.flush();
      });
      expect(handle.store.getState().snapshotFetchError?.code).toBe(
        "INCOMPATIBLE",
      );
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
      const probe = lanes.statusCallbacks();
      expect(probe).not.toBe(initial);

      await act(async () => {
        missingArtifact = false;
        probe.onHandshake?.(() => true);
        probe.onConnectionStatus("open", null, null, null);
        probe.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code,
              reason: "Task unavailable on this computer",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
        await handle.flush();
      });
      expect(handle.store.getState()).toMatchObject({
        accessLost: true,
        permissionRole: null,
        snapshotFetchError: { code, upgradeGuidance: null },
      });
      await waitFor(() =>
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
      );
      expect(toastInfo).toHaveBeenCalledWith(expect.any(String), {
        id: "epic-access:epic-1",
        cancel: null,
      });
    },
  );

  it("closes an active tab with a neutral toast when an open task's room becomes unavailable", async () => {
    const handle = registerSession("epic-1");
    handle.store.setState({ snapshotLoaded: true });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-1", TEST_HOST_ID, TEST_SETTINGS, 1);

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    // A revoke or delete discovered on a reopen surfaces indistinguishably as
    // an unreadable room; the toast must not claim either cause.
    handle.store.setState({
      snapshotFetchError: {
        code: "NOT_FOUND",
        message: "room lookup is unavailable",
        upgradeGuidance: null,
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-1", TEST_HOST_ID),
    ).toEqual(TEST_SETTINGS);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer available"),
      { id: "epic-access:epic-1", cancel: null },
    );
  });

  it("does nothing on a downgrade from owner to editor (downgrade != close)", async () => {
    const handle = registerSession("epic-1");
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({ permissionRole: "editor" });
    // Give any erroneous microtask-deferred close a chance to run.
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
    expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("closes and prunes history when another window broadcasts a same-user delete", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    registerSession("epic-1");
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-1", TEST_HOST_ID, TEST_SETTINGS, 1);

    const { queryClient, router } = renderCoordinatorAt("/task/epic-1/tab-1");
    const queryKey = cloudEpicTasksQueryKey(
      "host-other",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [
        taskLight("epic-1", "Epic One", "traycer/gui-app"),
        taskLight("epic-2", "Epic Two", "traycer/server"),
      ],
      hasMore: false,
      facets: {
        repos: [
          {
            repoIdentifier: { owner: "traycer", repo: "gui-app" },
            count: 1,
          },
          { repoIdentifier: { owner: "traycer", repo: "server" }, count: 1 },
        ],
        workspaces: [],
        ownershipScopes: [{ value: "mine", count: 2 }],
      },
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    dispatchDeletedEpicStorageEvent(
      "user-1",
      ["epic-1"],
      { "epic-1": "Broadcast Title" },
      1,
    );

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-1", TEST_HOST_ID),
    ).toBeNull();
    const response = queryClient.getQueryData<ListTasksResponse>(queryKey);
    expect(response?.tasks.map((task) => task.epic?.light?.id)).toEqual([
      "epic-2",
    ]);
    expect(response?.facets?.repos).toEqual([
      { repoIdentifier: { owner: "traycer", repo: "server" }, count: 1 },
    ]);
    expect(response?.facets?.ownershipScopes).toEqual([
      { value: "mine", count: 1 },
    ]);
    // Another window of this account deleted it: the person who did is the
    // signed-in profile, so the notice names them.
    expect(toastInfo).toHaveBeenCalledWith(
      'Task "Broadcast Title" was deleted by Test User',
      { id: "epic-access:epic-1", cancel: null },
    );
  });

  it.each([
    { profile: "an empty name", userName: "", sequence: 601 },
    { profile: "a blank name", userName: "   ", sequence: 602 },
  ])(
    "closes a task another window of the same account deleted without naming a deleter when the profile has $profile",
    async ({ userName, sequence }) => {
      useAuthStore.getState().setSignedIn(
        {
          userId: "user-1",
          userName,
          email: "test@example.com",
          avatarUrl: null,
        },
        { userId: "user-1", username: "test-user" },
        [],
      );
      registerSession("epic-1");
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
      );

      dispatchDeletedEpicStorageEvent(
        "user-1",
        ["epic-1"],
        { "epic-1": "Broadcast Title" },
        sequence,
      );

      await waitFor(() =>
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
      );
      expect(toastInfo).toHaveBeenCalledWith(
        'Task "Broadcast Title" was deleted',
        { id: "epic-access:epic-1", cancel: null },
      );
    },
  );

  it.each([
    {
      profile: "the account's email",
      userName: "dana.h@example.test",
      sequence: 611,
    },
    {
      profile: "an address that is not the account's email",
      userName: "dana.old@example.test",
      sequence: 612,
    },
    {
      profile: "the account's id",
      userName: "user-1",
      sequence: 613,
    },
  ])(
    "closes a task another window of the same account deleted without naming a deleter, or showing an email or an id, when the profile's name is $profile",
    async ({ userName, sequence }) => {
      useAuthStore.getState().setSignedIn(
        {
          userId: "user-1",
          userName,
          email: "dana.h@example.test",
          avatarUrl: null,
        },
        { userId: "user-1", username: "dana-h" },
        [],
      );
      registerSession("epic-1");
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
      );

      dispatchDeletedEpicStorageEvent(
        "user-1",
        ["epic-1"],
        { "epic-1": "Broadcast Title" },
        sequence,
      );

      await waitFor(() =>
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
      );
      expect(toastInfo).toHaveBeenCalledExactlyOnceWith(
        'Task "Broadcast Title" was deleted',
        { id: "epic-access:epic-1", cancel: null },
      );
    },
  );

  it("scopes a broadcast's host-scoped deletion to the host that deleted it: caches, settings, announcement, teardown and navigation", async () => {
    // A local-homed Task deleted on one host must stay open, announced as
    // nothing and with its settings, where this window holds it on another.
    useCloudEpicTasksPagesStore.setState({ deletedEpicIdsByScope: {} });
    // This window holds its epics on "test-host" (`openStoreForTest`'s).
    useSelectionAuthorityStore.setState({
      effectiveHostId: "test-host",
      servingPeer: { kind: "computer", hostId: "test-host" },
    });
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    registerSession("epic-local");
    seedTabs(
      [{ tabId: "tab-local", epicId: "epic-local", name: "Local Epic" }],
      "tab-local",
    );
    const settings = useComposerRunSettingsStore.getState();
    settings.setEpicRunSettings("epic-local", "test-host", TEST_SETTINGS, 1);
    settings.setEpicRunSettings("epic-local", "host-source", TEST_SETTINGS, 1);
    settings.setEpicRunSettings("epic-cloud", "test-host", TEST_SETTINGS, 1);
    const { router } = renderCoordinatorAt("/task/epic-local/tab-local");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-local/tab-local"),
    );

    dispatchScopedDeletedEpicStorageEvent({
      hostId: "host-source",
      epicIds: ["epic-local", "epic-cloud"],
      hostScopedEpicIds: ["epic-local"],
      sequence: 41,
    });

    await waitFor(() =>
      expect([
        ...deletedCloudEpicTasksPageEpicIdsForScope("host-source", "user-1"),
      ]).toEqual(expect.arrayContaining(["epic-local", "epic-cloud"])),
    );
    expect([
      ...deletedCloudEpicTasksPageEpicIdsForScope("host-sibling", "user-1"),
    ]).toEqual(["epic-cloud"]);
    // The account-wide one is gone everywhere; the host-scoped one only on
    // the host that deleted it.
    const after = useComposerRunSettingsStore.getState();
    expect(after.getEpicRunSettings("epic-cloud", "test-host")).toBeNull();
    expect(after.getEpicRunSettings("epic-local", "host-source")).toBeNull();
    expect(after.getEpicRunSettings("epic-local", "test-host")).toEqual(
      TEST_SETTINGS,
    );
    // This window's copy is on "test-host", which did not delete it.
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-local"]);
    expect(router.state.location.pathname).toBe("/task/epic-local/tab-local");
    expect(toastInfo).not.toHaveBeenCalledWith(
      expect.stringContaining("was deleted"),
      { id: "epic-access:epic-local", cancel: null },
    );

    // The same scoped deletion by the host this window holds it on is this
    // window's loss.
    dispatchScopedDeletedEpicStorageEvent({
      hostId: "test-host",
      epicIds: ["epic-local"],
      hostScopedEpicIds: ["epic-local"],
      sequence: 42,
    });
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("was deleted"),
      { id: "epic-access:epic-local", cancel: null },
    );
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-local", "test-host"),
    ).toBeNull();
  });

  it("T10: routes a multi-epic delete notification through ONE coordinated handleEpicAccessLoss call, not a per-epic loop", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    registerSession("epic-left");
    registerSession("epic-right");
    seedTabs(
      [
        { tabId: "tab-left", epicId: "epic-left", name: "Left" },
        { tabId: "tab-right", epicId: "epic-right", name: "Right" },
      ],
      "tab-left",
    );
    const left: TabRef = { kind: "epic", id: "tab-left" };
    const right: TabRef = { kind: "epic", id: "tab-right" };
    seedSplitOfEpics(left, right, left);

    const { router } = renderCoordinatorAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));

    const handleEpicAccessLossSpy = vi.spyOn(
      tabCommandCoordinator,
      "handleEpicAccessLoss",
    );

    // Both epics behind the split are deleted together, in ONE notification -
    // exactly the shape a real batch delete produces. It must be
    // routed through ONE coordinated command, not one `handleEpicAccessLoss`
    // call per epic: firing a separate coordinator transaction (and a
    // separate persistence flush) per epic for what is semantically one
    // event is exactly the bypass this change closes.
    dispatchDeletedEpicStorageEvent(
      "user-1",
      ["epic-left", "epic-right"],
      { "epic-left": "Left", "epic-right": "Right" },
      2,
    );

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    // The whole split must be gone.
    expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([]);
    expect(useTabsStore.getState().items).toEqual([]);
    // The real discriminator: ONE call carrying both ids, not two single-id
    // calls looped over the notification's array.
    expect(handleEpicAccessLossSpy).toHaveBeenCalledTimes(1);
    expect(handleEpicAccessLossSpy).toHaveBeenCalledWith(
      ["epic-left", "epic-right"],
      "user-1",
    );
  });

  it("removes a split whole when its sides fall in different deletion scopes of one batch", async () => {
    // This window holds its epics on "test-host" (`openStoreForTest`'s).
    useSelectionAuthorityStore.setState({
      effectiveHostId: "test-host",
      servingPeer: { kind: "computer", hostId: "test-host" },
    });
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    registerSession("epic-left");
    registerSession("epic-right");
    seedTabs(
      [
        { tabId: "tab-left", epicId: "epic-left", name: "Left" },
        { tabId: "tab-right", epicId: "epic-right", name: "Right" },
      ],
      "tab-left",
    );
    const left: TabRef = { kind: "epic", id: "tab-left" };
    const right: TabRef = { kind: "epic", id: "tab-right" };
    seedSplitOfEpics(left, right, left);

    const { router } = renderCoordinatorAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    const handleEpicAccessLossSpy = vi.spyOn(
      tabCommandCoordinator,
      "handleEpicAccessLoss",
    );

    // One batch, deleted on this window's host: the left Task from the
    // account, the right one on this host alone. Published as the deleting
    // window does, a version 2 for this window and a version 1 copy.
    dispatchScopedDeletedEpicStorageEvent({
      hostId: "test-host",
      epicIds: ["epic-left", "epic-right"],
      hostScopedEpicIds: ["epic-right"],
      sequence: 51,
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    // One transaction over both sides, so the split goes, not two
    // placeholders.
    expect(useTabsStore.getState().items).toEqual([]);
    expect(handleEpicAccessLossSpy).toHaveBeenCalledTimes(1);
    expect(handleEpicAccessLossSpy).toHaveBeenCalledWith(
      ["epic-left", "epic-right"],
      "user-1",
    );
  });

  it("starts the next test from the selection-authority store's initial state", () => {
    // The test above sets `effectiveHostId` and leaves it set; the suite's
    // `afterEach` resets it, so a later deletion notice is not scoped
    // against a window host leaked from an earlier test.
    expect(useSelectionAuthorityStore.getState()).toEqual(
      useSelectionAuthorityStore.getInitialState(),
    );
  });

  it("T10: clears composer run settings for every batch epicId, including one without a resident tab", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    registerSession("epic-open");
    seedTabs(
      [{ tabId: "tab-open", epicId: "epic-open", name: "Open" }],
      "tab-open",
    );
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-open", TEST_HOST_ID, TEST_SETTINGS, 1);
    // "epic-ghost" was deleted but never had a resident tab in this window -
    // it must not silently keep its stale run settings just because it
    // never reaches `announceEpicLoss`'s per-resident-epic loop.
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings("epic-ghost", TEST_HOST_ID, TEST_SETTINGS, 1);

    const { router } = renderCoordinatorAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));

    dispatchDeletedEpicStorageEvent(
      "user-1",
      ["epic-open", "epic-ghost"],
      { "epic-open": "Open", "epic-ghost": "Ghost" },
      3,
    );

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-open", TEST_HOST_ID),
    ).toBeNull();
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings("epic-ghost", TEST_HOST_ID),
    ).toBeNull();
  });

  it("holds a created-this-session epic open on 'unavailable' and retries via requestFreshSnapshot after the first grace delay", async () => {
    vi.useFakeTimers();
    try {
      markEpicCreatedThisSession("epic-1", "host-x");
      const handle = registerSession("epic-1");
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");

      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await act(async () => {
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");

      act(() => {
        handle.store.setState({
          snapshotFetchError: {
            code: "NOT_FOUND",
            message: "room lookup is unavailable",
            upgradeGuidance: null,
          },
        });
      });
      // Flush the `evaluate` microtask the store subscription queues.
      await act(async () => {
        await Promise.resolve();
      });

      // Neither ejected nor toasted while the grace's first retry is pending.
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
      expect(toastInfo).not.toHaveBeenCalled();
      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });

      expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(1);
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
      expect(toastInfo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ejects a created-this-session epic once every grace retry is spent and 'unavailable' lands again, and has the title lookups that named it read again", async () => {
    vi.useFakeTimers();
    try {
      useAuthStore.getState().setSignedIn(
        {
          userId: "user-1",
          userName: "Test User",
          email: "test@example.com",
          avatarUrl: null,
        },
        { userId: "user-1", username: "test-user" },
        [],
      );
      markEpicCreatedThisSession("epic-1", "host-x");
      const handle = registerSession("epic-1");
      handle.store.setState({ snapshotLoaded: true });
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");
      const unavailableError = {
        code: "NOT_FOUND" as const,
        message: "room lookup is unavailable",
        upgradeGuidance: null,
      };

      const { router, queryClient } = renderCoordinatorAt("/task/epic-1/tab-1");
      const lookupKey = taskReferenceLookupKey(
        TEST_HOST_ID,
        "user-1",
        "epic-1",
      );
      queryClient.setQueryData<GetTaskContextsResponse>(lookupKey, {
        tasks: {
          "epic-1": { status: "found", task: listTaskLight("epic-1") },
        },
      });
      await act(async () => {
        await Promise.resolve();
      });

      // Driven by the PRODUCTION schedule rather than a copy of it: this test
      // asserts "every slot, then eject", and hardcoding the delays here made
      // that claim silently wrong the moment the schedule was resized.
      act(() => {
        handle.store.setState({ snapshotFetchError: unavailableError });
      });
      await act(async () => {
        await Promise.resolve();
      });

      let attempt = 0;
      for (const delay of CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(delay);
        });
        attempt += 1;
        expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(attempt);
        // Still open: a spent slot is not a verdict.
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
        expect(toastInfo).not.toHaveBeenCalled();
        // Simulate the retry itself failing the same way the real reconnect
        // would, so the next slot is taken by a genuine re-ARRIVAL. The
        // arrival is the point: the coordinator arms the next slot on the
        // error TRANSITIONING back in, not on its presence.
        //
        // Cleared explicitly first, and that is what the relocation changed.
        // `snapshotFetchError` is the WORKER's state now, projected to main,
        // and `requestFreshSnapshot` clears it by publishing a change-gated
        // patch. The worker never saw the direct `setState` below, so after the
        // first cycle its own value is already null and it emits nothing for
        // this field - main keeps the error the test wrote, the re-seed is a
        // no-op transition, and the loop stalls one slot short with the third
        // retry never fired. Only the first iteration worked, on a clear the
        // worker still had a reason to publish.
        //
        // Writing both halves here keeps the simulation at ONE layer instead of
        // depending on the worker to supply half of it.
        act(() => {
          handle.store.setState({ snapshotFetchError: null });
        });
        await act(async () => {
          await Promise.resolve();
        });
        act(() => {
          handle.store.setState({ snapshotFetchError: unavailableError });
        });
        await act(async () => {
          await Promise.resolve();
        });
      }

      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(router.state.location.pathname).toBe("/");
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer available"),
        { id: "epic-access:epic-1", cancel: null },
      );
      // No retry beyond the schedule was scheduled - the eject ran instead.
      expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(
        CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS.length,
      );
      // An unavailable room can be a revoke or a delete seen on open: a title
      // read before it no longer stands.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queryClient.getQueryState(lookupKey)?.isInvalidated).toBe(true);
      expect(
        queryClient.getQueryData<GetTaskContextsResponse>(lookupKey)?.tasks,
      ).toEqual({});
      expect(
        taskLossFor(useTaskLossRegister.getState(), "user-1", null, "epic-1")
          ?.loss,
      ).toBe("recheck");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ejects a created-this-session epic immediately on a 'deleted' signal - the grace applies only to 'unavailable'", async () => {
    markEpicCreatedThisSession("epic-1", "host-x");
    const handle = registerSession("epic-1");
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({
      epicDeleted: { deletedByDisplayName: null, deletedByTraycerUserId: null },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith('Task "Epic One" was deleted', {
      id: "epic-access:epic-1",
      cancel: null,
    });
  });

  it("does not grace an epic created outside the create-race window", async () => {
    vi.useFakeTimers();
    try {
      markEpicCreatedThisSession("epic-1", "host-x");
      const handle = registerSession("epic-1");
      handle.store.setState({ snapshotLoaded: true });
      // Freshly built, so this cannot be mistaken for the dirty-replica guard
      // below - the eject here must be explained purely by the window having
      // elapsed.
      handle.store.setState({ isDirty: false, unsyncedQueueSize: 0 });
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");

      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await act(async () => {
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");

      // Past the 2-minute create-race window - a NOT_FOUND now means what it
      // says, so this must NOT get the silent-retry grace the tests above
      // exercise for a genuinely fresh create.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 1);
      });

      act(() => {
        handle.store.setState({
          snapshotFetchError: {
            code: "NOT_FOUND",
            message: "room lookup is unavailable",
            upgradeGuidance: null,
          },
        });
      });
      // Flush the `evaluate` microtask the store subscription queues.
      await act(async () => {
        await Promise.resolve();
      });

      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(router.state.location.pathname).toBe("/");
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer available"),
        { id: "epic-access:epic-1", cancel: null },
      );
      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not grace a replica that holds unsynced work (isDirty)", async () => {
    markEpicCreatedThisSession("epic-1", "host-x");
    const handle = registerSession("epic-1");
    // Explicit, not incidental: a freshly built handle on silent lanes
    // starts clean, so this is what actually exercises the guard rather than
    // some setup side effect.
    handle.store.setState({ isDirty: true, unsyncedQueueSize: 0 });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({
      snapshotFetchError: {
        code: "NOT_FOUND",
        message: "room lookup is unavailable",
        upgradeGuidance: null,
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer available"),
      { id: "epic-access:epic-1", cancel: null },
    );
    expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
  });

  it("does not grace a replica that holds unsynced work (unsyncedQueueSize)", async () => {
    markEpicCreatedThisSession("epic-1", "host-x");
    const handle = registerSession("epic-1");
    handle.store.setState({ isDirty: false, unsyncedQueueSize: 1 });
    seedTabs([{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }], "tab-1");
    const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");

    const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
    );

    handle.store.setState({
      snapshotFetchError: {
        code: "NOT_FOUND",
        message: "room lookup is unavailable",
        upgradeGuidance: null,
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer available"),
      { id: "epic-access:epic-1", cancel: null },
    );
    expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
  });

  it("closes instead of rebuilding when local work appears while a grace retry is pending", async () => {
    vi.useFakeTimers();
    try {
      markEpicCreatedThisSession("epic-1", "host-x");
      const handle = registerSession("epic-1");
      handle.store.setState({ isDirty: false, unsyncedQueueSize: 0 });
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");

      const { router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await act(async () => {
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");

      // Schedules the first grace retry (clean handle, inside the window).
      act(() => {
        handle.store.setState({
          snapshotFetchError: {
            code: "NOT_FOUND",
            message: "room lookup is unavailable",
            upgradeGuidance: null,
          },
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-1"]);
      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();

      // Local work appears while that retry is still pending on its timer.
      act(() => {
        handle.store.setState({ isDirty: true });
      });

      // Advance past the first grace delay - the timer's re-check must see
      // the now-dirty state and hand the verdict to the ordinary close
      // instead of calling the destructive `requestFreshSnapshot`.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });

      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(router.state.location.pathname).toBe("/");
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer available"),
        { id: "epic-access:epic-1", cancel: null },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  describe("FORBIDDEN recovery", () => {
    async function openForbiddenEpic(workState: {
      isDirty: boolean;
      unsyncedQueueSize: number;
      retainDirtyPredecessor?: boolean;
    }) {
      const registry = __getOpenEpicRegistryForTests();
      const predecessor = registerSession("epic-1");
      let handle = predecessor;
      if (workState.retainDirtyPredecessor === true) {
        predecessor.store.setState({ isDirty: true, unsyncedQueueSize: 1 });
        const successor = openStoreForTest({
          epicId: "epic-1",
          userId: null,
          factories: silentLaneFactories(),
          writeCommand: null,
        });
        expect(
          registry.replaceMounted("epic-1", predecessor, successor, {
            hostStamp: TEST_HOST_ID,
            ownerIdentityKey: "owner-1",
          }),
        ).toBe(true);
        handle = successor;
      } else {
        handle.store.setState({
          isDirty: workState.isDirty,
          unsyncedQueueSize: workState.unsyncedQueueSize,
        });
      }
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");
      const { queryClient, router } = renderCoordinatorAt("/task/epic-1/tab-1");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/task/epic-1/tab-1"),
      );
      act(() => {
        handle.store.setState({ snapshotFetchError: FORBIDDEN_ERROR });
      });
      // Flush the coordinator's store subscription.
      await act(async () => {
        await Promise.resolve();
      });
      return { queryClient, requestFreshSnapshotSpy, handle, registry };
    }

    it("re-opens the session once when the epic's chat-records read succeeds after failing", async () => {
      const lanes = createLaneSessionDriver({
        unaries: absentLaneUnaries(),
        onLanesOpened: null,
      });
      signInTestUser();
      // The computer stays mounted while the separate pool verdict is pending.
      const redirect = vi
        .spyOn(getEpicSessionController(), "redirectTeamRefusal")
        .mockReturnValue("checking");
      onTestFinished(() => redirect.mockRestore());
      const handle = openStoreForTestAtHost(
        {
          epicId: "epic-1",
          userId: "user-1",
          writeCommand: null,
          factories: lanes.factories,
        },
        TEST_HOST_ID,
      );
      __getOpenEpicRegistryForTests().acquire("epic-1", () => handle);
      seedTabs(
        [{ tabId: "tab-1", epicId: "epic-1", name: "Epic One" }],
        "tab-1",
      );
      const { queryClient } = renderCoordinatorAt("/epics/epic-1/tab-1");
      const requestFreshSnapshotSpy = vi.spyOn(handle, "requestFreshSnapshot");
      await act(async () => {
        lanes.serve(laneTask({ permissionRole: "editor" }));
        await handle.flush();
      });
      expect(handle.store.getState().permissionRole).toBe("editor");
      const initial = lanes.statusCallbacks();
      await act(async () => {
        initial.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "FORBIDDEN",
              retryable: false,
              reason: "Task context is unavailable or not authorized",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
        await handle.flush();
      });
      expect(handle.store.getState()).toMatchObject({
        accessLost: true,
        snapshotFetchError: { code: "FORBIDDEN" },
      });
      await act(async () => {
        await failChatRecordsRead(queryClient, "epic-1");
      });
      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
      await act(async () => {
        await succeedChatRecordsRead(queryClient, "epic-1");
      });
      // Flush the microtask the coordinator defers the re-open to.
      await act(async () => {
        await Promise.resolve();
      });

      expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(1);

      await handle.flush();
      expect(lanes.statusCallbacks()).not.toBe(initial);
      await act(async () => {
        lanes.serve(laneTask({ permissionRole: "editor" }));
        await handle.flush();
      });
      expect(handle.store.getState()).toMatchObject({
        accessLost: false,
        permissionRole: "editor",
        snapshotFetchError: null,
      });
      // The watch disarmed on that first recovery: a later fail-then-succeed
      // cycle does not re-open again.
      await act(async () => {
        await failChatRecordsRead(queryClient, "epic-1");
        await succeedChatRecordsRead(queryClient, "epic-1");
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(1);
    });

    it("does not re-open when the read succeeds without having failed since the error landed", async () => {
      const { queryClient, requestFreshSnapshotSpy } = await openForbiddenEpic({
        isDirty: false,
        unsyncedQueueSize: 0,
      });

      await act(async () => {
        await succeedChatRecordsRead(queryClient, "epic-1");
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
    });

    it("does not re-open a replica that holds unsynced work", async () => {
      const { queryClient, requestFreshSnapshotSpy } = await openForbiddenEpic({
        isDirty: true,
        unsyncedQueueSize: 0,
      });

      await act(async () => {
        await failChatRecordsRead(queryClient, "epic-1");
        await succeedChatRecordsRead(queryClient, "epic-1");
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
    });

    it("re-opens a live-clean successor while keeping its retained dirty predecessor", async () => {
      const { queryClient, requestFreshSnapshotSpy, handle, registry } =
        await openForbiddenEpic({
          isDirty: false,
          unsyncedQueueSize: 0,
          retainDirtyPredecessor: true,
        });

      expect(registry.retainedCountForTests("epic-1")).toBe(1);
      expect(handle.store.getState()).toMatchObject({
        isDirty: true,
        retainedUnsyncedEdits: { liveIsDirty: false },
      });
      expect(registry.hasUnsyncedEdits("epic-1")).toBe(true);

      await act(async () => {
        await failChatRecordsRead(queryClient, "epic-1");
      });
      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
      await act(async () => {
        await succeedChatRecordsRead(queryClient, "epic-1");
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(requestFreshSnapshotSpy).toHaveBeenCalledTimes(1);
      expect(registry.retainedCountForTests("epic-1")).toBe(1);
      expect(registry.hasUnsyncedEdits("epic-1")).toBe(true);
      expect(registry.peek("epic-1")).toBe(handle);
    });

    it("does not re-open on another epic's chat-records recovery", async () => {
      const { queryClient, requestFreshSnapshotSpy } = await openForbiddenEpic({
        isDirty: false,
        unsyncedQueueSize: 0,
      });

      await act(async () => {
        await failChatRecordsRead(queryClient, "epic-2");
        await succeedChatRecordsRead(queryClient, "epic-2");
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(requestFreshSnapshotSpy).not.toHaveBeenCalled();
    });
  });
});

function dispatchDeletedEpicStorageEvent(
  userId: string,
  epicIds: ReadonlyArray<string>,
  epicTitlesById: Readonly<Record<string, string>>,
  sequence: number,
): void {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: DELETED_EPIC_NOTIFICATION_STORAGE_KEY,
      newValue: JSON.stringify({
        type: "epic-deleted",
        version: 1,
        originId: "other-window",
        sequence,
        createdAt: Date.now(),
        hostId: "host-source",
        userId,
        epicIds,
        epicTitlesById,
      }),
    }),
  );
}

function dispatchScopedDeletedEpicStorageEvent(notice: {
  readonly hostId: string;
  readonly epicIds: ReadonlyArray<string>;
  readonly hostScopedEpicIds: ReadonlyArray<string>;
  readonly sequence: number;
}): void {
  // As the deleting window publishes it: the whole batch as version 2, then
  // the account-wide ids as a version 1 tagged with the same batch, for
  // windows that predate version 2 (this window skips it).
  const hostScoped = new Set(notice.hostScopedEpicIds);
  const batchId = `other-window:batch:${String(notice.sequence)}`;
  const common = {
    type: "epic-deleted",
    originId: "other-window",
    createdAt: Date.now(),
    hostId: notice.hostId,
    userId: "user-1",
    batchId,
    epicTitlesById: {},
  };
  const accountWideIds = notice.epicIds.filter((id) => !hostScoped.has(id));
  const messages = [
    {
      ...common,
      version: 2,
      sequence: notice.sequence,
      epicIds: notice.epicIds,
      hostScopedEpicIds: [...hostScoped],
    },
    ...(accountWideIds.length > 0
      ? [
          {
            ...common,
            version: 1,
            sequence: notice.sequence + 1000,
            epicIds: accountWideIds,
          },
        ]
      : []),
  ];
  for (const message of messages) {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: DELETED_EPIC_NOTIFICATION_STORAGE_KEY,
        newValue: JSON.stringify(message),
      }),
    );
  }
}

function taskLight(id: string, title: string, repo: string): TaskLight {
  const [owner, repoName] = repo.split("/");
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
        updatedAt: Date.parse("2026-04-22T11:00:00.000Z"),
        createdBy: "user-1",
        version: "1.0.0",
      },
      permission: null,
      repos: [
        {
          task: { taskId: id, taskType: "epic" },
          repoIdentifier: {
            owner,
            repo: repoName,
          },
          createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
          createdBy: "user-1",
        },
      ],
      workspaces: [],
      roomInfo: null,
    },
  };
}

function listTaskLight(epicId: string): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: "Epic One",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user-1",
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
