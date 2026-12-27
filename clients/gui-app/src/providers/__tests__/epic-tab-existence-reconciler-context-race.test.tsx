import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { EpicTabExistenceReconciler } from "@/providers/epic-tab-existence-reconciler";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  collectOpenEpicIds,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { clearSessionCreatedEpics } from "@/lib/epics/session-created-epics";

const HOST_ID = "host-reconciler-context-race";
const USER_A = "user-a";
const USER_B = "user-b";
const OPEN_EPIC_ID = "epic-persisted-for-user-a";

const directoryEntry: HostDirectoryEntry = {
  hostId: HOST_ID,
  label: "Context-race host",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:4765/rpc",
  // Below the dial floor the reconciler cannot pin a client, so it never probes.
  version: "2.0.0",
  transportDialability: "dialable",
};

const fixture = vi.hoisted(() => {
  const requestContext = {};
  // The user the spine's credential lease is bound to; `null` before it binds.
  const lease: { userId: string | null } = { userId: "user-b" };
  const changeListeners = new Set<() => void>();
  const runtimeClient = {
    getActiveHostId: () => HOST_ID,
    getRequestContext: () => requestContext,
    getRequestContextUserId: () => lease.userId,
    onChange: (listener: () => void) => {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    requestWithSignal: vi.fn(
      (
        _method: string,
        _params: object,
        _signal: AbortSignal | undefined,
      ): Promise<ListTasksResponse> => {
        fixture.dispatchedAs.push(lease.userId);
        return Promise.resolve({ tasks: [], hasMore: false });
      },
    ),
    createRequester: () => runtimeClient,
  };
  return {
    lease,
    dispatchedAs: new Array<string | null>(),
    emitChange: () => {
      for (const listener of [...changeListeners]) listener();
    },
    requestWithSignal: runtimeClient.requestWithSignal,
    runtimeClient,
  };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => fixture.runtimeClient,
  useHostRuntimeClient: () => fixture.runtimeClient,
  useHostCompatibility: () => ({ status: "compatible" }),
  useHostBinding: () => ({
    directory: {
      awaitsFirstListing: () => false,
      snapshot: () => [directoryEntry],
      onChange: () => ({ dispose: () => undefined }),
    },
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [directoryEntry],
    isSuccess: true,
    fetchStatus: "idle",
  }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  // The render that created this reconciliation run still names A. Before
  // the local-home query dispatches, the live HostClient has already moved to
  // B. A generic query would deliver B's empty page into A's destructive run.
  useReactiveHostReadiness: () => ({
    hostId: HOST_ID,
    requestContextUserId: USER_A,
    isReady: true,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: () => new Set([OPEN_EPIC_ID]),
}));

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridgeHydrated: () => true,
}));

describe("EpicTabExistenceReconciler request-context race", () => {
  beforeEach(() => {
    fixture.lease.userId = USER_B;
    fixture.dispatchedAs.length = 0;
    fixture.requestWithSignal.mockClear();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.installSourceReconciliation();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_A, userName: "User A", email: "a@example.com" },
        { userId: USER_A, username: "user-a" },
        [],
      );
    useEpicCanvasStore.getState().openEpicTab(OPEN_EPIC_ID, "Persisted A");
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.getState().closeTabsForEpics([OPEN_EPIC_ID]);
    useInitialChatHandoffStore.getState().resetForTests();
    clearSessionCreatedEpics();
    vi.restoreAllMocks();
  });

  it("does not let B's local-home page decide A's destructive reconciliation run", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicTabExistenceReconciler />
      </QueryClientProvider>,
    );

    const readLocalHomeQuery = () =>
      queryClient
        .getQueryCache()
        .getAll()
        .find((query) => query.queryKey.includes("epic.listTasks"));

    await waitFor(() => {
      const localHomeQuery = readLocalHomeQuery();
      if (localHomeQuery === undefined) {
        throw new Error("Expected the local-home query to be created.");
      }
      expect(["error", "success"]).toContain(localHomeQuery.state.status);
    });

    // The frozen run is A, but B is a genuinely reachable live requester. The
    // scoped primitive must reject before transport dispatch; otherwise B's
    // empty page becomes A's local-home exemption set and closes this tab.
    expect(fixture.dispatchedAs).toEqual([]);
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    const localHomeQuery = readLocalHomeQuery();
    if (localHomeQuery === undefined) {
      throw new Error("Expected the local-home query to remain cached.");
    }
    expect(localHomeQuery.state.status).toBe("error");
    queryClient.clear();
  });

  // The run's user is signed in, but the spine client's lease is not bound
  // yet, so no pinned requester can be built. The compiled reconciler built
  // its probes behind a memo on the directory alone, and kept "no probes" once
  // the lease bound: the run never asked the hosts for their local copies.
  it("probes the hosts once the spine's credential lease is bound", async () => {
    fixture.lease.userId = null;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicTabExistenceReconciler />
      </QueryClientProvider>,
    );

    act(() => {
      fixture.lease.userId = USER_A;
      fixture.emitChange();
    });

    await waitFor(() => {
      expect(fixture.dispatchedAs).toEqual([USER_A]);
    });
    queryClient.clear();
  });
});
