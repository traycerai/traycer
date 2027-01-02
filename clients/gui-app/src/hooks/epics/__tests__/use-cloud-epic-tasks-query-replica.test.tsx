import "fake-indexeddb/auto";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createIndexedDbViewReplicaBackend } from "@traycer-clients/shared/view-replica/indexeddb-backend";
import { ViewReplicaStore } from "@traycer-clients/shared/view-replica/store";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useCloudEpicTasksQuery,
  type CloudEpicTasksQueryResult,
} from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import {
  directHistoryGrant,
  poolListedTaskAt16,
  settledComputerCloudPageAt16,
  settledComputerCloudTailPageAt16,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  historyReplicaAddress,
  historyReplicaService,
  readHistoryReplicaPage,
} from "@/lib/view-replica/history-replica";
import {
  VIEW_REPLICA_DB_NAME,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import {
  historyPage,
  taskIds,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";

const HOST_ID = "host-test";
const CACHED_IDS = ["cached-one", "cached-two"];
const CACHED_TASKS = CACHED_IDS.map((id) => taskLight(id, null));
const USER_ID = "user-test";

type PendingRequest = (
  method: string,
  params: ListTasksRequest,
) => Promise<ListTasksResponse>;

const mockHostClient = {
  getActiveHostId: vi.fn(() => HOST_ID),
  getRequestContextUserId: vi.fn(() => USER_ID),
  onChange: vi.fn(() => () => undefined),
  request: vi.fn<PendingRequest>(),
  requestWithSignal: vi.fn(
    (method: string, params: ListTasksRequest): Promise<ListTasksResponse> =>
      mockHostClient.request(method, params),
  ),
  requestWithSignalRequiringHostMethodVersion: vi.fn(
    (method: string, params: ListTasksRequest): Promise<ListTasksResponse> =>
      mockHostClient.request(method, params),
  ),
};

vi.mock("@/lib/host", () => ({
  useHostClient: () => mockHostClient,
  useHostRuntimeClient: () => mockHostClient,
  useHostBinding: () => ({
    hostId: HOST_ID,
    hostClient: {
      ...mockHostClient,
      createRequesterForHostId: () => mockHostClient,
    },
  }),
}));

interface Deferred {
  readonly promise: Promise<ListTasksResponse>;
  readonly resolve: (page: ListTasksResponse) => void;
  readonly reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: Deferred["resolve"] = () => undefined;
  let reject: Deferred["reject"] = () => undefined;
  const promise = new Promise<ListTasksResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function idsOf(result: CloudEpicTasksQueryResult): readonly string[] {
  return taskIds({ tasks: [...result.tasks], hasMore: false });
}

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

/** A previous session's replica: written to the database, not to this memory. */
async function seedPreviousSession(
  tasks: readonly ListTaskLight[],
): Promise<void> {
  const previous = new ViewReplicaStore(
    createIndexedDbViewReplicaBackend(
      () => globalThis.indexedDB,
      VIEW_REPLICA_DB_NAME,
    ),
  );
  await previous.warm(USER_ID);
  const address = historyReplicaAddress(
    USER_ID,
    HOST_ID,
    LIST_CLOUD_TASKS_REQUEST,
  );
  if (address === null) throw new Error("Expected a History address");
  previous.write(historyReplicaService, address, historyPage(tasks), {
    observedAt: 100,
    sourceGeneration: null,
  });
  await previous.drain();
}

describe("useCloudEpicTasksQuery with the replica tier", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHostClient.request.mockImplementation(
      () => new Promise(() => undefined),
    );
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: USER_ID, userName: "Test", email: "t@example.com" },
      contextMetadata: { userId: USER_ID, username: "test-user" },
      shareableTeams: [],
      subscriptionStatus: null,
    });
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
  });

  afterEach(async () => {
    cleanup();
    resetNegotiatedManifests();
    await viewReplicaStore.evict({ kind: "identity-retired" });
  });

  interface WarmReader extends RenderHookResult<
    CloudEpicTasksQueryResult,
    unknown
  > {
    readonly queryClient: QueryClient;
    /** What every draw of the reader got, oldest first. */
    readonly draws: readonly CloudEpicTasksQueryResult[];
  }

  async function renderWarmCached(
    tasks: readonly ListTaskLight[],
    enabled: boolean,
  ): Promise<WarmReader> {
    await seedPreviousSession(tasks);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const draws: CloudEpicTasksQueryResult[] = [];
    const rendered = renderHook(
      () => {
        const result = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
          enabled,
        });
        draws.push(result);
        return result;
      },
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await viewReplicaStore.warm(USER_ID);
    });
    return { ...rendered, queryClient, draws };
  }

  /** Rewrites this window's saved copy, as a later fetch of the list does. */
  function rewriteSavedCopy(tasks: readonly ListTaskLight[]): void {
    const address = historyReplicaAddress(
      USER_ID,
      HOST_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (address === null) throw new Error("Expected a History address");
    act(() => {
      viewReplicaStore.write(
        historyReplicaService,
        address,
        historyPage(tasks),
        { observedAt: Date.now() + 1, sourceGeneration: null },
      );
    });
    // The write has to land for a reader that ignores it to mean anything.
    const saved = readHistoryReplicaPage(
      USER_ID,
      HOST_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    expect(saved === null ? null : taskIds(saved)).toEqual(
      taskIds(historyPage(tasks)),
    );
  }

  function ownedCloudRow(id: string): ListTaskLight {
    return {
      ...poolListedTaskAt16({
        id,
        title: id,
        grant: directHistoryGrant("owner", USER_ID),
        pinned: false,
        updatedAt: 0,
      }),
      home: "cloud" as const,
    };
  }

  /** The same page, its cloud half now missing, with `pendingId` still owed. */
  function withoutCloudHalf(
    page: ListTasksResponse,
    pendingId: string,
  ): ListTasksResponse {
    if (page.completeness === undefined) {
      throw new Error("Expected a page that states its completeness");
    }
    return {
      ...page,
      completeness: { ...page.completeness, cloudPage: "unavailable" },
      syncPendingTaskIds: [pendingId],
    };
  }

  function markFirstPageUnavailable(
    queryClient: QueryClient,
    page: ListTasksResponse,
    pendingId: string,
  ): void {
    act(() => {
      queryClient.setQueryData<ListTasksResponse>(
        cloudEpicTasksQueryKey(HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
        withoutCloudHalf(page, pendingId),
      );
    });
  }

  function stampedRows() {
    return [
      directory.authorized[0].environmentId,
      "env_00000000000000000000000002",
    ].map((homeEnvironmentId, index) => ({
      ...taskLight(CACHED_IDS[index], "team"),
      taskHome: {
        taskId: CACHED_IDS[index],
        homeEnvironmentId,
        homeRevision: "1",
      },
    }));
  }

  it("keeps stamped tasks offline until the signed-in directory resolves", async () => {
    useAuthStore.setState({
      contextMetadata: { userId: USER_ID, username: "test-user" },
      shareableTeams: [{ teamId: "team", slug: "acme", avatarUrl: null }],
    });
    const { result } = await renderWarmCached(stampedRows(), true);
    await waitFor(() => expect(idsOf(result.current)).toEqual(CACHED_IDS));
    act(() => {
      useAuthStore.setState({
        contextMetadata: {
          userId: USER_ID,
          username: "test-user",
          directory: directoryPageSchema.parse(directory),
        },
      });
    });
    expect(idsOf(result.current)).toEqual([CACHED_IDS[0]]);
  });

  it("withholds a restored task from a lost environment while the same team's live list waits", async () => {
    useAuthStore.setState({
      contextMetadata: {
        userId: USER_ID,
        username: "test-user",
        directory: directoryPageSchema.parse(directory),
      },
      shareableTeams: [{ teamId: "team", slug: "acme", avatarUrl: null }],
    });
    const rows = stampedRows();
    const shared = taskLight("shared", null);
    if (!shared.epic) throw new Error("Expected an epic");
    const granted: ListTasksResponse["tasks"][number] = {
      ...shared,
      epic: {
        ...shared.epic,
        permission: {
          accessType: "direct",
          role: "editor",
          userId: USER_ID,
          grantedBy: "maya",
          grantedAt: 1,
        },
      },
      taskHome: { ...rows[1].taskHome, taskId: "shared" },
    };
    const { result, draws } = await renderWarmCached([...rows, granted], true);
    await waitFor(() =>
      expect(idsOf(result.current)).toEqual([CACHED_IDS[0], "shared"]),
    );
    expect(draws.flatMap(idsOf)).not.toContain(CACHED_IDS[1]);
    expect(result.current.query.status).toBe("pending");
  });

  it("presents the cached page, stating that it is cached, while the request is pending", async () => {
    const { result } = await renderWarmCached(CACHED_TASKS, true);

    await waitFor(() => expect(idsOf(result.current)).toEqual(CACHED_IDS));
    expect(result.current.presentsCachedPage).toBe(true);
    expect(result.current.firstPagePending).toBe(false);
    // The request is still waiting: the cached page's cloud half is pending,
    // not unavailable, so the coverage line does not flash before the answer.
    expect(result.current.query.status).toBe("pending");
    expect(result.current.completeness?.cloudPage).toBe("pending");
  });

  it("keeps the cached page, with no error, after the request fails", async () => {
    const failure = deferred();
    mockHostClient.request.mockImplementation(() => failure.promise);
    const { result } = await renderWarmCached(CACHED_TASKS, true);
    await waitFor(() => expect(idsOf(result.current)).toEqual(CACHED_IDS));

    await act(async () => {
      failure.reject(new Error("pool unreachable"));
      await failure.promise.catch(() => undefined);
    });

    await waitFor(() => expect(result.current.query.status).toBe("error"));
    expect(idsOf(result.current)).toEqual(CACHED_IDS);
    expect(result.current.presentsCachedPage).toBe(true);
    expect(result.current.firstPageError).toBeNull();
    expect(result.current.firstPagePending).toBe(false);
    expect(result.current.completeness?.cloudPage).toBe("unavailable");
  });

  it("replaces the cached page with a settled answer", async () => {
    const answer = deferred();
    mockHostClient.request.mockImplementation(() => answer.promise);
    const { result } = await renderWarmCached(CACHED_TASKS, true);
    await waitFor(() => expect(idsOf(result.current)).toEqual(CACHED_IDS));

    await act(async () => {
      answer.resolve(historyPage([taskLight("fresh", null)]));
      await answer.promise;
    });

    await waitFor(() => expect(result.current.presentsCachedPage).toBe(false));
    expect(idsOf(result.current)).toEqual(["fresh"]);
    expect(result.current.completeness?.cloudPage).toBe("settled");
  });

  it("does not present an empty cached page while the request is pending", async () => {
    const { result } = await renderWarmCached([], true);

    // An empty cached page has nothing to stand in with: the list stays
    // loading until the request answers, never "No tasks yet." from the cache.
    await waitFor(() => expect(result.current.query.status).toBe("pending"));
    await act(async () => {
      await viewReplicaStore.warm(USER_ID);
    });
    expect(result.current.presentsCachedPage).toBe(false);
    expect(result.current.firstPagePending).toBe(true);
    expect(result.current.firstPage).toBeUndefined();
  });

  it("does not draw an answered reader again when the saved copy is rewritten", async () => {
    mockHostClient.request.mockResolvedValue(
      historyPage([taskLight("fresh", null)]),
    );
    const { result, draws } = await renderWarmCached(CACHED_TASKS, true);
    await waitFor(() =>
      expect(result.current.completeness?.cloudPage).toBe("settled"),
    );
    await act(async () => {
      await viewReplicaStore.drain();
    });
    const drawn = draws.length;
    const tasks = result.current.tasks;

    rewriteSavedCopy([taskLight("rewritten", null)]);

    expect(draws).toHaveLength(drawn);
    expect(result.current.tasks).toBe(tasks);
  });

  it("does not draw a disabled reader again when the saved copy is rewritten", async () => {
    const { result, draws } = await renderWarmCached(CACHED_TASKS, false);
    const drawn = draws.length;
    const tasks = result.current.tasks;
    expect(tasks).toEqual([]);

    rewriteSavedCopy([taskLight("rewritten", null)]);

    expect(draws).toHaveLength(drawn);
    expect(result.current.tasks).toBe(tasks);
  });

  it("adds the copy's pending rows in the draw that first says the cloud page is unavailable", async () => {
    const answered = settledComputerCloudPageAt16(
      [ownedCloudRow("fresh")],
      { hasMore: false, nextCursor: undefined },
      USER_ID,
    );
    mockHostClient.request.mockResolvedValue(answered);
    const { result, draws, queryClient } = await renderWarmCached(
      CACHED_TASKS,
      true,
    );
    await waitFor(() => expect(idsOf(result.current)).toEqual(["fresh"]));
    rewriteSavedCopy([ownedCloudRow("pending")]);

    markFirstPageUnavailable(queryClient, answered, "pending");

    await waitFor(() =>
      expect(result.current.completeness?.cloudPage).toBe("unavailable"),
    );
    const first = draws.find(
      (draw) => draw.completeness?.cloudPage === "unavailable",
    );
    if (first === undefined) throw new Error("Expected an unavailable draw");
    expect(idsOf(first)).toEqual(["fresh", "pending"]);
  });

  it("selects the copy's pending rows when the first page turns unavailable during the walk", async () => {
    const answered = settledComputerCloudPageAt16(
      [ownedCloudRow("fresh")],
      { hasMore: true, nextCursor: "a" },
      USER_ID,
    );
    const tail = deferred();
    mockHostClient.request.mockImplementation((_method, params) =>
      params.cursor === undefined ? Promise.resolve(answered) : tail.promise,
    );
    const { result, queryClient } = await renderWarmCached(CACHED_TASKS, true);
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    rewriteSavedCopy([ownedCloudRow("pending")]);

    // Started while the page is settled, so this run saw no copy at its start.
    const walk = result.current.fetchAllPages(new AbortController().signal);
    await waitFor(() =>
      expect(
        mockHostClient.request.mock.calls.some(
          ([, params]) => params.cursor === "a",
        ),
      ).toBe(true),
    );
    markFirstPageUnavailable(queryClient, answered, "pending");
    await act(async () => {
      tail.resolve(
        settledComputerCloudTailPageAt16([ownedCloudRow("tail")], {
          hasMore: false,
          nextCursor: undefined,
        }),
      );
      const selected = await walk;
      const ids = selected?.map((task) => task.epic?.light?.id);
      expect(ids).toEqual(["fresh", "pending", "tail"]);
    });
  });
});
