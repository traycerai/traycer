import { createElement, type ReactNode } from "react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useBrowserCatalogInventory } from "@/hooks/browser/use-browser-catalog-inventory";
import { useSimulatorCatalogInventory } from "@/hooks/simulator/use-simulator-catalog-inventory";
import { useCatalogInvalidation } from "@/hooks/host/use-catalog-invalidation";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  recordStreamClientViewer,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  focusManager.setFocused(undefined);
});

function client(userId: string): FakeStreamClient {
  const stream = new FakeStreamClient(true);
  recordStreamClientViewer(stream, userId);
  return stream;
}

function wrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function binding(
  wsStreamClient: FakeStreamClient,
  hostId: string,
): StreamRuntimeBinding {
  return { wsStreamClient, hostId, retain: null };
}

describe("useCatalogInvalidation", () => {
  it("attaches to the host stream, invalidates its exact host/task/viewer query, and detaches on host switch", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { refetchOnWindowFocus: false, refetchInterval: false },
      },
    });
    const first = client("viewer-1");
    const second = client("viewer-1");
    const firstKey = hostQueryKeys.browserCatalog(
      "host-a",
      "task-1",
      "viewer-1",
    );
    const unrelatedKey = hostQueryKeys.browserCatalog(
      "host-a",
      "task-1",
      "viewer-2",
    );
    const secondKey = hostQueryKeys.browserCatalog(
      "host-b",
      "task-1",
      "viewer-1",
    );
    queryClient.setQueryData(firstKey, { records: [] });
    queryClient.setQueryData(unrelatedKey, { records: [] });
    queryClient.setQueryData(secondKey, { records: [] });
    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(
      binding(first, "host-a"),
    );

    const hook = renderHook(
      ({ hostId }: { readonly hostId: string }) =>
        useCatalogInvalidation({
          catalog: "browser",
          epicId: "task-1",
          hostId,
          userId: "viewer-1",
          enabled: true,
          query: { isFetched: true, data: { scope: "cloud" } },
        }),
      { initialProps: { hostId: "host-a" }, wrapper: wrapper(queryClient) },
    );

    expect(first.subscribes).toEqual([
      {
        method: "host.catalog.subscribe",
        params: { catalog: "browser", epicId: "task-1" },
      },
    ]);
    const firstSession = first.sessions[0];
    act(() =>
      firstSession.emit({ kind: "invalidate", hasBinaryPayload: false }, null),
    );
    expect(queryClient.getQueryState(firstKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);

    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(
      binding(second, "host-b"),
    );
    hook.rerender({ hostId: "host-b" });
    expect(firstSession.closed).toBe(true);
    queryClient.setQueryData(firstKey, { records: [] });
    act(() =>
      firstSession.emit({ kind: "invalidate", hasBinaryPayload: false }, null),
    );
    expect(queryClient.getQueryState(firstKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(secondKey)?.isInvalidated).toBe(false);

    const secondSession = second.sessions[0];
    act(() => {
      secondSession.emitStatus("reconnecting");
      secondSession.emitStatus("open");
      secondSession.emit({ kind: "invalidate", hasBinaryPayload: false }, null);
    });
    expect(queryClient.getQueryState(secondKey)?.isInvalidated).toBe(true);
    hook.unmount();
    expect(secondSession.closed).toBe(true);
    queryClient.clear();
  });

  it("shows publication and removal from another computer without a poll or focus event", async () => {
    // Background windows receive neither focus refetches nor foreground polling.
    focusManager.setFocused(false);
    const queryClient = new QueryClient();
    const epicId = "task-1";
    const row = {
      epicId,
      hostId: "computer-a",
      sessionId: "session-1",
      inventoryRevision: 1,
      lastActivityAt: 100,
    };
    const browser = {
      ...row,
      tabs: [{ tabId: "tab-1", title: "Docs", url: "https://example.com" }],
    };
    const simulator = {
      ...row,
      instanceKey: "phone",
      simulatorId: "sim-1",
      name: "Phone",
      platform: "ios" as const,
      version: "18",
      cloneOf: null,
      drivenByAgent: false,
      idleUntil: null,
      endedReason: null,
    };
    let version = 0;
    let calls = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) =>
        id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => String(++calls),
        handlers: {
          "browser.catalog.read": () => ({
            kind: "available",
            snapshot: { version, records: version === 1 ? [browser] : [] },
          }),
          "simulator.catalog.read": () => ({
            kind: "available",
            snapshot: { version, records: version === 1 ? [simulator] : [] },
          }),
        },
      }),
    });
    const context = createRequestContextFixture({ origin: "renderer" });
    spine.setRequestContext(context);
    const readerClient = spine.createRequester(mockLocalHostEntry);
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "browser.catalog.read",
      "simulator.catalog.read",
    ]);
    const stream = client(context.identity.userId);
    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(
      binding(stream, mockLocalHostEntry.hostId),
    );
    const hook = renderHook(
      () => ({
        browser: useBrowserCatalogInventory({ epicId, readerClient }),
        simulator: useSimulatorCatalogInventory({ epicId, readerClient }),
      }),
      { wrapper: wrapper(queryClient) },
    );
    await waitFor(() => expect(stream.sessions).toHaveLength(2));
    const refresh = () => {
      for (const session of stream.sessions) {
        session.emit({ kind: "invalidate", hasBinaryPayload: false }, null);
      }
    };
    version = 1;
    act(() => {
      refresh();
      refresh();
    });
    await waitFor(() => {
      expect(hook.result.current.browser.records).toEqual([browser]);
      expect(hook.result.current.simulator.records).toEqual([simulator]);
    });
    version = 2;
    act(refresh);
    await waitFor(() => {
      expect(hook.result.current.browser.records).toEqual([]);
      expect(hook.result.current.simulator.records).toEqual([]);
    });
    hook.unmount();
    queryClient.clear();
  });

  it("drops an ambient subscription when the signed-in viewer changes on the same host", () => {
    const queryClient = new QueryClient();
    const stream = client("viewer-1");
    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(
      binding(stream, "host-a"),
    );
    const hook = renderHook(
      ({ userId }: { readonly userId: string }) =>
        useCatalogInvalidation({
          catalog: "browser",
          epicId: "task-1",
          hostId: "host-a",
          userId,
          enabled: true,
          query: { isFetched: true, data: { scope: "cloud" } },
        }),
      {
        initialProps: { userId: "viewer-1" },
        wrapper: wrapper(queryClient),
      },
    );
    const session = stream.sessions[0];
    hook.rerender({ userId: "viewer-2" });
    expect(session.closed).toBe(true);
    expect(stream.subscribes).toHaveLength(1);
    hook.unmount();
    queryClient.clear();
  });

  it("does not subscribe for a signed-out viewer or a disabled catalog", () => {
    const queryClient = new QueryClient();
    const stream = client("viewer-1");
    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(
      binding(stream, "host-a"),
    );
    const hook = renderHook(
      ({
        userId,
        enabled,
      }: {
        readonly userId: string | null;
        readonly enabled: boolean;
      }) =>
        useCatalogInvalidation({
          catalog: "simulator",
          epicId: "task-1",
          hostId: "host-a",
          userId,
          enabled,
          query: { isFetched: true, data: { scope: "cloud" } },
        }),
      {
        initialProps: { userId: null as string | null, enabled: true },
        wrapper: wrapper(queryClient),
      },
    );
    expect(stream.subscribes).toEqual([]);
    hook.rerender({ userId: "viewer-1", enabled: false });
    expect(stream.subscribes).toEqual([]);
    hook.unmount();
    queryClient.clear();
  });
});
