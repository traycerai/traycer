import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { useRefreshProviders } from "@/hooks/providers/use-refresh-providers";
import { useTabRefreshProviders } from "@/hooks/providers/use-tab-refresh-providers";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";

type ProvidersList = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type ExtendedProvidersList = ProvidersList & { readonly futureKey: string };

const runtimeMock = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostClient: () => runtimeMock.client,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => runtimeMock.client,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => runtimeMock.client,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => mockLocalHostEntry.hostId,
}));

function pendingProvider(): ProviderCliState {
  const providerId: ProviderId = "claude-code";
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: true,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
  };
}

describe("useRefreshProviders", () => {
  afterEach(() => {
    runtimeMock.client = null;
    cleanup();
  });

  it("resets a capped providers episode before active and tab-scoped forceAuthRefresh", async () => {
    const queryClient = createAppQueryClient();
    let requestSeq = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      schedulingPolicy: hostRpcSchedulingPolicy,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestSeq += 1;
          return `req-${String(requestSeq)}`;
        },
        handlers: {
          "providers.list": () => ({
            providers: [pendingProvider()],
            native: null,
            shownCopy: null,
            shownRows: null,
          }),
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    runtimeMock.client = spine.createRequester(mockLocalHostEntry);
    const queryKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      mockLocalHostEntry.hostId,
      "providers.list",
      { native: null },
    );
    const coordinator = getConditionPollEpisodeCoordinator(queryClient);
    const interval = coordinator.refetchIntervalFor("providers.list");
    const pendingResponse = { providers: [pendingProvider()] };
    queryClient.setQueryData(queryKey, pendingResponse);
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: () => Promise.resolve(pendingResponse),
      meta: stampHostRpcMethod(undefined, "providers.list"),
      retry: false,
      refetchInterval: interval,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    for (let index = 0; index < 7; index += 1) {
      queryClient.setQueryData(queryKey, pendingResponse);
    }

    const query = queryClient.getQueryCache().find({
      queryKey,
      exact: true,
    });
    if (query === undefined) throw new Error("Expected providers query");
    expect(interval(query)).toBe(30_000);

    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        active: useRefreshProviders(),
        tab: useTabRefreshProviders(),
      }),
      {
        wrapper: Wrapper,
      },
    );
    await act(async () => {
      await result.current.active();
    });

    expect(interval(query)).toBe(800);
    for (let index = 0; index < 7; index += 1) {
      queryClient.setQueryData(queryKey, pendingResponse);
    }
    expect(interval(query)).toBe(30_000);
    await act(async () => {
      await result.current.tab();
    });
    expect(interval(query)).toBe(800);
    unsubscribe();
    coordinator.dispose();
  });

  it("invalidates both harness catalogs alongside the direct providers.list write - a sign-in can now flip `available`", async () => {
    const queryClient = createAppQueryClient();
    let requestSeq = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      schedulingPolicy: hostRpcSchedulingPolicy,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestSeq += 1;
          return `req-${String(requestSeq)}`;
        },
        handlers: {
          "providers.list": () => ({
            providers: [pendingProvider()],
            native: null,
            shownCopy: null,
            shownRows: null,
          }),
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    runtimeMock.client = spine.createRequester(mockLocalHostEntry);

    const guiKey = hostQueryKeys.method<
      HostRpcRegistry,
      "agent.gui.listHarnesses"
    >(mockLocalHostEntry.hostId, "agent.gui.listHarnesses", {});
    const tuiKey = hostQueryKeys.method<
      HostRpcRegistry,
      "agent.tui.listHarnesses"
    >(mockLocalHostEntry.hostId, "agent.tui.listHarnesses", {});
    queryClient.setQueryData(guiKey, { harnesses: [] });
    queryClient.setQueryData(tuiKey, { harnesses: [] });

    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        active: useRefreshProviders(),
        tab: useTabRefreshProviders(),
      }),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.active();
    });
    expect(queryClient.getQueryState(guiKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(tuiKey)?.isInvalidated).toBe(true);

    // Re-seed as fresh, then confirm the tab-scoped hook does the same.
    queryClient.setQueryData(guiKey, { harnesses: [] });
    queryClient.setQueryData(tuiKey, { harnesses: [] });
    await act(async () => {
      await result.current.tab();
    });
    expect(queryClient.getQueryState(guiKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(tuiKey)?.isInvalidated).toBe(true);
  });

  it("commits the complete host answer through active and tab refresh", async () => {
    const queryClient = createAppQueryClient();
    let nextAnswer: ExtendedProvidersList = {
      providers: [pendingProvider()],
      native: null,
      shownCopy: null,
      shownRows: null,
      offersSignIns: true,
      removedProfiles: [
        {
          providerId: "claude-code",
          profileId: "removed-work",
          aliases: ["old-work"],
        },
      ],
      futureKey: "active-answer",
    };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-full-providers-answer",
      handlers: {
        "providers.list": () => nextAnswer,
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      schedulingPolicy: hostRpcSchedulingPolicy,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-full-providers-answer",
      }),
    );
    runtimeMock.client = spine.createRequester(mockLocalHostEntry);
    const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      mockLocalHostEntry.hostId,
      "providers.list",
      { native: null },
    );
    queryClient.setQueryData(listKey, {
      providers: [pendingProvider()],
      native: null,
      shownCopy: null,
      shownRows: null,
      offersSignIns: false,
    });
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({ active: useRefreshProviders(), tab: useTabRefreshProviders() }),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.active();
    });
    expect(
      messenger.calls.filter((call) => call.method === "providers.list"),
    ).toHaveLength(1);
    expect(queryClient.getQueryData(listKey)).toEqual(nextAnswer);

    nextAnswer = { ...nextAnswer, futureKey: "tab-answer" };
    await act(async () => {
      await result.current.tab();
    });
    expect(
      messenger.calls.filter((call) => call.method === "providers.list"),
    ).toHaveLength(2);
    expect(queryClient.getQueryData(listKey)).toEqual(nextAnswer);
  });
});
