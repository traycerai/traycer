import {
  historyRowProvenance,
  historyRowProvenanceLabel,
} from "@/components/epics/history-row-provenance";
import { type ReactNode, useEffect } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  defaultScheduler,
  focusManager,
  hashKey,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import {
  useHistoryQuery,
  type UseHistoryQueryResult,
} from "@/hooks/home/use-history-query";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import {
  markCloudEpicTasksResettingInvalidationForScope,
  removeDeletedEpicsFromCloudTaskCaches,
  rereadEpicTitlesFromHost,
  updateEpicTitleInCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { listCloudTasksRequestForHistorySearch } from "@/lib/cloud-epic-tasks-query/query";
import { cloudEpicTasksFirstPageQueryOptions } from "@/lib/cloud-epic-tasks-query";
import { isCloudEpicTasksQueryKey } from "@/lib/query-keys";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  cloudEpicTasksHasPendingReopen,
  cloudEpicTasksPageIdentityFromQueryKey,
  endCloudEpicTasksKeptPagesReadsForScope,
  readCloudEpicTasksFirstPageKeepingPages,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

const HOST_ID = "host-test";
const USER_ID = "user-test";

type MockHostResponse = ListTasksResponse | LocalHistoryReadResponse;

let pendingIds: string[] | undefined;
const mockHostClient = {
  getActiveHostId: vi.fn(() => HOST_ID),
  getRequestContextUserId: vi.fn(() => USER_ID),
  onChange: vi.fn(() => () => undefined),
  request:
    vi.fn<
      (method: string, params: ListTasksRequest) => Promise<ListTasksResponse>
    >(),
  requestWithSignal: vi.fn(
    (
      method: string,
      params: ListTasksRequest,
      _signal: AbortSignal | undefined,
    ): Promise<MockHostResponse> =>
      method === "epic.localHistory.read"
        ? Promise.resolve({
            ...emptyLocalHistory(),
            syncPendingTaskIds: pendingIds,
          })
        : mockHostClient.request(method, params),
  ),
};

const contextState = vi.hoisted(() => {
  let revision = 0;
  let tasksById: ReadonlyMap<string, object> = new Map();
  let refetchAction: () => Promise<void> = async () => {};
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => revision,
    rows: () => tasksById,
    setRows(rows: ReadonlyMap<string, object>) {
      tasksById = rows;
      revision += 1;
      for (const listener of listeners) listener();
    },
    setRefetch(action: () => Promise<void>) {
      refetchAction = action;
    },
    async refetch() {
      await refetchAction();
    },
  };
});
const worktreeState = vi.hoisted(() => ({
  entries: [] as object[],
  byEpicId: new Map<string, readonly object[]>(),
}));

const stream = vi.hoisted(() => {
  const listeners = new Map<string, (envelope: unknown) => void>();
  return { listeners };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => mockHostClient,
  useOptionalHostClient: () => mockHostClient,
  useHostRuntimeClient: () => mockHostClient,
  useAuthService: () => ({
    revalidateCurrentContextAfterInvalidation: () => Promise.resolve(null),
  }),
  useHostBinding: () => ({
    hostId: HOST_ID,
    hostClient: {
      ...mockHostClient,
      createRequesterForHostId: () => mockHostClient,
    },
  }),
}));

vi.mock("@/hooks/host/use-pool-tier", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-pool-tier")>()),
  usePoolTierHostClient: <T,>(client: T): T => client,
  useRoutedStreamClient: (
    _method: string,
    peerHostId: string | null,
    client: unknown,
  ) => ({ client, peerHostId }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: HOST_ID,
    requestContextUserId: USER_ID,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
  useHostSupportsMethod: () => true,
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => ({
    wsStreamClient: {
      subscribe: (
        _method: string,
        request: { readonly taskIds: readonly string[] },
      ) => ({
        onServerFrame: (listener: (envelope: unknown) => void) => {
          stream.listeners.set(request.taskIds.join(","), listener);
        },
        close: () => undefined,
      }),
    },
  }),
}));

vi.mock("@/hooks/host/use-host-query", async () => {
  const { queryOptions, useQuery } = await import("@tanstack/react-query");
  const { hostQueryKeys } = await import("@/lib/query-keys/host-query-keys");
  return {
    useHostQuery: (args: { readonly cacheKeyIdentity: readonly unknown[] }) =>
      useQuery(
        queryOptions({
          queryKey: [
            ...hostQueryKeys.method("host-test", "organization.read", {
              taskIds: [],
            }),
            ...args.cacheKeyIdentity,
          ],
          queryFn: () => baseView(),
          enabled: false,
        }),
      ),
    useHostMutation: () => ({ mutateAsync: () => Promise.resolve({}) }),
  };
});

vi.mock("@/hooks/worktree/use-task-worktree-metadata-query", () => ({
  useTaskWorktreeMetadata: () => ({
    worktreesByEpicId: worktreeState.byEpicId,
    isFetching: false,
    isSuccess: true,
    error: null,
  }),
  useWorktreeHostIndex: () => ({
    worktrees: worktreeState.entries,
    isFetching: false,
    isSuccess: true,
    error: null,
  }),
  useWorktreeHostActivityIndex: () => ({
    worktrees: [],
    isFetching: false,
    error: null,
  }),
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEpicGetTaskContexts: () => {
      useSyncExternalStore(
        (listener) => contextState.subscribe(listener),
        contextState.version,
        contextState.version,
      );
      return {
        tasksById: contextState.rows(),
        resolutionsById: new Map(),
        pendingTaskIds: new Set<string>(),
        localHomedTaskIds: new Set<string>(),
        homeAnsweredTaskIds: new Set<string>(),
        taskIdsWithHomeAnswer: new Set<string>(),
        isFetching: false,
        isPending: false,
        error: null,
        refetch: () => contextState.refetch(),
        refetchBatches: [],
      };
    },
  };
});

function baseView(): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
    historyInvalidation: "marker-0",
  };
}

function emptyLocalHistory(): LocalHistoryReadResponse {
  return {
    complete: true,
    willComplete: true,
    localHomeRows: [],
    preservedRows: [],
    tombstonedEpicIds: [],
    localRows: "none",
  };
}

// Newest-created lists order by creation locally, so creation follows the
// listed order the other sorts show.
const CREATED_AT: Readonly<Record<string, number>> = {
  "page-one-new": 100,
  "page-one-a": 90,
  "page-one-b": 80,
  "page-two-a": 70,
  "page-two-b": 60,
  "page-three-a": 50,
  "page-one-x": 85,
};

function taskLight(id: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: CREATED_AT[id] ?? 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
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

const FIRST_PAGE: ListTasksResponse = {
  tasks: [taskLight("page-one-a"), taskLight("page-one-b")],
  hasMore: true,
  nextCursor: "cursor-two",
};
const SECOND_PAGE: ListTasksResponse = {
  tasks: [taskLight("page-two-a"), taskLight("page-two-b")],
  hasMore: true,
  nextCursor: "cursor-three",
};
const THIRD_PAGE: ListTasksResponse = {
  tasks: [taskLight("page-three-a")],
  hasMore: false,
};
const PUSHED_DOWN_FIRST_PAGE: ListTasksResponse = {
  tasks: [taskLight("page-one-new"), taskLight("page-one-a")],
  hasMore: true,
  nextCursor: "cursor-two",
};
const PUSHED_DOWN_IDS = [
  "page-one-new",
  "page-one-a",
  "page-one-b",
  "page-two-a",
  "page-two-b",
];

function serveFirstPage(firstPage: ListTasksResponse): void {
  mockHostClient.request.mockImplementation((_method, params) => {
    if (params.cursor === "cursor-two") return Promise.resolve(SECOND_PAGE);
    if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
    return Promise.resolve(firstPage);
  });
}

let latest: UseHistoryQueryResult | null = null;

function HistoryProbe(props: { readonly search: HistorySearchState }) {
  const history = useHistoryQuery({
    search: props.search,
    nowMs: null,
    filterOptions: true,
  });
  useEffect(() => {
    latest = history;
  });
  return null;
}

function currentHistory(): UseHistoryQueryResult {
  if (latest === null) throw new Error("History is not mounted");
  return latest;
}

function listedIds(): readonly string[] {
  return (currentHistory().data?.items ?? []).map((item) => item.epicId);
}

function renderTree(
  search: HistorySearchState,
  retry: number | false,
  open: boolean,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(organizationKeys.view(HOST_ID, USER_ID), baseView());
  const tree = (isOpen: boolean): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <OrganizationProvider>
        {isOpen ? <HistoryProbe search={search} /> : null}
      </OrganizationProvider>
    </QueryClientProvider>
  );
  const rendered = render(tree(open));
  // Frames only reach the provider through its subscription, and the baseline
  // frame carries the marker the later frame moves.
  const pushMarker = (marker: string): void => {
    act(() => {
      stream.listeners.get("")?.({
        kind: "snapshot",
        hasBinaryPayload: false,
        view: { ...baseView(), historyInvalidation: marker },
      });
    });
  };
  return {
    queryClient,
    pushMarker,
    close: () => rendered.rerender(tree(false)),
    reopen: () => rendered.rerender(tree(true)),
  };
}

async function mountHistory(search: HistorySearchState, retry: number | false) {
  const tree = renderTree(search, retry, true);
  await waitFor(() => {
    expect(currentHistory().hasNextPage).toBe(true);
  });
  act(() => {
    currentHistory().fetchNextPage();
  });
  await waitFor(() => {
    expect(listedIds()).toEqual([
      "page-one-a",
      "page-one-b",
      "page-two-a",
      "page-two-b",
    ]);
  });
  tree.pushMarker("marker-0");
  return tree;
}

const NEWER_FIRST_PAGE: ListTasksResponse = {
  tasks: [taskLight("page-one-newer"), taskLight("page-one-new")],
  hasMore: true,
  nextCursor: "cursor-two",
};

/** Serves `firstPages` in turn for the first-page reads, holding the first until released. */
function serveFirstPagesHoldingTheFirst(
  firstPages: ReadonlyArray<ListTasksResponse>,
): { readonly release: () => void; readonly firstPageReads: () => number } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  mockHostClient.request.mockImplementation(async (_method, params) => {
    if (params.cursor === "cursor-two") return SECOND_PAGE;
    if (params.cursor === "cursor-three") return THIRD_PAGE;
    const read = reads;
    reads += 1;
    if (read === 0) await gate;
    return firstPages[Math.min(read, firstPages.length - 1)];
  });
  return { release, firstPageReads: () => reads };
}

function showMore(): void {
  act(() => {
    currentHistory().fetchNextPage();
  });
}

function dispatchedCursors(): ReadonlyArray<string | undefined> {
  return mockHostClient.request.mock.calls.map(([, params]) => params.cursor);
}

describe("history pages across an account History invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    latest = null;
    pendingIds = undefined;
    contextState.setRows(new Map());
    contextState.setRefetch(async () => {});
    worktreeState.entries = [];
    worktreeState.byEpicId = new Map();
    stream.listeners.clear();
    notifyManager.setScheduler((notify) => notify());
    onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      identitiesWithDisplacedRowsPage: new Set<string>(),
      deletedEpicIdsByScope: {},
    });
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: USER_ID,
        userName: "Test User",
        email: "test@example.com",
      },
      contextMetadata: { userId: USER_ID, username: "test-user" },
      shareableTeams: [],
      subscriptionStatus: null,
    });
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "organization.history": { major: 1, minor: 3 },
    });
    serveFirstPage(FIRST_PAGE);
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
  });

  it("refreshes page 1, keeps page 2 and lists a pushed-down row below page 1", async () => {
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("drops a remotely deleted row without leaving a ghost, and Show more continues from page 2", async () => {
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    serveFirstPage({
      tasks: [taskLight("page-one-b"), taskLight("page-two-a")],
      hasMore: true,
      nextCursor: "cursor-two",
    });

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-b", "page-two-a", "page-two-b"]);
    });
    showMore();
    await waitFor(() => {
      expect(listedIds()).toContain("page-three-a");
    });
    expect(dispatchedCursors()).toContain("cursor-three");
  });

  it("refreshes a branch-only context and clears pending for empty then omitted id lists", async () => {
    const taskId = "context-only-branch-task";
    const worktree = {
      worktreePath: "/repo/context-only",
      repoLabel: "traycer/gui-app",
      repoIdentifier: null,
      branch: "feature-queue",
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: true,
      scripts: null,
      lastActivityAt: null,
      owners: [
        {
          epicId: taskId,
          ownerKind: "chat",
          ownerId: "chat-context-only",
          updatedAt: 1,
        },
      ],
      branchStatus: null,
      createdAt: null,
      prState: null,
      prNumber: null,
      prUrl: null,
      mergedHeadShaMatches: false,
      submodules: [],
      atBaseCommit: false,
    };
    worktreeState.entries = [worktree];
    worktreeState.byEpicId = new Map([[taskId, [worktree]]]);
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listTasks": { major: 1, minor: 12 },
      "epic.getTaskContexts": { major: 1, minor: 6 },
      "organization.history": { major: 1, minor: 3 },
    });
    const contextTask = {
      ...taskLight(taskId),
      listedByPeerId: HOST_ID,
      syncPending: true as const,
    };
    contextState.setRows(new Map([[taskId, contextTask]]));
    let refreshCount = 0;
    contextState.setRefetch(() => {
      refreshCount += 1;
      const response: { readonly syncPendingTaskIds?: readonly string[] } =
        refreshCount === 1 ? { syncPendingTaskIds: [] } : {};
      const next = response.syncPendingTaskIds?.includes(taskId)
        ? contextTask
        : { ...taskLight(taskId), listedByPeerId: HOST_ID };
      contextState.setRows(new Map([[taskId, next]]));
      return Promise.resolve();
    });
    const { pushMarker } = renderTree(
      { ...DEFAULT_HISTORY_SEARCH, query: "feature-queue" },
      false,
      true,
    );

    await waitFor(() => {
      const item = currentHistory().data?.items.find(
        (candidate) => candidate.epicId === taskId,
      );
      expect(item?.worktreeBranches).toEqual(["feature-queue"]);
      expect(item?.syncPending).toBe(true);
      if (!item) throw new Error("Missing context row");
      const provenance = historyRowProvenance(item);
      if (!provenance) throw new Error("Missing pending label");
      expect(historyRowProvenanceLabel(provenance)).toBe("Not synced");
    });
    pushMarker("marker-context-refresh");
    await act(async () => {
      await currentHistory().refetch();
    });
    await waitFor(() => {
      expect(refreshCount).toBe(1);
      const item = currentHistory().data?.items.find(
        (candidate) => candidate.epicId === taskId,
      );
      expect(item).toBeDefined();
      expect(item?.syncPending).toBeUndefined();
    });

    contextState.setRows(new Map([[taskId, contextTask]]));
    await waitFor(() => {
      expect(
        currentHistory().data?.items.find(
          (candidate) => candidate.epicId === taskId,
        )?.syncPending,
      ).toBe(true);
    });
    await act(async () => {
      await currentHistory().refetch();
    });
    await waitFor(() => {
      expect(refreshCount).toBe(2);
      const item = currentHistory().data?.items.find(
        (candidate) => candidate.epicId === taskId,
      );
      expect(item).toBeDefined();
      expect(item?.syncPending).toBeUndefined();
    });
  });

  it("keeps a retained cursor row and clears its old status from the fresh host answer", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listTasks": { major: 1, minor: 12 },
      "organization.history": { major: 1, minor: 3 },
    });
    pendingIds = ["page-two-a"];
    const pendingTail = { ...SECOND_PAGE, syncPendingTaskIds: ["page-two-a"] };
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-two") return Promise.resolve(pendingTail);
      if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
      return Promise.resolve(FIRST_PAGE);
    });
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    const pending = currentHistory().data?.items.find(
      (item) => item.epicId === "page-two-a",
    );
    expect(pending?.syncPending).toBe(true);
    if (!pending) throw new Error("Missing retained row");
    const provenance = historyRowProvenance(pending);
    if (!provenance) throw new Error("Missing pending label");
    expect(historyRowProvenanceLabel(provenance)).toBe("Not synced");

    pendingIds = [];
    const freshFirst = { ...PUSHED_DOWN_FIRST_PAGE, syncPendingTaskIds: [] };
    const served = serveFirstPagesHoldingTheFirst([freshFirst]);
    pushMarker("marker-drain");
    await waitFor(() => expect(served.firstPageReads()).toBe(1));
    served.release();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
      const retained = currentHistory().data?.items.find(
        (item) => item.epicId === "page-two-a",
      );
      expect(retained).toBeDefined();
      expect(retained?.syncPending).toBeUndefined();
    });
  });

  it("keeps pages for Newest created too", async () => {
    const { pushMarker } = await mountHistory(
      {
        ...DEFAULT_HISTORY_SEARCH,
        sort: "created-desc",
        sortExplicit: true,
      },
      false,
    );
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it.each([
    [
      "a label-filtered list",
      { ...DEFAULT_HISTORY_SEARCH, labelNames: ["Urgent"] },
    ],
    [
      "a relevance-sorted list",
      { ...DEFAULT_HISTORY_SEARCH, sort: "relevance", sortExplicit: true },
    ],
  ] as const)("still resets %s", async (_name, search) => {
    const { pushMarker } = await mountHistory(search, false);
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
  });

  it("refreshes page 1 on reopen after a marker move while closed, keeping page 2", async () => {
    const { pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    close();
    const dispatchedWhileOpen = mockHostClient.request.mock.calls.length;
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    pushMarker("marker-1");
    expect(mockHostClient.request.mock.calls).toHaveLength(dispatchedWhileOpen);
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("resets the pages on reopen when a resetting invalidation followed the marker move", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    close();
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);
    pushMarker("marker-1");
    await rereadEpicTitlesFromHost(queryClient, {
      hostId: null,
      userId: USER_ID,
    });

    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
  });

  it("follows up once with a second marker that arrives while a refresh is in flight", async () => {
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    const served = serveFirstPagesHoldingTheFirst([
      PUSHED_DOWN_FIRST_PAGE,
      NEWER_FIRST_PAGE,
    ]);

    pushMarker("marker-1");
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });
    pushMarker("marker-2");
    pushMarker("marker-3");
    served.release();

    await waitFor(() => {
      expect(listedIds()).toEqual([
        "page-one-newer",
        "page-one-new",
        "page-one-a",
        "page-one-b",
        "page-two-a",
        "page-two-b",
      ]);
    });
    expect(served.firstPageReads()).toBe(2);
  });

  it("keeps the missed marker for reopen when History closes before the refresh commits", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const served = serveFirstPagesHoldingTheFirst([PUSHED_DOWN_FIRST_PAGE]);

    pushMarker("marker-1");
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });
    close();
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
          })
          .every((query) => query.state.isInvalidated),
      ).toBe(true);
    });
    served.release();
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("resets the pages when a resetting invalidation cancels a refresh in flight", async () => {
    const { queryClient, pushMarker } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const served = serveFirstPagesHoldingTheFirst([PUSHED_DOWN_FIRST_PAGE]);
    pushMarker("marker-1");
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });

    endCloudEpicTasksKeptPagesReadsForScope(null, USER_ID);
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
      });
    });
    served.release();

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
  });

  it("keeps page 2 on reopen when the first attempt of the refresh fails and its retry succeeds", async () => {
    const { pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      1,
    );
    close();
    pushMarker("marker-1");
    let attempts = 0;
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("first attempt fails"))
        : Promise.resolve(PUSHED_DOWN_FIRST_PAGE);
    });

    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
    expect(attempts).toBe(2);
  });

  it("reconciles a pushed-down row when the settled cloud page follows a pending local page", async () => {
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
      if (params.localFirstPhase === "initial") {
        return Promise.resolve({
          tasks: [taskLight("page-one-a")],
          hasMore: false,
          completeness: {
            cloudPage: "pending",
            facets: "partial",
            localRows: "present",
            sort: "loaded-union",
          },
        });
      }
      return Promise.resolve(PUSHED_DOWN_FIRST_PAGE);
    });

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("refreshes for the replacement observer when an unmount aborts the refresh and a cache write lands in between", async () => {
    const { queryClient, close, reopen, pushMarker } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const served = serveFirstPagesHoldingTheFirst([PUSHED_DOWN_FIRST_PAGE]);
    pushMarker("marker-1");
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });

    close();
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    queryClient.setQueryData(listQuery.queryKey, (current: unknown) =>
      current === undefined ? current : { ...FIRST_PAGE },
    );
    reopen();
    served.release();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("runs a fresh refresh for a marker that arrives after a delete superseded the one in flight", async () => {
    const { queryClient, pushMarker } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const served = serveFirstPagesHoldingTheFirst([
      PUSHED_DOWN_FIRST_PAGE,
      NEWER_FIRST_PAGE,
    ]);
    pushMarker("marker-1");
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });

    removeDeletedEpicsFromCloudTaskCaches(
      queryClient,
      { hostId: null, userId: USER_ID },
      ["epic-deleted-elsewhere"],
    );
    pushMarker("marker-2");
    served.release();

    await waitFor(() => {
      expect(listedIds()[0]).toBe("page-one-newer");
    });
    expect(served.firstPageReads()).toBe(2);
  });

  it("still keeps page 2 when History closes again before the first reopen commits", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    close();
    pushMarker("marker-1");
    const served = serveFirstPagesHoldingTheFirst([PUSHED_DOWN_FIRST_PAGE]);
    reopen();
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });

    close();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    served.release();
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("reconciles against the settled head when a second marker supersedes a pending local-first page", async () => {
    const { pushMarker } = await mountHistory(DEFAULT_HISTORY_SEARCH, false);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revalidations = 0;
    mockHostClient.request.mockImplementation(async (_method, params) => {
      if (params.cursor === "cursor-three") return THIRD_PAGE;
      if (params.localFirstPhase === "initial") {
        return {
          tasks: [taskLight("page-one-a")],
          hasMore: false,
          completeness: {
            cloudPage: "pending",
            facets: "partial",
            localRows: "present",
            sort: "loaded-union",
          },
        };
      }
      revalidations += 1;
      if (revalidations === 1) await gate;
      return PUSHED_DOWN_FIRST_PAGE;
    });

    pushMarker("marker-1");
    await waitFor(() => {
      expect(revalidations).toBe(1);
    });
    pushMarker("marker-2");
    await waitFor(() => {
      expect(revalidations).toBe(2);
    });
    release();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("waits on an already-paused retry while hidden instead of spinning, then finishes and keeps page 2 once resumed", async () => {
    const { queryClient, pushMarker } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      1,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    const identity = cloudEpicTasksPageIdentityFromQueryKey(listQuery.queryKey);
    expect(identity).not.toBeNull();
    if (identity === null) return;
    const refetchSpy = vi.spyOn(queryClient, "refetchQueries");
    onTestFinished(() => refetchSpy.mockRestore());

    focusManager.setFocused(false);
    onTestFinished(() => focusManager.setFocused(undefined));
    let firstPageReads = 0;
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
      firstPageReads += 1;
      if (firstPageReads === 1) {
        return Promise.reject(new Error("first attempt fails"));
      }
      if (firstPageReads === 2) {
        return Promise.resolve(FIRST_PAGE);
      }
      return Promise.resolve(PUSHED_DOWN_FIRST_PAGE);
    });

    const pausedRead = readCloudEpicTasksFirstPageKeepingPages(identity, () =>
      queryClient.refetchQueries(
        { queryKey: listQuery.queryKey, exact: true, type: "active" },
        { cancelRefetch: false },
      ),
    );
    await waitFor(() => {
      expect(listQuery.state.fetchStatus).toBe("paused");
    });
    refetchSpy.mockClear();
    // `invalidateQueries` refetches through the same method for other keys.
    const listRefetches = (): number =>
      refetchSpy.mock.calls.filter(
        ([filters]) =>
          filters?.queryKey !== undefined &&
          hashKey(filters.queryKey) === hashKey(listQuery.queryKey),
      ).length;

    // A marker arriving while the retry is paused must yield to the paused
    // retryer promise rather than recursing through `refetchQueries` in
    // microtasks and starving the macrotask queue / visibility resume.
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    try {
      pushMarker("marker-1");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(listRefetches()).toBe(0);
      expect(firstPageReads).toBe(1);
    } finally {
      vi.useRealTimers();
    }

    focusManager.setFocused(true);
    await pausedRead;

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
    expect(listRefetches()).toBe(1);
    expect(firstPageReads).toBe(3);
  });

  it("still refreshes on reopen when a cache write cleared the stale flag while History was closed", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    close();
    pushMarker("marker-1");
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    queryClient.setQueryData(listQuery.queryKey, { ...FIRST_PAGE });
    expect(listQuery.state.isInvalidated).toBe(false);
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("keeps page 2 on reopen after a marker refresh failed on every attempt", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      1,
    );
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-three") return Promise.resolve(THIRD_PAGE);
      return Promise.reject(new Error("refresh fails"));
    });
    pushMarker("marker-1");
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
          })
          .map((query) => query.state.status),
      ).toEqual(["error"]);
    });
    close();
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);

    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
  });

  it("commits the new first page when History swaps observers as the displaced rows publish", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    serveFirstPage(PUSHED_DOWN_FIRST_PAGE);
    let swapped = false;
    const unsubscribe = useCloudEpicTasksPagesStore.subscribe((state) => {
      if (swapped || state.identitiesWithDisplacedRowsPage.size === 0) return;
      swapped = true;
      close();
      reopen();
    });
    onTestFinished(unsubscribe);

    pushMarker("marker-1");

    await waitFor(() => {
      expect(listedIds()).toEqual(PUSHED_DOWN_IDS);
    });
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    expect(
      queryClient
        .getQueryData<ListTasksResponse>(listQuery.queryKey)
        ?.tasks.map((task) => task.epic?.light?.id),
    ).toEqual(["page-one-new", "page-one-a"]);
  });

  it("resets the tail and lets Show more recover a row when an unknown row ends the refreshed Newest created page", async () => {
    const { pushMarker } = await mountHistory(
      {
        ...DEFAULT_HISTORY_SEARCH,
        query: "task",
        sort: "created-desc",
        sortExplicit: true,
      },
      false,
    );
    mockHostClient.request.mockImplementation((_method, params) => {
      if (params.cursor === "cursor-x") return Promise.resolve(THIRD_PAGE);
      return Promise.resolve({
        tasks: [taskLight("page-one-a"), taskLight("page-one-x")],
        hasMore: true,
        nextCursor: "cursor-x",
      });
    });

    pushMarker("marker-1");
    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-a", "page-one-x"]);
    });
    showMore();

    await waitFor(() => {
      expect(dispatchedCursors()).toContain("cursor-x");
    });
  });

  it("follows up a newer marker that arrived while a prefetch the reopen joined was in flight", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    const identity = cloudEpicTasksPageIdentityFromQueryKey(listQuery.queryKey);
    if (identity === null) throw new Error("Expected a page identity");
    close();
    pushMarker("marker-1");
    const served = serveFirstPagesHoldingTheFirst([
      PUSHED_DOWN_FIRST_PAGE,
      NEWER_FIRST_PAGE,
    ]);
    const prefetch = queryClient.fetchQuery(
      cloudEpicTasksFirstPageQueryOptions(
        HOST_ID,
        USER_ID,
        listCloudTasksRequestForHistorySearch(DEFAULT_HISTORY_SEARCH),
      ),
    );
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });
    pushMarker("marker-2");
    reopen();
    served.release();
    await prefetch;

    await waitFor(() => {
      expect(listedIds()).toEqual([
        "page-one-newer",
        "page-one-new",
        "page-one-a",
        "page-one-b",
        "page-two-a",
        "page-two-b",
      ]);
    });
    expect(served.firstPageReads()).toBe(2);
    expect(cloudEpicTasksHasPendingReopen(identity)).toBe(false);
  });

  it("does not let an older local-first follow-up hide a resetting invalidation made while History was closed", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revalidations = 0;
    let reopened = false;
    mockHostClient.request.mockImplementation(async (_method, params) => {
      if (params.cursor === "cursor-three") return THIRD_PAGE;
      if (reopened) return NEWER_FIRST_PAGE;
      if (params.localFirstPhase === "initial") {
        return {
          tasks: [taskLight("page-one-a")],
          hasMore: false,
          completeness: {
            cloudPage: "pending",
            facets: "partial",
            localRows: "present",
            sort: "loaded-union",
          },
        };
      }
      revalidations += 1;
      await gate;
      return PUSHED_DOWN_FIRST_PAGE;
    });
    pushMarker("marker-1");
    await waitFor(() => {
      expect(revalidations).toBe(1);
    });

    close();
    endCloudEpicTasksKeptPagesReadsForScope(null, USER_ID);
    await queryClient.invalidateQueries({
      queryKey: listQuery.queryKey,
      exact: true,
    });
    release();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(listQuery.state.isInvalidated).toBe(true);
    reopened = true;
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-newer", "page-one-new"]);
    });
  });

  it("resets the pages when a marker lands while the title re-read is cancelling its queries", async () => {
    const { queryClient, pushMarker } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    // The first read (the marker's) and the second (the marker that lands
    // mid-cancel) are held, so the second read's kept-pages hold is still
    // open when the re-read invalidates.
    const releases: Array<() => void> = [];
    let firstPageReads = 0;
    mockHostClient.request.mockImplementation(async (_method, params) => {
      if (params.cursor === "cursor-three") return THIRD_PAGE;
      const read = firstPageReads;
      firstPageReads += 1;
      if (read < 2) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      return PUSHED_DOWN_FIRST_PAGE;
    });
    pushMarker("marker-1");
    await waitFor(() => {
      expect(firstPageReads).toBe(1);
    });
    const cancelQueries = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, "cancelQueries").mockImplementation(
      async (...args: Parameters<typeof cancelQueries>) => {
        await cancelQueries(...args);
        // The marker lands as the aborted read settles, and its refresh
        // starts a new kept read before the re-read invalidates.
        pushMarker("marker-2");
        await waitFor(() => {
          expect(firstPageReads).toBe(2);
        });
      },
    );

    await act(async () => {
      await rereadEpicTitlesFromHost(queryClient, {
        hostId: HOST_ID,
        userId: USER_ID,
      });
    });
    releases.forEach((release) => release());

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
  });

  it("follows up a marker that arrives while a cold prefetch is in flight", async () => {
    const { queryClient, pushMarker, reopen } = renderTree(
      DEFAULT_HISTORY_SEARCH,
      false,
      false,
    );
    pushMarker("marker-0");
    const served = serveFirstPagesHoldingTheFirst([
      FIRST_PAGE,
      PUSHED_DOWN_FIRST_PAGE,
    ]);
    const request = listCloudTasksRequestForHistorySearch(
      DEFAULT_HISTORY_SEARCH,
    );
    const prefetch = queryClient.fetchQuery(
      cloudEpicTasksFirstPageQueryOptions(HOST_ID, USER_ID, request),
    );
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });
    pushMarker("marker-1");
    reopen();
    served.release();
    await prefetch;

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
    expect(served.firstPageReads()).toBe(2);
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    const identity = cloudEpicTasksPageIdentityFromQueryKey(listQuery.queryKey);
    if (identity === null) throw new Error("Expected a page identity");
    expect(cloudEpicTasksHasPendingReopen(identity)).toBe(false);
  });

  it("follows up a marker that arrives while a resetting prefetch is in flight, and resets page 2", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    const identity = cloudEpicTasksPageIdentityFromQueryKey(listQuery.queryKey);
    if (identity === null) throw new Error("Expected a page identity");
    close();
    markCloudEpicTasksResettingInvalidationForScope(queryClient, {
      hostId: null,
      userId: USER_ID,
    });
    await queryClient.invalidateQueries({
      queryKey: listQuery.queryKey,
      exact: true,
      refetchType: "none",
    });
    const served = serveFirstPagesHoldingTheFirst([
      FIRST_PAGE,
      NEWER_FIRST_PAGE,
    ]);
    const prefetch = queryClient.fetchQuery(
      cloudEpicTasksFirstPageQueryOptions(
        HOST_ID,
        USER_ID,
        listCloudTasksRequestForHistorySearch(DEFAULT_HISTORY_SEARCH),
      ),
    );
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });
    pushMarker("marker-1");
    reopen();
    served.release();
    await prefetch;

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-newer", "page-one-new"]);
    });
    expect(served.firstPageReads()).toBe(2);
    expect(cloudEpicTasksHasPendingReopen(identity)).toBe(false);
  });

  it("does not let an older local-first follow-up overwrite a title patch made after a resetting invalidation while closed", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revalidations = 0;
    let reopened = false;
    mockHostClient.request.mockImplementation(async (_method, params) => {
      if (params.cursor === "cursor-three") return THIRD_PAGE;
      if (reopened) return NEWER_FIRST_PAGE;
      if (params.localFirstPhase === "initial") {
        return {
          tasks: [taskLight("page-one-a")],
          hasMore: false,
          completeness: {
            cloudPage: "pending",
            facets: "partial",
            localRows: "present",
            sort: "loaded-union",
          },
        };
      }
      revalidations += 1;
      await gate;
      return PUSHED_DOWN_FIRST_PAGE;
    });
    pushMarker("marker-1");
    await waitFor(() => {
      expect(revalidations).toBe(1);
    });

    close();
    markCloudEpicTasksResettingInvalidationForScope(queryClient, {
      hostId: null,
      userId: USER_ID,
    });
    await queryClient.invalidateQueries({
      queryKey: listQuery.queryKey,
      exact: true,
    });
    updateEpicTitleInCloudTaskCaches(
      queryClient,
      { hostId: HOST_ID, userId: USER_ID },
      "page-one-a",
      "Renamed",
    );
    expect(listQuery.state.isInvalidated).toBe(false);
    release();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      queryClient
        .getQueryData<ListTasksResponse>(listQuery.queryKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Renamed"]);
    reopened = true;
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-newer", "page-one-new"]);
    });
  });

  it("keeps page 2 on Newest created when only a row's activity moved", async () => {
    const { queryClient, pushMarker } = await mountHistory(
      {
        ...DEFAULT_HISTORY_SEARCH,
        sort: "created-desc",
        sortExplicit: true,
      },
      false,
    );
    const active = taskLight("page-one-b");
    serveFirstPage({
      ...FIRST_PAGE,
      tasks: [
        taskLight("page-one-a"),
        {
          ...active,
          recentAt: 999,
          epic: active.epic
            ? {
                ...active.epic,
                light:
                  active.epic.light === null
                    ? null
                    : { ...active.epic.light, updatedAt: 999 },
              }
            : null,
        },
      ],
    });

    const firstPageReads = (): number =>
      dispatchedCursors().filter((cursor) => cursor === undefined).length;
    const readsBefore = firstPageReads();

    pushMarker("marker-1");
    await waitFor(() => {
      expect(firstPageReads()).toBeGreaterThan(readsBefore);
    });
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(listedIds()).toEqual([
      "page-one-a",
      "page-one-b",
      "page-two-a",
      "page-two-b",
    ]);
  });

  it("resets page 2 when a resetting invalidation lands during a kept prefetch and a newer marker follows", async () => {
    const { queryClient, pushMarker, close, reopen } = await mountHistory(
      DEFAULT_HISTORY_SEARCH,
      false,
    );
    const [listQuery] = queryClient.getQueryCache().findAll({
      predicate: (query) => isCloudEpicTasksQueryKey(query.queryKey),
    });
    const identity = cloudEpicTasksPageIdentityFromQueryKey(listQuery.queryKey);
    if (identity === null) throw new Error("Expected a page identity");
    close();
    pushMarker("marker-1");
    const served = serveFirstPagesHoldingTheFirst([
      FIRST_PAGE,
      PUSHED_DOWN_FIRST_PAGE,
    ]);
    const prefetch = queryClient.fetchQuery(
      cloudEpicTasksFirstPageQueryOptions(
        HOST_ID,
        USER_ID,
        listCloudTasksRequestForHistorySearch(DEFAULT_HISTORY_SEARCH),
      ),
    );
    await waitFor(() => {
      expect(served.firstPageReads()).toBe(1);
    });

    markCloudEpicTasksResettingInvalidationForScope(queryClient, {
      hostId: null,
      userId: USER_ID,
    });
    await queryClient.invalidateQueries({
      queryKey: listQuery.queryKey,
      exact: true,
    });
    pushMarker("marker-2");
    served.release();
    await prefetch;
    reopen();

    await waitFor(() => {
      expect(listedIds()).toEqual(["page-one-new", "page-one-a"]);
    });
    expect(cloudEpicTasksHasPendingReopen(identity)).toBe(false);
  });
});
