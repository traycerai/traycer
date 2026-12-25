import "fake-indexeddb/auto";
import { createIndexedDbViewReplicaBackend } from "@traycer-clients/shared/view-replica/indexeddb-backend";
import { ViewReplicaStore } from "@traycer-clients/shared/view-replica/store";
import {
  historyReplicaAddress,
  historyReplicaService,
} from "@/lib/view-replica/history-replica";
import {
  VIEW_REPLICA_DB_NAME,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { removeDeletedEpicsFromCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  buildHistoryItemsFromTasks,
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  EMPTY_LOCAL_HOMED_TASK_IDS,
} from "@/components/home/data/home-page.data";
import { preservedCloudLocalHistoryRow } from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  USER_ID,
  TEAM_HOST_ID,
  PERSONAL_HOST_ID,
  emptyLocalHistory,
  mountServingPeer,
  makeWrapper,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  settledPoolHistoryPage,
  renderHistoryPanel,
  renderHistoryPanelWithSearch,
  CONTEXT_CLOUD_ROW_ID,
  CONTEXT_LOCAL_ROW_ID,
  CONTEXT_HISTORY_BRANCH,
  targetedPinWriteError,
  contextHistoryMessenger,
  expectTeamContextLookups,
  waitForDeleteConfirmationReady,
  expectHistorySearchQuery,
  invokeHistoryLoader,
  type Deferred,
  deferred,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  type GetTaskContextsResponse,
  listTasksRequestSchema,
  setEpicPinnedRequestSchema,
  type ListTasksResponse,
  type SetEpicPinnedResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { parseHistorySearch } from "@/lib/history-search";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import {
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { getCloudEpicTasksClient } from "@/lib/cloud-epic-tasks-query/client-registry";
import { toast } from "sonner";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys";
import * as rowPeer from "@/lib/history-composition/history-row-peer";
import {
  type TaskContextScenarioAt14,
  computerCloudDeleteSuccess,
  computerDeleteOutcomes,
  computerLocalDeleteSuccess,
  computerWorktreePageAt17,
  directHistoryGrant,
  computerPinAcknowledgementAt11,
  poolPinAcknowledgementAt11,
  poolListedTaskAt16,
  poolListedTaskAt17,
  settledPoolTailPageAt16,
  settledComputerCloudPageAt16,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { observeOwnHistoryRecordChange } from "@/hooks/home/use-optimistic-activity-history-items";
import { startSelectingTasks } from "@/components/epics/__tests__/history-more-menu";

/** A pool-served History whose `epic.listTasks` replies the test releases. */
async function heldHistoryList() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  let reply = deferred<ListTasksResponse>();
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => "history-search-spinner",
    handlers: {
      "epic.listTasks": () => reply.promise,
      "epic.localHistory.read": () => emptyLocalHistory,
    },
  });
  const binding = await makeBinding(
    queryClient,
    messenger,
    TEAM_HOST_ID,
    undefined,
  );
  for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
  await mountServingPeer(
    { kind: "computer", hostId: TEAM_HOST_ID },
    [],
    TEAM_HOST_ID,
  );
  const listReads = () =>
    messenger.calls.filter((call) => call.method === "epic.listTasks").length;
  const release = () =>
    reply.resolve(
      settledPoolHistoryPage(
        [serverHistoryTaskLight("listed", null, directOwnerPermission())],
        false,
        undefined,
      ),
    );
  const refreshBusy = () =>
    screen.getByTestId("epics-list-refresh").getAttribute("aria-busy");
  // Returns once the panel itself shows the read, so that an absent search
  // spinner is not just a render that has yet to happen.
  const startBackgroundRead = async (): Promise<void> => {
    // History shows that the list is being read on this menu's Refresh item.
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), {
      key: "Enter",
    });
    await screen.findByTestId("epics-list-refresh");
    const readsBefore = listReads();
    reply = deferred<ListTasksResponse>();
    act(() => {
      void queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() => {
      expect(listReads()).toBeGreaterThan(readsBefore);
      expect(refreshBusy()).toBe("true");
    });
  };
  const finishRead = async (): Promise<void> => {
    act(release);
    await waitFor(() => expect(refreshBusy()).toBe("false"));
  };
  return {
    queryClient,
    binding,
    listReads,
    release,
    startBackgroundRead,
    finishRead,
  };
}

describe("History routes its loader, hook, and retained pages through one answering peer", () => {
  const poolOwner = (id: string, userId: string) =>
    poolListedTaskAt16({
      id,
      title: id,
      grant: directHistoryGrant("owner", userId),
      pinned: false,
      updatedAt: 1,
    });

  describe("search spinner", () => {
    const searchSpinner = () =>
      screen.queryByTestId("epics-list-search-spinner");

    // These panels save the page they list, and a later test reads saved pages.
    afterEach(async () => {
      cleanup();
      await viewReplicaStore.evict({ kind: "identity-retired" });
    });

    it("shows no search spinner while the list is re-read with nothing typed", async () => {
      const history = await heldHistoryList();
      renderHistoryPanel(history.queryClient, history.binding);
      await waitFor(() => expect(history.listReads()).toBeGreaterThan(0));
      act(history.release);
      await screen.findByText("listed");

      await history.startBackgroundRead();

      expect(searchSpinner()).toBeNull();
      await history.finishRead();
    });

    it("shows the search spinner until a query is first answered, not while it is re-read", async () => {
      const history = await heldHistoryList();
      renderHistoryPanelWithSearch(
        history.queryClient,
        history.binding,
        parseHistorySearch({ historyQuery: "listed" }),
      );
      await waitFor(() => expect(history.listReads()).toBeGreaterThan(0));
      expect(
        await screen.findByTestId("epics-list-search-spinner"),
      ).toBeTruthy();
      act(history.release);
      await waitFor(() => expect(searchSpinner()).toBeNull());

      await history.startBackgroundRead();

      expect(searchSpinner()).toBeNull();
      await history.finishRead();
    });
  });

  it("keeps only the previous pool owner's pending row when offline History settles", async () => {
    const owner = poolOwner("owned", USER_ID);
    expect(owner).not.toHaveProperty("home");
    const previous = new ViewReplicaStore(
      createIndexedDbViewReplicaBackend(
        () => globalThis.indexedDB,
        VIEW_REPLICA_DB_NAME,
      ),
    );
    await previous.warm(USER_ID);
    const address = historyReplicaAddress(
      USER_ID,
      POOL_HOST_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (!address) throw new Error("Missing replica address");
    previous.write(
      historyReplicaService,
      address,
      settledPoolHistoryPage(
        [owner, poolOwner("removed", USER_ID), poolOwner("wrong", "different")],
        false,
        undefined,
      ),
      { observedAt: 100, sourceGeneration: null },
    );
    await previous.drain();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "offline-replica",
      handlers: {
        "epic.localHistory.read": () => ({
          ...emptyLocalHistory,
          tombstonedEpicIds: ["removed"],
          syncPendingTaskIds: ["owned", "wrong", "removed", "unknown"],
        }),
      },
    });
    const binding = await makeBinding(
      client,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
      recordNegotiatedHostManifest(hostId, {
        "epic.listTasks": { major: 1, minor: 12 },
        "epic.localHistory.read": { major: 1, minor: 1 },
      });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    useAuthStore.setState({ status: "unverified" });
    await viewReplicaStore.warm(USER_ID);
    const { result, unmount } = renderHook(
      () => useCloudEpicTasksQuery(undefined, { enabled: true }),
      { wrapper: makeWrapper(client, binding) },
    );
    try {
      await waitFor(() => {
        expect(result.current.query.isSuccess).toBe(true);
        expect(result.current.firstPage?.completeness?.cloudPage).toBe(
          "unavailable",
        );
        expect(result.current.tasks.map((t) => t.epic?.light?.id)).toEqual([
          "owned",
        ]);
      });
      const [item] = buildHistoryItemsFromTasks(
        result.current.tasks,
        1,
        USER_ID,
        EMPTY_LOCAL_HOMED_TASK_IDS,
      );
      expect(item).toMatchObject({
        permissionRole: "owner",
        listedByPeerId: POOL_HOST_ID,
        isLocalHome: false,
        syncPending: true,
      });
      expect(canEditHistoryItemTitle(item, false)).toBe(false);
      expect(canDeleteHistoryItem(item, false)).toBe(false);
    } finally {
      unmount();
      await viewReplicaStore.evict({ kind: "identity-retired" });
    }
  });

  it("keeps a stale computer contribution behind the account delete and retains a real orphan", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const stale = { ...poolOwner("gone", USER_ID), home: "cloud" as const };
    const orphan = preservedCloudLocalHistoryRow("orphan", "Orphan", 100, 1);
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "stale-contribution",
      handlers: {
        "epic.listTasks": () =>
          settledPoolHistoryPage(
            [poolOwner("gone", USER_ID)],
            false,
            undefined,
          ),
        "epic.localHistory.read": () => ({
          ...emptyLocalHistory,
          localRows: "present" as const,
          preservedRows: [stale, orphan],
          syncPendingTaskIds: ["gone"],
        }),
      },
    });
    const binding = await makeBinding(
      client,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
      recordNegotiatedHostManifest(hostId, {
        "epic.listTasks": { major: 1, minor: 12 },
        "epic.localHistory.read": { major: 1, minor: 1 },
      });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const { result } = renderHook(
      () => useCloudEpicTasksQuery(undefined, { enabled: true }),
      { wrapper: makeWrapper(client, binding) },
    );
    await waitFor(() =>
      expect(
        result.current.tasks.find((t) => t.epic?.light?.id === "gone")
          ?.syncPending,
      ).toBe(true),
    );
    act(() =>
      removeDeletedEpicsFromCloudTaskCaches(
        client,
        { hostId: null, userId: USER_ID },
        ["gone", "orphan"],
      ),
    );
    await waitFor(() =>
      expect(result.current.tasks.map((t) => t.epic?.light?.id)).toEqual([
        "orphan",
      ]),
    );
    expect(result.current.tasks[0]?.preservation).toBe("orphaned-local-edits");
  });

  it("uses one pool first-page request for the actual route loader and mounted History hook", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-loader-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "pool-page",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );

    invokeHistoryLoader(queryClient, binding.hostClient, TEAM_HOST_ID);
    await waitFor(() => {
      expect(
        messenger.calls.filter((call) => call.method === "epic.listTasks"),
      ).toHaveLength(1);
    });
    expect(getCloudEpicTasksClient(POOL_HOST_ID)).not.toBeNull();
    expect(getCloudEpicTasksClient(TEAM_HOST_ID)).toBeNull();
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.listTasks")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);

    const rendered = renderHook(
      () => useCloudEpicTasksQuery(undefined, { enabled: true }),
      { wrapper: makeWrapper(queryClient, binding) },
    );
    await waitFor(() => {
      expect(rendered.result.current.query.isSuccess).toBe(true);
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.listTasks")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);
  });

  it("ends Select All when a pool cursor is pending as the serving computer changes", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const poolCursor = deferred<ListTasksResponse>();
    const poolCursorStarted = deferred<void>();
    let firstPageCount = 0;
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-select-all-request",
      handlers: {
        "epic.listTasks": (
          params,
        ): ListTasksResponse | Promise<ListTasksResponse> => {
          if (params.cursor === "pool-cursor") {
            poolCursorStarted.resolve();
            return poolCursor.promise;
          }
          if (params.cursor !== undefined) {
            return settledPoolTailPageAt16(
              [
                serverHistoryTaskLight(
                  "crossed-peer-tail",
                  null,
                  directOwnerPermission(),
                ),
              ],
              { hasMore: false, nextCursor: undefined },
            );
          }
          firstPageCount += 1;
          return firstPageCount === 1
            ? settledPoolHistoryPage(
                [
                  serverHistoryTaskLight(
                    "pool-first",
                    null,
                    directOwnerPermission(),
                  ),
                ],
                true,
                "pool-cursor",
              )
            : settledPoolHistoryPage(
                [
                  serverHistoryTaskLight(
                    "computer-first",
                    null,
                    directOwnerPermission(),
                  ),
                ],
                false,
                undefined,
              );
        },
        "epic.localHistory.read": () => emptyLocalHistory,
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    const authority = await mountServingPeer(
      { kind: "pool" },
      [PERSONAL_HOST_ID],
      null,
    );

    const rendered = renderHook(
      () => useCloudEpicTasksQuery(undefined, { enabled: true }),
      { wrapper: makeWrapper(queryClient, binding) },
    );
    await waitFor(() => {
      expect(rendered.result.current.hasNextPage).toBe(true);
      expect(rendered.result.current.query.isFetching).toBe(false);
    });
    const poolIdentity = cloudEpicTasksPageIdentity(
      POOL_HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const allPages = rendered.result.current.fetchAllPages(
      new AbortController().signal,
    );
    await act(async () => poolCursorStarted.promise);
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.listTasks")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          cursor: listTasksRequestSchema.parse(call.params).cursor,
        })),
    ).toEqual([
      { hostId: POOL_HOST_ID, cursor: undefined },
      { hostId: POOL_HOST_ID, cursor: "pool-cursor" },
    ]);

    act(() => {
      expect(authority.connectComputer(PERSONAL_HOST_ID).servingPeer).toEqual({
        kind: "computer",
        hostId: PERSONAL_HOST_ID,
      });
    });
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) =>
            call.method === "epic.listTasks" &&
            call.authority.endpoint.hostId === PERSONAL_HOST_ID &&
            listTasksRequestSchema.parse(call.params).cursor === undefined,
        ),
      ).toHaveLength(1);
    });
    await act(async () => {
      poolCursor.resolve(
        settledPoolTailPageAt16(
          [
            serverHistoryTaskLight(
              "pool-cursor-tail",
              null,
              directOwnerPermission(),
            ),
          ],
          { hasMore: true, nextCursor: "pool-next-cursor" },
        ),
      );
      await allPages;
    });

    const cursorRequests = messenger.calls
      .filter(
        (call) =>
          call.method === "epic.listTasks" &&
          listTasksRequestSchema.parse(call.params).cursor !== undefined,
      )
      .map((call) => ({
        hostId: call.authority.endpoint.hostId,
        cursor: listTasksRequestSchema.parse(call.params).cursor,
      }));
    expect({
      cursorRequests,
      poolPages:
        useCloudEpicTasksPagesStore.getState().pagesByIdentity[poolIdentity] ??
        [],
      allPagesResolved: await allPages,
    }).toEqual({
      cursorRequests: [{ hostId: POOL_HOST_ID, cursor: "pool-cursor" }],
      poolPages: [],
      allPagesResolved: null,
    });
  });

  it("pins a pool-listed History row through the pool while a team computer serves the window", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    let pinned = false;
    const pinReplies: Array<Deferred<SetEpicPinnedResponse>> = [];
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-pool-pin-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              poolListedTaskAt16({
                id: "pool-history-row",
                title: "pool-history-row",
                grant: directOwnerPermission(),
                pinned,
                updatedAt: 1,
              }),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
        "epic.setPinned": (params) => {
          expect(params.epicId).toBe("pool-history-row");
          pinned = params.pinned;
          const response = deferred<SetEpicPinnedResponse>();
          pinReplies.push(response);
          return response.promise;
        },
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.setPinned": { major: 1, minor: 1 },
    });
    const authority = await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanel(queryClient, binding);

    const pin = await screen.findByTestId("epics-list-row-pin");
    const pageIdentity = cloudEpicTasksPageIdentity(
      POOL_HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const pageGenerations =
      useCloudEpicTasksPagesStore.getState().generationByIdentity;
    expect(pageGenerations).toHaveProperty(pageIdentity);
    const pageGeneration = pageGenerations[pageIdentity];
    const retainedPage = {
      tasks: [
        poolListedTaskAt16({
          id: "pool-history-row",
          title: "pool-history-row",
          grant: directOwnerPermission(),
          pinned,
          updatedAt: 1,
        }),
      ],
      hasMore: false,
    };
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(pageIdentity, pageGeneration, retainedPage);
    const pageQueryKey = cloudEpicTasksQueryKey(
      POOL_HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    fireEvent.click(pin);
    await waitFor(() => {
      expect(pin.getAttribute("aria-pressed")).toBe("true");
      expect(
        queryClient
          .getQueryData<ListTasksResponse>(pageQueryKey)
          ?.tasks.find((task) => task.epic?.light?.id === "pool-history-row")
          ?.pinned,
      ).toBe(true);
      expect(
        useCloudEpicTasksPagesStore.getState().pagesByIdentity[
          pageIdentity
        ]?.[0].tasks[0]?.pinned,
      ).toBe(true);
      expect(pinReplies).toHaveLength(1);
    });
    const pinReply = pinReplies[0];
    await act(() => {
      pinReply.resolve(poolPinAcknowledgementAt11(true));
      return pinReply.promise.then(() => undefined);
    });
    await waitFor(() => {
      const mutations = queryClient
        .getMutationCache()
        .getAll()
        .filter((entry) => entry.options.mutationKey?.[0] === "epic.setPinned");
      expect(mutations.at(-1)?.state.status).toBe("success");
    });

    const nextPageGenerations =
      useCloudEpicTasksPagesStore.getState().generationByIdentity;
    expect(nextPageGenerations).toHaveProperty(pageIdentity);
    const nextGeneration = nextPageGenerations[pageIdentity];
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(pageIdentity, nextGeneration, retainedPage);
    fireEvent.click(pin);
    await waitFor(() => {
      expect(pin.getAttribute("aria-pressed")).toBe("false");
      expect(
        queryClient
          .getQueryData<ListTasksResponse>(pageQueryKey)
          ?.tasks.find((task) => task.epic?.light?.id === "pool-history-row")
          ?.pinned,
      ).toBe(false);
      expect(
        useCloudEpicTasksPagesStore.getState().pagesByIdentity[
          pageIdentity
        ]?.[0].tasks[0]?.pinned,
      ).toBe(false);
      expect(pinReplies).toHaveLength(2);
    });
    const unpinReply = pinReplies[1];
    await act(() => {
      unpinReply.resolve(poolPinAcknowledgementAt11(false));
      return unpinReply.promise.then(() => undefined);
    });
    expect(
      messenger.calls
        .filter((entry) => entry.method === "epic.setPinned")
        .map((entry) => ({
          hostId: entry.authority.endpoint.hostId,
          pinned: setEpicPinnedRequestSchema.parse(entry.params).pinned,
        })),
    ).toEqual([
      { hostId: POOL_HOST_ID, pinned: true },
      { hostId: POOL_HOST_ID, pinned: false },
    ]);

    const stalePin = screen.getByTestId("epics-list-row-pin");
    const scopeMatches = vi.spyOn(rowPeer, "historyActionScopeMatches");
    act(() => {
      expect(authority.publishFleet([], null).servingPeer).toEqual({
        kind: "pool",
      });
      expect(stalePin.isConnected).toBe(true);
      scopeMatches.mockClear();
      fireEvent.click(stalePin);
      expect(scopeMatches).toHaveReturnedWith(false);
    });
    expect(
      messenger.calls.filter((entry) => entry.method === "epic.setPinned"),
    ).toHaveLength(2);
  });

  it.each([
    ["E_IDEMPOTENCY_OUTCOME_UNKNOWN", true],
    ["E_IDEMPOTENCY_OUTCOME_UNKNOWN", false],
    ["E_WRITE_NOT_STARTED", true],
  ] as const)(
    "keeps pool History %s outcome distinct when setting pinned=%s",
    async (wireCode, targetPinned) => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      let pinned = !targetPinned;
      let pageReads = 0;
      const requestId = "history-pool-pin-lost-reply";
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => requestId,
        handlers: {
          "epic.listTasks": (): ListTasksResponse => {
            pageReads++;
            return settledPoolHistoryPage(
              [
                poolListedTaskAt16({
                  id: "pool-pin-lost-reply-row",
                  title: "pool-pin-lost-reply-row",
                  grant: directOwnerPermission(),
                  pinned,
                  updatedAt: 1,
                }),
              ],
              false,
              undefined,
            );
          },
          "epic.localHistory.read": () => emptyLocalHistory,
          "epic.setPinned": ({ pinned: nextPinned }) => {
            expect(nextPinned).toBe(targetPinned);
            if (wireCode === "E_WRITE_NOT_STARTED")
              throw targetedPinWriteError(requestId, wireCode);
            pinned = nextPinned;
            throw targetedPinWriteError(requestId, wireCode);
          },
        },
      });
      const binding = await makeBinding(
        queryClient,
        messenger,
        null,
        undefined,
      );
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
        "epic.setPinned": { major: 1, minor: 1 },
      });
      await mountServingPeer({ kind: "pool" }, [], null);
      const noticesBefore = toast.getToasts().length;
      const error = vi.spyOn(toast, "error");
      renderHistoryPanel(queryClient, binding);
      const pin = await screen.findByTestId("epics-list-row-pin");
      fireEvent.click(pin);

      await waitFor(() => {
        expect(
          queryClient
            .getMutationCache()
            .find({ mutationKey: ["epic.setPinned"] })?.state.status,
        ).toBe("error");
        const unknown = wireCode === "E_IDEMPOTENCY_OUTCOME_UNKNOWN";
        if (unknown) expect(pageReads).toBeGreaterThan(1);
        else expect(pageReads).toBe(1);
        expect(pin.getAttribute("aria-pressed")).toBe(
          String(unknown ? targetPinned : !targetPinned),
        );
        expect(
          queryClient.getQueryData<ListTasksResponse>(
            cloudEpicTasksQueryKey(
              POOL_HOST_ID,
              USER_ID,
              LIST_CLOUD_TASKS_REQUEST,
            ),
          )?.tasks[0]?.pinned,
        ).toBe(unknown ? targetPinned : !targetPinned);
        expect(
          toast
            .getToasts()
            .slice(noticesBefore)
            .filter(
              (entry) =>
                "title" in entry &&
                entry.title ===
                  (unknown ? HOST_UNKNOWN_OUTCOME_NOTICE : undefined),
            ),
        ).toHaveLength(unknown ? 1 : 0);
      });
      const unknown = wireCode === "E_IDEMPOTENCY_OUTCOME_UNKNOWN";
      expect(error).toHaveBeenCalledTimes(unknown ? 0 : 1);
      if (!unknown)
        expect(error).toHaveBeenCalledWith("Couldn't update pinned task.");
      expect(
        messenger.calls
          .filter((call) => call.method === "epic.setPinned")
          .map((call) => ({
            hostId: call.authority.endpoint.hostId,
            params: setEpicPinnedRequestSchema.parse(call.params),
          })),
      ).toEqual([
        {
          hostId: POOL_HOST_ID,
          params: { epicId: "pool-pin-lost-reply-row", pinned: targetPinned },
        },
      ]);
    },
  );

  it("routes Recent activity from a pool page to a personal computer without a list method", async () => {
    const id = "recent-activity-only";
    let deleted = false;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-recent-activity",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage([], false, undefined),
        "epic.localHistory.read": () => emptyLocalHistory,
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.getTaskContexts": ({ taskIds }): GetTaskContextsResponse => {
          const scenarios = taskIds.map((taskId): TaskContextScenarioAt14 => {
            if (taskId !== id) return { kind: "indeterminate", taskId };
            if (deleted) return { kind: "confirmed-absent", taskId };
            return {
              kind: "cloud-found",
              taskId,
              title: taskId,
              grant: directOwnerPermission(),
              recentAt: 10,
              pinned: false,
            };
          });
          return taskContextsAt14(taskIds, scenarios);
        },
        "epic.setPinned": ({ pinned }) =>
          computerPinAcknowledgementAt11(pinned, "cloud"),
        "epic.batchDelete": ({ ids }) => {
          deleted = ids.includes(id);
          return computerDeleteOutcomes(ids, []);
        },
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.setPinned": { major: 1, minor: 1 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: PERSONAL_HOST_ID },
      [],
      null,
    );
    renderHistoryPanel(queryClient, binding);
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.listTasks")
          ?.authority.endpoint.hostId,
      ).toBe(POOL_HOST_ID);
    });
    act(() => observeOwnHistoryRecordChange(USER_ID, id, Date.now()));
    const pin = await screen.findByTestId("epics-list-row-pin");
    expect(screen.getByText(id)).toBeTruthy();
    expect(
      messenger.calls.find((call) => call.method === "epic.getTaskContexts"),
    ).toMatchObject({
      authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
      params: { taskIds: [id] },
    });
    fireEvent.click(pin);
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.setPinned"),
      ).toMatchObject({
        authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
        params: { epicId: id, pinned: true },
      });
    });
    await startSelectingTasks();
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.batchDelete"),
      ).toMatchObject({
        authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
        params: { ids: [id] },
      });
    });
  });

  it.each([
    { order: "pool page before local context", contextFirst: false },
    { order: "local context before pool page", contextFirst: true },
  ])(
    "keeps affirmative Recent home evidence when the pool page catches up ($order)",
    async ({ contextFirst }) => {
      const id = `recent-home-catchup-${contextFirst ? "context" : "page"}`;
      const activityAt = Date.now();
      const poolCatchup = deferred<ListTasksResponse>();
      const poolCatchupStarted = deferred<void>();
      const localContext = deferred<GetTaskContextsResponse>();
      const localContextStarted = deferred<void>();
      let catchupEnabled = false;
      let localContextTaskIds: ReadonlyArray<string> = [];
      const resolvedLocalContext = (): GetTaskContextsResponse =>
        taskContextsAt14(
          localContextTaskIds,
          localContextTaskIds.map((taskId) =>
            taskId === id
              ? {
                  kind: "local-home-found" as const,
                  taskId,
                  title: id,
                  userId: USER_ID,
                  recentAt: activityAt,
                  pinned: false,
                }
              : { kind: "indeterminate" as const, taskId },
          ),
        );
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => `history-recent-home-catchup-${id}`,
        handlers: {
          "epic.listTasks": ():
            | ListTasksResponse
            | Promise<ListTasksResponse> => {
            if (!catchupEnabled)
              return settledPoolHistoryPage([], false, undefined);
            poolCatchupStarted.resolve();
            return poolCatchup.promise;
          },
          "epic.localHistory.read": () => emptyLocalHistory,
          "epic.getTaskContexts": ({
            taskIds,
          }): Promise<GetTaskContextsResponse> => {
            if (taskIds.includes(id)) {
              localContextTaskIds = taskIds;
              localContextStarted.resolve();
              return localContext.promise;
            }
            return Promise.resolve(
              taskContextsAt14(
                taskIds,
                taskIds.map((taskId) => ({ kind: "indeterminate", taskId })),
              ),
            );
          },
          "epic.setPinned": ({ pinned }) =>
            computerPinAcknowledgementAt11(pinned, "local"),
          "epic.batchDelete": ({ ids }) => computerLocalDeleteSuccess(ids),
          "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        },
      });
      const binding = await makeBinding(
        queryClient,
        messenger,
        null,
        undefined,
      );
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
      });
      recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
        "epic.getTaskContexts": { major: 1, minor: 5 },
        "epic.localHistory.read": { major: 1, minor: 0 },
        "epic.setPinned": { major: 1, minor: 1 },
        "epic.batchDelete": { major: 1, minor: 1 },
        "worktree.listAllForHost": { major: 1, minor: 7 },
      });
      await mountServingPeer(
        { kind: "computer", hostId: PERSONAL_HOST_ID },
        [],
        null,
      );
      renderHistoryPanel(queryClient, binding);

      const pageQueryKey = cloudEpicTasksQueryKey(
        POOL_HOST_ID,
        USER_ID,
        LIST_CLOUD_TASKS_REQUEST,
      );
      await waitFor(() => {
        expect(queryClient.getQueryState(pageQueryKey)?.status).toBe("success");
      });
      expect(
        messenger.calls.find((call) => call.method === "epic.listTasks")
          ?.authority.endpoint.hostId,
      ).toBe(POOL_HOST_ID);

      act(() => observeOwnHistoryRecordChange(USER_ID, id, activityAt));
      await localContextStarted.promise;
      if (contextFirst) {
        localContext.resolve(resolvedLocalContext());
        await screen.findByText(id);
      }

      catchupEnabled = true;
      await act(async () => {
        const refetch = queryClient.refetchQueries({ queryKey: pageQueryKey });
        await poolCatchupStarted.promise;
        poolCatchup.resolve(
          settledPoolHistoryPage(
            [
              poolListedTaskAt17({
                id,
                title: id,
                grant: directHistoryGrant("owner", USER_ID),
                pinned: false,
                recentAt: activityAt,
                updatedAt: activityAt,
              }),
            ],
            false,
            undefined,
          ),
        );
        await refetch;
      });
      if (!contextFirst) {
        localContext.resolve(resolvedLocalContext());
      }

      await waitFor(() => {
        expect(
          queryClient.getQueryData<ListTasksResponse>(pageQueryKey),
        ).toMatchObject({
          tasks: [{ epic: { light: { id } }, recentAt: activityAt }],
        });
      });
      await screen.findByText(id);
      const pin = await screen.findByRole("button", {
        name: `Pin ${id} to top`,
      });
      fireEvent.click(pin);
      await waitFor(() => {
        expect(
          messenger.calls.find((call) => call.method === "epic.setPinned"),
        ).toMatchObject({
          authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
          params: { epicId: id, pinned: true },
        });
      });

      await startSelectingTasks();
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      await screen.findByText(`Delete "${id}"?`);
      await waitForDeleteConfirmationReady();
      fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
      await waitFor(() => {
        expect(
          messenger.calls.find((call) => call.method === "epic.batchDelete"),
        ).toMatchObject({
          authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
          params: { ids: [id] },
        });
      });
    },
  );

  it("routes cloud and local task-context rows to the computer that supplied them while it serves", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = contextHistoryMessenger(
      "history-context-peer-request",
      { cloudRowIsLocalHome: false },
      false,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanelWithSearch(
      queryClient,
      binding,
      parseHistorySearch({ historyQuery: CONTEXT_HISTORY_BRANCH }),
    );
    await expectHistorySearchQuery(CONTEXT_HISTORY_BRANCH);
    await expectTeamContextLookups(messenger);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.getTaskContexts")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([TEAM_HOST_ID]);
    await startSelectingTasks();
    for (const id of [CONTEXT_CLOUD_ROW_ID, CONTEXT_LOCAL_ROW_ID])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.status).toBe("success");
    });

    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([
      {
        hostId: TEAM_HOST_ID,
        ids: [CONTEXT_CLOUD_ROW_ID, CONTEXT_LOCAL_ROW_ID],
      },
    ]);
  });

  it("routes Recent activity from a personal computer while it serves its own page", async () => {
    const recentId = "personal-own-page-recent-row";
    const contextRecentAt = 10;
    const activityAt = Date.now();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-personal-own-page-recent",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledComputerCloudPageAt16(
            [],
            { hasMore: false, nextCursor: undefined },
            USER_ID,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
        "epic.getTaskContexts": ({ taskIds }): GetTaskContextsResponse =>
          taskContextsAt14(
            taskIds,
            taskIds.map((taskId) => ({
              kind: "cloud-found" as const,
              taskId,
              title: taskId,
              grant: directOwnerPermission(),
              recentAt: contextRecentAt,
              pinned: false,
            })),
          ),
        "epic.setPinned": ({ pinned }) =>
          computerPinAcknowledgementAt11(pinned, "cloud"),
        "epic.batchDelete": ({ ids }) => computerCloudDeleteSuccess(ids),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "epic.setPinned": { major: 1, minor: 1 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: PERSONAL_HOST_ID },
      [],
      null,
    );
    renderHistoryPanel(queryClient, binding);
    const pageQueryKey = cloudEpicTasksQueryKey(
      PERSONAL_HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.listTasks")
          ?.authority.endpoint.hostId,
      ).toBe(PERSONAL_HOST_ID);
      const pageQueryState = queryClient.getQueryState(pageQueryKey);
      expect(pageQueryState?.error).toBeNull();
      expect(pageQueryState?.status).toBe("success");
    });

    expect(
      queryClient.getQueryData<ListTasksResponse>(pageQueryKey),
    ).toMatchObject({
      tasks: [],
      hasMore: false,
      completeness: {
        cloudPage: "settled",
        facets: "server",
        localRows: "none",
        sort: "server",
      },
    });

    act(() => observeOwnHistoryRecordChange(USER_ID, recentId, activityAt));
    const contextCall = await waitFor(() => {
      const call = messenger.calls.find(
        (call) =>
          call.method === "epic.getTaskContexts" &&
          (
            call.params as { readonly taskIds: ReadonlyArray<string> }
          ).taskIds.includes(recentId),
      );
      if (call === undefined)
        throw new Error("History context request missing");
      expect(call.authority.endpoint.hostId).toBe(PERSONAL_HOST_ID);
      const { taskIds } = call.params as {
        readonly taskIds: ReadonlyArray<string>;
      };
      const queryKey = hostQueryKeys.epicTaskContexts(
        PERSONAL_HOST_ID,
        USER_ID,
        taskIds,
      );
      const contextQueryState = queryClient.getQueryState(queryKey);
      expect(contextQueryState?.error).toBeNull();
      expect(contextQueryState?.status).toBe("success");
      return call;
    });
    const { taskIds } = contextCall.params as {
      readonly taskIds: ReadonlyArray<string>;
    };
    const contextQueryKey = hostQueryKeys.epicTaskContexts(
      PERSONAL_HOST_ID,
      USER_ID,
      taskIds,
    );
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(contextQueryKey),
    ).toMatchObject({
      tasks: {
        [recentId]: {
          status: "found",
          task: { epic: { light: { id: recentId, title: recentId } } },
        },
      },
      recentAtByTaskId: { [recentId]: contextRecentAt },
    });

    await screen.findByText(recentId);
    const pin = await screen.findByRole("button", {
      name: `Pin ${recentId} to top`,
    });
    fireEvent.click(pin);
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.setPinned"),
      ).toMatchObject({
        authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
        params: { epicId: recentId, pinned: true },
      });
    });

    await startSelectingTasks();
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Select ${recentId}` }),
    );
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    await screen.findByText(`Delete "${recentId}"?`);
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.batchDelete"),
      ).toMatchObject({
        authority: { endpoint: { hostId: PERSONAL_HOST_ID } },
        params: { ids: [recentId] },
      });
    });
  });
});
