import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ListPinnedTasksResponse,
  ReorderPinnedTasksRequest,
  ReorderPinnedTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  invalidateEpicListPinned,
  useEpicListPinned,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { useEpicReorderPinned } from "@/hooks/epic/use-epic-reorder-pinned-mutation";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query/query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  historyReplicaAddress,
  historyReplicaService,
  rememberHistoryFirstPage,
} from "@/lib/view-replica/history-replica";
import {
  pinnedReplicaAddress,
  pinnedReplicaService,
  rememberPinnedList,
} from "@/lib/view-replica/pinned-replica";
import {
  historyPage,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("sonner", () => {
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      error: vi.fn(),
      success: vi.fn(),
      dismiss: vi.fn(),
    }),
  };
});

const clientRef = vi.hoisted(() => ({
  current: null as HostClient<HostRpcRegistry> | null,
}));
const runtimeBindingRef = vi.hoisted(() => ({
  current: null as HostRuntimeBinding<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    getHostBindingSnapshot: () => runtimeBindingRef.current,
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => {
      if (clientRef.current === null) {
        throw new Error("host client fixture is not installed");
      }
      return clientRef.current;
    },
  };
});

const poolEntry = requirePoolEntry();
settleProcessHostRpcTierPlan(poolEntry);

function requirePoolEntry() {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("pool fixture must build");
  return entry;
}

const VIEWER = "viewer-1";
const POOL_TIER = poolEntry.hostId;

function pinnedPage(
  version: string,
  ids: readonly string[],
): ListPinnedTasksResponse {
  return { version, tasks: ids.map((id) => taskLight(id, null)) };
}

function pinnedIds(page: ListPinnedTasksResponse | undefined): string[] {
  return (page?.tasks ?? []).flatMap((task) => {
    const id = task.epic?.light?.id;
    return id === undefined ? [] : [id];
  });
}

function rpcError(method: string, message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "reorder-req-1",
    method,
    fatalDetails: null,
  });
}

interface Fixture {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  setListHandler: (
    handler: () => ListPinnedTasksResponse | Promise<ListPinnedTasksResponse>,
  ) => void;
  setReorderHandler: (
    handler: (
      params: ReorderPinnedTasksRequest,
    ) => ReorderPinnedTasksResponse | Promise<ReorderPinnedTasksResponse>,
  ) => void;
}

function createFixture(initialPage: ListPinnedTasksResponse): Fixture {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
  let listHandler: () =>
    | ListPinnedTasksResponse
    | Promise<ListPinnedTasksResponse> = () => initialPage;
  let reorderHandler: (
    params: ReorderPinnedTasksRequest,
  ) =>
    | ReorderPinnedTasksResponse
    | Promise<ReorderPinnedTasksResponse> = () => ({
    saved: true,
    version: "2",
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "reorder-pinned-request",
    handlers: {
      "epic.listPinned": () => listHandler(),
      "epic.reorderPinned": (params) => reorderHandler(params),
    },
  });
  const hostById = new Map<string, HostDirectoryEntry>([
    [poolEntry.hostId, poolEntry],
  ]);
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => hostById.get(hostId) ?? null,
    messenger,
    routing: {
      plan: settleProcessHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () =>
        readHostServingDecision((hostId) => hostById.get(hostId) ?? null),
    },
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test",
      identity: { userId: VIEWER, username: VIEWER, providerHandle: VIEWER },
    }),
  );
  clientRef.current = client;
  const binding = Object.assign(Object.create(null), {
    hostClient: client,
  }) as HostRuntimeBinding<HostRpcRegistry>;
  runtimeBindingRef.current = binding;
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  return {
    queryClient,
    messenger,
    Wrapper,
    setListHandler: (handler) => {
      listHandler = handler;
    },
    setReorderHandler: (handler) => {
      reorderHandler = handler;
    },
  };
}

function usePinnedHarness() {
  const list = useEpicListPinned();
  const reorder = useEpicReorderPinned();
  return { list, reorder };
}

beforeEach(async () => {
  vi.clearAllMocks();
  await viewReplicaStore.warm(VIEWER);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: VIEWER, email: `${VIEWER}@example.com` },
      { userId: VIEWER, username: VIEWER },
      [],
    );
});

afterEach(async () => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  clientRef.current = null;
  runtimeBindingRef.current = null;
  await viewReplicaStore.evict({ kind: "identity-retired" });
});

describe("useEpicReorderPinned", () => {
  it("writes the optimistic order immediately, then on save adopts version, updates the replica, marks History confirmed, and invalidates History", async () => {
    const initial = pinnedPage("4", ["a", "b"]);
    const reorderedTasks = [taskLight("b", null), taskLight("a", null)];
    const fixture = createFixture(initial);

    let resolveReorder: (value: ReorderPinnedTasksResponse) => void = () =>
      undefined;
    let notifyDispatched: () => void = () => undefined;
    const dispatched = new Promise<void>((resolve) => {
      notifyDispatched = resolve;
    });
    const capturedRequests: ReorderPinnedTasksRequest[] = [];
    fixture.setReorderHandler((params) => {
      capturedRequests.push(params);
      notifyDispatched();
      return new Promise<ReorderPinnedTasksResponse>((resolve) => {
        resolveReorder = resolve;
      });
    });

    // Seed a History page in both TanStack Query and the saved replica so
    // noteHistoryConfirmedWrite and reconcilePinPages are observable through
    // their real stores.
    const historyKey = cloudEpicTasksQueryKey(
      POOL_TIER,
      VIEWER,
      LIST_CLOUD_TASKS_REQUEST,
    );
    fixture.queryClient.setQueryData(historyKey, {
      tasks: initial.tasks,
      hasMore: false,
    });
    const historyAddress = historyReplicaAddress(
      VIEWER,
      POOL_TIER,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (historyAddress === null) {
      throw new Error("history replica address must resolve");
    }
    rememberHistoryFirstPage({
      accountId: VIEWER,
      hostId: POOL_TIER,
      request: LIST_CLOUD_TASKS_REQUEST,
      page: historyPage(initial.tasks),
      observedAt: Date.now() - 10_000,
    });
    expect(
      viewReplicaStore.read(historyReplicaService, historyAddress),
    ).not.toBeNull();

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]),
    );

    let mutationPromise: Promise<ReorderPinnedTasksResponse> | null = null;
    act(() => {
      mutationPromise = rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "4",
        optimisticTasks: reorderedTasks,
      });
    });

    await dispatched;
    // Optimistic order is painted before the RPC resolves.
    expect(capturedRequests).toEqual([
      { taskIds: ["b", "a"], expectedVersion: "4" },
    ]);
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["b", "a"]),
    );

    await act(async () => {
      resolveReorder({ saved: true, version: "5" });
      if (mutationPromise !== null) {
        await mutationPromise;
      }
    });

    expect(rendered.result.current.list.data?.version).toBe("5");
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["b", "a"]);

    // Saved replica holds the new version and order for cold starts.
    const saved = viewReplicaStore.read(
      pinnedReplicaService,
      pinnedReplicaAddress(VIEWER, POOL_TIER),
    );
    expect(saved?.page.version).toBe("5");
    expect(pinnedIds(saved?.page)).toEqual(["b", "a"]);

    // History replica is invalidated by noteHistoryConfirmedWrite, and the
    // inactive History query entry is removed by reconcilePinPages.
    expect(
      viewReplicaStore.read(historyReplicaService, historyAddress),
    ).toBeNull();
    expect(fixture.queryClient.getQueryState(historyKey)).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("restores the prior order at once on refusal even if the refetch fails, and refetches quietly", async () => {
    const initial = pinnedPage("4", ["a", "b"]);
    const fixture = createFixture(initial);
    let listCalls = 0;
    let resolveRefetchStart: () => void = () => undefined;
    const refetchStarted = new Promise<void>((resolve) => {
      resolveRefetchStart = resolve;
    });
    let rejectRefetch: (error: Error) => void = () => undefined;
    const refetchFailure = new Promise<ListPinnedTasksResponse>(
      (_resolve, reject) => {
        rejectRefetch = reject;
      },
    );

    fixture.setListHandler(() => {
      listCalls += 1;
      if (listCalls === 1) return initial;
      resolveRefetchStart();
      return refetchFailure;
    });
    fixture.setReorderHandler(() => ({ saved: false }));

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]),
    );

    let mutationPromise: Promise<ReorderPinnedTasksResponse> | null = null;
    act(() => {
      mutationPromise = rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "4",
        optimisticTasks: [taskLight("b", null), taskLight("a", null)],
      });
    });

    await refetchStarted;
    // Prior order is already restored before the refetch settles.
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]);

    await act(async () => {
      rejectRefetch(rpcError("epic.listPinned", "refetch failed"));
      if (mutationPromise !== null) {
        await mutationPromise;
      }
    });

    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]);
    expect(listCalls).toBe(2);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("toasts only when a subsequent refusal was sent from the refreshed list, and clears the kept version on save", async () => {
    const fixture = createFixture(pinnedPage("1", ["a", "b"]));
    let serverPage = pinnedPage("1", ["a", "b"]);
    fixture.setListHandler(() => serverPage);
    fixture.setReorderHandler(() => ({ saved: false }));

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]),
    );

    // 1. First refusal: server is already on version "2", so quiet refetch loads "2".
    serverPage = pinnedPage("2", ["b", "a"]);
    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "1",
        optimisticTasks: [taskLight("b", null), taskLight("a", null)],
      });
    });
    await waitFor(() =>
      expect(rendered.result.current.list.data?.version).toBe("2"),
    );
    expect(toast.error).not.toHaveBeenCalled();

    // 2. Refusal of a drag sent from that refreshed list (expectedVersion "2"):
    // shows "Couldn't save the order." and refreshes to version "3".
    serverPage = pinnedPage("3", ["a", "b"]);
    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["a", "b"],
        expectedVersion: "2",
        optimisticTasks: [taskLight("a", null), taskLight("b", null)],
      });
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Couldn't save the order.");
    await waitFor(() =>
      expect(rendered.result.current.list.data?.version).toBe("3"),
    );

    // 3. A refusal sent from a later/different list (expectedVersion "9" != kept "3"):
    // stays quiet and replaces the kept version with "10".
    vi.mocked(toast.error).mockClear();
    serverPage = pinnedPage("10", ["b", "a"]);
    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["a", "b"],
        expectedVersion: "9",
        optimisticTasks: [taskLight("a", null), taskLight("b", null)],
      });
    });
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(rendered.result.current.list.data?.version).toBe("10"),
    );

    // 4. A save in between clears the kept version ("10"), so a later refusal
    // with the saved version ("11") stays quiet.
    fixture.setReorderHandler(() => ({ saved: true, version: "11" }));
    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["a", "b"],
        expectedVersion: "10",
        optimisticTasks: [taskLight("a", null), taskLight("b", null)],
      });
    });
    await waitFor(() =>
      expect(rendered.result.current.list.data?.version).toBe("11"),
    );

    fixture.setReorderHandler(() => ({ saved: false }));
    serverPage = pinnedPage("12", ["b", "a"]);
    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "11",
        optimisticTasks: [taskLight("b", null), taskLight("a", null)],
      });
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("restores the prior order and toasts on host error", async () => {
    const initial = pinnedPage("4", ["a", "b"]);
    const fixture = createFixture(initial);
    fixture.setReorderHandler(() =>
      Promise.reject(rpcError("epic.reorderPinned", "host unreachable")),
    );

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]),
    );

    await act(async () => {
      await expect(
        rendered.result.current.reorder.mutateAsync({
          taskIds: ["b", "a"],
          expectedVersion: "4",
          optimisticTasks: [taskLight("b", null), taskLight("a", null)],
        }),
      ).rejects.toThrow("host unreachable");
    });

    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]);
    expect(toast.error).toHaveBeenCalledWith("Couldn't save the order.");
  });

  it("cancels an in-flight cold-start epic.listPinned fetch on drag so a late pre-drag answer cannot overwrite the saved order or replica", async () => {
    rememberPinnedList({
      accountId: VIEWER,
      servingTier: POOL_TIER,
      page: pinnedPage("7", ["a", "b"]),
      observedAt: 100,
    });
    let resolveInitialList: (page: ListPinnedTasksResponse) => void = () =>
      undefined;
    let notifyInitialStarted: () => void = () => undefined;
    const initialStarted = new Promise<void>((resolve) => {
      notifyInitialStarted = resolve;
    });
    const fixture = createFixture(pinnedPage("7", ["a", "b"]));
    fixture.setListHandler(() => {
      notifyInitialStarted();
      return new Promise<ListPinnedTasksResponse>((resolve) => {
        resolveInitialList = resolve;
      });
    });
    fixture.setReorderHandler(() => ({ saved: true, version: "8" }));

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await initialStarted;
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]);
    expect(rendered.result.current.list.isPlaceholderData).toBe(true);

    await act(async () => {
      await rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "7",
        optimisticTasks: [taskLight("b", null), taskLight("a", null)],
      });
    });

    // Late resolution of the cancelled pre-drag initial fetch must not overwrite cache or replica.
    await act(async () => {
      resolveInitialList(pinnedPage("7", ["a", "b"]));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(rendered.result.current.list.data?.version).toBe("8");
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["b", "a"]);
    const saved = viewReplicaStore.read(
      pinnedReplicaService,
      pinnedReplicaAddress(VIEWER, POOL_TIER),
    );
    expect(saved?.page.version).toBe("8");
    expect(pinnedIds(saved?.page)).toEqual(["b", "a"]);
  });

  it("restarts the initial epic.listPinned fetch when a cold-start drag errors before the first read settled", async () => {
    rememberPinnedList({
      accountId: VIEWER,
      servingTier: POOL_TIER,
      page: pinnedPage("7", ["a", "b"]),
      observedAt: 100,
    });
    let listCalls = 0;
    let notifyFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });
    const fixture = createFixture(pinnedPage("7", ["a", "b"]));
    fixture.setListHandler(() => {
      listCalls += 1;
      if (listCalls === 1) {
        notifyFirstStarted();
        return new Promise<ListPinnedTasksResponse>(() => undefined);
      }
      return pinnedPage("9", ["c", "d"]);
    });
    fixture.setReorderHandler(() =>
      Promise.reject(rpcError("epic.reorderPinned", "offline")),
    );

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await firstStarted;
    expect(rendered.result.current.list.isPlaceholderData).toBe(true);

    await act(async () => {
      await expect(
        rendered.result.current.reorder.mutateAsync({
          taskIds: ["b", "a"],
          expectedVersion: "7",
          optimisticTasks: [taskLight("b", null), taskLight("a", null)],
        }),
      ).rejects.toThrow("offline");
    });

    await waitFor(() => {
      expect(listCalls).toBe(2);
      expect(rendered.result.current.list.isPlaceholderData).toBe(false);
      expect(rendered.result.current.list.data?.version).toBe("9");
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["c", "d"]);
    });
    expect(toast.error).toHaveBeenCalledWith("Couldn't save the order.");
  });

  it("cancels an epic.listPinned refetch started while reorder is in flight so its stale pre-save answer cannot overwrite the saved order or replica", async () => {
    const initial = pinnedPage("10", ["a", "b"]);
    const fixture = createFixture(initial);
    let listCalls = 0;
    let notifyMidFlightRefetchStarted: () => void = () => undefined;
    const midFlightRefetchStarted = new Promise<void>((resolve) => {
      notifyMidFlightRefetchStarted = resolve;
    });
    let resolveMidFlightRefetch: (page: ListPinnedTasksResponse) => void = () =>
      undefined;
    fixture.setListHandler(() => {
      listCalls += 1;
      if (listCalls === 1) return initial;
      notifyMidFlightRefetchStarted();
      return new Promise<ListPinnedTasksResponse>((resolve) => {
        resolveMidFlightRefetch = resolve;
      });
    });

    let notifyReorderDispatched: () => void = () => undefined;
    const reorderDispatched = new Promise<void>((resolve) => {
      notifyReorderDispatched = resolve;
    });
    let resolveReorder: (value: ReorderPinnedTasksResponse) => void = () =>
      undefined;
    fixture.setReorderHandler(() => {
      notifyReorderDispatched();
      return new Promise<ReorderPinnedTasksResponse>((resolve) => {
        resolveReorder = resolve;
      });
    });

    const rendered = renderHook(() => usePinnedHarness(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.list.data)).toEqual(["a", "b"]),
    );

    let mutationPromise: Promise<ReorderPinnedTasksResponse> | null = null;
    act(() => {
      mutationPromise = rendered.result.current.reorder.mutateAsync({
        taskIds: ["b", "a"],
        expectedVersion: "10",
        optimisticTasks: [taskLight("b", null), taskLight("a", null)],
      });
    });
    await reorderDispatched;

    // A debounced historyInvalidation triggers epic.listPinned while reorder is still in flight.
    const invalidationPromise = invalidateEpicListPinned(
      fixture.queryClient,
      null,
    );
    await midFlightRefetchStarted;
    await waitFor(() =>
      expect(rendered.result.current.list.fetchStatus).toBe("fetching"),
    );

    // Reorder saves at version "11"; onSuccess cancels the in-flight refetch before writing.
    await act(async () => {
      resolveReorder({ saved: true, version: "11" });
      if (mutationPromise !== null) {
        await mutationPromise;
      }
      await invalidationPromise;
    });

    // The in-flight refetch was cancelled before its pre-save response ever arrived.
    expect(rendered.result.current.list.fetchStatus).toBe("idle");
    expect(rendered.result.current.list.data?.version).toBe("11");
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["b", "a"]);

    // Even when that pre-save read resolves afterward with stale version "10", cache and replica keep "11".
    await act(async () => {
      resolveMidFlightRefetch(pinnedPage("10", ["a", "b"]));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(rendered.result.current.list.data?.version).toBe("11");
    expect(pinnedIds(rendered.result.current.list.data)).toEqual(["b", "a"]);
    const saved = viewReplicaStore.read(
      pinnedReplicaService,
      pinnedReplicaAddress(VIEWER, POOL_TIER),
    );
    expect(saved?.page.version).toBe("11");
    expect(pinnedIds(saved?.page)).toEqual(["b", "a"]);
  });
});
