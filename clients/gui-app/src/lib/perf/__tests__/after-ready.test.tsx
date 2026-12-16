import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { RemoteFolderPickerDialog } from "@/components/remote-folder-picker-dialog";
import { markStartupComposerReady } from "@/lib/perf/startup-marks";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";
import {
  useRemoteFolderPickerStore,
  type FolderPickerIntent,
} from "@/stores/workspace/remote-folder-picker-store";

const requestCounts = {
  usageSummary: 0,
  prepareFolders: 0,
  browseFolders: 0,
};
const startupDemandsStarted = Promise.withResolvers<void>();

function noteRequest(): void {
  if (
    requestCounts.usageSummary > 0 &&
    requestCounts.prepareFolders + requestCounts.browseFolders > 0
  ) {
    startupDemandsStarted.resolve();
  }
}

const hostClientSpine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  schedulingPolicy: hostRpcSchedulingPolicy,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) =>
    hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: (() => {
      let next = 0;
      return () => `startup-request-${++next}`;
    })(),
    handlers: {
      "host.usage.summary": () => {
        requestCounts.usageSummary += 1;
        noteRequest();
        throw new Error("controlled usage request");
      },
      "workspace.prepareFolders": () => {
        requestCounts.prepareFolders += 1;
        noteRequest();
        throw new Error("controlled workspace request");
      },
      "workspace.browseFolders": () => {
        requestCounts.browseFolders += 1;
        noteRequest();
        throw new Error("controlled browse request");
      },
    },
  }),
});
hostClientSpine.setRequestContext(
  createRequestContextFixture({
    origin: "renderer",
    bearerToken: "after-ready-test",
  }),
);
const hostClient = hostClientSpine.createRequester(mockLocalHostEntry);

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClient,
}));

function activeObserverCount(queryClient: QueryClient): number {
  return queryClient
    .getQueryCache()
    .getAll()
    .reduce((count, query) => count + query.getObserversCount(), 0);
}

function waitForQueryFetchesToSettle(queryClient: QueryClient): Promise<void> {
  if (queryClient.isFetching() === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (queryClient.isFetching() !== 0) return;
      unsubscribe();
      resolve();
    });
  });
}

function isChatUsageRequest(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "chatId") === "chat-1"
  );
}

let queryClient: QueryClient | null = null;
let idleQueryClient: QueryClient | null = null;

beforeEach(() => {
  requestCounts.usageSummary = 0;
  requestCounts.prepareFolders = 0;
  requestCounts.browseFolders = 0;
  useChatUsageDialogStore.getState().close();
  useRemoteFolderPickerStore.setState({
    open: false,
    client: null,
    requestId: 0,
    showHiddenFolders: false,
    resolvePick: null,
  });
});

afterEach(async () => {
  cleanup();
  act(() => {
    useChatUsageDialogStore.getState().close();
    useRemoteFolderPickerStore.getState().settle(null);
  });
  if (queryClient !== null) {
    await queryClient.cancelQueries();
    queryClient.clear();
    queryClient = null;
  }
  if (idleQueryClient !== null) {
    await idleQueryClient.cancelQueries();
    idleQueryClient.clear();
    idleQueryClient = null;
  }
  vi.unstubAllGlobals();
});

describe("startup-controlled dialog work", () => {
  it("defers dormant work, serves immediate demand, and does not remount on idle", async () => {
    const idleCallbacks: Array<IdleRequestCallback> = [];
    vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
      idleCallbacks.push(callback);
      return idleCallbacks.length;
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false },
      },
    });
    queryClient = client;
    render(
      <QueryClientProvider client={client}>
        <ChatUsageDialog />
        <RemoteFolderPickerDialog />
      </QueryClientProvider>,
    );

    expect(activeObserverCount(client)).toBe(0);
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(requestCounts).toEqual({
      usageSummary: 0,
      prepareFolders: 0,
      browseFolders: 0,
    });
    expect(idleCallbacks).toHaveLength(0);

    act(() => markStartupComposerReady());
    expect(activeObserverCount(client)).toBe(0);
    expect(idleCallbacks).toHaveLength(1);
    expect(requestCounts).toEqual({
      usageSummary: 0,
      prepareFolders: 0,
      browseFolders: 0,
    });

    let pickResult: Promise<FolderPickerIntent | null> | undefined;
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Startup work",
      });
      pickResult = useRemoteFolderPickerStore
        .getState()
        .requestPick(hostClient);
    });
    await startupDemandsStarted.promise;
    await waitForQueryFetchesToSettle(client);

    expect(requestCounts.usageSummary).toBe(1);
    expect(requestCounts.prepareFolders).toBe(2);
    expect(requestCounts.browseFolders).toBe(1);
    expect(activeObserverCount(client)).toBeGreaterThan(1);
    expect(idleCallbacks).toHaveLength(1);

    const usageQuery = client
      .getQueryCache()
      .getAll()
      .find(
        (query) =>
          query.queryKey.includes("host.usage.summary") &&
          query.queryKey.some(isChatUsageRequest),
      );
    expect(usageQuery?.getObserversCount()).toBe(1);

    act(() => {
      useChatUsageDialogStore.getState().close();
      useRemoteFolderPickerStore.getState().settle(null);
    });
    await expect(pickResult).resolves.toBeNull();
    expect(activeObserverCount(client)).toBe(1);
    expect(usageQuery?.getObserversCount()).toBe(0);
    expect(usageQuery?.state.status).toBe("error");
    const queriesAfterClose = client.getQueryCache().getAll();
    const requestsAfterClose = { ...requestCounts };

    const idleClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false },
      },
    });
    idleQueryClient = idleClient;
    render(
      <QueryClientProvider client={idleClient}>
        <ChatUsageDialog />
      </QueryClientProvider>,
    );
    expect(activeObserverCount(idleClient)).toBe(0);
    expect(idleClient.getQueryCache().getAll()).toHaveLength(0);
    expect(requestCounts).toEqual(requestsAfterClose);

    const idleCallback = idleCallbacks.shift();
    if (idleCallback === undefined)
      throw new Error("expected the idle callback");
    const observerEvents: Array<"observerAdded" | "observerRemoved"> = [];
    const unsubscribeCache = client.getQueryCache().subscribe((event) => {
      if (event.type !== "observerAdded" && event.type !== "observerRemoved") {
        return;
      }
      observerEvents.push(event.type);
    });
    act(() => {
      idleCallback({ didTimeout: false, timeRemaining: () => 50 });
    });
    unsubscribeCache();

    expect(useChatUsageDialogStore.getState().target).toBeNull();
    expect(useRemoteFolderPickerStore.getState().open).toBe(false);
    expect(screen.queryByTestId("chat-usage-dialog")).toBeNull();
    expect(screen.queryByTestId("remote-folder-picker-dialog")).toBeNull();
    expect(requestCounts).toEqual(requestsAfterClose);
    expect(observerEvents).toEqual([]);
    expect(usageQuery?.getObserversCount()).toBe(0);
    const queriesAfterIdle = client.getQueryCache().getAll();
    for (const query of queriesAfterClose) {
      expect(queriesAfterIdle).toContain(query);
    }
    expect(activeObserverCount(client)).toBe(1);
    const disabledUsageObserver = queriesAfterIdle.find(
      (query) =>
        query.queryKey.includes("host.usage.summary") &&
        query.getObserversCount() === 1,
    );
    expect(disabledUsageObserver).toBeDefined();
    expect(client.isFetching()).toBe(0);
    expect(usageQuery?.state.status).toBe("error");
    expect(idleCallbacks).toHaveLength(0);
    expect(activeObserverCount(idleClient)).toBe(1);
    expect(
      idleClient
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            query.queryKey.includes("host.usage.summary") &&
            query.getObserversCount() === 1,
        ),
    ).toBe(true);
    expect(requestCounts).toEqual(requestsAfterClose);
  });
});
