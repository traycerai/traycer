import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ListPinnedTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  invalidateEpicListPinned,
  isHostUnsupportedError,
  useEpicListPinned,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  notePinnedConfirmedWrite,
  pinnedReplicaAddress,
  pinnedReplicaService,
  rememberPinnedList,
} from "@/lib/view-replica/pinned-replica";
import { taskLight } from "@/lib/view-replica/__tests__/replica-fixtures";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { useAuthStore } from "@/stores/auth/auth-store";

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
// One test file is one process: the first settled plan stays for every case,
// so every case here runs in a build with a pool.
settleProcessHostRpcTierPlan(poolEntry);

function requirePoolEntry() {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("pool fixture must build");
  return entry;
}

const VIEWER = "viewer-1";
const OTHER_VIEWER = "viewer-2";
const POOL_TIER = poolEntry.hostId;

function pinnedPage(...ids: readonly string[]): ListPinnedTasksResponse {
  return { version: "3", tasks: ids.map((id) => taskLight(id, null)) };
}

function pinnedIds(page: ListPinnedTasksResponse | undefined): string[] {
  return (page?.tasks ?? []).flatMap((task) => {
    const id = task.epic?.light?.id;
    return id === undefined ? [] : [id];
  });
}

function signInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/** A pending live read the test settles when it chooses. */
function deferredAnswer(): {
  readonly promise: Promise<ListPinnedTasksResponse>;
  readonly resolve: (page: ListPinnedTasksResponse) => void;
} {
  let resolve: (page: ListPinnedTasksResponse) => void = () => undefined;
  const promise = new Promise<ListPinnedTasksResponse>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

interface Fixture {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function createFixture(
  answer: () => ListPinnedTasksResponse | Promise<ListPinnedTasksResponse>,
): Fixture {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "list-pinned-request",
    handlers: { "epic.listPinned": answer },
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
  return { queryClient, messenger, Wrapper };
}

function listPinnedCallTiers(fixture: Fixture): string[] {
  return fixture.messenger.calls
    .filter((call) => call.method === "epic.listPinned")
    .map((call) => call.authority.endpoint.hostId);
}

beforeEach(async () => {
  await viewReplicaStore.warm(VIEWER);
  await viewReplicaStore.warm(OTHER_VIEWER);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
  clientRef.current = null;
  runtimeBindingRef.current = null;
  await viewReplicaStore.evict({ kind: "identity-retired" });
});

describe("useEpicListPinned", () => {
  it("sends nothing while no viewer is known, then reads once one signs in", async () => {
    const fixture = createFixture(() => pinnedPage("a"));
    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });

    expect(rendered.result.current.fetchStatus).toBe("idle");
    expect(listPinnedCallTiers(fixture)).toEqual([]);

    signInAs(VIEWER);
    rendered.rerender();

    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.data)).toEqual(["a"]),
    );
    expect(listPinnedCallTiers(fixture)).toEqual([POOL_TIER]);
  });

  it("paints the signed-in account's saved copy until the live read answers", async () => {
    signInAs(VIEWER);
    rememberPinnedList({
      accountId: VIEWER,
      servingTier: POOL_TIER,
      page: pinnedPage("saved"),
      observedAt: 100,
    });
    const live = deferredAnswer();
    const fixture = createFixture(() => live.promise);

    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });

    expect(pinnedIds(rendered.result.current.data)).toEqual(["saved"]);
    expect(rendered.result.current.isPlaceholderData).toBe(true);

    live.resolve(pinnedPage("live-1", "live-2"));
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.data)).toEqual([
        "live-1",
        "live-2",
      ]),
    );
    expect(rendered.result.current.isPlaceholderData).toBe(false);
  });

  it("never paints another account's saved copy", () => {
    signInAs(VIEWER);
    rememberPinnedList({
      accountId: OTHER_VIEWER,
      servingTier: POOL_TIER,
      page: pinnedPage("theirs"),
      observedAt: 100,
    });
    const fixture = createFixture(() => deferredAnswer().promise);

    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });

    expect(rendered.result.current.data).toBeUndefined();
  });

  it("saves each live answer under the answering account and tier for the next start", async () => {
    signInAs(VIEWER);
    const fixture = createFixture(() => pinnedPage("live"));
    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.data)).toEqual(["live"]),
    );

    const saved = viewReplicaStore.read(
      pinnedReplicaService,
      pinnedReplicaAddress(VIEWER, POOL_TIER),
    );
    expect(pinnedIds(saved?.page)).toEqual(["live"]);
  });

  it("refetches after invalidateEpicListPinned and not before", async () => {
    signInAs(VIEWER);
    let version = 0;
    const fixture = createFixture(() => ({
      version: String((version += 1)),
      tasks: [],
    }));
    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() =>
      expect(rendered.result.current.data?.version).toBe("1"),
    );
    rendered.rerender();
    expect(listPinnedCallTiers(fixture)).toHaveLength(1);

    await invalidateEpicListPinned(fixture.queryClient, null);

    await waitFor(() =>
      expect(rendered.result.current.data?.version).toBe("2"),
    );
  });

  it("timestamps replica writes from request start so a pre-write fetch settling after notePinnedConfirmedWrite cannot paint, while a post-write fetch can", async () => {
    signInAs(VIEWER);
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const first = deferredAnswer();
    let callCount = 0;
    let notifyFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });
    const fixture = createFixture(() => {
      callCount += 1;
      if (callCount === 1) {
        notifyFirstStarted();
        return first.promise;
      }
      return pinnedPage("fresh");
    });

    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });
    await firstStarted;

    // Confirmed pin write lands while fetch 1 (started at t=1_000) is still in flight.
    now = 2_000;
    notePinnedConfirmedWrite(VIEWER);

    // Fetch 1 settles later (t=3_000), but its observedAt was captured at t=1_000 < floor 2_000.
    now = 3_000;
    first.resolve(pinnedPage("stale"));
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.data)).toEqual(["stale"]),
    );
    const address = pinnedReplicaAddress(VIEWER, POOL_TIER);
    expect(viewReplicaStore.read(pinnedReplicaService, address)).toBeNull();

    // A refetch started after the write (t=4_000 > floor 2_000) saves a readable replica.
    now = 4_000;
    await invalidateEpicListPinned(fixture.queryClient, null);
    await waitFor(() =>
      expect(pinnedIds(rendered.result.current.data)).toEqual(["fresh"]),
    );
    expect(
      pinnedIds(viewReplicaStore.read(pinnedReplicaService, address)?.page),
    ).toEqual(["fresh"]);
  });

  it("ignores a numerically older version than the cached list (BigInt) while still accepting equal-version updates", async () => {
    signInAs(VIEWER);
    const responses: ListPinnedTasksResponse[] = [
      {
        version: "10",
        tasks: [taskLight("b", null), taskLight("a", null)],
      },
      // Multi-digit "10" vs "9": lexicographically "9" > "10", numerically 9n < 10n.
      {
        version: "9",
        tasks: [taskLight("a", null), taskLight("b", null)],
      },
      // Same version "10" with an added local pin or renamed task is accepted.
      {
        version: "10",
        tasks: [
          taskLight("b", null),
          taskLight("a", null),
          taskLight("local-pin", null),
        ],
      },
    ];
    const fixture = createFixture(() => {
      const next = responses.shift();
      if (next === undefined) {
        throw new Error("unexpected extra epic.listPinned call");
      }
      return next;
    });

    const rendered = renderHook(() => useEpicListPinned(), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() => {
      expect(rendered.result.current.data?.version).toBe("10");
      expect(pinnedIds(rendered.result.current.data)).toEqual(["b", "a"]);
    });

    // 1. Stale refetch returning version "9" does not overwrite cache or replica.
    await invalidateEpicListPinned(fixture.queryClient, null);
    await waitFor(() => {
      expect(listPinnedCallTiers(fixture)).toHaveLength(2);
      expect(rendered.result.current.fetchStatus).toBe("idle");
    });

    const address = pinnedReplicaAddress(VIEWER, POOL_TIER);
    expect(rendered.result.current.data?.version).toBe("10");
    expect(pinnedIds(rendered.result.current.data)).toEqual(["b", "a"]);
    const savedAfterStale = viewReplicaStore.read(
      pinnedReplicaService,
      address,
    );
    expect(savedAfterStale?.page.version).toBe("10");
    expect(pinnedIds(savedAfterStale?.page)).toEqual(["b", "a"]);

    // 2. Equal-version ("10") refetch with updated tasks updates both cache and replica.
    await invalidateEpicListPinned(fixture.queryClient, null);
    await waitFor(() => {
      expect(listPinnedCallTiers(fixture)).toHaveLength(3);
      expect(pinnedIds(rendered.result.current.data)).toEqual([
        "b",
        "a",
        "local-pin",
      ]);
    });

    expect(rendered.result.current.data?.version).toBe("10");
    const savedAfterEqual = viewReplicaStore.read(
      pinnedReplicaService,
      address,
    );
    expect(savedAfterEqual?.page.version).toBe("10");
    expect(pinnedIds(savedAfterEqual?.page)).toEqual(["b", "a", "local-pin"]);
  });
});

describe("invalidateEpicListPinned", () => {
  it("invalidates every epic.listPinned entry of the serving tier and no other method", async () => {
    const queryClient = new QueryClient();
    const pinnedKey = [
      ...hostQueryKeys.methodScope(POOL_TIER, "epic.listPinned"),
      "params",
    ];
    const otherMethodKey = [
      ...hostQueryKeys.methodScope(POOL_TIER, "epic.listTasks"),
      "params",
    ];
    queryClient.setQueryData(pinnedKey, pinnedPage("a"));
    queryClient.setQueryData(otherMethodKey, { tasks: [], hasMore: false });

    await invalidateEpicListPinned(queryClient, null);

    expect(queryClient.getQueryState(pinnedKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherMethodKey)?.isInvalidated).toBe(
      false,
    );
  });
});

describe("isHostUnsupportedError", () => {
  function rpcError(code: "E_HOST_UNSUPPORTED" | "RPC_ERROR"): HostRpcError {
    return new HostRpcError({
      code,
      message: "refused",
      requestId: "request-1",
      method: "epic.listPinned",
      fatalDetails: null,
    });
  }

  it("recognises only a host RPC error carrying E_HOST_UNSUPPORTED", () => {
    expect(isHostUnsupportedError(rpcError("E_HOST_UNSUPPORTED"))).toBe(true);
    expect(isHostUnsupportedError(rpcError("RPC_ERROR"))).toBe(false);
    expect(isHostUnsupportedError(new Error("E_HOST_UNSUPPORTED"))).toBe(false);
    expect(isHostUnsupportedError("E_HOST_UNSUPPORTED")).toBe(false);
  });
});
