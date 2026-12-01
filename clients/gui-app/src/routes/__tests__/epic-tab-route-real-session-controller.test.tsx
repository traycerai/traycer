import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { AuthService } from "@/lib/auth/auth-service";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import {
  defaultTestEpicSessionEnvironment,
  deliverTestLegacyEpicSnapshot,
  installTestEpicSessionEnvironment,
  installTestLegacyEpicStreamFactory,
  openTestEpicTab,
  type ControlledTestEpicStream,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { readSessionLocalHome } from "@/lib/registries/epic-session-registry";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import {
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { EpicRoute } from "@/routes/epic-tab-route-components";
import { toast } from "sonner";

const EPIC_ID = "epic-real-controller-route";
const TAB_ID = "tab-real-controller-route";
const COMPUTER_HOST_ID = "computer-route-fixture";

interface RouteRuntimeHarness {
  readonly runtime: HostRuntime<HostRpcRegistry>;
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly directory: HostDirectoryService;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly setDirectoryRows: (rows: readonly HostDirectoryEntry[]) => void;
  readonly dispose: () => void;
}

function seedSignedInAuth(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      userName: "Fixture user",
      email: "fixture@example.invalid",
    },
    { userId: AUTHENTICATED_USER_FIXTURE_ID, username: "Fixture user" },
    [],
  );
}

function createRouteRuntimeHarness(
  initialRows: readonly HostDirectoryEntry[],
  recordViewed: () => Promise<{ readonly viewedAt: number }>,
): RouteRuntimeHarness {
  const baseRunnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test.invalid/sign-in",
    authnBaseUrl: "https://authn.test.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
    lastKnownLocalHostId: null,
  });
  const runnerHost = Object.assign(baseRunnerHost, {
    poolBaseUrl: "wss://pool.test.invalid/rpc",
  });
  const auth = new AuthService({ runnerHost });
  let directoryRows = [...initialRows];
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
      Promise.resolve({ kind: "hosts", entries: directoryRows }),
    onRegistryPollTick: null,
    authContextId: () => AUTHENTICATED_USER_FIXTURE_ID,
    credentialGeneration: () => 0,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `route-proof-${++requestId}`,
    handlers: { "epic.recordViewed": () => recordViewed() },
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    ),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
  });
  runtime.hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer" }),
  );
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  return {
    runtime,
    binding,
    directory,
    messenger,
    setDirectoryRows: (rows) => {
      directoryRows = [...rows];
    },
    dispose: () => {
      runtime.dispose();
      runtime.hostClient.dispose();
      directory.dispose();
      auth.dispose();
    },
  };
}

function computerEntry(): HostDirectoryEntry {
  return {
    ...mockRemoteHostEntry,
    hostId: COMPUTER_HOST_ID,
    version: MINIMUM_HOST_VERSION,
  };
}

function installDirectoryRegistry(directory: HostDirectoryService): void {
  resetHostConnectionRegistryForTest();
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => directory.findById(hostId),
      onDirectoryChanged: (listener) => directory.onChange(() => listener()),
    },
    leases: null,
  });
}

function installControllerEnvironment(
  runtime: HostRuntime<HostRpcRegistry>,
  queryClient: QueryClient,
): void {
  const requesters = new Map<
    string,
    HostRuntime<HostRpcRegistry>["hostClient"]
  >();
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    openTransport: (hostId) => fakeDurableStreamTransports().opener(hostId),
    resolveHostClient: (hostId) => {
      let requester = requesters.get(hostId);
      if (requester === undefined) {
        requester = runtime.hostClient.createRequesterForHostId(hostId);
        requesters.set(hostId, requester);
      }
      return requester;
    },
    queryClient,
  });
}

async function renderRoute(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  queryClient: QueryClient,
): Promise<void> {
  const rootRoute = createRootRoute({ component: Outlet });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: EpicRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicRoute]),
    history: createMemoryHistory({
      initialEntries: [`/epics/${EPIC_ID}/${TAB_ID}`],
    }),
    context: {},
  });
  await router.load();
  render(
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </HostRuntimeContext.Provider>,
  );
}

function publishComputerSession(
  streams: ControlledTestEpicStream[],
  controller: EpicSessionController,
): Promise<void> {
  return waitFor(() => {
    expect(streams).toHaveLength(1);
  }).then(() => {
    const stream = streams[0];
    act(() => deliverTestLegacyEpicSnapshot(stream, "room-route-fixture"));
    return waitFor(() => {
      const snapshot = controller.readTabSnapshot(EPIC_ID, TAB_ID);
      expect(snapshot.presentation).toMatchObject({
        kind: "ready",
        targetHostId: COMPUTER_HOST_ID,
      });
      expect(snapshot.sessionHostId).toBe(COMPUTER_HOST_ID);
      expect(snapshot.handle).not.toBeNull();
    }).then(() => undefined);
  });
}

describe("EpicRoute with the real session controller", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let harnesses: RouteRuntimeHarness[] = [];

  beforeEach(() => {
    window.localStorage.clear();
    resetNegotiatedManifests();
    resetFakeDurableStreamTransports();
    resetHostConnectionRegistryForTest();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
    });
    useSelectionAuthorityStore.getState().reset();
    seedSignedInAuth();
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    harnesses = [];
  });

  afterEach(() => {
    cleanup();
    getEpicSessionController().__resetForTests();
    for (const harness of harnesses) harness.dispose();
    harnesses = [];
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
    resetNegotiatedManifests();
    resetHostConnectionRegistryForTest();
    resetFakeDurableStreamTransports();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  });

  it("writes once to the pool after the controller replaces the retained computer", async () => {
    let reply!: (response: { readonly viewedAt: number }) => void;
    const pendingReply = new Promise<{ readonly viewedAt: number }>(
      (resolve) => {
        reply = resolve;
      },
    );
    const harness = createRouteRuntimeHarness(
      [computerEntry()],
      () => pendingReply,
    );
    harnesses.push(harness);
    await harness.directory.refresh();
    installDirectoryRegistry(harness.directory);
    recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.recordViewed"]);
    recordNegotiatedHostMethods(COMPUTER_HOST_ID, ["epic.recordViewed"]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    installControllerEnvironment(harness.runtime, queryClient);
    const controller = getEpicSessionController();
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: COMPUTER_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: COMPUTER_HOST_ID,
      readyComputers: [COMPUTER_HOST_ID],
    });
    authority.connectComputer(COMPUTER_HOST_ID);
    expect(await authority.activate(COMPUTER_HOST_ID)).toEqual({ ok: true });
    const computerStreams: ControlledTestEpicStream[] = [];
    installTestLegacyEpicStreamFactory(computerStreams);
    act(() => {
      openTestEpicTab(TAB_ID, EPIC_ID, "Fixture tab");
      controller.attachSurface(EPIC_ID, TAB_ID);
    });
    await publishComputerSession(computerStreams, controller);
    const outgoing = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    const outgoingHandle = outgoing.handle;
    if (outgoingHandle === null) throw new Error("expected computer handle");

    const poolSpy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    authority.goCold(COMPUTER_HOST_ID);
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    await waitFor(() => expect(poolSpy.sessions).toHaveLength(1));
    const establishing = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(establishing.presentation).toMatchObject({
      kind: "establishing",
      targetHostId: POOL_HOST_ID,
    });
    expect(establishing.handle).toBe(outgoingHandle);
    expect(establishing.sessionHostId).toBe(COMPUTER_HOST_ID);

    const poolSession = poolSpy.sessions[0];
    assertPoolTaskLanes(poolSession, "expected pool status and state streams");
    await renderRoute(harness.binding, queryClient);
    expect(harness.messenger.calls).toHaveLength(0);

    act(() => {
      poolSession.status.onConnectionStatus("open", null, null, null);
      poolSession.state.onConnectionStatus("open", null, null, null);
      poolSession.status.onSnapshot(
        poolStatusLaneSnapshot("pool-route-epoch"),
        true,
      );
      poolSession.state.onSnapshot(
        poolStateLaneSnapshot("pool-route-epoch", "Fixture title"),
      );
    });
    await waitFor(() => {
      const snapshot = controller.readTabSnapshot(EPIC_ID, TAB_ID);
      expect(snapshot.presentation).toMatchObject({
        kind: "ready",
        targetHostId: POOL_HOST_ID,
      });
      expect(snapshot.sessionHostId).toBe(POOL_HOST_ID);
      expect(snapshot.handle).not.toBe(outgoingHandle);
    });
    await waitFor(() => expect(harness.messenger.calls).toHaveLength(1));
    expect(harness.messenger.calls[0]).toMatchObject({
      method: "epic.recordViewed",
      params: { epicId: EPIC_ID },
      authority: { endpoint: { hostId: POOL_HOST_ID } },
    });
    expect(
      harness.messenger.calls.filter(
        (call) => call.authority.endpoint.hostId === COMPUTER_HOST_ID,
      ),
    ).toHaveLength(0);

    cleanup();
    reply({ viewedAt: 1_800_000_000_000 });
    await pendingReply;
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .some((mutation) => mutation.state.status === "success"),
      ).toBe(true),
    );
    controller.__resetForTests();
    expect(harness.messenger.calls).toHaveLength(1);
    expect(
      harness.messenger.calls.filter(
        (call) => call.authority.endpoint.hostId === COMPUTER_HOST_ID,
      ),
    ).toHaveLength(0);
    queryClient.clear();
  });

  it("keeps a settled literal pool recordViewed unknown silent and does not replay on teardown", async () => {
    let rejectReply!: (error: HostRpcError) => void;
    const pendingReply = new Promise<{ readonly viewedAt: number }>(
      (_resolve, reject) => {
        rejectReply = reject;
      },
    );
    const harness = createRouteRuntimeHarness(
      [computerEntry()],
      () => pendingReply,
    );
    harnesses.push(harness);
    await harness.directory.refresh();
    installDirectoryRegistry(harness.directory);
    recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.recordViewed"]);
    recordNegotiatedHostMethods(COMPUTER_HOST_ID, ["epic.recordViewed"]);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity },
        mutations: { retry: false },
      },
    });
    installControllerEnvironment(harness.runtime, queryClient);
    const controller = getEpicSessionController();
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: COMPUTER_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: COMPUTER_HOST_ID,
      readyComputers: [COMPUTER_HOST_ID],
    });
    authority.connectComputer(COMPUTER_HOST_ID);
    expect(await authority.activate(COMPUTER_HOST_ID)).toEqual({ ok: true });
    const computerStreams: ControlledTestEpicStream[] = [];
    installTestLegacyEpicStreamFactory(computerStreams);
    act(() => {
      openTestEpicTab(TAB_ID, EPIC_ID, "Fixture tab");
      controller.attachSurface(EPIC_ID, TAB_ID);
    });
    await publishComputerSession(computerStreams, controller);
    const outgoing = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    if (outgoing.handle === null) throw new Error("expected computer handle");

    const poolSpy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    authority.goCold(COMPUTER_HOST_ID);
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    await waitFor(() => expect(poolSpy.sessions).toHaveLength(1));
    await renderRoute(harness.binding, queryClient);
    const poolSession = poolSpy.sessions[0];
    assertPoolTaskLanes(poolSession, "expected pool status and state streams");
    act(() => {
      poolSession.status.onConnectionStatus("open", null, null, null);
      poolSession.state.onConnectionStatus("open", null, null, null);
      poolSession.status.onSnapshot(
        poolStatusLaneSnapshot("pool-unknown-route-epoch"),
        true,
      );
      poolSession.state.onSnapshot(
        poolStateLaneSnapshot("pool-unknown-route-epoch", "Fixture title"),
      );
    });

    await waitFor(() => expect(harness.messenger.calls).toHaveLength(1));
    expect(harness.messenger.calls[0]).toMatchObject({
      method: "epic.recordViewed",
      params: { epicId: EPIC_ID },
      authority: { endpoint: { hostId: POOL_HOST_ID } },
    });

    const request = {
      ...LIST_CLOUD_TASKS_REQUEST,
      sort: "last-viewed" as const,
    };
    const page = { tasks: [], hasMore: false };
    const userId = AUTHENTICATED_USER_FIXTURE_ID;
    const pageKey = cloudEpicTasksQueryKey(POOL_HOST_ID, userId, request);
    const identity = cloudEpicTasksPageIdentity(POOL_HOST_ID, userId, request);
    queryClient.setQueryData(pageKey, page);
    useCloudEpicTasksPagesStore.getState().appendPage(identity, 0, page);
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const removeQueries = vi.spyOn(queryClient, "removeQueries");
    invalidateQueries.mockClear();
    removeQueries.mockClear();
    const noticesBefore = toast.getToasts().length;

    const unknown = HostRpcError.fromWireEnvelope(
      {
        code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        message: "The record-viewed outcome could not be confirmed.",
      },
      "pool-record-viewed-unknown",
      "epic.recordViewed",
    );
    markTargetAnswer(unknown);
    rejectReply(unknown);
    await waitFor(() => {
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .find(
            (mutation) =>
              mutation.options.mutationKey?.[0] === "epic.recordViewed",
          )?.state.status,
      ).toBe("error");
    });

    expect(harness.messenger.calls).toHaveLength(1);
    expect(queryClient.getQueryData(pageKey)).toEqual(page);
    expect(queryClient.getQueryState(pageKey)?.isInvalidated).toBe(false);
    expect(cloudEpicTasksPageGeneration(identity)).toBe(0);
    expect(
      useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity],
    ).toEqual([page]);
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(removeQueries).not.toHaveBeenCalled();
    expect(toast.getToasts().slice(noticesBefore)).toHaveLength(0);

    cleanup();
    controller.__resetForTests();
    await Promise.resolve();
    expect(harness.messenger.calls).toHaveLength(1);
    expect(harness.messenger.calls[0]?.method).toBe("epic.recordViewed");
    expect(toast.getToasts().slice(noticesBefore)).toHaveLength(0);
    queryClient.clear();
  });

  it("sends once when only the external directory publishes the explicit computer row", async () => {
    const harness = createRouteRuntimeHarness([], () =>
      Promise.resolve({ viewedAt: 1_800_000_000_001 }),
    );
    harnesses.push(harness);
    await harness.directory.refresh();
    installDirectoryRegistry(harness.directory);
    recordNegotiatedHostMethods(COMPUTER_HOST_ID, ["epic.recordViewed"]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    installControllerEnvironment(harness.runtime, queryClient);
    const controller = getEpicSessionController();
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: COMPUTER_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      savedPick: COMPUTER_HOST_ID,
      readyComputers: [COMPUTER_HOST_ID],
    });
    authority.connectComputer(COMPUTER_HOST_ID);
    expect(await authority.activate(COMPUTER_HOST_ID)).toEqual({ ok: true });
    const streams: ControlledTestEpicStream[] = [];
    installTestLegacyEpicStreamFactory(streams);
    act(() => {
      openTestEpicTab(TAB_ID, EPIC_ID, "Fixture tab");
      controller.attachSurface(EPIC_ID, TAB_ID);
    });
    await publishComputerSession(streams, controller);
    const accepted = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    const requester = accepted.sessionHostClient;
    if (accepted.handle === null || requester === null) {
      throw new Error("expected the controller's accepted computer session");
    }
    expect(requester.getActiveHostId()).toBeNull();
    const homeBeforeRow = readSessionLocalHome(accepted.handle);
    expect(homeBeforeRow).toBe("unstated");

    await renderRoute(harness.binding, queryClient);
    expect(harness.messenger.calls).toHaveLength(0);
    let directoryPublications = 0;
    const subscription = harness.directory.onChange(() => {
      directoryPublications += 1;
    });
    harness.setDirectoryRows([computerEntry()]);
    await act(async () => {
      await harness.directory.refresh();
    });
    await waitFor(() => expect(harness.messenger.calls).toHaveLength(1));

    expect(directoryPublications).toBe(1);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID)).toBe(accepted);
    expect(accepted.sessionHostClient).toBe(requester);
    expect(readSessionLocalHome(accepted.handle)).toBe(homeBeforeRow);
    expect(requester.getActiveHostId()).toBe(COMPUTER_HOST_ID);
    expect(harness.messenger.calls[0]).toMatchObject({
      method: "epic.recordViewed",
      params: { epicId: EPIC_ID },
      authority: { endpoint: { hostId: COMPUTER_HOST_ID } },
    });

    cleanup();
    subscription.dispose();
    controller.__resetForTests();
    expect(harness.messenger.calls).toHaveLength(1);
    queryClient.clear();
  });
});
