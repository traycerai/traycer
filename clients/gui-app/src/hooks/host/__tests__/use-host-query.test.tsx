import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  type Query,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import {
  HostRpcError,
  type HostRequestOptions,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useChatLocateRow } from "@/hooks/chats/use-chat-locate-row";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import {
  buildUsageSummaryRequest,
  useUsageSummaryForClient,
} from "@/hooks/usage-analytics/use-usage-summary-query";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import {
  useHostMutation,
  useHostQuery,
  useHostQueryEntryHash,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";

describe("useHostQuery auth readiness", () => {
  afterEach(() => {
    cleanup();
    resetHostConnectionRegistryForTest();
  });

  it("waits for an active request context before dispatching host RPC", async () => {
    const fixture = createHostQueryFixture(undefined);
    const client = fixture.client.createRequester(mockLocalHostEntry);
    let directoryChangedListener: (() => void) | null = null;

    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: null,
        }),
      { wrapper: fixture.Wrapper },
    );

    expect(fixture.requestCount.value).toBe(0);
    expect(rendered.result.current.fetchStatus).toBe("idle");

    // A directory refresh is what wakes `useReactiveHostReadiness`'s
    // registry subscription in production (`HostRuntime`'s
    // `requestContextProvider.onChange` pairs every `setRequestContext` with
    // `directory.refreshForEra`) - this bare-`HostClient` fixture has no
    // `HostRuntime`/directory installed, so it fires the same wake by hand.
    installHostConnectionRegistrySource({
      directory: {
        findById: () => mockLocalHostEntry,
        onDirectoryChanged: (listener) => {
          directoryChangedListener = listener;
          return { dispose: () => undefined };
        },
      },
      leases: null,
    });
    act(() => {
      fixture.client.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-1",
        }),
      );
      directoryChangedListener?.();
    });

    await waitFor(() => {
      expect(rendered.result.current.data?.ready).toBe(true);
    });
    expect(fixture.requestCount.value).toBe(1);
  });

  it("silently cancels a pool locate after its subscription is withdrawn at the query-fetch boundary", async () => {
    const fixture = createHostQueryFixture([poolEntry]);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-locate-supersession",
      }),
    );
    let currentSubscriptionId: string | null = "pool-subscription-old";
    let locateFetchActions = 0;
    const postFetchSubscriptionReads: (string | null)[] = [];
    const unsubscribeCache = fixture.queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "fetch" &&
          queryKeyHasMethod(event.query.queryKey, "chat.locateRow")
        ) {
          locateFetchActions += 1;
          currentSubscriptionId = null;
        }
      });
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const rendered = renderHook(
      () =>
        useChatLocateRow({
          client,
          epicId: "epic-locate-supersession",
          chatId: "chat-locate-supersession",
          target: { kind: "block", blockId: "block-locate-supersession" },
          epoch: 4,
          poolStream: {
            tileInstanceId: "tile-locate-supersession",
            subscriptionId: "pool-subscription-old",
            readCurrent: () => {
              if (locateFetchActions > 0) {
                postFetchSubscriptionReads.push(currentSubscriptionId);
              }
              return currentSubscriptionId;
            },
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    try {
      await waitFor(() => {
        expect(postFetchSubscriptionReads).toContain(null);
        expect(
          queryForMethod(fixture.queryClient, "chat.locateRow").state
            .fetchStatus,
        ).toBe("idle");
      });
      const locateQuery = queryForMethod(fixture.queryClient, "chat.locateRow");
      expect(locateQuery.queryKey).toContain(POOL_HOST_ID);
      expect(rendered.result.current).toBeNull();
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "chat.locateRow",
        ),
      ).toHaveLength(0);
      expect(locateFetchActions).toBe(1);
      expect(locateQuery.state).toMatchObject({
        status: "pending",
        error: null,
        data: undefined,
        fetchFailureCount: 0,
      });
    } finally {
      unsubscribeCache();
      rendered.unmount();
      fixture.client.dispose();
      fixture.queryClient.clear();
    }
  });

  it("keeps a same-key replacement fetch when its predecessor is superseded in preflight", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-query-reentry",
      }),
    );
    const replacementResponse = { ...STATUS_RESPONSE, hostVersion: "1.2.4" };
    let hostStatusCalls = 0;
    let resolveReplacement:
      | ((response: ResponseOfMethod<HostRpcRegistry, "host.status">) => void)
      | undefined;
    fixture.messenger.setHandlers({
      "host.status": () => {
        hostStatusCalls += 1;
        if (hostStatusCalls === 1) return STATUS_RESPONSE;
        if (hostStatusCalls === 2) {
          return new Promise((resolve) => {
            resolveReplacement = resolve;
          });
        }
        return replacementResponse;
      },
    });
    let preflightCalls = 0;
    let refetchSameKey: (() => void) | null = null;
    const preflight = (): void => {
      preflightCalls += 1;
      if (preflightCalls === 2) {
        refetchSameKey?.();
        throw new HostRequestControlFlowError("request-superseded");
      }
    };
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const rendered = renderHook(
      () => {
        const first = useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: { retry: false, staleTime: Infinity },
          preflight,
        });
        const second = useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: { retry: false, staleTime: Infinity },
          preflight,
        });
        refetchSameKey = () => {
          void first.refetch({ cancelRefetch: true });
        };
        return { first, second };
      },
      { wrapper: fixture.Wrapper },
    );

    try {
      await waitFor(() => {
        expect(rendered.result.current.first.data).toEqual(STATUS_RESPONSE);
        expect(rendered.result.current.second.data).toEqual(STATUS_RESPONSE);
      });
      expect(hostStatusCalls).toBe(1);

      act(() => {
        void rendered.result.current.first.refetch({ cancelRefetch: true });
      });
      await waitFor(() => {
        expect(resolveReplacement).toBeTypeOf("function");
        expect(hostStatusCalls).toBe(2);
      });
      act(() => {
        resolveReplacement?.(replacementResponse);
      });

      await waitFor(() => {
        expect(rendered.result.current.first.data).toEqual(replacementResponse);
        expect(rendered.result.current.second.data).toEqual(
          replacementResponse,
        );
      });
      expect(rendered.result.current.first.error).toBeNull();
      expect(rendered.result.current.second.error).toBeNull();
      expect(hostStatusCalls).toBe(2);
      expect(
        fixture.messenger.calls.filter((call) => call.method === "host.status"),
      ).toHaveLength(2);
    } finally {
      rendered.unmount();
      fixture.client.dispose();
      fixture.queryClient.clear();
    }
  });

  it("silently cancels a floor-refused read and refetches it on host recovery", async () => {
    class FloorThenRecoverMessenger extends MockHostMessenger<HostRpcRegistry> {
      floorBlocked = true;
      readonly attemptedMethods: string[] = [];

      override request<Method extends keyof HostRpcRegistry & string>(
        method: Method,
        params: RequestOfMethod<HostRpcRegistry, Method>,
        options: HostRequestOptions,
      ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
        this.attemptedMethods.push(method);
        if (this.floorBlocked) {
          return Promise.reject(
            new HostBelowMinimumError({
              requestId: `floor-refused-${String(this.attemptedMethods.length)}`,
              method,
            }),
          );
        }
        return super.request(method, params, options);
      }
    }

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 0, gcTime: 0 },
      },
    });
    const messenger = new FloorThenRecoverMessenger({
      registry: hostRpcRegistry,
      requestId: () => "floor-recovery-request",
      handlers: { "host.status": () => STATUS_RESPONSE },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-floor-recovery",
      }),
    );
    const requester = client.createRequester(mockLocalHostEntry);
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: requester,
          method: "host.status",
          params: {},
          options: null,
        }),
      { wrapper: Wrapper },
    );

    try {
      await waitFor(() => {
        expect(messenger.attemptedMethods).toEqual(["host.status"]);
        expect(rendered.result.current.fetchStatus).toBe("idle");
      });
      const query = queryForMethod(queryClient, "host.status");
      expect(rendered.result.current.error).toBeNull();
      expect(rendered.result.current.isError).toBe(false);
      expect(rendered.result.current.data).toBeUndefined();
      expect(query.state).toMatchObject({
        status: "pending",
        fetchStatus: "idle",
        error: null,
        data: undefined,
      });

      messenger.floorBlocked = false;
      act(() => {
        client.invalidateHostScopeUnannounced(mockLocalHostEntry.hostId);
      });

      await waitFor(() => {
        expect(rendered.result.current.data).toEqual(STATUS_RESPONSE);
      });
      expect(messenger.attemptedMethods).toEqual([
        "host.status",
        "host.status",
      ]);
      expect(messenger.calls).toHaveLength(1);
    } finally {
      rendered.unmount();
      client.dispose();
      queryClient.clear();
    }
  });

  it("gives usage summary its extended budget and TanStack cancellation signal", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const requestWithOptions = vi.spyOn(
      fixture.client,
      "requestForWithOptions",
    );
    const rendered = renderHook(
      () =>
        useUsageSummaryForClient(
          client,
          buildUsageSummaryRequest({
            windowDays: 30,
            epicId: null,
            plane: null,
            owner: { kind: "none" },
          }),
          true,
          false,
        ),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.messenger.calls).toHaveLength(1);
      expect(requestWithOptions).toHaveBeenCalledTimes(1);
    });
    const options = requestWithOptions.mock.calls[0]?.[3];
    expect(options).toMatchObject({
      responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
      idempotencyKey: null,
      requiredHostMethodVersion: null,
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);

    rendered.unmount();
    await waitFor(() => {
      expect(options.signal?.aborted).toBe(true);
    });
  });

  it("keeps an ordinary host query on requestWithSignal without a response budget", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const { requester: client, calls } = recordingRequester(
      fixture.client.createRequester(mockLocalHostEntry),
    );

    const rendered = renderHook(
      () =>
        useHostQueryWithResponseMap({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: null,
          mapResponse: (mapArgs) => mapArgs.response,
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.data?.ready).toBe(true);
    });
    expect(calls.requestWithSignal).toHaveLength(1);
    expect(calls.requestWithOptions).toHaveLength(0);
  });

  describe("required host method version", () => {
    const floor = {
      method: "host.status" as const,
      version: { major: 1, minor: 0 },
    };

    function renderStatusQuery(
      fixture: {
        readonly client: HostClient<HostRpcRegistry>;
        readonly Wrapper: (props: {
          readonly children: ReactNode;
        }) => ReactNode;
      },
      client: HostRequester<HostRpcRegistry>,
      extra: {
        readonly requiredHostMethodVersion: () => typeof floor | null;
        readonly responseTimeoutMs?: number;
      },
    ) {
      fixture.client.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-1",
        }),
      );
      return renderHook(
        () =>
          useHostQueryWithResponseMap({
            cacheKeyIdentity: undefined,
            client,
            method: "host.status",
            params: {},
            options: null,
            mapResponse: (mapArgs) => mapArgs.response,
            ...extra,
          }),
        { wrapper: fixture.Wrapper },
      );
    }

    it("carries the floor through the floor-requiring entry to the transport", async () => {
      const fixture = createHostQueryFixture(undefined);
      const { requester, calls } = recordingRequester(
        fixture.client.createRequester(mockLocalHostEntry),
      );

      const rendered = renderStatusQuery(fixture, requester, {
        requiredHostMethodVersion: () => floor,
      });

      await waitFor(() => {
        expect(rendered.result.current.data?.ready).toBe(true);
      });
      expect(calls.requestWithSignal).toHaveLength(0);
      expect(calls.requestWithOptions).toHaveLength(0);
      expect(calls.requestWithSignalRequiringHostMethodVersion).toHaveLength(1);
      expect(fixture.messenger.calls).toHaveLength(1);
      expect(fixture.messenger.calls[0]).toMatchObject({
        method: "host.status",
        requiredHostMethodVersion: floor,
      });
    });

    it("carries the floor and the method's response budget together", async () => {
      const fixture = createHostQueryFixture(undefined);
      fixture.client.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-1",
        }),
      );
      const { requester, calls } = recordingRequester(
        fixture.client.createRequester(mockLocalHostEntry),
      );
      const usageFloor = {
        method: "host.usage.summary" as const,
        version: { major: 1, minor: 0 },
      };

      renderHook(
        () =>
          useHostQueryWithResponseMap({
            cacheKeyIdentity: undefined,
            client: requester,
            method: "host.usage.summary",
            params: buildUsageSummaryRequest({
              windowDays: 30,
              epicId: null,
              plane: null,
              owner: { kind: "none" },
            }),
            options: null,
            mapResponse: (mapArgs) => mapArgs.response,
            responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
            requiredHostMethodVersion: () => usageFloor,
          }),
        { wrapper: fixture.Wrapper },
      );

      // The fixture's usage handler never answers, so the dispatch is the
      // observable outcome.
      await waitFor(() => {
        expect(fixture.messenger.calls).toHaveLength(1);
      });
      expect(calls.requestWithSignal).toHaveLength(0);
      expect(calls.requestWithSignalRequiringHostMethodVersion).toHaveLength(0);
      expect(calls.requestWithOptions).toHaveLength(1);
      expect(calls.requestWithOptions[0]?.[2]).toMatchObject({
        responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion: usageFloor,
        idempotencyKey: null,
      });
      expect(fixture.messenger.calls[0]).toMatchObject({
        method: "host.usage.summary",
        requiredHostMethodVersion: usageFloor,
      });
    });

    it("sends nothing when the budget is not the method's declared one", async () => {
      const fixture = createHostQueryFixture(undefined);
      const { requester } = recordingRequester(
        fixture.client.createRequester(mockLocalHostEntry),
      );

      const rendered = renderStatusQuery(fixture, requester, {
        requiredHostMethodVersion: () => floor,
        responseTimeoutMs: 45_000,
      });

      await waitFor(() => {
        expect(rendered.result.current.isError).toBe(true);
      });
      expect(fixture.messenger.calls).toHaveLength(0);
    });

    it("stays on requestWithSignal, sending no floor, when the resolver answers null", async () => {
      const fixture = createHostQueryFixture(undefined);
      const { requester, calls } = recordingRequester(
        fixture.client.createRequester(mockLocalHostEntry),
      );

      const rendered = renderStatusQuery(fixture, requester, {
        requiredHostMethodVersion: () => null,
      });

      await waitFor(() => {
        expect(rendered.result.current.data?.ready).toBe(true);
      });
      expect(calls.requestWithSignal).toHaveLength(1);
      expect(calls.requestWithSignalRequiringHostMethodVersion).toHaveLength(0);
      expect(calls.requestWithOptions).toHaveLength(0);
      expect(fixture.messenger.calls[0]?.requiredHostMethodVersion).toBeNull();
    });
  });

  it("does not refetch active host queries when auth context is removed", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: null,
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    act(() => {
      fixture.client.setRequestContext(null);
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fixture.requestCount.value).toBe(1);
  });

  it("respects a function-form `enabled` rather than collapsing it to true", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: { enabled: () => false },
        }),
      { wrapper: fixture.Wrapper },
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fixture.requestCount.value).toBe(0);

    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: { enabled: () => true },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });
  });

  it("fetches no-data on the RPC endpoint edge without refetching an Infinity-cached slot", async () => {
    const fixture = createEndpointGatedHostQueryFixture();
    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "host.status",
          params: {},
          options: { staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper },
    );

    expect(rendered.result.current.fetchStatus).toBe("idle");
    expect(fixture.requestCount.value).toBe(0);

    act(() => {
      fixture.publishEndpoint(true);
    });

    await waitFor(() => {
      expect(rendered.result.current.data?.ready).toBe(true);
    });
    expect(fixture.requestCount.value).toBe(1);

    act(() => {
      fixture.publishEndpoint(false);
    });
    act(() => {
      fixture.publishEndpoint(true);
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fixture.requestCount.value).toBe(1);
  });

  it("retries an errored no-data query when the RPC endpoint returns", async () => {
    const fixture = createEndpointGatedHostQueryFixture();
    fixture.setRequestFailure(true);
    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "host.status",
          params: {},
          options: { staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper },
    );

    act(() => {
      fixture.publishEndpoint(true);
    });
    await waitFor(() => expect(rendered.result.current.error).not.toBeNull());
    expect(fixture.requestCount.value).toBe(1);

    act(() => {
      fixture.publishEndpoint(false);
    });
    await waitFor(() => {
      expect(rendered.result.current.fetchStatus).toBe("idle");
    });
    act(() => {
      fixture.setRequestFailure(false);
    });
    act(() => {
      fixture.publishEndpoint(true);
    });

    await waitFor(() => expect(rendered.result.current.data?.ready).toBe(true));
    expect(fixture.requestCount.value).toBe(2);
  });

  it("rejects mutations without a client with a host RPC error", async () => {
    const fixture = createHostQueryFixture(undefined);
    const rendered = renderHook(
      () =>
        useHostMutation({
          client: null,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
        }),
      { wrapper: fixture.Wrapper },
    );

    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync({});
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(HostRpcError);
    expect(caught).toMatchObject({
      code: "RPC_ERROR",
      requestId: "client-unavailable",
      method: "host.status",
      message: "Host client unavailable",
      fatalDetails: null,
    });
  });

  it("captures a raw mutation response before success lifecycle work", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const order: string[] = [];
    const rendered = renderHook(
      () =>
        useHostMutation({
          client: fixture.client.createRequester(mockLocalHostEntry),
          method: "host.status",
          options: {
            onSuccess: () => {
              order.push("success");
            },
          },
          mapVariables: () => ({}),
          onResponse: () => {
            order.push("response");
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({});
    });

    expect(order).toEqual(["response", "success"]);
  });

  it("dispatches through the requester resolved from mutation variables", async () => {
    const remoteEntry = mockRemoteHostEntry;
    const requestHosts: string[] = [];
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-fn-client",
      handlers: {
        "host.status": () => {
          if (messenger.calls.length === 0) {
            throw new Error("expected a host.status messenger call");
          }
          const call = messenger.calls[messenger.calls.length - 1];
          requestHosts.push(call.authority.endpoint.hostId);
          return {
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          };
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => {
        if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
        if (hostId === remoteEntry.hostId) return remoteEntry;
        return null;
      },
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const localClient = spine.createRequester(mockLocalHostEntry);
    const remoteClient = spine.createRequester(remoteEntry);
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    const rendered = renderHook(
      () =>
        useHostMutation({
          client: (variables: { readonly hostId: string }) =>
            variables.hostId === remoteEntry.hostId
              ? remoteClient
              : localClient,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
        }),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({ hostId: remoteEntry.hostId });
    });

    expect(requestHosts).toEqual([remoteEntry.hostId]);
    spine.dispose();
  });

  it("fails closed when the client resolver returns null, without dispatching", async () => {
    const fixture = createHostQueryFixture(undefined);
    const rendered = renderHook(
      () =>
        useHostMutation({
          client: () => null,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
        }),
      { wrapper: fixture.Wrapper },
    );

    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync({});
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toMatchObject({
      code: "RPC_ERROR",
      requestId: "client-unavailable",
      method: "host.status",
    });
    expect(fixture.requestCount.value).toBe(0);
  });
});

// The `HostRpcError` error generic on these hooks is an unchecked assertion:
// TypeScript cannot type a promise's rejection channel, so a bare throw
// anywhere inside the queryFn/mutationFn would reach `.code`-reading
// consumers as a foreign shape (the git diff white-screen). These tests pin
// the boundary that makes the declared type true by construction.
describe("host query/mutation HostRpcError boundary", () => {
  afterEach(() => {
    cleanup();
  });

  it("refuses a dispatch when preflight throws, sending nothing", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const request = vi.spyOn(client, "requestWithSignal");

    const rendered = renderHook(
      () =>
        useHostQueryWithResponseMap({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: null,
          preflight: () => {
            throw new Error("verdict withdrawn");
          },
          mapResponse: (mapArgs) => mapArgs.response,
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.error).not.toBeNull();
    });
    expect(rendered.result.current.error).toBeInstanceOf(HostRpcError);
    expect(rendered.result.current.error).toMatchObject({
      code: "RPC_ERROR",
      method: "host.status",
      message: "verdict withdrawn",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("normalizes a bare throw from mapResponse into a HostRpcError", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    const rendered = renderHook(
      () =>
        useHostQueryWithResponseMap({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: null,
          mapResponse: () => {
            throw new TypeError("mapResponse exploded");
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.error).not.toBeNull();
    });
    expect(rendered.result.current.error).toBeInstanceOf(HostRpcError);
    expect(rendered.result.current.error).toMatchObject({
      code: "RPC_ERROR",
      method: "host.status",
      message: "mapResponse exploded",
      fatalDetails: null,
    });
  });

  it("normalizes a bare throw from mapVariables into a HostRpcError", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => {
            throw new Error("mapVariables exploded");
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync({});
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(HostRpcError);
    expect(caught).toMatchObject({
      code: "RPC_ERROR",
      method: "host.status",
      message: "mapVariables exploded",
      fatalDetails: null,
    });
  });

  it("normalizes a bare throw from a caller-supplied select into a HostRpcError", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: {
            select: () => {
              throw new TypeError("select exploded");
            },
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.error).not.toBeNull();
    });
    expect(rendered.result.current.error).toBeInstanceOf(HostRpcError);
    expect(rendered.result.current.error).toMatchObject({
      code: "RPC_ERROR",
      method: "host.status",
      message: "select exploded",
    });
  });

  it("hands a caller a narrowing select's value, keeps its identity and render count when a refetch repeats it, and leaves the cached answer whole", async () => {
    // TanStack hands an answer to its observers on a zero-delay timer; the fake
    // clock is what lets the test flush it, so a render that is owed has
    // happened before it is counted.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    let answer: ResponseOfMethod<HostRpcRegistry, "host.status"> = {
      ...STATUS_RESPONSE,
      busySessionCount: 1,
    };
    fixture.messenger.setHandlers({ "host.status": () => answer });
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const selectVersion = (
      status: ResponseOfMethod<HostRpcRegistry, "host.status">,
    ) => ({ hostVersion: status.hostVersion });
    let renders = 0;
    const settle = async (): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    };
    const refetch = async (): Promise<void> => {
      await act(async () => {
        await fixture.queryClient.refetchQueries();
        await vi.advanceTimersByTimeAsync(0);
      });
    };

    const rendered = renderHook(
      () => {
        renders += 1;
        return useHostQuery<
          HostRpcRegistry,
          "host.status",
          { hostVersion: string }
        >({
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params: {},
          options: { select: selectVersion, staleTime: Infinity },
        });
      },
      { wrapper: fixture.Wrapper },
    );

    try {
      await settle();
      expect(rendered.result.current.data).toEqual({ hostVersion: "1.2.3" });
      const selected = rendered.result.current.data;
      const rendersBefore = renders;

      // Other fields move; the part the caller selected repeats.
      answer = { ...STATUS_RESPONSE, busySessionCount: 9 };
      await refetch();

      expect(
        queryForMethod(fixture.queryClient, "host.status").state.data,
      ).toMatchObject({ busySessionCount: 9 });
      expect(rendered.result.current.data).toBe(selected);
      expect(renders).toBe(rendersBefore);

      // The selected part moves: a new value, one render.
      answer = { ...STATUS_RESPONSE, hostVersion: "1.2.4" };
      await refetch();

      expect(rendered.result.current.data).toEqual({ hostVersion: "1.2.4" });
      expect(renders).toBe(rendersBefore + 1);
    } finally {
      rendered.unmount();
      fixture.client.dispose();
      fixture.queryClient.clear();
      vi.useRealTimers();
    }
  });

  it("normalizes a bare throw from onMutate into a HostRpcError", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);

    let onErrorReceived: unknown;
    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: {
            onMutate: () => {
              throw new TypeError("onMutate exploded");
            },
            onError: (error) => {
              onErrorReceived = error;
            },
          },
          mapVariables: () => ({}),
        }),
      { wrapper: fixture.Wrapper },
    );

    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync({});
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(HostRpcError);
    expect(caught).toMatchObject({
      code: "RPC_ERROR",
      method: "host.status",
      message: "onMutate exploded",
    });
    expect(onErrorReceived).toBeInstanceOf(HostRpcError);
  });
});

describe("useHostQuery condition cadence wiring", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    cleanup();
    vi.useRealTimers();
  });

  it("writes hostRpcMethod last so caller meta cannot override the stamp", async () => {
    const fixture = createConditionHostQueryFixture();
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "speech.getModelStatus",
          params: { modelId: null },
          options: {
            meta: {
              hostRpcMethod: "providers.list",
              caller: true,
            },
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    const query = speechQuery(fixture.queryClient);
    expect(query.options.meta).toMatchObject({
      hostRpcMethod: "speech.getModelStatus",
      caller: true,
    });
  });

  it("installs branded cadence and retry:false for condition methods by default", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const fixture = createConditionHostQueryFixture();
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "speech.getModelStatus",
          params: { modelId: null },
          options: null,
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const query = speechQuery(fixture.queryClient);
    const branded = getConditionPollEpisodeCoordinator(
      fixture.queryClient,
    ).refetchIntervalFor("speech.getModelStatus");
    expect(query.options.retry).toBe(false);
    expect(refetchIntervalFor(query)).toBe(branded);
    // downloading lane starts at 1.5s.
    expect(appliedDelay(query)).toBe(1_500);
  });

  it("omits branded cadence when poll:false, leaving the client's own retry in place", async () => {
    // `retry: false` belongs to the branded poller, whose episode re-asks on
    // its error lanes. A reader that opts out owns no episode, so no lane can
    // recover it: it keeps the app client's ordinary retry, the only recovery
    // it has left.
    const fixture = createConditionHostQueryFixture();
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "speech.getModelStatus",
          params: { modelId: null },
          options: { poll: false },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    const query = speechQuery(fixture.queryClient);
    expect(query.options.meta).toMatchObject({
      hostRpcMethod: "speech.getModelStatus",
    });
    const clientRetry = fixture.queryClient.getDefaultOptions().queries?.retry;
    // Not `undefined`, or the comparison below would hold of any override.
    expect(clientRetry).not.toBeUndefined();
    expect(query.options.retry).toBe(clientRetry);
    expect(refetchIntervalFor(query)).toBe(false);
  });
});

describe("useHostQuery fixed cadence wiring", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    cleanup();
    vi.useRealTimers();
  });

  it("synthesizes table fixed interval and refetchIntervalInBackground:false when poll:true", async () => {
    const fixture = createFixedHostQueryFixture("epic.listCollaborators");
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.listCollaborators",
          params: { epicId: "epic-1" },
          options: { poll: true },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    const query = queryForMethod(fixture.queryClient, "epic.listCollaborators");
    expect(query.options.meta).toMatchObject({
      hostRpcMethod: "epic.listCollaborators",
    });
    expect(refetchIntervalFor(query)).toBe(5 * 60 * 1000);
    expect(refetchIntervalInBackgroundFor(query)).toBe(false);
  });

  it("keeps fixed methods non-polling by default while still stamping hostRpcMethod", async () => {
    const fixture = createFixedHostQueryFixture("host.getRateLimitUsage");
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "host.getRateLimitUsage",
          params: {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId: "openrouter",
            profileId: null,
          },
          options: { poll: false },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    const query = queryForMethod(fixture.queryClient, "host.getRateLimitUsage");
    expect(query.options.meta).toMatchObject({
      hostRpcMethod: "host.getRateLimitUsage",
    });
    expect(refetchIntervalFor(query)).toBe(false);
    expect(refetchIntervalInBackgroundFor(query)).toBeUndefined();
  });

  it("opts host.getRateLimitUsage into the table's 15-minute fixed cadence when poll:true", async () => {
    const fixture = createFixedHostQueryFixture("host.getRateLimitUsage");
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "host.getRateLimitUsage",
          params: {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId: "openrouter",
            profileId: null,
          },
          options: { poll: true },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(fixture.requestCount.value).toBe(1);
    });

    const query = queryForMethod(fixture.queryClient, "host.getRateLimitUsage");
    expect(refetchIntervalFor(query)).toBe(15 * 60 * 1000);
    expect(refetchIntervalInBackgroundFor(query)).toBe(false);
  });

  it("fires the fixed collaborator cadence on a real timer while focused", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const fixture = createFixedHostQueryFixture("epic.listCollaborators");
    renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.listCollaborators",
          params: { epicId: "epic-timer" },
          options: { poll: true, staleTime: 0 },
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fixture.requestCount.value).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });
    expect(fixture.requestCount.value).toBe(2);
  });
});

describe("useHostQuery option identity", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    cleanup();
    vi.useRealTimers();
  });

  /** Every cache subscriber hears each of these, for every query. */
  function countOptionChanges(queryClient: QueryClient): () => number {
    let count = 0;
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "observerOptionsUpdated") count += 1;
    });
    onTestFinished(stop);
    return () => count;
  }

  it("tells the cache nothing when a plain read renders again unchanged", async () => {
    const fixture = createFixedHostQueryFixture("epic.listCollaborators");
    const params = { epicId: "epic-identity" };
    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.listCollaborators",
          params,
          options: { staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));

    const changes = countOptionChanges(fixture.queryClient);
    rendered.rerender();
    expect(changes()).toBe(0);
  });

  it("tells the cache nothing when a task-context read renders again unchanged", async () => {
    const fixture = createFixedHostQueryFixture("epic.getTaskContexts");
    const params = { taskIds: ["epic-identity"] };
    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.getTaskContexts",
          params,
          options: { staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));

    const changes = countOptionChanges(fixture.queryClient);
    rendered.rerender();
    expect(changes()).toBe(0);
  });

  it("still tells the cache, and starts the poll, when a read is switched on", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const fixture = createConditionHostQueryFixture();
    const params = { modelId: null };
    const rendered = renderHook(
      ({ enabled }: { readonly enabled: boolean }) =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "speech.getModelStatus",
          params,
          options: { enabled },
        }),
      { wrapper: fixture.Wrapper, initialProps: { enabled: false } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fixture.requestCount.value).toBe(0);

    const changes = countOptionChanges(fixture.queryClient);
    rendered.rerender({ enabled: true });
    expect(changes()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fixture.requestCount.value).toBe(1);
    // The downloading lane's first poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(fixture.requestCount.value).toBe(2);
  });

  it("stops the poll when a read is switched off", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const fixture = createConditionHostQueryFixture();
    const params = { modelId: null };
    const rendered = renderHook(
      ({ enabled }: { readonly enabled: boolean }) =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "speech.getModelStatus",
          params,
          options: { enabled },
        }),
      { wrapper: fixture.Wrapper, initialProps: { enabled: true } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(fixture.requestCount.value).toBe(2);

    const changes = countOptionChanges(fixture.queryClient);
    rendered.rerender({ enabled: false });
    expect(changes()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fixture.requestCount.value).toBe(2);
  });

  it("asks a function-form `enabled` again on every render", async () => {
    const fixture = createFixedHostQueryFixture("epic.listCollaborators");
    const params = { epicId: "epic-identity" };
    const enabled = vi.fn(() => true);
    const rendered = renderHook(
      () =>
        useHostQuery({
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.listCollaborators",
          params,
          options: { enabled, staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));

    const changes = countOptionChanges(fixture.queryClient);
    enabled.mockClear();
    rendered.rerender();
    expect(changes()).toBe(1);
    expect(enabled).toHaveBeenCalled();
  });

  it("refetches through the callbacks of the latest render only", async () => {
    const fixture = createFixedHostQueryFixture("epic.listCollaborators");
    const params = { epicId: "epic-identity" };
    const ran: string[] = [];
    const callbacksFor = (name: string) => ({
      preflight: () => {
        ran.push(`${name} preflight`);
      },
      buildRequest: (request: typeof params) => {
        ran.push(`${name} buildRequest`);
        return request;
      },
      mapResponse: () => {
        ran.push(`${name} mapResponse`);
        return name;
      },
    });
    const first = callbacksFor("first");
    const second = callbacksFor("second");
    const rendered = renderHook(
      ({ callbacks }: { readonly callbacks: typeof first }) =>
        useHostQueryWithResponseMap({
          ...callbacks,
          cacheKeyIdentity: undefined,
          client: fixture.client,
          method: "epic.listCollaborators",
          params,
          options: { staleTime: Infinity },
        }),
      { wrapper: fixture.Wrapper, initialProps: { callbacks: first } },
    );
    await waitFor(() => expect(rendered.result.current.data).toBe("first"));

    ran.length = 0;
    rendered.rerender({ callbacks: second });
    await act(async () => {
      await rendered.result.current.refetch();
    });
    expect(ran).toEqual([
      "second preflight",
      "second buildRequest",
      "second mapResponse",
    ]);
    await waitFor(() => expect(rendered.result.current.data).toBe("second"));
  });

  it("refetches under the version floor and request context of the latest render", async () => {
    const fixture = createHostQueryFixture(undefined);
    fixture.client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const params = {};
    const floor = {
      method: "host.status" as const,
      version: { major: 1, minor: 0 },
    };
    const mapResponse = (args: {
      readonly requestContext: string | undefined;
    }) => args.requestContext;
    const callbacks: Record<
      "first" | "second",
      {
        readonly requiredHostMethodVersion: () => typeof floor | null;
        readonly captureRequestContext: () => string;
      }
    > = {
      first: {
        requiredHostMethodVersion: () => null,
        captureRequestContext: () => "first",
      },
      second: {
        requiredHostMethodVersion: () => floor,
        captureRequestContext: () => "second",
      },
    };
    const rendered = renderHook(
      ({ current }: { readonly current: "first" | "second" }) =>
        useHostQueryWithResponseMap({
          ...callbacks[current],
          cacheKeyIdentity: undefined,
          client,
          method: "host.status",
          params,
          mapResponse,
          options: { staleTime: Infinity },
        }),
      {
        wrapper: fixture.Wrapper,
        initialProps: { current: "first" },
      },
    );
    await waitFor(() => expect(rendered.result.current.data).toBe("first"));

    rendered.rerender({ current: "second" });
    await act(async () => {
      await rendered.result.current.refetch();
    });
    await waitFor(() => expect(rendered.result.current.data).toBe("second"));
    expect(
      fixture.messenger.calls.map((call) => call.requiredHostMethodVersion),
    ).toEqual([null, floor]);
  });
});

describe("host.status pollers", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    cleanup();
    vi.useRealTimers();
  });

  // Two surfaces poll `host.status` (the side strip's indicator and the
  // Overview). Each observer asks for the 10 s cadence, but they share one
  // query, and the query realigns every observer's interval on each update,
  // so a second poller does not double the traffic.
  it("two host.status pollers mounted 3 s apart share one 10 s cadence", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const fixture = createFixedHostQueryFixture("host.status");
    const useStatusPoller = () =>
      useHostQuery({
        cacheKeyIdentity: undefined,
        client: fixture.client,
        method: "host.status",
        params: {},
        options: { poll: true, staleTime: 30_000 },
      });

    renderHook(useStatusPoller, { wrapper: fixture.Wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fixture.requestCount.value).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    renderHook(useStatusPoller, { wrapper: fixture.Wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    // One poller alone makes 1 + 6 requests over these 63 s; two staggered
    // timers that did not realign would make about 12.
    expect(fixture.requestCount.value).toBeGreaterThanOrEqual(6);
    expect(fixture.requestCount.value).toBeLessThanOrEqual(8);
  });
});

function speechQuery(queryClient: QueryClient): Query {
  return queryForMethod(queryClient, "speech.getModelStatus");
}

function queryForMethod(queryClient: QueryClient, method: string): Query {
  const query = queryClient
    .getQueryCache()
    .getAll()
    .find((entry) => entry.queryKey.includes(method));
  if (query === undefined) {
    throw new Error(`Expected query for ${method}`);
  }
  return query;
}

function queryKeyHasMethod(queryKey: unknown, method: string): boolean {
  return (
    Array.isArray(queryKey) && queryKey.some((part: unknown) => part === method)
  );
}

function appliedDelay(query: Query): number | false | undefined {
  const interval = refetchIntervalFor(query);
  if (!isRefetchInterval(interval)) {
    return typeof interval === "number" || interval === false
      ? interval
      : undefined;
  }
  return interval(query);
}

function refetchIntervalFor(query: Query): unknown {
  const { options } = query;
  return "refetchInterval" in options ? options.refetchInterval : undefined;
}

function refetchIntervalInBackgroundFor(query: Query): unknown {
  return Reflect.get(query.options, "refetchIntervalInBackground");
}

function isRefetchInterval(
  value: unknown,
): value is (query: Query) => number | false | undefined {
  return typeof value === "function";
}

function createHostQueryFixture(
  extraHostEntries: readonly HostDirectoryEntry[] | undefined,
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly requestCount: { value: number };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
        gcTime: 0,
      },
    },
  });
  const requestCount = { value: 0 };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "chat.locateRow": () => ({ found: true, ordinal: 12, epoch: 4 }),
      "host.usage.summary": () => new Promise<never>(() => undefined),
      "host.status": () => {
        requestCount.value += 1;
        return {
          ready: true,
          hostVersion: "1.2.3",
          protocolVersion: { major: 1, minor: 0 },
          busy: false,
          busySessionCount: 0,
          updateProgress: null,
          busyBreakdown: null,
          // `null` = this fixture's host did not report the durable attempt,
          // which is exactly what host.status@1.2-and-older peers send.
          updateOperation: null,
          updateTransaction: null,
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        };
      },
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId
        ? mockLocalHostEntry
        : (extraHostEntries?.find((entry) => entry.hostId === hostId) ?? null),
    messenger,
  });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { client, messenger, queryClient, requestCount, Wrapper };
}

function createEndpointGatedHostQueryFixture(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly publishEndpoint: (present: boolean) => void;
  readonly setRequestFailure: (shouldFail: boolean) => void;
  readonly requestCount: { value: number };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: 0 },
    },
  });
  const requestCount = { value: 0 };
  let shouldFail = false;
  let entry: HostDirectoryEntry = {
    ...mockLocalHostEntry,
    websocketUrl: null,
  };
  const listeners = new Set<() => void>();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? entry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-endpoint-edge",
      handlers: {
        "host.status": () => {
          requestCount.value += 1;
          if (shouldFail) throw new Error("host is unavailable");
          return {
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? entry : null,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  const publishEndpoint = (present: boolean): void => {
    entry = {
      ...entry,
      websocketUrl: present ? mockLocalHostEntry.websocketUrl : null,
    };
    for (const listener of listeners) listener();
  };
  const setRequestFailure = (nextShouldFail: boolean): void => {
    shouldFail = nextShouldFail;
  };
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return {
    client: spine.createRequesterForHostId(mockLocalHostEntry.hostId),
    publishEndpoint,
    setRequestFailure,
    requestCount,
    Wrapper,
  };
}

function createConditionHostQueryFixture(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly requestCount: { value: number };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = createAppQueryClient();
  const requestCount = { value: 0 };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-speech-1",
      handlers: {
        "speech.getModelStatus": () => {
          requestCount.value += 1;
          return {
            modelId: "default",
            installed: false,
            downloadState: "downloading",
            downloadProgress: 0.1,
            sizeBytes: null,
            errorMessage: null,
            engineAvailable: true,
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { client, queryClient, requestCount, Wrapper };
}

function createFixedHostQueryFixture(
  method:
    | "epic.getTaskContexts"
    | "epic.listCollaborators"
    | "host.getRateLimitUsage"
    | "host.status",
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly requestCount: { value: number };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = createAppQueryClient();
  const requestCount = { value: 0 };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-fixed-1",
      handlers: {
        "epic.getTaskContexts": () => {
          if (method === "epic.getTaskContexts") {
            requestCount.value += 1;
          }
          return { tasks: {} };
        },
        "epic.listCollaborators": () => {
          if (method === "epic.listCollaborators") {
            requestCount.value += 1;
          }
          return {
            collaborators: [],
            collaboratorsAvailable: true,
          };
        },
        "host.status": () => {
          if (method === "host.status") {
            requestCount.value += 1;
          }
          return STATUS_RESPONSE;
        },
        "host.getRateLimitUsage": () => {
          if (method === "host.getRateLimitUsage") {
            requestCount.value += 1;
          }
          return {
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: null,
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { client, queryClient, requestCount, Wrapper };
}

const STATUS_RESPONSE = {
  ready: true,
  hostVersion: "1.2.3",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
} as const;

/**
 * A `host.status` fixture whose handler can be swapped mid-test
 * (`setHandler`), with every dispatch recorded on the messenger's own
 * `calls` log - the ground truth for `idempotencyKey` / `requiredHostMethodVersion`,
 * since a client-level spy cannot see what a SECOND `redispatch()` attempt
 * carried without also being re-armed between calls.
 */
function createKeyedDispatchFixture(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly setHandler: (handler: () => typeof STATUS_RESPONSE) => void;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  let handler: () => typeof STATUS_RESPONSE = () => STATUS_RESPONSE;
  let requestCounter = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestCounter += 1;
      return `req-keyed-${String(requestCounter)}`;
    },
    handlers: {
      "host.status": () => handler(),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return {
    client: spine,
    setHandler: (next) => {
      handler = next;
    },
    messenger,
    Wrapper,
  };
}

/**
 * Wraps a real `HostRequester` in a plain object that records EVERY call per
 * member before delegating, and returns both.
 *
 * `createRequester` hands back a `Proxy` whose `get` trap re-derives a fresh
 * bound function for `request` / `requestWithOptions` / … on every property
 * access (`host-client.ts`'s `createPinnedRequester`), so `vi.spyOn(client,
 * "request")` silently replaces a property the trap never consults - the spy
 * is installed but the dispatch never reaches it, and every call still routes
 * through the ORIGINAL implementation the trap returns. A negative assertion
 * ("not called") stays vacuously true either way, which is exactly the trap
 * for a positive one. Recording in a plain wrapper the mutation code calls
 * directly sidesteps the proxy entirely.
 */
function recordingRequester(real: HostRequester<HostRpcRegistry>): {
  readonly requester: HostRequester<HostRpcRegistry>;
  readonly calls: {
    request: unknown[][];
    requestWithOptions: unknown[][];
    requestWithSignal: unknown[][];
    requestWithSignalRequiringHostMethodVersion: unknown[][];
  };
} {
  const calls = {
    request: [] as unknown[][],
    requestWithOptions: [] as unknown[][],
    requestWithSignal: [] as unknown[][],
    requestWithSignalRequiringHostMethodVersion: [] as unknown[][],
  };
  const requester: HostRequester<HostRpcRegistry> = {
    getRegistry: () => real.getRegistry(),
    getActiveHost: () => real.getActiveHost(),
    getActiveHostId: () => real.getActiveHostId(),
    getRequestContext: () => real.getRequestContext(),
    getRequestContextUserId: () => real.getRequestContextUserId(),
    onChange: (handler) => real.onChange(handler),
    request: (method, params) => {
      calls.request.push([method, params]);
      return real.request(method, params);
    },
    requestWithIdempotencyKey: (method, params, idempotencyKey) =>
      real.requestWithIdempotencyKey(method, params, idempotencyKey),
    requestWithOptions: (method, params, options) => {
      calls.requestWithOptions.push([method, params, options]);
      return real.requestWithOptions(method, params, options);
    },
    requestWithSignal: (method, params, signal) => {
      calls.requestWithSignal.push([method, params, signal]);
      return real.requestWithSignal(method, params, signal);
    },
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      signal,
      requiredHostMethodVersion,
    ) => {
      calls.requestWithSignalRequiringHostMethodVersion.push([
        method,
        params,
        signal,
        requiredHostMethodVersion,
      ]);
      return real.requestWithSignalRequiringHostMethodVersion(
        method,
        params,
        signal,
        requiredHostMethodVersion,
      );
    },
    requestWithResponseTimeout: (method, params, responseTimeoutMs) =>
      real.requestWithResponseTimeout(method, params, responseTimeoutMs),
  };
  return { requester, calls };
}

describe("useHostMutation - idempotency-keyed dispatch and resolveResponse", () => {
  afterEach(() => {
    cleanup();
  });

  it("with an idempotencyKey, dispatches through requestWithOptions carrying the key AND the requiredHostMethodVersion floor", async () => {
    const fixture = createKeyedDispatchFixture();
    const { requester: client, calls } = recordingRequester(
      fixture.client.createRequester(mockLocalHostEntry),
    );
    const requirement = {
      method: "host.status" as const,
      version: { major: 1, minor: 0 },
    };

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
          idempotencyKey: () => "key-1",
          requiredHostMethodVersion: () => requirement,
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({});
    });

    expect(calls.request).toHaveLength(0);
    expect(calls.requestWithSignalRequiringHostMethodVersion).toHaveLength(0);
    expect(calls.requestWithOptions).toHaveLength(1);
    const [method, params, options] = calls.requestWithOptions[0];
    // The positive control: the request actually reached the client with the
    // right method and params, not just "some option bag was built".
    expect(method).toBe("host.status");
    expect(params).toEqual({});
    expect(options).toMatchObject({
      idempotencyKey: "key-1",
      responseTimeoutMs: null,
      requiredHostMethodVersion: requirement,
      signal: undefined,
    });
    expect(fixture.messenger.calls).toHaveLength(1);
    expect(fixture.messenger.calls[0]).toMatchObject({
      method: "host.status",
      idempotencyKey: "key-1",
    });
  });

  it("with no idempotencyKey and no floor, dispatch is byte-identical to today: plain request(), never requestWithOptions", async () => {
    const fixture = createKeyedDispatchFixture();
    const { requester: client, calls } = recordingRequester(
      fixture.client.createRequester(mockLocalHostEntry),
    );

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({});
    });

    expect(calls.request).toHaveLength(1);
    expect(calls.request[0]).toEqual(["host.status", {}]);
    expect(calls.requestWithOptions).toHaveLength(0);
    expect(fixture.messenger.calls).toHaveLength(1);
    expect(fixture.messenger.calls[0]).toMatchObject({
      method: "host.status",
      idempotencyKey: null,
    });
  });

  it("with no idempotencyKey but a floor, dispatch is byte-identical to today: requestWithSignalRequiringHostMethodVersion, never requestWithOptions", async () => {
    const fixture = createKeyedDispatchFixture();
    const { requester: client, calls } = recordingRequester(
      fixture.client.createRequester(mockLocalHostEntry),
    );
    const requirement = {
      method: "host.status" as const,
      version: { major: 1, minor: 0 },
    };

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
          requiredHostMethodVersion: () => requirement,
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({});
    });

    expect(calls.requestWithSignalRequiringHostMethodVersion).toHaveLength(1);
    expect(calls.requestWithSignalRequiringHostMethodVersion[0]).toEqual([
      "host.status",
      {},
      undefined,
      requirement,
    ]);
    expect(calls.requestWithOptions).toHaveLength(0);
  });

  it("resolveResponse's substituted response is what onResponse, onSuccess and mutateAsync all see", async () => {
    const fixture = createKeyedDispatchFixture();
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const order: string[] = [];

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: {
            onSuccess: (response) => {
              order.push(`onSuccess:${response.hostVersion}`);
            },
          },
          mapVariables: () => ({}),
          resolveResponse: (response) =>
            Promise.resolve({ ...response, hostVersion: "SUBSTITUTED" }),
          onResponse: (response) => {
            order.push(`onResponse:${response.hostVersion}`);
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    let resolved: { readonly hostVersion: string } | undefined;
    await act(async () => {
      resolved = await rendered.result.current.mutateAsync({});
    });

    expect(order).toEqual(["onResponse:SUBSTITUTED", "onSuccess:SUBSTITUTED"]);
    expect(resolved?.hostVersion).toBe("SUBSTITUTED");
  });

  it("redispatch() replays the SAME method, params, key and floor as the first attempt", async () => {
    const fixture = createKeyedDispatchFixture();
    const client = fixture.client.createRequester(mockLocalHostEntry);
    const requirement = {
      method: "host.status" as const,
      version: { major: 1, minor: 0 },
    };

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
          idempotencyKey: () => "key-replay",
          requiredHostMethodVersion: () => requirement,
          resolveResponse: async (response, _variables, redispatch) => {
            await redispatch();
            return response;
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await rendered.result.current.mutateAsync({});
    });

    expect(fixture.messenger.calls).toHaveLength(2);
    const [first, second] = fixture.messenger.calls;
    expect(first.method).toBe("host.status");
    expect(second.method).toBe(first.method);
    expect(second.params).toEqual(first.params);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.idempotencyKey).toBe("key-replay");
    expect(second.requiredHostMethodVersion).toEqual(
      first.requiredHostMethodVersion,
    );
    expect(second.requiredHostMethodVersion).toEqual(requirement);
  });

  it("redispatch() reads dispatchSignalFor again, so a lifetime that ended after the first attempt gates the second", async () => {
    const fixture = createKeyedDispatchFixture();
    const { requester: client, calls } = recordingRequester(
      fixture.client.createRequester(mockLocalHostEntry),
    );
    let current = true;
    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
          idempotencyKey: () => "key-lifetime",
          // Each read is fixed at the moment it is made, so only a read at the
          // redispatch can see the lifetime end.
          dispatchSignalFor: () => {
            const live = current;
            return guardHostDispatch(AbortSignal.any([]), () => live);
          },
          resolveResponse: async (response, _variables, redispatch) => {
            current = false;
            await redispatch();
            return response;
          },
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await expect(rendered.result.current.mutateAsync({})).rejects.toThrow(
        "Host write lifetime ended",
      );
    });

    const signals = calls.requestWithOptions.map(([, , options]) => {
      const signal =
        typeof options === "object" &&
        options !== null &&
        "dispatchSignal" in options
          ? options.dispatchSignal
          : null;
      return signal instanceof AbortSignal ? signal : null;
    });
    expect(signals.map((signal) => signal !== null)).toEqual([true, true]);
    expect(hostDispatchIsCurrent(signals[0] ?? null)).toBe(true);
    expect(
      hostDispatchIsCurrent(signals[1] ?? null),
      "the redispatch reused the first attempt's dispatch signal",
    ).toBe(false);
    expect(fixture.messenger.calls).toHaveLength(1);
  });

  it("mapDispatchError re-shapes a rejection from a redispatch() attempt exactly as it does the first attempt", async () => {
    const fixture = createKeyedDispatchFixture();
    const client = fixture.client.createRequester(mockLocalHostEntry);
    let call = 0;
    fixture.setHandler(() => {
      call += 1;
      if (call === 1) return STATUS_RESPONSE;
      throw new Error("second dispatch exploded");
    });

    const rendered = renderHook(
      () =>
        useHostMutation({
          client,
          method: "host.status",
          options: null,
          mapVariables: () => ({}),
          resolveResponse: async (response, _variables, redispatch) => {
            await redispatch();
            return response;
          },
          mapDispatchError: (cause) =>
            new Error(
              `mapped: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
        }),
      { wrapper: fixture.Wrapper },
    );

    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync({});
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("mapped: second dispatch exploded");
  });
});

describe("useHostQueryEntryHash", () => {
  afterEach(() => {
    cleanup();
    resetHostConnectionRegistryForTest();
  });

  /**
   * The invariant a caller holding evidence against a read depends on: in EVERY
   * render, the entry the hash names is the entry whose data the read returned.
   *
   * The render that breaks it is the one where the serving host moves. TanStack
   * hands that render the new key's data and moves the observer to the new key
   * in an effect, so anything that answers "which entry am I reading?" from the
   * cache names the entry the app has just stopped reading — for exactly the
   * render in which a caller judging that new data decides.
   */
  it("names the entry the read returned, in every render including the host move", async () => {
    const remoteEntry = mockRemoteHostEntry;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-entry-hash",
      handlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.2.3",
          protocolVersion: { major: 1, minor: 0 },
          busy: false,
          busySessionCount: 0,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: null,
          updateTransaction: null,
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
      },
    });
    // The app's client, so the hash is spelled by the app's own
    // `queryKeyHashFn` rather than TanStack's default. MERGED and not replaced:
    // `setDefaultOptions` assigns over the whole object, so passing only these
    // three would drop `hashAppQueryKey` and leave the case reading TanStack's
    // hash through a client chosen for not using it.
    const queryClient = createAppQueryClient();
    const appDefaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({
      ...appDefaults,
      queries: {
        ...appDefaults.queries,
        retry: false,
        gcTime: Infinity,
        staleTime: Infinity,
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId): HostDirectoryEntry | null => {
        if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
        return hostId === remoteEntry.hostId ? remoteEntry : null;
      },
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => {
          if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
          return hostId === remoteEntry.hostId ? remoteEntry : null;
        },
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    // Both halves read at the same instant, every render: what the hash names
    // and what the read returned.
    const seen: { readonly named: unknown; readonly read: unknown }[] = [];
    const rendered = renderHook(
      (props: { readonly client: HostRequester<HostRpcRegistry> }) => {
        const query = useHostQuery({
          cacheKeyIdentity: undefined,
          client: props.client,
          method: "host.status",
          params: {},
          options: null,
        });
        const hash = useHostQueryEntryHash<HostRpcRegistry, "host.status">({
          cacheKeyIdentity: undefined,
          client: props.client,
          method: "host.status",
          params: {},
        });
        seen.push({
          named: queryClient.getQueryCache().get(hash)?.state.data,
          read: query.data,
        });
        return { hash, query };
      },
      {
        wrapper: Wrapper,
        initialProps: { client: spine.createRequester(mockLocalHostEntry) },
      },
    );

    await waitFor(() =>
      expect(rendered.result.current.query.data?.ready).toBe(true),
    );
    const localHash = rendered.result.current.hash;
    expect(queryClient.getQueryCache().get(localHash)?.state.data).toBe(
      rendered.result.current.query.data,
    );

    act(() => {
      rendered.rerender({ client: spine.createRequester(remoteEntry) });
    });
    // Non-vacuous: the move has to actually re-key the read and answer on the
    // other host, or the invariant below is asserted over one entry.
    await waitFor(() =>
      expect(rendered.result.current.hash).not.toBe(localHash),
    );
    await waitFor(() =>
      expect(rendered.result.current.query.data?.ready).toBe(true),
    );
    expect(
      queryClient.getQueryCache().get(rendered.result.current.hash)?.state.data,
    ).toBe(rendered.result.current.query.data);

    // No render paired one entry's identity with another's data — the empty
    // reads of a cold entry included, since `undefined` from the entry the
    // caller is moving TO and data from the one it is leaving is the mismatch
    // that authorizes a decision on evidence about another read.
    expect(seen.length).toBeGreaterThan(1);
    for (const render of seen) expect(render.named).toBe(render.read);
  });
});

describe("useHostQuery on Traycer cloud for a computer's own method", () => {
  afterEach(() => {
    cleanup();
    resetHostConnectionRegistryForTest();
  });

  function mountTerminalList(requesterHostId: string): {
    readonly rendered: RenderHookResult<
      UseQueryResult<
        ResponseOfMethod<HostRpcRegistry, "terminal.list">,
        HostRpcError
      >,
      unknown
    >;
    readonly messenger: MockHostMessenger<HostRpcRegistry>;
    readonly queryClient: QueryClient;
    readonly dispose: () => void;
  } {
    const queryClient = createAppQueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-terminal-list",
      handlers: {
        "terminal.list": () => ({ sessions: [], homeCwd: null }),
      },
    });
    const hostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => {
        if (hostId === POOL_HOST_ID) return poolEntry;
        return hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null;
      },
      routing: {
        plan: createHostRpcTierPlan(poolEntry),
        selectedHostId: () => null,
        serving: () => NO_SERVING_PEER_DECISION,
      },
      messenger,
    });
    hostClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-computer-needed",
      }),
    );
    const client = hostClient.createRequesterForHostId(requesterHostId);
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const rendered = renderHook(
      () =>
        useHostQuery<HostRpcRegistry, "terminal.list">({
          cacheKeyIdentity: undefined,
          client,
          method: "terminal.list",
          params: { scope: { kind: "epic", epicId: "epic-1" } },
          options: null,
        }),
      { wrapper: Wrapper },
    );
    return {
      rendered,
      messenger,
      queryClient,
      dispose: () => {
        rendered.unmount();
        hostClient.dispose();
        queryClient.clear();
      },
    };
  }

  it("refuses with E_COMPUTER_NEEDED, fails once without a retry, and sends nothing", async () => {
    const { rendered, messenger, queryClient, dispose } =
      mountTerminalList(POOL_HOST_ID);
    try {
      await waitFor(() => {
        expect(rendered.result.current.isError).toBe(true);
      });
      expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
      expect(rendered.result.current.failureCount).toBe(1);
      expect(
        queryForMethod(queryClient, "terminal.list").state.fetchFailureCount,
      ).toBe(1);
      expect(messenger.calls).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  it("sends a computer's read once", async () => {
    const { rendered, messenger, dispose } = mountTerminalList(
      mockLocalHostEntry.hostId,
    );
    try {
      await waitFor(() => {
        expect(rendered.result.current.isSuccess).toBe(true);
      });
      expect(messenger.calls).toHaveLength(1);
    } finally {
      dispose();
    }
  });
});
