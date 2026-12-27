import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  focusManager,
  QueryClientProvider,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockMethodHandler,
  type MockHostMessengerOptions,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRequestOptions,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  GuiHarnessId,
  ListGuiHarnessesResponse,
  ListGuiAgentCommandsResponse,
  ListGuiAgentModelsResponse,
} from "@traycer/protocol/host/index";
import { AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  HARNESS_ALL_AVAILABLE_POLL_LANE,
  HARNESS_PENDING_POLL_LANE,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import {
  hostQueryKeys,
  providersListQueryKey,
  providersNativeQueryKeys,
} from "@/lib/query-keys";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  HARNESS_CATALOG_REFRESH_AFTER_MS,
  harnessCatalogEntryNeedsRefresh,
  useGuiHarnessCatalog,
  useGuiHarnessCatalogForClient,
  useGuiHarnessCommandsQuery,
  useGuiHarnessesQuery,
  useGuiHarnessesQueryForClient,
  useGuiHarnessModelsQuery,
  useGuiHarnessModelsQueryForClient,
  useGuiHarnessModelsWarmup,
  useRefreshHarnessCatalog,
  useRefreshHarnessCatalogForClient,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  NO_LOCAL_SLASH_COMMANDS,
  useSlashCommands,
} from "@/hooks/composer/use-slash-commands";
import { ChatOpencodeLineContext } from "@/hooks/harnesses/chat-opencode-line-context";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";

const hostBindingMock = vi.hoisted(() => ({
  current: null as { readonly hostClient: unknown } | null,
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => hostBindingMock.current,
  useHostClient: () => hostBindingMock.current?.hostClient ?? null,
  // The spine, a separate export.
  useHostRuntimeClient: () => hostBindingMock.current?.hostClient ?? null,
}));

// The mention source pulls in epic/auth/workspace machinery that has nothing
// to do with the slash catalog; the profile regression below drives the REAL
// `useComposerPickerItems` slash path (popup + eager known-name map) and
// stubs only this unrelated sibling.
vi.mock("@/components/chat/composer/picker/use-mention-items", () => ({
  useMentionItems: () => undefined,
}));

/**
 * The default-host wrappers resolve the SELECTION LAYER's effective host, so a
 * fixture that only binds the client leaves every one of them addressing ∅.
 * Naming the effective host is part of building an app-wide host fixture.
 */
function setEffectiveHostId(hostId: string | null): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: hostId,
    effectiveHostId: hostId,
    servingPeer: hostId === null ? null : { kind: "computer", hostId },
    noPeerPresentation: null,
    leases: [],
    selectionRevision: 1,
  });
}

const UNAVAILABLE_INITIAL_MS = 30 * 1000;
const UNAVAILABLE_SECOND_MS = 60 * 1000;
const UNAVAILABLE_THIRD_MS = 120 * 1000;
const PENDING_INITIAL_MS = 800;

function response(
  available: boolean,
  availabilityPending: boolean,
): ListGuiHarnessesResponse {
  return {
    harnesses: [
      {
        id: "claude",
        label: "Claude Code",
        enabled: true,
        available,
        error: available ? null : "probe timed out",
        modes: ["gui", "tui"],
        requiresApiKey: false,
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
        nativeAutoJudge: false,
        availabilityPending,
      },
    ],
  };
}

function harnessesQuery(queryClient: QueryClient): Query {
  const query = queryClient
    .getQueryCache()
    .getAll()
    .find((entry) => entry.queryKey.includes("agent.gui.listHarnesses"));
  if (query === undefined) {
    throw new Error("Expected agent.gui.listHarnesses query");
  }
  return query;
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

function isRefetchInterval(
  value: unknown,
): value is (query: Query) => number | false | undefined {
  return typeof value === "function";
}

// Real-hook regression coverage for the removed model-query interval:
// unlike availability above, model queries must never install a
// `refetchInterval` - on success OR error - at EITHER call site
// (`useGuiHarnessModelsQuery` and `useGuiHarnessCatalog`'s batched fan-out).
// A surviving interval on a persistently-failing model fetch would keep
// hitting `OpenCodeAdapter.listModels` forever, resetting the host's 15-min
// idle clock and making a spawned-but-failing server permanently unreapable.
function harnesses(
  ids: ReadonlyArray<GuiHarnessId>,
): ListGuiHarnessesResponse["harnesses"] {
  return ids.map((id) => ({
    id,
    label: id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: ["supervised"],
    nativeAutoJudge: false,
    availabilityPending: false,
  }));
}

function modelsResponse(count: number): ListGuiAgentModelsResponse {
  return {
    harnessId: "opencode",
    models: Array.from({ length: count }, (_unused, index) => ({
      harnessId: "opencode",
      slug: `model-${index}`,
      label: `Model ${index}`,
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      deprecationNotice: null,
      metadata: {},
    })),
  };
}

interface CatalogFixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly queryClient: QueryClient;
}

function createCatalogFixture(
  handlers: Partial<{
    readonly "agent.gui.listHarnesses": () => ListGuiHarnessesResponse;
    readonly "agent.gui.listModels": (
      params: RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">,
    ) => ListGuiAgentModelsResponse;
    readonly "agent.gui.listCommands": (
      params: RequestOfMethod<HostRpcRegistry, "agent.gui.listCommands">,
    ) => ListGuiAgentCommandsResponse;
  }>,
): CatalogFixture {
  const queryClient = createAppQueryClient();
  let requestCounter = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    // The app's real policy: catalog reads carry its response allowance.
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestCounter += 1;
        return `req-${String(requestCounter)}`;
      },
      handlers,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  hostBindingMock.current = { hostClient: client };
  setEffectiveHostId(mockLocalHostEntry.hostId);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { Wrapper, queryClient, client };
}

describe("useGuiHarnessesQuery table cadence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("stamps hostRpcMethod, forces retry:false, and brands the interval", async () => {
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => response(true, false),
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const query = harnessesQuery(fixture.queryClient);
    const branded = getConditionPollEpisodeCoordinator(
      fixture.queryClient,
    ).refetchIntervalFor("agent.gui.listHarnesses");

    expect(query.options.meta).toMatchObject({
      hostRpcMethod: "agent.gui.listHarnesses",
    });
    expect(query.options.retry).toBe(false);
    expect(refetchIntervalFor(query)).toBe(branded);
    expect(appliedDelay(query)).toBe(
      HARNESS_ALL_AVAILABLE_POLL_LANE.initialDelayMs,
    );
  });

  it("resumes unavailable across a pending timer detour: 30s → 60s → 800ms → 120s", async () => {
    vi.setSystemTime(0);
    let next: ListGuiHarnessesResponse = response(false, false);
    const fetchTimes: number[] = [];
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => {
        fetchTimes.push(Date.now());
        return next;
      },
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Mount settlement enters unavailable at attempt 0.
    next = response(false, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_INITIAL_MS);
    });

    next = response(false, true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_SECOND_MS);
    });

    next = response(false, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_INITIAL_MS);
    });
    await act(async () => {
      // Unavailable counter resumes at attempt 2 → 30s * 2^2 = 120s.
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_THIRD_MS);
    });

    const deltas = fetchTimes
      .slice(1)
      .map((time, index) => time - fetchTimes[index]);
    expect(deltas).toEqual([
      UNAVAILABLE_INITIAL_MS,
      UNAVAILABLE_SECOND_MS,
      PENDING_INITIAL_MS,
      UNAVAILABLE_THIRD_MS,
    ]);
  });

  it("applies the unavailable exponential schedule on the real timer", async () => {
    vi.setSystemTime(0);
    const fetchTimes: number[] = [];
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => {
        fetchTimes.push(Date.now());
        return response(false, false);
      },
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_INITIAL_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_SECOND_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_THIRD_MS);
    });

    const deltas = fetchTimes
      .slice(1)
      .map((time, index) => time - fetchTimes[index]);
    expect(deltas).toEqual([
      UNAVAILABLE_INITIAL_MS,
      UNAVAILABLE_SECOND_MS,
      UNAVAILABLE_THIRD_MS,
    ]);
  });

  it("resets a capped unavailable episode before the explicit catalog refresh", async () => {
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => response(false, false),
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const query = harnessesQuery(fixture.queryClient);
    for (let index = 0; index < 4; index += 1) {
      fixture.queryClient.setQueryData(query.queryKey, response(false, false));
    }
    expect(appliedDelay(query)).toBe(5 * 60 * 1_000);

    const { result } = renderHook(() => useRefreshHarnessCatalog(), {
      wrapper: fixture.Wrapper,
    });
    await result.current();

    expect(appliedDelay(query)).toBe(UNAVAILABLE_INITIAL_MS);
  });

  it("clears unavailable progress when the all-available reset lane is entered", async () => {
    let next: ListGuiHarnessesResponse = response(false, false);
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => next,
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const query = harnessesQuery(fixture.queryClient);

    next = response(false, false);
    await act(async () => {
      await query.fetch();
    });
    expect(appliedDelay(query)).toBe(UNAVAILABLE_SECOND_MS);

    next = response(true, false);
    await act(async () => {
      await query.fetch();
    });
    expect(appliedDelay(query)).toBe(
      HARNESS_ALL_AVAILABLE_POLL_LANE.initialDelayMs,
    );

    next = response(false, false);
    await act(async () => {
      await query.fetch();
    });
    expect(appliedDelay(query)).toBe(UNAVAILABLE_INITIAL_MS);
  });

  it("uses the pending error lane for cold recovery", async () => {
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => {
        throw new Error("harness catalog unavailable");
      },
    });

    renderHook(
      () => useGuiHarnessesQuery({ enabled: true, subscribed: true }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(appliedDelay(harnessesQuery(fixture.queryClient))).toBe(
      HARNESS_PENDING_POLL_LANE.initialDelayMs,
    );
  });
});

describe("useGuiHarnessModelsQuery (interval removal regression)", () => {
  afterEach(() => {
    vi.useRealTimers();
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("fetches once and schedules no background refetch in steady state", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listModels": () => {
        callCount += 1;
        return modelsResponse(2);
      },
    });

    renderHook(
      () =>
        useGuiHarnessModelsQuery("opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(callCount).toBe(1);

    // Well past the old 15-min steady-state interval - nothing should fire.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(callCount).toBe(1);
  });

  it("keeps an inactive invalidated model catalog cached past TanStack's default GC window", async () => {
    vi.useFakeTimers();
    const fixture = createCatalogFixture({
      "agent.gui.listModels": () => modelsResponse(2),
    });

    const hook = renderHook(
      () =>
        useGuiHarnessModelsQuery("opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    hook.unmount();

    const modelQuery = fixture.queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("agent.gui.listModels"));
    if (modelQuery === undefined) {
      throw new Error("Expected the model catalog query to be cached");
    }
    expect(modelQuery.state.data).toEqual(modelsResponse(2));
    await fixture.queryClient.invalidateQueries({
      queryKey: modelQuery.queryKey,
      refetchType: "none",
    });
    expect(modelQuery.state.isInvalidated).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    });

    expect(fixture.queryClient.getQueryData(modelQuery.queryKey)).toEqual(
      modelsResponse(2),
    );
  });

  it("produces zero background requests past the 15-minute mark when the model fetch persistently fails", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listModels": () => {
        callCount += 1;
        throw new Error("opencode server unavailable");
      },
    });

    const { result } = renderHook(
      () =>
        useGuiHarnessModelsQuery("opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );

    // Let TanStack's single finite initial retry (the only retry policy left
    // on this query) run its course.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000);
    });
    expect(result.current.isError).toBe(true);
    const callsAfterInitialFailure = callCount;
    expect(callsAfterInitialFailure).toBeGreaterThan(0);

    // The regression guard: 15+ minutes of a persistently failing server
    // must not produce a single additional request - a surviving error
    // backoff would re-hit the server forever and defeat the idle reaper.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    });
    expect(callCount).toBe(callsAfterInitialFailure);
  });

  it("lists a managed profile's models from its own slot and leaves the ambient slot alone", async () => {
    const calls: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">
    > = [];
    const fixture = createCatalogFixture({
      "agent.gui.listModels": (params) => {
        calls.push(params);
        const response = modelsResponse(1);
        return {
          harnessId: "claude",
          models: response.models.map((model) => ({
            ...model,
            harnessId: "claude",
            slug: `model-of-${params.profileId ?? "ambient"}`,
          })),
        };
      },
    });

    const hook = renderHook(
      () => ({
        ambient: useGuiHarnessModelsQueryForClient(
          fixture.client,
          "claude",
          null,
          { profileId: null, enabled: true, subscribed: true },
        ),
        managed: useGuiHarnessModelsQueryForClient(
          fixture.client,
          "claude",
          null,
          { profileId: "pro", enabled: true, subscribed: true },
        ),
      }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(hook.result.current.ambient.data?.models[0]?.slug).toBe(
        "model-of-ambient",
      );
      expect(hook.result.current.managed.data?.models[0]?.slug).toBe(
        "model-of-pro",
      );
    });
    expect(calls).toHaveLength(2);
    expect(calls.filter((params) => "profileId" in params)).toEqual([
      expect.objectContaining({ profileId: "pro" }),
    ]);
  });

  it("follows a profile switch on one model query", async () => {
    const fixture = createCatalogFixture({
      "agent.gui.listModels": (params) => ({
        harnessId: "claude",
        models: modelsResponse(1).models.map((model) => ({
          ...model,
          harnessId: "claude",
          slug: `model-of-${params.profileId ?? "ambient"}`,
        })),
      }),
    });

    const initialProps: { readonly profileId: string | null } = {
      profileId: "pro",
    };
    const hook = renderHook(
      (props: { readonly profileId: string | null }) =>
        useGuiHarnessModelsQueryForClient(fixture.client, "claude", null, {
          profileId: props.profileId,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper, initialProps },
    );
    await waitFor(() => {
      expect(hook.result.current.data?.models[0]?.slug).toBe("model-of-pro");
    });

    hook.rerender({ profileId: "team" });
    await waitFor(() => {
      expect(hook.result.current.data?.models[0]?.slug).toBe("model-of-team");
    });

    hook.rerender({ profileId: null });
    await waitFor(() => {
      expect(hook.result.current.data?.models[0]?.slug).toBe(
        "model-of-ambient",
      );
    });
  });
});

describe("useGuiHarnessCatalog (batched interval removal regression)", () => {
  afterEach(() => {
    vi.useRealTimers();
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("fetches the batched model fan-out once and schedules no background refetch in steady state", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => ({ harnesses: harnesses(["opencode"]) }),
      "agent.gui.listModels": () => {
        callCount += 1;
        return modelsResponse(1);
      },
    });

    renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(callCount).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(callCount).toBe(1);
  });

  it("keeps an inactive batched model catalog cached past TanStack's default GC window", async () => {
    vi.useFakeTimers();
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => ({ harnesses: harnesses(["opencode"]) }),
      "agent.gui.listModels": () => modelsResponse(1),
    });

    const hook = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    hook.unmount();

    const modelQuery = fixture.queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("agent.gui.listModels"));
    if (modelQuery === undefined) {
      throw new Error("Expected the batched model catalog query to be cached");
    }
    expect(modelQuery.state.data).toEqual(modelsResponse(1));
    await fixture.queryClient.invalidateQueries({
      queryKey: modelQuery.queryKey,
      refetchType: "none",
    });
    expect(modelQuery.state.isInvalidated).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    });

    expect(fixture.queryClient.getQueryData(modelQuery.queryKey)).toEqual(
      modelsResponse(1),
    );
  });

  it("produces zero batched background requests past the 15-minute mark when a harness's model fetch persistently fails", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => ({ harnesses: harnesses(["opencode"]) }),
      "agent.gui.listModels": () => {
        callCount += 1;
        throw new Error("opencode server unavailable");
      },
    });

    renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000);
    });
    const callsAfterInitialFailure = callCount;
    expect(callsAfterInitialFailure).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    });
    expect(callCount).toBe(callsAfterInitialFailure);
  });
});

describe("useGuiHarnessCatalog cache-only label reader (MED5)", () => {
  afterEach(() => {
    vi.useRealTimers();
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("surfaces cached catalog labels to a visible-only reader that never fetches", async () => {
    vi.useFakeTimers();
    let harnessCalls = 0;
    let modelCalls = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => {
        harnessCalls += 1;
        return { harnesses: harnesses(["opencode"]) };
      },
      "agent.gui.listModels": () => {
        modelCalls += 1;
        return modelsResponse(2);
      },
    });

    // The prefetch/owner warms the host-keyed cache once.
    const owner = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(harnessCalls).toBe(1);
    expect(modelCalls).toBe(1);
    owner.unmount();

    // A VISIBLE-but-not-owning reader (enabled:false) reads the same cache with
    // no live publisher and issues zero requests, yet gets friendly labels.
    const reader = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: false,
          subscribed: true,
          modelsFetch: "cached-only",
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(harnessCalls).toBe(1);
    expect(modelCalls).toBe(1);
    expect(reader.result.current.harnesses).toHaveLength(1);
    expect(reader.result.current.harnesses[0].models).toHaveLength(2);
    expect(reader.result.current.harnesses[0].models[0].label).toBe("Model 0");
  });

  it("detaches a hidden reader: subscribed:false yields no catalog even with a warm cache", async () => {
    vi.useFakeTimers();
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => ({ harnesses: harnesses(["opencode"]) }),
      "agent.gui.listModels": () => modelsResponse(2),
    });
    const owner = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    owner.unmount();

    const hidden = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: false,
          subscribed: false,
          modelsFetch: "cached-only",
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(hidden.result.current.harnesses).toHaveLength(0);
  });
});

// Coverage for the composer host-scoping migration: every `…ForClient`
// catalog hook takes its client explicitly rather than resolving the
// app-wide default via `useHostBinding()`. These guard the two invariants a
// regression to the old default-host resolution would break: a refresh must
// hit ONLY the client's own host (never bleed into a sibling host's cache),
// and a `null` client (a composer whose host hasn't resolved yet) must
// disable the query outright rather than quietly falling back to whatever
// `useHostBinding()` currently reports.
describe("…ForClient catalog hooks are scoped to the client argument, not the app-wide default", () => {
  afterEach(() => {
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    resetHostConnectionRegistryForTest();
    cleanup();
  });

  interface HostCallCounts {
    harnesses: number;
    models: number;
    commands: number;
  }

  // Trivial default for callers that never exercise the refresh path (the
  // two default-host fixtures below): the mock messenger throws for any
  // method with no registered handler, and `providers.list` is now dispatched
  // unconditionally by `useRefreshProvidersForClient`'s mutation, so every
  // `buildHostClient` caller needs SOME handler even when its test never
  // reads the response.
  function acceptingProvidersListHandler(): ResponseOfMethod<
    HostRpcRegistry,
    "providers.list"
  > {
    return { providers: [] as ProviderCliState[], native: null };
  }

  // A provider row carrying a value nothing else in the test produces, so
  // "the forced response was committed" is an assertion about THIS response
  // and not about any empty list that happened to land on the key. An empty
  // `providers` array would have been satisfied by the seeded sentinel, by
  // the other host's handler, and by a commit of the wrong response alike.
  function markerProvider(label: string): ProviderCliState {
    return {
      providerId: "claude-code",
      enabled: true,
      disabledBy: null,
      nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
      selected: { kind: "bundled" },
      candidates: [],
      auth: {
        status: "authenticated",
        badgeText: null,
        label,
        detail: null,
      },
      authPending: false,
      checkedAt: null,
      apiKey: { supported: false, configured: false, source: null },
      terminalAgentArgs: "",
      envOverrides: [],
      loginCapability: null,
      availabilityPending: false,
      profiles: [],
    };
  }

  function buildHostClient(
    queryClient: QueryClient,
    hostId: string,
    calls: HostCallCounts,
    providersList: MockMethodHandler<HostRpcRegistry, "providers.list">,
  ): HostClient<HostRpcRegistry> {
    let requestCounter = 0;
    const entry = {
      hostId,
      label: hostId,
      kind: "local" as const,
      websocketUrl: `ws://127.0.0.1:0/${hostId}`,
      version: "0.0.0-mock",
      transportDialability: "dialable" as const,
    };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      // The app's real policy: catalog reads carry its response allowance.
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (id) => (id === entry.hostId ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestCounter += 1;
          return `req-${hostId}-${String(requestCounter)}`;
        },
        handlers: {
          "agent.gui.listHarnesses": () => {
            calls.harnesses += 1;
            return { harnesses: harnesses(["opencode"]) };
          },
          "agent.gui.listModels": () => {
            calls.models += 1;
            return modelsResponse(1);
          },
          "agent.gui.listCommands": (): ListGuiAgentCommandsResponse => {
            calls.commands += 1;
            return { harnessId: "opencode", commands: [] };
          },
          "providers.list": providersList,
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: `tok-${hostId}`,
      }),
    );
    return spine.createRequester(entry);
  }

  it("useRefreshHarnessCatalogForClient forces providers.list for host B only, commits the response under host B's exact classic key, and still refetches host B's three catalog methods", async () => {
    const queryClient = createAppQueryClient();
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const hostACalls: HostCallCounts = { harnesses: 0, models: 0, commands: 0 };
    const hostBCalls: HostCallCounts = { harnesses: 0, models: 0, commands: 0 };
    const hostAProvidersListCalls: Array<
      RequestOfMethod<HostRpcRegistry, "providers.list">
    > = [];
    const hostBProvidersListCalls: Array<
      RequestOfMethod<HostRpcRegistry, "providers.list">
    > = [];
    const hostBProvidersListResponse: ResponseOfMethod<
      HostRpcRegistry,
      "providers.list"
    > = { providers: [markerProvider("committed-from-host-b")], native: null };
    const clientA = buildHostClient(
      queryClient,
      "host-a",
      hostACalls,
      (params) => {
        hostAProvidersListCalls.push(params);
        return acceptingProvidersListHandler();
      },
    );
    const clientB = buildHostClient(
      queryClient,
      "host-b",
      hostBCalls,
      (params) => {
        hostBProvidersListCalls.push(params);
        return hostBProvidersListResponse;
      },
    );

    renderHook(
      () => {
        useGuiHarnessesQueryForClient(clientA, {
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessModelsQueryForClient(clientA, "opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessCommandsQuery(clientA, "opencode", [], {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
      },
      { wrapper: Wrapper },
    );
    renderHook(
      () => {
        useGuiHarnessesQueryForClient(clientB, {
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessModelsQueryForClient(clientB, "opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessCommandsQuery(clientB, "opencode", [], {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
      },
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(hostACalls).toEqual({ harnesses: 1, models: 1, commands: 1 });
      expect(hostBCalls).toEqual({ harnesses: 1, models: 1, commands: 1 });
    });

    // Seed host A's classic key and host B's native-scoped key with a
    // sentinel, so "untouched" below means neither invalidated nor
    // overwritten - the commit's exact-key write is the only thing that
    // should ever move these.
    //
    // The sentinel's MARKER is what gives those assertions teeth, and it is
    // load-bearing: while both it and the forced response were `{ providers:
    // [], native: null }`, a commit that reached the wrong key would have
    // written a value equal to what was already there, and the assertion
    // could not fail. Nor would `toBe` have rescued it - `setQueryData`
    // applies structural sharing, so a structurally-equal write KEEPS the
    // prior reference and identity holds exactly when equality does.
    // Distinct contents are the only signal either check can read.
    const sentinel: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
      providers: [markerProvider("seeded-sentinel")],
      native: null,
    };
    const hostAClassicKey = providersListQueryKey("host-a");
    const hostBClassicKey = providersListQueryKey("host-b");
    const hostBNativeMcpKey = providersNativeQueryKeys.mcpList("host-b", {
      providerId: "claude-code",
      scope: "global",
      workspaceRoot: null,
    });
    queryClient.setQueryData(hostAClassicKey, sentinel);
    queryClient.setQueryData(hostBNativeMcpKey, sentinel);

    const { result } = renderHook(
      () => useRefreshHarnessCatalogForClient(clientB),
      { wrapper: Wrapper },
    );
    await act(async () => {
      await expect(result.current()).resolves.toEqual({ kind: "refreshed" });
    });

    // Host B received exactly one FORCED providers.list request...
    expect(hostBProvidersListCalls).toEqual([
      { forceAuthRefresh: true, native: null },
    ]);
    // ...whose response is now committed under host B's exact classic key
    // (a direct write, not an invalidation - `commitAuthoritativeProvidersList`
    // sets the cache entry itself so a stale background refetch can never
    // clobber the fresh probe)...
    expect(queryClient.getQueryData(hostBClassicKey)).toEqual(
      hostBProvidersListResponse,
    );
    // ...host A - a DIFFERENT client, never passed to the refresh - received
    // no providers.list call at all, and its classic cache is untouched...
    expect(hostAProvidersListCalls).toEqual([]);
    expect(queryClient.getQueryData(hostAClassicKey)).toEqual(sentinel);
    // ...and a native-scoped `providers.list` key on the SAME host is a
    // separate cache entry the commit's exact `{ native: null }` key never
    // reaches.
    expect(queryClient.getQueryData(hostBNativeMcpKey)).toEqual(sentinel);

    // Host B's three catalog methods were re-fetched. Observed: harnesses
    // lands at 2 (not 3) - `commitAuthoritativeProvidersList` invalidates
    // every `PROVIDER_INVALIDATIONS` scope except `providers.list` itself,
    // which includes `agent.gui.listHarnesses` and refetches it once as an
    // active query; the refresh's OWN second invalidation pass then filters
    // `agent.gui.listHarnesses` back out (it is already in
    // `PROVIDER_INVALIDATIONS`) and only covers `agent.gui.listModels` /
    // `agent.gui.listCommands`, so those land at 2 via that second pass.
    // That filter is conditional on the commit having run at all - the
    // failure-path test below is its other half.
    await waitFor(() => {
      expect(hostBCalls).toEqual({ harnesses: 2, models: 2, commands: 2 });
    });
    // ...and host A's cache - a DIFFERENT client, never passed to the
    // refresh - was never touched. A regression that resolved the refresh
    // target through the app-wide default (rather than the `client`
    // argument) would either refresh the wrong host or refresh both.
    expect(hostACalls).toEqual({ harnesses: 1, models: 1, commands: 1 });
  });

  it("still resolves 'refreshed' and refetches ALL THREE of host B's catalog methods - the harness row included - when the forced providers.list request throws", async () => {
    const queryClient = createAppQueryClient();
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const hostBCalls: HostCallCounts = { harnesses: 0, models: 0, commands: 0 };
    const hostBProvidersListCalls: Array<
      RequestOfMethod<HostRpcRegistry, "providers.list">
    > = [];
    const clientB = buildHostClient(
      queryClient,
      "host-b",
      hostBCalls,
      (params) => {
        hostBProvidersListCalls.push(params);
        throw new Error("providers.list unreachable");
      },
    );

    renderHook(
      () => {
        useGuiHarnessesQueryForClient(clientB, {
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessModelsQueryForClient(clientB, "opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
        useGuiHarnessCommandsQuery(clientB, "opencode", [], {
          profileId: null,
          enabled: true,
          subscribed: true,
        });
      },
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(hostBCalls).toEqual({ harnesses: 1, models: 1, commands: 1 });
    });

    const { result } = renderHook(
      () => useRefreshHarnessCatalogForClient(clientB),
      { wrapper: Wrapper },
    );
    // The forced request failed, but the mutation's own `onError` toasts it
    // (`toastFromHostError`) and the refresh hook swallows the rejection
    // (`.catch(() => undefined)`) rather than propagating it - the caller
    // still gets a definite outcome to drive its spinner off of.
    await act(async () => {
      await expect(result.current()).resolves.toEqual({ kind: "refreshed" });
    });

    expect(hostBProvidersListCalls).toEqual([
      { forceAuthRefresh: true, native: null },
    ]);
    // The catalog invalidation still ran despite the failed commit - and it
    // covered ALL THREE methods, `agent.gui.listHarnesses` included. On the
    // success path that one is deducted because the commit already
    // invalidated it; here the commit never ran, so deducting it would leave
    // the rail's own row (`enabled` / `available` / `authStatus`) stale
    // behind a click that reported `refreshed`.
    await waitFor(() => {
      expect(hostBCalls).toEqual({ harnesses: 2, models: 2, commands: 2 });
    });
  });

  it("returns unavailable without retaining invalidation while the target has no RPC endpoint", async () => {
    const queryClient = createAppQueryClient();
    const entry = {
      hostId: "host-booting",
      label: "Booting host",
      kind: "local" as const,
      websocketUrl: null,
      version: "0.0.0-mock",
      transportDialability: "not-dialable" as const,
    };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      // The app's real policy: catalog reads carry its response allowance.
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-booting",
        handlers: {},
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-booting",
      }),
    );
    const client = spine.createRequester(entry);
    const queryKey = hostQueryKeys.method<
      HostRpcRegistry,
      "agent.gui.listModels"
    >(entry.hostId, "agent.gui.listModels", {
      harnessId: "opencode",
      workingDirectory: null,
    });
    queryClient.setQueryData(queryKey, modelsResponse(1));
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => useRefreshHarnessCatalogForClient(client),
      { wrapper: Wrapper },
    );

    await expect(result.current()).resolves.toEqual({
      kind: "unavailable",
      reason: "rpc-endpoint-absent",
    });

    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
    invalidateQueries.mockRestore();
  });

  it("does one default-host catalog fill when an endpoint arrives after a boot-time refresh", async () => {
    const queryClient = createAppQueryClient();
    let entry: HostDirectoryEntry = {
      hostId: "host-booting",
      label: "Booting host",
      kind: "local",
      websocketUrl: null,
      version: "0.0.0-mock",
      transportDialability: "not-dialable",
    };
    const listeners = new Set<() => void>();
    const calls = { harnesses: 0, models: 0, commands: 0 };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      // The app's real policy: catalog reads carry its response allowance.
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-boot-recovery",
        handlers: {
          "agent.gui.listHarnesses": () => {
            calls.harnesses += 1;
            return { harnesses: harnesses(["opencode", "claude"]) };
          },
          "agent.gui.listModels": () => {
            calls.models += 1;
            return modelsResponse(1);
          },
          "agent.gui.listCommands": (): ListGuiAgentCommandsResponse => {
            calls.commands += 1;
            return { harnessId: "opencode", commands: [] };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-boot-recovery",
      }),
    );
    const client = spine.createRequesterForHostId(entry.hostId);
    hostBindingMock.current = { hostClient: client };
    setEffectiveHostId(entry.hostId);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === entry.hostId ? entry : null),
        onDirectoryChanged: (listener) => {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      },
      leases: null,
    });
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: Wrapper },
    );
    const refresh = renderHook(() => useRefreshHarnessCatalog(), {
      wrapper: Wrapper,
    });

    await expect(refresh.result.current()).resolves.toEqual({
      kind: "unavailable",
      reason: "rpc-endpoint-absent",
    });
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(calls).toEqual({ harnesses: 0, models: 0, commands: 0 });

    act(() => {
      entry = { ...entry, websocketUrl: "ws://127.0.0.1:59998/stream" };
      for (const listener of listeners) listener();
    });

    await waitFor(() => {
      expect(calls).toEqual({ harnesses: 1, models: 2, commands: 0 });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toEqual({ harnesses: 1, models: 2, commands: 0 });
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidateQueries.mockRestore();
  });

  it("useGuiHarnessesQueryForClient(null, …) disables the query outright - never falls back to the app-wide default host", async () => {
    const queryClient = createAppQueryClient();
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    // A live default-host binding IS present (mirrors a real app where some
    // OTHER host is the app-wide default) - if `client: null` ever fell back
    // to it, this fixture would make that fallback observable as fetched
    // data. `useGuiHarnessesQueryForClient` never reads `useHostBinding()`,
    // so the fixture is a negative control: it must never be consulted.
    const defaultHostCalls: HostCallCounts = {
      harnesses: 0,
      models: 0,
      commands: 0,
    };
    hostBindingMock.current = {
      hostClient: buildHostClient(
        queryClient,
        "default-host",
        defaultHostCalls,
        acceptingProvidersListHandler,
      ),
    };
    setEffectiveHostId("default-host");

    const { result } = renderHook(
      () =>
        useGuiHarnessesQueryForClient(null, {
          enabled: true,
          subscribed: true,
        }),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(true);
    expect(defaultHostCalls).toEqual({ harnesses: 0, models: 0, commands: 0 });
  });

  it("useGuiHarnessCatalogForClient(null, …) reports an empty catalog that is NOT loading - a disabled query is not a fetch in flight", async () => {
    const queryClient = createAppQueryClient();
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const defaultHostCalls: HostCallCounts = {
      harnesses: 0,
      models: 0,
      commands: 0,
    };
    hostBindingMock.current = {
      hostClient: buildHostClient(
        queryClient,
        "default-host",
        defaultHostCalls,
        acceptingProvidersListHandler,
      ),
    };
    setEffectiveHostId("default-host");

    const { result } = renderHook(
      () =>
        useGuiHarnessCatalogForClient(null, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await Promise.resolve();
    });

    // The underlying query is disabled (`isPending: true` forever, see the
    // sibling test) - the composed catalog must not surface that as
    // "loading", or every consumer (the picker rail, the palette) would spin
    // for a fetch that never starts.
    expect(result.current.harnesses).toEqual([]);
    expect(result.current.harnessesLoading).toBe(false);
    expect(result.current.modelsLoading).toBe(false);
    expect(result.current.harnessesError).toBeNull();
    expect(defaultHostCalls).toEqual({ harnesses: 0, models: 0, commands: 0 });
  });
});

// The intent-edge freshness predicate, as a unit: the in-flight arm cannot be
// proven through a mocked transport (it honors the abort before its handler
// runs, so the canceled first request of a cancel-and-re-issue never shows in
// an RPC count), but on a real host both requests arrive - the picker's
// intent-rpc suite counts the OTHER arms and leans on this one directly.
describe("harnessCatalogEntryNeedsRefresh", () => {
  it("never reports an in-flight entry as due - refetch() defaults to cancelRefetch, so 'due' would cancel and re-issue the request underway", () => {
    // The cold browse-commit race: the enabled-transition fetch has already
    // dispatched (dataUpdatedAt still 0) when the selection intent edge asks.
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: 0,
        isError: false,
        isFetching: true,
        modelCount: 10,
      }),
    ).toBe(false);
    // Same while an errored entry's recovery refetch is already underway.
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: 1,
        isError: true,
        isFetching: true,
        modelCount: 10,
      }),
    ).toBe(false);
  });

  it("keeps the due arms: never-loaded, errored and aged entries refresh; a fresh one does not", () => {
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: 0,
        isError: false,
        isFetching: false,
        modelCount: 10,
      }),
    ).toBe(true);
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: Date.now(),
        isError: true,
        isFetching: false,
        modelCount: 10,
      }),
    ).toBe(true);
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: Date.now() - HARNESS_CATALOG_REFRESH_AFTER_MS - 1,
        isError: false,
        isFetching: false,
        modelCount: 10,
      }),
    ).toBe(true);
    expect(
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: Date.now(),
        isError: false,
        isFetching: false,
        modelCount: 10,
      }),
    ).toBe(false);
  });

  it("treats a settled empty model list as due however fresh it is, and never while a fetch is underway", () => {
    const settledEmpty = {
      dataUpdatedAt: Date.now(),
      isError: false,
      isFetching: false,
      modelCount: 0,
    };
    const fetchingEmpty = { ...settledEmpty, isFetching: true };
    const notAModelCatalog = { ...settledEmpty, modelCount: null };
    expect(harnessCatalogEntryNeedsRefresh(settledEmpty)).toBe(true);
    expect(harnessCatalogEntryNeedsRefresh(fetchingEmpty)).toBe(false);
    expect(harnessCatalogEntryNeedsRefresh(notAModelCatalog)).toBe(false);
  });

  it("treats an entry with no data yet and a null model count as due through the never-loaded rule", () => {
    const neverLoaded = {
      dataUpdatedAt: 0,
      isError: false,
      isFetching: false,
      modelCount: null,
    };
    expect(harnessCatalogEntryNeedsRefresh(neverLoaded)).toBe(true);
  });
});

// Coverage for the cold-host narrowing: the all-harness `listModels` fan-out
// belongs to the app-load fill alone (`modelsFetch: "all-harnesses"`); every
// user-facing surface passes `"cached-only"` and warms specific harnesses
// through its own targeted query on the shared cache slot. TanStack's no-data
// path ignores `staleTime`, so before this scope existed ANY enabled catalog
// mount on a cold (non-prefetched, usually remote) host fanned `listModels`
// across every available harness - one spawned provider server per rail entry,
// on first picker open.
describe('useGuiHarnessCatalogForClient modelsFetch: "cached-only"', () => {
  afterEach(() => {
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  interface ScopedFixture {
    readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
    readonly client: HostClient<HostRpcRegistry>;
    readonly queryClient: QueryClient;
    /** Harness ids of every `agent.gui.listModels` request, in arrival order. */
    readonly modelCalls: GuiHarnessId[];
    readonly requiredModelFloors: Array<
      HostRequestOptions["requiredHostMethodVersion"]
    >;
  }

  class ScopedCatalogMessenger extends MockHostMessenger<HostRpcRegistry> {
    constructor(
      options: MockHostMessengerOptions<HostRpcRegistry>,
      private readonly oldHost: boolean,
      private readonly requiredModelFloors: Array<
        HostRequestOptions["requiredHostMethodVersion"]
      >,
    ) {
      super(options);
    }

    override async request<Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
      const requirement = options.requiredHostMethodVersion;
      if (method === "agent.gui.listModels") {
        this.requiredModelFloors.push(requirement);
        if (
          this.oldHost &&
          requirement !== null &&
          requirement.method ===
            AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.method &&
          (requirement.version.major > 1 ||
            (requirement.version.major === 1 && requirement.version.minor > 1))
        ) {
          throw new HostMethodVersionUnsatisfiedError({
            requirement,
            negotiated: { major: 1, minor: 1 },
            requestId: "req-old-host-managed-models",
            method,
            hostId: mockLocalHostEntry.hostId,
          });
        }
      }
      return super.request(method, params, options);
    }
  }

  function createScopedFixture(
    ids: ReadonlyArray<GuiHarnessId>,
    listModelsHandler:
      | ((
          params: RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">,
        ) => Promise<ListGuiAgentModelsResponse> | ListGuiAgentModelsResponse)
      | null,
    options: {
      readonly oldHost?: boolean;
      readonly harnessRows?: ListGuiHarnessesResponse["harnesses"];
    },
  ): ScopedFixture {
    const queryClient = createAppQueryClient();
    const modelCalls: GuiHarnessId[] = [];
    const requiredModelFloors: Array<
      HostRequestOptions["requiredHostMethodVersion"]
    > = [];
    let requestCounter = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      // The app's real policy: catalog reads carry its response allowance.
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new ScopedCatalogMessenger(
        {
          registry: hostRpcRegistry,
          requestId: () => {
            requestCounter += 1;
            return `req-${String(requestCounter)}`;
          },
          handlers: {
            "agent.gui.listHarnesses": () => ({
              harnesses: options.harnessRows ?? harnesses(ids),
            }),
            "agent.gui.listModels": (params) => {
              modelCalls.push(params.harnessId);
              return listModelsHandler === null
                ? modelsResponse(1)
                : listModelsHandler(params);
            },
          },
        },
        options.oldHost ?? false,
        requiredModelFloors,
      ),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    return { Wrapper, client, queryClient, modelCalls, requiredModelFloors };
  }

  function scopedModelsResponse(
    params: RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">,
  ): ListGuiAgentModelsResponse {
    const base =
      params.harnessId === "claude"
        ? claudeModelsResponse(1)
        : modelsResponse(1);
    const model = base.models[0];
    const slug = `${params.profileId ?? "ambient"}-${params.harnessId}`;
    return {
      harnessId: params.harnessId,
      models: [{ ...model, harnessId: params.harnessId, slug, label: slug }],
    };
  }

  it("issues ZERO listModels on a cold cache, and reports entries as not loading rather than eternally pending", async () => {
    const fixture = createScopedFixture(["opencode", "claude"], null, {});
    const { result } = renderHook(
      () =>
        useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "cached-only",
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(result.current.harnesses).toHaveLength(2);
    });
    // The fan-out (were it enabled) dispatches in an effect right after the
    // harness list lands - give it that beat so this asserts absence where
    // absence would show, not before the code under test could have run.
    await act(async () => {
      await Promise.resolve();
    });
    expect(fixture.modelCalls).toEqual([]);
    // The trap the `isLoading` predicate exists for: a disabled observer on a
    // no-data slot is `isPending` forever, and surfacing that as "loading"
    // would spin every consumer for a fetch that never starts.
    expect(result.current.harnesses[0].modelsLoading).toBe(false);
    expect(result.current.modelsLoading).toBe(false);
  });

  it("keeps a harness models array identity across a same-data rerender", async () => {
    const fixture = createScopedFixture(["opencode"], null, {});
    const { result, rerender } = renderHook(
      () =>
        useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(result.current.harnesses[0]?.models.length).toBe(1);
    });
    const first = result.current.harnesses[0]?.models;
    await fixture.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(
        mockLocalHostEntry.hostId,
        "agent.gui.listModels",
      ),
    });
    await waitFor(() => {
      expect(result.current.harnesses[0]?.models).toBe(first);
    });
    rerender();
    expect(result.current.harnesses[0]?.models).toBe(first);
  });

  it('"all-harnesses" on the same fixture still fans out across every available harness - the positive control for the zero above', async () => {
    const fixture = createScopedFixture(["opencode", "claude"], null, {});
    renderHook(
      () =>
        useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect([...fixture.modelCalls].sort()).toEqual(["claude", "opencode"]);
    });
  });

  it("uses each provider's named profile instead of a warm ambient catalog", async () => {
    const fixture = createScopedFixture(
      ["opencode", "claude"],
      scopedModelsResponse,
      {},
    );
    const ambient = renderHook(
      () =>
        useGuiHarnessModelsQueryForClient(fixture.client, "claude", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() =>
      expect(ambient.result.current.data?.models).toMatchObject([
        { slug: "ambient-claude" },
      ]),
    );
    ambient.unmount();

    const { result, rerender } = renderHook(
      (accountsLoaded: boolean) =>
        useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
          modelProfile: {
            harnessId: "opencode",
            profileId: "active-profile",
            otherProfileIds: accountsLoaded ? { claude: "work-profile" } : null,
          },
        }),
      { wrapper: fixture.Wrapper, initialProps: false },
    );
    await waitFor(() => {
      expect(
        result.current.harnesses.find((entry) => entry.id === "opencode")
          ?.models,
      ).toMatchObject([{ slug: "active-profile-opencode" }]);
      expect(
        result.current.harnesses.find((entry) => entry.id === "claude")?.models,
      ).toEqual([]);
    });
    rerender(true);
    await waitFor(() => {
      expect(
        result.current.harnesses.find((entry) => entry.id === "opencode")
          ?.models,
      ).toMatchObject([{ slug: "active-profile-opencode" }]);
      expect(
        result.current.harnesses.find((entry) => entry.id === "claude")?.models,
      ).toMatchObject([{ slug: "work-profile-claude" }]);
    });
  });

  it("surfaces models a targeted per-harness query fetched into the shared slot, leaving every other harness unfetched", async () => {
    const fixture = createScopedFixture(["opencode", "claude"], null, {});
    const { result } = renderHook(
      () => ({
        catalog: useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "cached-only",
        }),
        // The picker's composition: its own standalone query for the harness
        // it is actually about (selected/browsed), same cache slot.
        selected: useGuiHarnessModelsQueryForClient(
          fixture.client,
          "opencode",
          null,
          { profileId: null, enabled: true, subscribed: true },
        ),
      }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      const entry = result.current.catalog.harnesses.find(
        (harness) => harness.id === "opencode",
      );
      expect(entry?.models).toHaveLength(1);
    });
    expect(fixture.modelCalls).toEqual(["opencode"]);
    const claude = result.current.catalog.harnesses.find(
      (harness) => harness.id === "claude",
    );
    expect(claude?.models).toHaveLength(0);
    expect(claude?.modelsLoading).toBe(false);
  });

  it("rechecks the per-request floor on invalidation, rejecting only managed rows while ambient rows stay usable", async () => {
    const fixture = createScopedFixture(
      ["opencode", "claude"],
      scopedModelsResponse,
      { oldHost: true },
    );
    const { result } = renderHook(
      () =>
        useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
          modelProfile: { harnessId: "opencode", profileId: "profile-b" },
        }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(
        result.current.harnesses.find((entry) => entry.id === "claude")?.models,
      ).toMatchObject([{ slug: "ambient-claude" }]);
      expect(
        result.current.harnesses.find((entry) => entry.id === "opencode")
          ?.models,
      ).toEqual([]);
    });
    expect(fixture.modelCalls).toEqual(["claude"]);
    expect(fixture.requiredModelFloors).toEqual(
      expect.arrayContaining([
        null,
        AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
      ]),
    );

    await fixture.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(
        mockLocalHostEntry.hostId,
        "agent.gui.listModels",
      ),
    });
    await waitFor(() => {
      expect(fixture.modelCalls).toEqual(["claude", "claude"]);
      expect(
        fixture.requiredModelFloors.filter(
          (floor) =>
            floor?.method ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.method &&
            floor.version.major ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version
                .major &&
            floor.version.minor ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version.minor,
        ),
      ).toHaveLength(2);
    });
    expect(
      result.current.harnesses.find((entry) => entry.id === "claude")?.models,
    ).toMatchObject([{ slug: "ambient-claude" }]);
    expect(
      result.current.harnesses.find((entry) => entry.id === "opencode")?.models,
    ).toEqual([]);
  });

  it("keeps a pending cached-only observer on the managed slot instead of borrowing warm ambient models", async () => {
    const [pendingOpenCode] = harnesses(["opencode"]);
    const [availableClaude] = harnesses(["claude"]);
    const fixture = createScopedFixture(
      ["opencode", "claude"],
      scopedModelsResponse,
      {
        oldHost: true,
        harnessRows: [
          {
            ...pendingOpenCode,
            available: false,
            availabilityPending: true,
          },
          availableClaude,
        ],
      },
    );
    const ambientOpenCode = renderHook(
      () =>
        useGuiHarnessModelsQueryForClient(fixture.client, "opencode", null, {
          profileId: null,
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(ambientOpenCode.result.current.data?.models).toMatchObject([
        { slug: "ambient-opencode" },
      ]);
    });
    ambientOpenCode.unmount();
    // This case is about the per-request host floor. App queries retry one
    // generic failure after a delay, which would hide the terminal old-host
    // rejection beyond waitFor's default window. Keep the tested request path
    // intact and disable only query-level retries for this focused fixture.
    const queryDefaults = fixture.queryClient.getDefaultOptions();
    fixture.queryClient.setDefaultOptions({
      ...queryDefaults,
      queries: { ...queryDefaults.queries, retry: false },
    });

    const { result } = renderHook(
      () => {
        const managedOpenCode = useGuiHarnessModelsQueryForClient(
          fixture.client,
          "opencode",
          null,
          { profileId: "profile-b", enabled: true, subscribed: true },
        );
        const ambientClaude = useGuiHarnessModelsQueryForClient(
          fixture.client,
          "claude",
          null,
          { profileId: null, enabled: true, subscribed: true },
        );
        // Mount the cached-only catalog last so its disabled pending observer
        // owns the shared query's final refetch options for the managed slot.
        const catalog = useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "cached-only",
          modelProfile: { harnessId: "opencode", profileId: "profile-b" },
        });
        return { managedOpenCode, ambientClaude, catalog };
      },
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(result.current.managedOpenCode.error).toBeInstanceOf(
        HostMethodVersionUnsatisfiedError,
      );
      expect(result.current.ambientClaude.data?.models).toMatchObject([
        { slug: "ambient-claude" },
      ]);
    });
    expect(
      fixture.requiredModelFloors.filter(
        (floor) =>
          floor?.method ===
            AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.method &&
          floor.version.major ===
            AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version.major &&
          floor.version.minor ===
            AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version.minor,
      ),
    ).toHaveLength(1);
    expect(
      fixture.modelCalls.filter((harnessId) => harnessId === "opencode"),
    ).toHaveLength(1);
    const pendingEntry = result.current.catalog.harnesses.find(
      (entry) => entry.id === "opencode",
    );
    expect(pendingEntry?.models).toEqual([]);
    expect(pendingEntry?.available).toBe(false);

    await fixture.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(
        mockLocalHostEntry.hostId,
        "agent.gui.listModels",
      ),
    });
    await waitFor(() => {
      expect(
        fixture.requiredModelFloors.filter(
          (floor) =>
            floor?.method ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.method &&
            floor.version.major ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version
                .major &&
            floor.version.minor ===
              AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.version.minor,
        ),
      ).toHaveLength(2);
      expect(
        fixture.modelCalls.filter((harnessId) => harnessId === "claude"),
      ).toHaveLength(2);
      expect(
        fixture.modelCalls.filter((harnessId) => harnessId === "opencode"),
      ).toHaveLength(1);
    });
    expect(
      result.current.catalog.harnesses.find((entry) => entry.id === "opencode")
        ?.models,
    ).toEqual([]);
    expect(
      result.current.catalog.harnesses.find((entry) => entry.id === "claude")
        ?.models,
    ).toMatchObject([{ slug: "ambient-claude" }]);
  });

  it("reports modelsLoading for exactly the harness a targeted fetch is filling, while it is in flight", async () => {
    // The initializer is unreachable: a Promise executor runs synchronously,
    // so `release` is the real resolver before the fixture is even built -
    // but TS cannot see that, and a `| null` type would narrow the later call
    // to `null`.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fixture = createScopedFixture(
      ["opencode", "claude"],
      async () => {
        await gate;
        return modelsResponse(1);
      },
      {},
    );
    const { result } = renderHook(
      () => ({
        catalog: useGuiHarnessCatalogForClient(fixture.client, null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "cached-only",
        }),
        selected: useGuiHarnessModelsQueryForClient(
          fixture.client,
          "opencode",
          null,
          { profileId: null, enabled: true, subscribed: true },
        ),
      }),
      { wrapper: fixture.Wrapper },
    );
    // The cached-only entry tracks the SHARED slot's fetch state, so the
    // in-flight targeted fetch shows as loading on the catalog entry too...
    await waitFor(() => {
      const entry = result.current.catalog.harnesses.find(
        (harness) => harness.id === "opencode",
      );
      expect(entry?.modelsLoading).toBe(true);
    });
    // ...while a slot nothing is filling stays honestly not-loading.
    const claudeDuring = result.current.catalog.harnesses.find(
      (harness) => harness.id === "claude",
    );
    expect(claudeDuring?.modelsLoading).toBe(false);
    release();
    await waitFor(() => {
      const entry = result.current.catalog.harnesses.find(
        (harness) => harness.id === "opencode",
      );
      expect(entry?.models).toHaveLength(1);
      expect(entry?.modelsLoading).toBe(false);
    });
  });

  it("useGuiHarnessModelsWarmup fetches its one subject harness exactly once, and nothing for a null subject", async () => {
    const fixture = createScopedFixture(["opencode", "claude"], null, {});
    const noSubject = renderHook(
      () =>
        useGuiHarnessModelsWarmup(fixture.client, null, {
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(fixture.modelCalls).toEqual([]);
    noSubject.unmount();

    const warm = renderHook(
      () =>
        useGuiHarnessModelsWarmup(fixture.client, "claude", {
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(fixture.modelCalls).toEqual(["claude"]);
    });
    warm.unmount();
    // Cache-only contract: a warm slot is never re-pulled by a remount.
    renderHook(
      () =>
        useGuiHarnessModelsWarmup(fixture.client, "claude", {
          enabled: true,
          subscribed: true,
        }),
      { wrapper: fixture.Wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(fixture.modelCalls).toEqual(["claude"]);
  });
});

// Same shape as `modelsResponse` above, keyed to the "claude" harness id the
// `response()` fixture already uses - so the returned payload's own
// `harnessId` field matches what these tests request, instead of borrowing
// the "opencode" fixture's mismatched label.
function claudeModelsResponse(count: number): ListGuiAgentModelsResponse {
  return {
    harnessId: "claude",
    models: Array.from({ length: count }, (_unused, index) => ({
      harnessId: "claude",
      slug: `model-${index}`,
      label: `Model ${index}`,
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      deprecationNotice: null,
      metadata: {},
    })),
  };
}

// Unlike the module-level `response()` fixture (which always attaches a
// non-null `error` whenever `available` is false), this leaves `error`
// explicit per call. `mapResponse` below treats `availabilityPending &&
// !available && error !== null` as an immediate KNOWN negative rather than
// the ambiguous "still probing" case that falls back to history - so a test
// that wants the ambiguous-pending case (the one `lastSettledAvailable`'s
// history fallback exists for) must pass `error: null` deliberately, which
// `response()`'s implicit rule cannot express.
function claudeHarnessRow(input: {
  readonly available: boolean;
  readonly availabilityPending: boolean;
  readonly error: string | null;
}): ListGuiHarnessesResponse["harnesses"][number] {
  return {
    id: "claude",
    label: "Claude Code",
    enabled: true,
    available: input.available,
    nativeAutoJudge: false,
    error: input.error,
    modes: ["gui", "tui"],
    requiresApiKey: false,
    supportedPermissionModes: [
      "supervised",
      "auto_accept_edits",
      "full_access",
    ],
    availabilityPending: input.availabilityPending,
  };
}

// `lastSettledAvailable` is accumulated in `useGuiHarnessesQueryForClient`'s
// `mapResponse` from the PREVIOUS cached response, so these drive real
// `agent.gui.listHarnesses` re-fetches (`query.fetch()`, as the existing
// "clears unavailable progress" test above already does) rather than
// `queryClient.setQueryData` - a direct cache write bypasses `mapResponse`
// entirely and would silently pass a metadata field these tests exist to
// verify is actually being computed.
// Real timers throughout this describe block, deliberately - not
// `vi.useFakeTimers()`. Every test here mounts the catalog cold, and the
// model fan-out's query observer is only CREATED once the harnesses fetch's
// data lands (`harnessIds` in `useGuiHarnessCatalogForClient` is derived from
// `harnessesQuery.data`), so its own fetch dispatches one render later than
// the harnesses fetch resolves. A fixed-count `advanceTimersByTimeAsync(0)`
// flush is exactly the kind of timing guess that is fragile against React's
// actual effect/microtask scheduling; `waitFor` (real timers, polling) is the
// same technique the pre-existing `describe("…ForClient catalog hooks are
// scoped…")` block above already uses for this identical two-hop shape (see
// "does one default-host catalog fill when an endpoint arrives after a
// boot-time refresh").
describe("useGuiHarnessCatalog pending-availability retention (resurrection guard)", () => {
  afterEach(() => {
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("retains a warm harness's models with no new model request while it revalidates from AVAILABLE (ambiguous pending, no error yet), drops them once it settles unavailable, and does not resurrect them on a later ambiguous pending revalidation", async () => {
    let next: ListGuiHarnessesResponse = {
      harnesses: [
        claudeHarnessRow({
          available: true,
          availabilityPending: false,
          error: null,
        }),
      ],
    };
    let modelCalls = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => next,
      "agent.gui.listModels": () => {
        modelCalls += 1;
        return claudeModelsResponse(2);
      },
    });

    const { result } = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(result.current.harnesses[0]?.models).toHaveLength(2);
    });
    expect(result.current.harnesses[0]?.available).toBe(true);
    expect(modelCalls).toBe(1);

    const query = harnessesQuery(fixture.queryClient);

    // Revalidating from a confirmed-available state: pending, unavailable,
    // NO error yet (the host is mid re-probe and has not concluded anything)
    // - the truly ambiguous case, which falls back to the prior settled
    // verdict (available). The picker must keep showing the warm rows
    // (`available` stays true, `models` stays populated) and must not issue
    // a second model request for them - the pending arm's query is
    // `enabled: false` by construction.
    next = {
      harnesses: [
        claudeHarnessRow({
          available: false,
          availabilityPending: true,
          error: null,
        }),
      ],
    };
    await act(async () => {
      await query.fetch();
    });
    // `query.fetch()` writes the new cache entry synchronously, but nothing
    // here guarantees this SEPARATE `renderHook` observer's re-render has
    // been committed by the time `act()` resolves - `waitFor` is the honest
    // wait for that propagation, not a fixed flush count.
    await waitFor(() => {
      expect(result.current.harnesses[0]?.available).toBe(true);
    });
    expect(result.current.harnesses[0]?.models).toHaveLength(2);
    expect(result.current.harnesses[0]?.modelsLoading).toBe(false);
    expect(modelCalls).toBe(1);

    // Settles unavailable: the retained-models exemption must not apply -
    // the row drops to unavailable with no models, which is what drives the
    // picker's "Add API key" / "unavailable" CTA instead of a stale list.
    next = {
      harnesses: [
        claudeHarnessRow({
          available: false,
          availabilityPending: false,
          error: "probe timed out",
        }),
      ],
    };
    await act(async () => {
      await query.fetch();
    });
    await waitFor(() => {
      expect(result.current.harnesses[0]?.available).toBe(false);
    });
    expect(result.current.harnesses[0]?.models).toHaveLength(0);

    // THE REGRESSION: a later ambiguous pending revalidation (unavailable,
    // no error yet), now that the harness has a confirmed-unavailable
    // verdict on record (`lastSettledAvailable === false`), must NOT
    // resurrect the models still sitting in the never-garbage-collected
    // (`gcTime: Infinity`) listModels cache entry from the very first fetch
    // above.
    next = {
      harnesses: [
        claudeHarnessRow({
          available: false,
          availabilityPending: true,
          error: null,
        }),
      ],
    };
    await act(async () => {
      await query.fetch();
    });
    // Same field, same VALUE as the settled-unavailable step just asserted -
    // `waitFor` here is what proves this render actually happened (and
    // stayed false) rather than the assertion trivially passing on stale
    // data left over from the previous step.
    await waitFor(() => {
      expect(result.current.harnesses[0]?.availabilityPending).toBe(true);
    });
    expect(result.current.harnesses[0]?.available).toBe(false);
    expect(result.current.harnesses[0]?.models).toHaveLength(0);
    expect(modelCalls).toBe(1); // never re-fetched, and never needed to be
  });

  it("treats a still-pending row that already carries an error as a known negative immediately - it does not wait for a settled response, or fall back to a prior positive, before dropping retained rows", async () => {
    let next: ListGuiHarnessesResponse = {
      harnesses: [
        claudeHarnessRow({
          available: true,
          availabilityPending: false,
          error: null,
        }),
      ],
    };
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => next,
      "agent.gui.listModels": () => claudeModelsResponse(2),
    });

    const { result } = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    // Two hops on a cold mount - see this describe block's own comment for
    // why this waits rather than guessing a fixed number of timer advances.
    await waitFor(() => {
      expect(result.current.harnesses[0]?.models).toHaveLength(2);
    });
    expect(result.current.harnesses[0]?.available).toBe(true);

    // Still pending (`availabilityPending: true` - never settled), but the
    // host already attached an error to this probe (e.g. the provider CLI
    // vanished mid re-check). That is a known negative NOW, not an ambiguous
    // in-flight state to fall back to the prior positive for.
    next = {
      harnesses: [
        claudeHarnessRow({
          available: false,
          availabilityPending: true,
          error: "provider CLI not found",
        }),
      ],
    };
    const query = harnessesQuery(fixture.queryClient);
    await act(async () => {
      await query.fetch();
    });

    await waitFor(() => {
      expect(result.current.harnesses[0]?.available).toBe(false);
    });
    expect(result.current.harnesses[0]?.models).toHaveLength(0);
  });

  it("a cold harness (never settled before) that starts out ambiguously pending (no error) reports unavailable with no models, and issues no model request", async () => {
    let modelCalls = 0;
    const fixture = createCatalogFixture({
      "agent.gui.listHarnesses": () => ({
        harnesses: [
          claudeHarnessRow({
            available: false,
            availabilityPending: true,
            error: null,
          }),
        ],
      }),
      "agent.gui.listModels": () => {
        modelCalls += 1;
        return claudeModelsResponse(2);
      },
    });

    const { result } = renderHook(
      () =>
        useGuiHarnessCatalog(null, {
          enabled: true,
          subscribed: true,
          modelsFetch: "all-harnesses",
        }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(result.current.harnesses).toHaveLength(1);
    });
    // This harness never becomes eligible for a model fetch (neither the
    // main fan-out nor the pending arm - see below), so there is no positive
    // condition to `waitFor` here; give the (absent) fetch a beat the same
    // way "issues ZERO listModels on a cold cache" above does, then assert
    // the negative.
    await act(async () => {
      await Promise.resolve();
    });

    // With no prior settled verdict, `lastSettledAvailable` falls back to
    // `null` (not `false`), so this is NOT the resurrection guard's
    // exclusion - it is the separate "nothing cached yet" case: the pending
    // arm is still watched (`lastSettledAvailable !== false` holds for
    // `null`) but its query has no data to retain, so it renders as
    // unavailable/no-models rather than an eternal spinner with no source.
    expect(result.current.harnesses[0]?.available).toBe(false);
    expect(result.current.harnesses[0]?.models).toHaveLength(0);
    expect(modelCalls).toBe(0);
  });

  it("keeps a settled negative verdict across a long observer-absence gap: gcTime: Infinity on the harnesses query means a later ambiguous-pending remount still reads the retained negative instead of resurrecting", async () => {
    // Unlike the rest of this describe block, this test needs to fast-forward
    // past the window a FINITE gcTime would have evicted the harnesses
    // query's cache entry in (TanStack Query's default is 5 minutes, cleared
    // once the last observer unmounts) - real wall-clock time isn't
    // affordable here, so this one test uses fake timers. The mock messenger
    // (`MockHostMessenger`) resolves purely via promises with no
    // `setTimeout` of its own, and `vi.waitFor` advances fake timers on every
    // poll tick (confirmed against vitest's own implementation), so the two
    // combine cleanly.
    vi.useFakeTimers();
    try {
      let next: ListGuiHarnessesResponse = {
        harnesses: [
          claudeHarnessRow({
            available: false,
            availabilityPending: false,
            error: "provider CLI not found",
          }),
        ],
      };
      let modelCalls = 0;
      const fixture = createCatalogFixture({
        "agent.gui.listHarnesses": () => next,
        "agent.gui.listModels": () => {
          modelCalls += 1;
          return claudeModelsResponse(2);
        },
      });

      const first = renderHook(
        () =>
          useGuiHarnessCatalog(null, {
            enabled: true,
            subscribed: true,
            modelsFetch: "all-harnesses",
          }),
        { wrapper: fixture.Wrapper },
      );
      await vi.waitFor(() => {
        expect(first.result.current.harnesses[0]?.available).toBe(false);
      });
      expect(first.result.current.harnesses[0]?.models).toHaveLength(0);
      expect(modelCalls).toBe(0);

      // Drop every observer of the harnesses query - the only thing that
      // schedules its cache-clear at gcTime - then advance well past the
      // 5-minute default.
      first.unmount();
      cleanup();
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(harnessesQuery(fixture.queryClient).state.data).toBeDefined();

      // A fresh mount, now ambiguously pending (ties the resurrection
      // guard's history fallback instead of a known verdict). If the cache
      // entry above had actually been evicted, `mapResponse` would find no
      // `previous` row, `lastSettledAvailable` would fall back to `null`
      // (not `false`), the pending-model fan-out's `!== false` gate would
      // admit this harness, and the resulting retained models would
      // resurrect `available` to `true` - exactly what gcTime: Infinity
      // exists to prevent.
      next = {
        harnesses: [
          claudeHarnessRow({
            available: false,
            availabilityPending: true,
            error: null,
          }),
        ],
      };
      const second = renderHook(
        () =>
          useGuiHarnessCatalog(null, {
            enabled: true,
            subscribed: true,
            modelsFetch: "all-harnesses",
          }),
        { wrapper: fixture.Wrapper },
      );
      await vi.waitFor(() => {
        expect(second.result.current.harnesses[0]).toBeDefined();
      });
      // Give the (absent) pending-model fetch a beat, the same way "a cold
      // harness ... issues no model request" above does, then assert the
      // negative stayed put.
      await vi.advanceTimersByTimeAsync(0);
      expect(second.result.current.harnesses[0]?.available).toBe(false);
      expect(second.result.current.harnesses[0]?.models).toHaveLength(0);
      expect(modelCalls).toBe(0);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("agent.gui.listCommands is keyed by the selected profile (real hook -> host query, one host)", () => {
  afterEach(() => {
    cleanup();
  });

  function commandRow(
    name: string,
  ): ListGuiAgentCommandsResponse["commands"][number] {
    return {
      harnessId: "claude",
      name,
      description: name,
      argumentHint: null,
      kind: "skill",
      metadata: {},
    };
  }

  // Each profile answers with rows only it owns, so a read served from the
  // wrong cache entry (or a request that dropped the profile) shows up as the
  // wrong row names, not just a wrong call count.
  function rowsFor(
    params: RequestOfMethod<HostRpcRegistry, "agent.gui.listCommands">,
  ): ListGuiAgentCommandsResponse {
    return {
      harnessId: "claude",
      commands: [commandRow(`skill-of-${params.profileId ?? "ambient"}`)],
    };
  }

  interface ProfileFixture {
    readonly client: HostClient<HostRpcRegistry>;
    readonly queryClient: QueryClient;
    readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
    readonly calls: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listCommands">
    >;
  }

  function buildProfileFixture(): ProfileFixture {
    const queryClient = createAppQueryClient();
    const calls: ProfileFixture["calls"] = [];
    let requestCounter = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestCounter += 1;
          return `req-profile-${String(requestCounter)}`;
        },
        handlers: {
          "agent.gui.listCommands": (params) => {
            calls.push(params);
            return rowsFor(params);
          },
        },
      }),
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
      client: spine.createRequester(mockLocalHostEntry),
      queryClient,
      Wrapper,
      calls,
    };
  }

  function commandQueries(queryClient: QueryClient): ReadonlyArray<Query> {
    return queryClient
      .getQueryCache()
      .getAll()
      .filter((entry) => entry.queryKey.includes("agent.gui.listCommands"));
  }

  function paramsFor(profileId: string | null) {
    return {
      harnessId: "claude",
      workingDirectory: "/repo",
      workingDirectories: ["/repo"],
      profileId,
    };
  }

  it("shares one request and cache entry between same-profile tile and composer consumers, keeps profiles apart on a switch, and serves a return to A from A's own entry", async () => {
    const fixture = buildProfileFixture();
    const names = (rows: ReadonlyArray<{ readonly name: string }>) =>
      rows.map((row) => row.name);

    const { result, rerender } = renderHook(
      (profileId: string | null) => {
        // Tile and composer: same harness, same directories (different array
        // identities, one duplicated entry), same profile.
        const tile = useSlashCommands("", {
          hostClient: fixture.client,
          harnessId: "claude",
          profileId,
          workingDirectories: ["/repo", "/repo"],
          agentSkills: null,
          enabled: true,
          localCommands: NO_LOCAL_SLASH_COMMANDS,
        });
        const composer = useSlashCommands("", {
          hostClient: fixture.client,
          harnessId: "claude",
          profileId,
          workingDirectories: ["/repo"],
          agentSkills: null,
          enabled: true,
          localCommands: NO_LOCAL_SLASH_COMMANDS,
        });
        return { tile, composer };
      },
      { wrapper: fixture.Wrapper, initialProps: "profile-a" },
    );

    await waitFor(() => {
      expect(names(result.current.tile.data)).toEqual(["skill-of-profile-a"]);
      expect(names(result.current.composer.data)).toEqual([
        "skill-of-profile-a",
      ]);
    });
    expect(fixture.calls).toEqual([paramsFor("profile-a")]);
    expect(commandQueries(fixture.queryClient)).toHaveLength(1);

    rerender("profile-b");
    await waitFor(() => {
      expect(names(result.current.tile.data)).toEqual(["skill-of-profile-b"]);
      expect(names(result.current.composer.data)).toEqual([
        "skill-of-profile-b",
      ]);
    });
    expect(fixture.calls).toEqual([
      paramsFor("profile-a"),
      paramsFor("profile-b"),
    ]);
    expect(commandQueries(fixture.queryClient)).toHaveLength(2);

    // Back to A inside the finite stale window: A's own entry, no new request,
    // and nothing of B's.
    rerender("profile-a");
    await waitFor(() => {
      expect(names(result.current.tile.data)).toEqual(["skill-of-profile-a"]);
      expect(names(result.current.composer.data)).toEqual([
        "skill-of-profile-a",
      ]);
    });
    expect(fixture.calls).toHaveLength(2);
    expect(commandQueries(fixture.queryClient)).toHaveLength(2);
  });

  it("forwards the toolbar store's selected profile through the production picker hook into every catalog consumer, and follows an A -> B selection change", async () => {
    const fixture = buildProfileFixture();
    const pickerStore = createComposerPickerStore();
    const toolbarStore: ComposerToolbarStore = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "profile-seam-test",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "claude-sonnet",
          profileId: "profile-a",
        },
        reasoning: "medium",
        serviceTier: "",
      },
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: null,
    });

    renderHook(
      () => {
        // The two reads `chat-composer.tsx` makes of its toolbar store before
        // calling the picker hook.
        const harnessId = useStore(toolbarStore, (s) => s.selection.harnessId);
        const profileId = useStore(toolbarStore, (s) => s.selection.profileId);
        useComposerPickerItems({
          pickerStore,
          hostClient: fixture.client,
          settingsPending: false,
          harnessId,
          profileId,
          mentionRoots: ["/repo"],
          currentEpicId: null,
          currentChatId: null,
          agentSkills: null,
          isActive: true,
          localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
        });
      },
      { wrapper: fixture.Wrapper },
    );

    const knownNames = (): ReadonlyArray<string> =>
      Array.from(pickerStore.getState().knownSlashCommands?.keys() ?? []);

    // Eager known-name map (active composer) ...
    await waitFor(() => {
      expect(knownNames()).toEqual(["skill-of-profile-a"]);
    });
    // ... and the popup consumer, which only fetches once a slash session opens.
    act(() => {
      pickerStore.getState().openPicker({
        sessionId: 1,
        kind: "slash",
        slashScope: "all",
        slashTrigger: "/",
        range: { from: 1, to: 2 },
        query: "",
        commit: () => undefined,
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      });
    });
    const popupNames = (): ReadonlyArray<string> =>
      pickerStore
        .getState()
        .items.flatMap((item) =>
          item.kind === "slash" ? [item.command.name] : [],
        );
    await waitFor(() => {
      expect(popupNames()).toEqual(["skill-of-profile-a"]);
    });
    expect(fixture.calls).toEqual([paramsFor("profile-a")]);
    expect(commandQueries(fixture.queryClient)).toHaveLength(1);

    act(() => {
      toolbarStore.getState().setSelection({
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: "profile-b",
      });
    });
    await waitFor(() => {
      expect(knownNames()).toEqual(["skill-of-profile-b"]);
      expect(popupNames()).toEqual(["skill-of-profile-b"]);
    });
    expect(fixture.calls).toEqual([
      paramsFor("profile-a"),
      paramsFor("profile-b"),
    ]);
    expect(commandQueries(fixture.queryClient)).toHaveLength(2);
  });
});

describe("catalog hooks inside a ChatOpencodeLineContext", () => {
  afterEach(() => {
    hostBindingMock.current = null;
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  function lineFixture(): {
    readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
    readonly modelParams: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">
    >;
    readonly commandParams: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listCommands">
    >;
    readonly client: HostClient<HostRpcRegistry> | null;
  } {
    const modelParams: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">
    > = [];
    const commandParams: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listCommands">
    > = [];
    const fixture = createCatalogFixture({
      "agent.gui.listModels": (params) => {
        modelParams.push(params);
        return modelsResponse(1);
      },
      "agent.gui.listCommands": (params) => {
        commandParams.push(params);
        return { harnessId: params.harnessId, commands: [] };
      },
    });
    const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={fixture.queryClient}>
        <ChatOpencodeLineContext value={2}>
          {props.children}
        </ChatOpencodeLineContext>
      </QueryClientProvider>
    );
    const bound = hostBindingMock.current?.hostClient;
    return {
      Wrapper,
      modelParams,
      commandParams,
      client: bound instanceof HostClient ? bound : null,
    };
  }

  const ACTIVE = { enabled: true, subscribed: true } as const;

  it("sends the chat's line on listModels and listCommands for opencode", async () => {
    const fixture = lineFixture();
    renderHook(
      () => {
        useGuiHarnessModelsQuery("opencode", null, {
          profileId: null,
          ...ACTIVE,
        });
        useGuiHarnessCommandsQuery(fixture.client, "opencode", [], {
          ...ACTIVE,
          profileId: null,
        });
      },
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(fixture.modelParams).toHaveLength(1);
      expect(fixture.commandParams).toHaveLength(1);
    });
    expect(fixture.modelParams[0]?.opencodeLine).toBe(2);
    expect(fixture.commandParams[0]?.opencodeLine).toBe(2);
  });

  it.each(["traycer", "openrouter", "huggingface"] as const)(
    "sends the chat's line on listModels and listCommands for %s",
    async (harnessId) => {
      const fixture = lineFixture();
      renderHook(
        () => {
          useGuiHarnessModelsQuery(harnessId, null, {
            profileId: null,
            ...ACTIVE,
          });
          useGuiHarnessCommandsQuery(fixture.client, harnessId, [], {
            ...ACTIVE,
            profileId: null,
          });
        },
        { wrapper: fixture.Wrapper },
      );
      await waitFor(() => {
        expect(fixture.modelParams).toHaveLength(1);
        expect(fixture.commandParams).toHaveLength(1);
      });
      expect(fixture.modelParams[0]?.opencodeLine).toBe(2);
      expect(fixture.commandParams[0]?.opencodeLine).toBe(2);
    },
  );

  it("sends no line for any other harness", async () => {
    const fixture = lineFixture();
    renderHook(
      () => {
        useGuiHarnessModelsQuery("claude", null, {
          profileId: null,
          ...ACTIVE,
        });
        useGuiHarnessCommandsQuery(fixture.client, "claude", [], {
          ...ACTIVE,
          profileId: null,
        });
      },
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(fixture.modelParams).toHaveLength(1);
      expect(fixture.commandParams).toHaveLength(1);
    });
    expect(Object.hasOwn(fixture.modelParams[0] ?? {}, "opencodeLine")).toBe(
      false,
    );
    expect(Object.hasOwn(fixture.commandParams[0] ?? {}, "opencodeLine")).toBe(
      false,
    );
  });

  it("sends no line outside a ChatOpencodeLineContext", async () => {
    const modelParams: Array<
      RequestOfMethod<HostRpcRegistry, "agent.gui.listModels">
    > = [];
    const fixture = createCatalogFixture({
      "agent.gui.listModels": (params) => {
        modelParams.push(params);
        return modelsResponse(1);
      },
    });
    renderHook(
      () =>
        useGuiHarnessModelsQuery("opencode", null, {
          profileId: null,
          ...ACTIVE,
        }),
      {
        wrapper: fixture.Wrapper,
      },
    );
    await waitFor(() => {
      expect(modelParams).toHaveLength(1);
    });
    expect(Object.hasOwn(modelParams[0] ?? {}, "opencodeLine")).toBe(false);
  });
});
