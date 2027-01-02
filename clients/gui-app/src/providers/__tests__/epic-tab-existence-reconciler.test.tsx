import { coldDirectory } from "@/lib/host/test-support/cold-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { FleetRefreshOutcome } from "@traycer-clients/shared/platform/runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  HostCompatibilityProvider,
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { EpicTabExistenceReconciler } from "@/providers/epic-tab-existence-reconciler";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  collectOpenEpicIds,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { clearSessionCreatedEpics } from "@/lib/epics/session-created-epics";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { rememberHosts } from "@/lib/host/remembered-hosts";
import { setMobileApp } from "@/lib/mobile-app";

/**
 * The reconciler's only action is destructive: it force-closes epic tabs whose
 * epics it believes are gone. `epic.getTaskContexts` is an OPTIONAL (non-floor)
 * method, so a pre-1.1.7 host rejects it client-side with
 * `E_HOST_UNSUPPORTED`. Every test here pins the same invariant from a
 * different failure direction: absent evidence must close NOTHING.
 *
 * The happy path (a confirmed tab survives, an unconfirmed one is pruned) is
 * covered in host-compatibility-provider.test.tsx; these are its complements,
 * and they only discriminate because that test proves pruning does happen
 * under the same fixture shape.
 */

const OPEN_EPIC_ID = "epic-open-persisted";

const localSnapshot: LocalHostSnapshot = {
  hostId: "desktop-pid-reconciler",
  websocketUrl: "ws://127.0.0.1:4918/rpc",
  // Below the dial floor the reconciler cannot pin a client, so it closes nothing.
  version: "2.0.0",
  pid: 4343,
  systemHostName: "hardiks-macbook",
  displayName: "hardiks-macbook",
  availability: "available",
};

const SECOND_HOST: HostDirectoryEntry = {
  hostId: "remote-protection-host",
  label: "Remote protection host",
  kind: "remote",
  websocketUrl: "ws://127.0.0.1:4920/rpc",
  // Below the dial floor the reconciler drops the whole directory probe.
  version: "2.0.0",
  transportDialability: "dialable",
};

function rememberedComputer(hostId: string): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "Linux",
    kind: "personal",
    publicKey: staticKeyHex(`remembered-${hostId}`),
    createdAt: "2026-08-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.2.3",
      lastSeenAt: "2026-08-01T00:00:00.000Z",
    },
  };
}

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;
type GetTaskContextsResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.getTaskContexts"
>;
type GetTaskContextsRequest = RequestOfMethod<
  HostRpcRegistry,
  "epic.getTaskContexts"
>;
type ListTasksResponse = ResponseOfMethod<HostRpcRegistry, "epic.listTasks">;
type ListTasksRequest = RequestOfMethod<HostRpcRegistry, "epic.listTasks">;

// Explicitly complete: a page with no `completeness` marker is not proof it
// was untruncated - an unproven page may not close any tab. Cases about
// completeness build their own page.
const EMPTY_LIST_TASKS_RESPONSE: ListTasksResponse = {
  tasks: [],
  hasMore: false,
  completeness: {
    cloudPage: "settled",
    facets: "server",
    localRows: "none",
    sort: "loaded-union",
  },
};

const UNKNOWN_TASK_CONTEXTS: GetTaskContextsResponse = {
  tasks: {
    [OPEN_EPIC_ID]: { status: "unknown", reason: "transport" },
  },
};

const compatibleHostStatus: HostStatusResponse = {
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

let restoreFetch: () => void = () => undefined;

function installAuthFetch(): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: unknown): Promise<Response> => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/v3/user/negotiated")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: "test-user",
                name: "Test User",
                providerId: "gh-1",
                providerHandle: "test-user",
                providerType: "GITHUB",
                email: "test@example.com",
                avatarUrl: null,
                activatedAt: null,
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                lastSeenAt: null,
                privacyMode: false,
                isLearningEnabled: true,
              },
              userSubscription: {
                id: "sub-1",
                userID: "test-user",
                orgID: null,
                teamID: null,
                customerId: "cus-1",
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                subscriptionExpiry: null,
                trialEndsAt: null,
                subscriptionStatus: "FREE",
                hasPaymentMethod: false,
                isInTrial: false,
                rechargeRateSeconds: 0,
              },
              teamSubscriptions: [],
              payAsYouGoUsage: { allowPayAsYouGo: false },
            }),
            {
              status: 200,
              headers: { "x-traycer-user-record-version": "2.0" },
            },
          ),
        );
      }
      return Promise.reject(
        new Error(`unexpected fetch in reconciler test: ${url}`),
      );
    },
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

interface MountOptions {
  readonly fetchDirectory?: RemoteHostFetcher;
  readonly getTaskContexts: (
    params: GetTaskContextsRequest,
  ) => Promise<GetTaskContextsResponse> | GetTaskContextsResponse;
  readonly listTasks?: (
    params: ListTasksRequest,
  ) => Promise<ListTasksResponse> | ListTasksResponse;
  readonly listTasksByHost?: (
    hostId: string,
    params: ListTasksRequest,
  ) => Promise<ListTasksResponse> | ListTasksResponse;
  readonly remoteEntries?: readonly HostDirectoryEntry[];
  /** What the host's `epic.localHistory.read` rejects with, when it does. */
  readonly localHistoryFailure?: HostRpcError;
  readonly holdFleetRefresh?: boolean;
}

/**
 * The host's local History contribution that a list page's local rows stand
 * for: `home: "local"` rows are the local homes, preserved orphans fill gaps,
 * and cloud-homed rows are not the host's to contribute.
 */
function contributionOfPage(page: ListTasksResponse): LocalHistoryReadResponse {
  return {
    complete: true,
    willComplete: true,
    localHomeRows: page.tasks.filter((task) => task.home === "local"),
    preservedRows: page.tasks.filter(
      (task) => task.preservation === "orphaned-local-edits",
    ),
    tombstonedEpicIds: [],
    localRows: page.completeness?.localRows ?? "none",
  };
}

function buildMessengerFactory(
  options: MountOptions,
): MessengerFactory<HostRpcRegistry> {
  const listTasks = options.listTasks ?? (() => EMPTY_LIST_TASKS_RESPONSE);
  return (args) => {
    let messenger: MockHostMessenger<HostRpcRegistry> | null = null;
    messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => `req-${String(nextRequestId++)}`,
      handlers: {
        "host.status": () => compatibleHostStatus,
        "epic.getTaskContexts": (params) => options.getTaskContexts(params),
        "epic.localHistory.read": async () => {
          if (options.localHistoryFailure !== undefined) {
            throw options.localHistoryFailure;
          }
          const hostId =
            messenger?.calls.at(-1)?.authority.endpoint.hostId ??
            localSnapshot.hostId;
          return contributionOfPage(
            await (options.listTasksByHost === undefined
              ? listTasks(LIST_CLOUD_TASKS_REQUEST)
              : options.listTasksByHost(hostId, LIST_CLOUD_TASKS_REQUEST)),
          );
        },
      },
    });
    return messenger;
  };
}

let nextRequestId = 1;

interface MountedReconciler {
  readonly queryClient: QueryClient;
  /**
   * Mounts / unmounts ONLY the reconciler, keeping this window's host runtime
   * and query cache. A whole-tree remount would restart the runtime, and
   * `HostClient.setRequestContext` invalidates the entire `["host"]` scope on
   * every start - a deliberate credential fence, and not the shape a route
   * change produces.
   */
  readonly setReconcilerMounted: (mounted: boolean) => void;
  readonly releaseFleetRefresh: () => void;
  readonly fleetRefreshStarted: () => boolean;
}

function mountReconciler(options: MountOptions): MountedReconciler {
  const host = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: localSnapshot,
    hosts: options.remoteEntries ?? [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  let releaseFleetRefresh: () => void = () => undefined;
  let fleetRefreshStarted = false;
  if (options.holdFleetRefresh === true) {
    const pending = Promise.withResolvers<FleetRefreshOutcome>();
    vi.spyOn(host, "refreshHostFleet").mockImplementation(() => {
      fleetRefreshStarted = true;
      return pending.promise;
    });
    releaseFleetRefresh = () => pending.resolve({ kind: "published" });
  }
  void host.tokenStore.signIn(
    { token: "test-token", refreshToken: "test-refresh-token" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  useAuthStore.getState().setSignedIn(
    {
      userId: "test-user",
      userName: "Test User",
      email: "test@example.com",
    },
    { userId: "test-user", username: "Test User" },
    [],
  );
  useEpicCanvasStore.getState().openEpicTab(OPEN_EPIC_ID, "Open Epic");

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  // Hoisted so a `rerender` hands `HostRuntimeProvider` identical props and
  // therefore does not restart the runtime.
  const messengerFactory = buildMessengerFactory(options);
  const remoteFetcher = () =>
    Promise.resolve({
      kind: "hosts" as const,
      entries: options.remoteEntries ?? [],
    });
  const tree = (reconcilerMounted: boolean) => (
    <RunnerHostProvider runnerHost={host}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={options.fetchDirectory ?? remoteFetcher}
          fallback={<div data-testid="runtime-fallback">runtime loading</div>}
        >
          <HostCompatibilityProvider>
            {reconcilerMounted ? <EpicTabExistenceReconciler /> : null}
          </HostCompatibilityProvider>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  const { rerender } = render(tree(true));
  return {
    queryClient,
    releaseFleetRefresh,
    fleetRefreshStarted: () => fleetRefreshStarted,
    setReconcilerMounted: (mounted: boolean) => {
      rerender(tree(mounted));
    },
  };
}

/** Every cache key the reconciler's batch currently occupies. */
function reconcileQueryKeys(queryClient: QueryClient): ReadonlyArray<QueryKey> {
  return queryClient
    .getQueryCache()
    .getAll()
    .map((query) => query.queryKey)
    .filter((queryKey) => queryKey.includes("epic.getTaskContexts"));
}

/**
 * Every cache key the reconciler's local-home exemption probe currently
 * occupies - `epicTabLocalHomeListQueryOptions` tags its key with this
 * literal so it never collides with History's own `epic.listTasks` cache.
 */
function reconcileLocalHomeQueryKeys(
  queryClient: QueryClient,
): ReadonlyArray<QueryKey> {
  return queryClient
    .getQueryCache()
    .getAll()
    .map((query) => query.queryKey)
    .filter((queryKey) => queryKey.includes("local-home"));
}

/**
 * Whether every query named by `keys` has settled to `"success"` in the
 * cache - i.e. the RESPONSE was incorporated, not merely that the mock was
 * called. `useHostQueries`/`useQueries` recompute their combined value off
 * this same cache, so once both the existence batch and the local-home
 * probe read back `"success"` here, the reconciler's apply effect has
 * everything it will ever have for this run and has had a render to act on
 * it - the deterministic version of "give it a moment".
 */
function queriesSettled(
  queryClient: QueryClient,
  keys: ReadonlyArray<QueryKey>,
): boolean {
  return (
    keys.length > 0 &&
    keys.every(
      (queryKey) =>
        queryClient.getQueryCache().find({ queryKey })?.state.status ===
        "success",
    )
  );
}

function unsupportedError(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: `This host does not support '${method}'.`,
    requestId: "req-unsupported",
    method,
    fatalDetails: {
      code: "E_HOST_UNSUPPORTED",
      reason: `This host does not support '${method}'.`,
      incompatibleMethods: null,
      upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
    },
  });
}

describe("EpicTabExistenceReconciler fail-closed paths", () => {
  beforeEach(() => {
    restoreFetch = installAuthFetch();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.installSourceReconciliation();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.getState().closeTabsForEpics([OPEN_EPIC_ID]);
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerRunSettingsStore.setState(
      useComposerRunSettingsStore.getInitialState(),
      true,
    );
    clearSessionCreatedEpics();
    resetNegotiatedManifests();
    setMobileApp(false);
    vi.restoreAllMocks();
    restoreFetch();
  });

  it("never calls the method when the host has not advertised it", async () => {
    // A host that completed a handshake WITHOUT epic.getTaskContexts: known
    // absent, not merely unknown. Reconciliation must not run at all.
    recordNegotiatedHostMethods(localSnapshot.hostId, ["host.status"]);
    const getTaskContexts = vi.fn(
      (_params: GetTaskContextsRequest): GetTaskContextsResponse => ({
        tasks: {},
      }),
    );

    const { queryClient } = mountReconciler({ getTaskContexts });

    // Settle the runtime: host.status has to resolve before the reconciler's
    // other gates would have opened, so this waits past the point where an
    // ungated run would have fired.
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "success"),
      ).toBe(true);
    });
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("keeps a confirmed-absent tab while its page says why it is not open", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    vi.spyOn(getEpicSessionController(), "readPresentation").mockReturnValue({
      kind: "failed",
      targetHostId: null,
      originalHostId: null,
      unserved: "no-access",
    });
    const getTaskContexts = vi.fn(
      (_params: GetTaskContextsRequest): GetTaskContextsResponse => ({
        tasks: { [OPEN_EPIC_ID]: { status: "confirmed-absent" } },
      }),
    );

    const { queryClient } = mountReconciler({ getTaskContexts });

    await waitFor(() => expect(getTaskContexts).toHaveBeenCalled());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("closes no tabs when the method is unsupported at call time", async () => {
    // The manifest advertised it (so the run starts) but the call rejects with
    // E_HOST_UNSUPPORTED - the shape a host downgraded between handshake and
    // call produces. An empty-map degrade here would prune every open tab.
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn((_params: GetTaskContextsRequest) => {
      throw unsupportedError("epic.getTaskContexts");
    });

    const { queryClient } = mountReconciler({ getTaskContexts });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "error"),
      ).toBe(true);
    });
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("closes no tabs when the lookup fails for an ordinary transport reason", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn((_params: GetTaskContextsRequest) => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "connection reset",
        requestId: "req-boom",
        method: "epic.getTaskContexts",
        fatalDetails: null,
      });
    });

    const { queryClient } = mountReconciler({ getTaskContexts });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "error"),
      ).toBe(true);
    });
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("closes only after the lookup confirms the epic is absent", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    let resolveLookup: (value: GetTaskContextsResponse) => void = () => {
      throw new Error("deferred resolver was not initialized");
    };
    const pending = new Promise<GetTaskContextsResponse>((resolve) => {
      resolveLookup = resolve;
    });
    const getTaskContexts = vi.fn((_params: GetTaskContextsRequest) => pending);

    const { queryClient } = mountReconciler({ getTaskContexts });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);

    // A successful batch with an explicit confirmed-absent row is the only
    // result that may prune the tab. Without this assertion the test could
    // pass even if the reconciler never concluded anything at all.
    act(() => {
      resolveLookup({
        tasks: { [OPEN_EPIC_ID]: { status: "confirmed-absent" } },
      });
    });
    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(OPEN_EPIC_ID);
    });
    queryClient.clear();
  });

  it("reuses the completed batch across a remount inside the stale window", async () => {
    // The churn this pins: the run used to suffix its cache key with a
    // process-global `attempt`, so every remount minted a brand-new key and
    // re-fanned the batch - one `POST /tasks/context` per open tab, per
    // remount, forever. Key stability alone is not enough either: with the
    // default zero stale time react-query refetches a remounted observer.
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn(
      (_params: GetTaskContextsRequest): GetTaskContextsResponse => ({
        tasks: {
          [OPEN_EPIC_ID]: { status: "unknown", reason: "transport" },
        },
      }),
    );

    const { queryClient, setReconcilerMounted } = mountReconciler({
      getTaskContexts,
    });
    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(reconcileQueryKeys(queryClient)).toHaveLength(1);
    });
    const keyAfterFirstRun = reconcileQueryKeys(queryClient)[0];
    const findRun = () =>
      queryClient.getQueryCache().find({ queryKey: keyAfterFirstRun });

    await act(async () => {
      setReconcilerMounted(false);
      await Promise.resolve();
    });
    expect(findRun()?.getObserversCount()).toBe(0);
    await act(async () => {
      setReconcilerMounted(true);
      await Promise.resolve();
    });
    // Re-attached to the same cache entry, so the remounted run got that far
    // and any refetch it would schedule has been scheduled.
    await waitFor(() => {
      expect(findRun()?.getObserversCount()).toBe(1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getTaskContexts).toHaveBeenCalledTimes(1);
    expect(reconcileQueryKeys(queryClient)).toEqual([keyAfterFirstRun]);
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("keeps host, user and canvas-hydration identity inside the cache key", async () => {
    // Dropping `attempt` must not drop the SCOPE with it: a permission- and
    // host-dependent answer may never be reused across a host swap, an account
    // switch, or a canvas rehydration.
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn(
      (_params: GetTaskContextsRequest): GetTaskContextsResponse =>
        UNKNOWN_TASK_CONTEXTS,
    );

    const { queryClient } = mountReconciler({ getTaskContexts });
    await waitFor(() => {
      expect(reconcileQueryKeys(queryClient)).toHaveLength(1);
    });

    const key = reconcileQueryKeys(queryClient)[0];
    expect(key.at(-1)).toBe(
      `${localSnapshot.hostId}:test-user:1:recovery=false`,
    );
    queryClient.clear();
  });

  it("closes no tabs for an explicit unknown row", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn(
      (_params: GetTaskContextsRequest): GetTaskContextsResponse =>
        UNKNOWN_TASK_CONTEXTS,
    );

    const { queryClient } = mountReconciler({ getTaskContexts });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "success"),
      ).toBe(true);
    });
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });
});

/**
 * Durability proof for the local-homed protection path. `mountReconciler`
 * mounts a fresh reconciler with none of the session-scoped exemptions
 * (`wasEpicCreatedThisSession`, the open-epic registry, an active initial-chat
 * handoff) ever populated for this epic - the same state a cold app relaunch
 * starts from. If the tab survives here, survival can only be attributed to
 * the durable `home: "local"` marker on the host-merged `epic.listTasks` row,
 * not to a session marker that a relaunch would have already cleared.
 */
const LOCAL_HOME_EPIC_ID = "epic-local-homed-across-relaunch";
const PRESERVED_ORPHAN_EPIC_ID = "epic-preserved-orphan";
/**
 * A genuinely-stale persisted tab: absent from `getTaskContexts`, absent from
 * the list page, and carrying no session-scoped exemption. Its CLOSURE is what
 * proves reconciliation actually ran, which the local-home assertion below
 * needs and cannot establish for itself - `OPEN_EPIC_ID` is open before the
 * reconciler mounts, so waiting for it passes on the first tick either way.
 */
const STALE_EPIC_ID = "epic-stale-persisted";
/** A second confirmed-absent tab, used only by the truncation test below to
 * prove a COMPLETE exemption set would have force-closed more than one. */
const SECOND_STALE_EPIC_ID = "epic-also-stale-truncated";

/** A LISTED row with no `home` marker - a cloud-homed epic, which is what a
 * promotion that lands between the two reconciliation RPCs produces. */
function cloudHomedListTasksRow(
  epicId: string,
): ListTasksResponse["tasks"][number] {
  const { home: _home, ...row } = localHomedListTasksRow(epicId);
  return row;
}

function preservedOrphanListTasksRow(
  epicId: string,
): ListTasksResponse["tasks"][number] {
  const { home: _home, ...row } = localHomedListTasksRow(epicId);
  return { ...row, preservation: "orphaned-local-edits" };
}

/** A `getTaskContexts` row the host POSITIVELY confirmed. */
function confirmedRow(
  taskId: string,
): NonNullable<GetTaskContextsResponse["tasks"][string]> {
  return {
    status: "found",
    task: confirmedTaskLight(taskId),
  };
}

function confirmedTaskLight(taskId: string) {
  return {
    epic: {
      light: {
        id: taskId,
        title: "Confirmed",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 1,
        updatedAt: 2,
        createdBy: "user-1",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
  };
}

function localHomedListTasksRow(
  epicId: string,
): ListTasksResponse["tasks"][number] {
  return {
    epic: {
      light: {
        id: epicId,
        title: "Local-only epic",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 1,
        updatedAt: 2,
        createdBy: "user-1",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "local",
  };
}

function completeListTasksResponse(
  tasks: ReadonlyArray<ListTasksResponse["tasks"][number]>,
): ListTasksResponse {
  return {
    tasks: [...tasks],
    hasMore: false,
    completeness: {
      cloudPage: "settled",
      facets: "server",
      localRows: tasks.length === 0 ? "none" : "present",
      sort: "loaded-union",
    },
  };
}

describe("EpicTabExistenceReconciler local-homed durable protection", () => {
  beforeEach(() => {
    restoreFetch = installAuthFetch();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.installSourceReconciliation();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore
      .getState()
      .closeTabsForEpics([
        OPEN_EPIC_ID,
        LOCAL_HOME_EPIC_ID,
        PRESERVED_ORPHAN_EPIC_ID,
        STALE_EPIC_ID,
        SECOND_STALE_EPIC_ID,
      ]);
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerRunSettingsStore.setState(
      useComposerRunSettingsStore.getInitialState(),
      true,
    );
    clearSessionCreatedEpics();
    resetNegotiatedManifests();
    setMobileApp(false);
    window.localStorage.removeItem(
      "traycer-gui-app:remembered-hosts:test-user",
    );
    vi.restoreAllMocks();
    restoreFetch();
  });

  it("unions local-home protection across every settled directory host", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(LOCAL_HOME_EPIC_ID, "Remote home");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === LOCAL_HOME_EPIC_ID || taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const listTaskHosts: string[] = [];
    const listTasksByHost = vi.fn(
      (hostId: string, _params: ListTasksRequest): ListTasksResponse => {
        listTaskHosts.push(hostId);
        return completeListTasksResponse(
          hostId === SECOND_HOST.hostId
            ? [localHomedListTasksRow(LOCAL_HOME_EPIC_ID)]
            : [],
        );
      },
    );

    const { queryClient } = mountReconciler({
      getTaskContexts,
      listTasksByHost,
      remoteEntries: [SECOND_HOST],
    });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
      expect(listTasksByHost).toHaveBeenCalledTimes(2);
    });
    expect(listTaskHosts).toEqual(
      expect.arrayContaining([localSnapshot.hostId, SECOND_HOST.hostId]),
    );
    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(STALE_EPIC_ID);
    });
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    queryClient.clear();
  });

  const runSettings: ChatRunSettings = {
    ultracode: false,
    harnessId: "codex",
    model: "remembered-model",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
  function rememberRunSettings() {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(
        LOCAL_HOME_EPIC_ID,
        localSnapshot.hostId,
        runSettings,
        1,
      );
  }

  it("retains the restored tab and settings on a cold partial listing until absence is proven", async () => {
    onTestFinished(clearHostKeyPinStore);
    const listing = coldDirectory(localSnapshot.hostId, SECOND_HOST.hostId);
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(LOCAL_HOME_EPIC_ID, "Remote home");
    rememberRunSettings();
    const local = vi.fn((hostId: string) =>
      completeListTasksResponse(
        hostId === SECOND_HOST.hostId
          ? [localHomedListTasksRow(LOCAL_HOME_EPIC_ID)]
          : [],
      ),
    );
    const mounted = mountReconciler({
      getTaskContexts: () => ({
        tasks: { [LOCAL_HOME_EPIC_ID]: { status: "confirmed-absent" } },
      }),
      listTasksByHost: local,
      fetchDirectory: listing.fetch,
    });
    const { queryClient } = mounted;
    await waitFor(() => {
      expect(queriesSettled(queryClient, reconcileQueryKeys(queryClient))).toBe(
        true,
      );
      expect(queryClient.isFetching()).toBe(0);
    });
    const directory = getHostBindingSnapshot()?.directory;
    if (!directory) throw new Error("Expected the mounted directory");
    expect(directory.awaitsFirstListing()).toBe(false);
    expect(directory.completeHostIds()).toBeNull();
    expect(directory.snapshot().map((row) => row.hostId)).toEqual([
      localSnapshot.hostId,
    ]);
    mounted.setReconcilerMounted(true);
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    expect(local).not.toHaveBeenCalled();
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(LOCAL_HOME_EPIC_ID, localSnapshot.hostId),
    ).toEqual(runSettings);
    listing.removeBlocked();
    await act(async () => {
      await directory.refresh();
    });
    await waitFor(() =>
      expect(collectOpenEpicIds()).not.toContain(LOCAL_HOME_EPIC_ID),
    );
    expect(local.mock.calls.map(([id]) => id)).toEqual([localSnapshot.hostId]);
    queryClient.clear();
  });

  it("waits for the stale host query to include every computer before probing a cloud-absent task", async () => {
    setMobileApp(true);
    onTestFinished(() => setMobileApp(false));
    rememberHosts("test-user", [rememberedComputer(localSnapshot.hostId)]);
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(LOCAL_HOME_EPIC_ID, "Remote home");
    rememberRunSettings();

    const cloudAbsence = Promise.withResolvers<GetTaskContextsResponse>();
    const getTaskContexts = vi.fn(() => cloudAbsence.promise);
    const listTaskHosts: string[] = [];
    const listTasksByHost = vi.fn(
      (hostId: string, _params: ListTasksRequest): ListTasksResponse => {
        listTaskHosts.push(hostId);
        return completeListTasksResponse(
          hostId === SECOND_HOST.hostId
            ? [localHomedListTasksRow(LOCAL_HOME_EPIC_ID)]
            : [],
        );
      },
    );
    const mounted = mountReconciler({
      getTaskContexts,
      listTasksByHost,
      remoteEntries: [SECOND_HOST],
      holdFleetRefresh: true,
    });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledOnce();
      expect(mounted.fleetRefreshStarted()).toBe(true);
    });
    const picker = mounted.queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey[0] === "host-picker");
    if (picker === undefined)
      throw new Error("host picker query did not mount");
    mounted.queryClient.setQueryData(picker.queryKey, [
      { ...mockLocalHostEntry, hostId: localSnapshot.hostId },
    ]);
    cloudAbsence.resolve({
      tasks: { [LOCAL_HOME_EPIC_ID]: { status: "confirmed-absent" } },
    });
    await waitFor(() => {
      expect(
        reconcileQueryKeys(mounted.queryClient).some(
          (key) =>
            mounted.queryClient.getQueryCache().find({ queryKey: key })?.state
              .status === "success",
        ),
      ).toBe(true);
    });
    expect(listTasksByHost).not.toHaveBeenCalled();
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(LOCAL_HOME_EPIC_ID, localSnapshot.hostId),
    ).toEqual(runSettings);

    mounted.releaseFleetRefresh();
    mounted.queryClient.setQueryData(picker.queryKey, [
      { ...mockLocalHostEntry, hostId: localSnapshot.hostId },
      SECOND_HOST,
    ]);
    await waitFor(() => {
      expect(listTasksByHost).toHaveBeenCalledTimes(2);
      expect(new Set(listTaskHosts)).toEqual(
        new Set([localSnapshot.hostId, SECOND_HOST.hostId]),
      );
    });
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    mounted.queryClient.clear();
  });

  it("does not close tabs when any host's local-home page is truncated", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(LOCAL_HOME_EPIC_ID, "Remote home");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === LOCAL_HOME_EPIC_ID || taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const listTasksByHost = vi.fn(
      (hostId: string, _params: ListTasksRequest): ListTasksResponse =>
        hostId === SECOND_HOST.hostId
          ? {
              ...completeListTasksResponse([]),
              completeness: {
                cloudPage: "settled",
                facets: "server",
                localRows: "truncated",
                sort: "loaded-union",
              },
            }
          : completeListTasksResponse([]),
    );

    const { queryClient } = mountReconciler({
      getTaskContexts,
      listTasksByHost,
      remoteEntries: [SECOND_HOST],
    });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
      expect(listTasksByHost).toHaveBeenCalledTimes(2);
    });
    // A negative assertion has to be anchored on the reconciler having had
    // its chance: both query groups settled, then one flush so the apply
    // effect commits on that data. A fixed sleep could elapse before the
    // apply pass on a loaded runner and pass without exercising the guard.
    await waitFor(() => {
      expect(queriesSettled(queryClient, reconcileQueryKeys(queryClient))).toBe(
        true,
      );
      expect(
        queriesSettled(queryClient, reconcileLocalHomeQueryKeys(queryClient)),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(collectOpenEpicIds()).toContain(STALE_EPIC_ID);
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    queryClient.clear();
  });

  it("keeps a local-homed epic's tab open even when getTaskContexts reports it missing, with no session-scoped exemption in play", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    // Open a second tab for the local-homed epic before mounting - mirrors a
    // persisted tab restored at app start, before any session state (created-
    // this-session marker, open-epic registry entry, initial-chat handoff)
    // could exist for it.
    useEpicCanvasStore.getState().openEpicTab(LOCAL_HOME_EPIC_ID, "Local Epic");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          // The cloud has no record of this local-only epic; every other
          // open id (OPEN_EPIC_ID) resolves confirmed so the test isolates
          // the local-homed exemption rather than the "missing" default.
          tasks[taskId] =
            taskId === LOCAL_HOME_EPIC_ID || taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );

    const listTasks = vi.fn((_params: ListTasksRequest): ListTasksResponse =>
      completeListTasksResponse([localHomedListTasksRow(LOCAL_HOME_EPIC_ID)]),
    );

    const { queryClient } = mountReconciler({ getTaskContexts, listTasks });

    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(listTasks).toHaveBeenCalledTimes(1);
    });

    // Wait on the reconciler's own OUTPUT - the stale tab closing - so the
    // local-home assertion below runs against a completed sweep. Waiting for
    // `OPEN_EPIC_ID` instead was vacuous: that tab is open before the
    // reconciler mounts, so the condition held before it had done anything.
    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(STALE_EPIC_ID);
    });
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });

  it("keeps a tab open when the host leaves its id UNANSWERED, closing only ids answered null", async () => {
    // An id absent from a successful `getTaskContexts` response is the
    // resolver's INDETERMINATE encoding - "this host could not classify it"
    // (an unreadable home record, or a store that exists on disk but could
    // not open). It is a distinct wire fact from `null` ("deleted"), and
    // reading the two identically force-closed every local tab whenever the
    // store was unavailable at relaunch.
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(LOCAL_HOME_EPIC_ID, "Unclassified");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          // LOCAL_HOME_EPIC_ID is deliberately ABSENT from the answer;
          // STALE_EPIC_ID is answered null (positively deleted).
          if (taskId === LOCAL_HOME_EPIC_ID) continue;
          tasks[taskId] =
            taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    // States its completeness explicitly: a page that carries no `completeness`
    // marker is not proof it was untruncated, and an unproven page may not
    // close any tab. Completeness is not what this case is about.
    const listTasks = vi.fn((_params: ListTasksRequest): ListTasksResponse =>
      completeListTasksResponse([]),
    );

    const { queryClient } = mountReconciler({ getTaskContexts, listTasks });

    // The stale tab's closure proves the sweep completed...
    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(STALE_EPIC_ID);
    });
    // ...and the unanswered id survived it.
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    queryClient.clear();
  });

  it("declines destructive reconciliation when the local-rows page reports truncation", async () => {
    // With more local-homed epics than the first-page injection cap, the
    // 100-row list page does not carry every local epic - so the force-close
    // exemption set is provably incomplete and nothing destructive may rest
    // on it.
    //
    // The truncation guard means the apply effect can NEVER complete its
    // destructive branch for this run (`locallyProtectedEpicIds` stays
    // `null` forever) - so unlike the sibling tests, there is no tab-closing
    // event this test can wait on as proof the sweep actually ran. A second
    // confirmed-absent tab is opened alongside `STALE_EPIC_ID` - both are
    // exactly what a COMPLETE exemption set would force-close - and the
    // assertion is anchored on both underlying queries reaching `"success"`
    // in the cache (the response genuinely incorporated, not merely
    // requested) before checking that neither closed. A fixed sleep here
    // previously let the assertion run before the apply pass had a chance to
    // observe the settled data on a loaded runner, which would have passed
    // for the wrong reason - because nothing had been checked yet, not
    // because the guard held.
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Maybe Stale");
    useEpicCanvasStore
      .getState()
      .openEpicTab(SECOND_STALE_EPIC_ID, "Also Maybe Stale");
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === STALE_EPIC_ID || taskId === SECOND_STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const listTasks = vi.fn((_params: ListTasksRequest): ListTasksResponse => ({
      tasks: [],
      hasMore: false,
      completeness: {
        cloudPage: "settled",
        facets: "server",
        localRows: "truncated",
        sort: "loaded-union",
      },
    }));

    const { queryClient } = mountReconciler({ getTaskContexts, listTasks });

    await waitFor(() => {
      expect(queriesSettled(queryClient, reconcileQueryKeys(queryClient))).toBe(
        true,
      );
      expect(
        queriesSettled(queryClient, reconcileLocalHomeQueryKeys(queryClient)),
      ).toBe(true);
    });
    // One more flush past the settled render: `useHostQueries`/`useQueries`
    // notify their subscribers on a microtask, so this gives the apply
    // effect a commit on the data this `waitFor` just confirmed is there,
    // rather than trusting that the poll that satisfied it already included
    // one.
    await act(async () => {
      await Promise.resolve();
    });

    expect(collectOpenEpicIds()).toContain(STALE_EPIC_ID);
    expect(collectOpenEpicIds()).toContain(SECOND_STALE_EPIC_ID);
    queryClient.clear();
  });

  /**
   * A destructive run whose host cannot say which open epics it holds locally
   * has no exemption set to rest on. The anchor is the local-home probe
   * reaching `"error"` - the read was made and rejected - and the stale tab
   * surviving it.
   */
  async function expectNoTabClosedWhenLocalHistoryRejects(
    failure: HostRpcError,
  ): Promise<void> {
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Maybe Stale");
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );

    const { queryClient } = mountReconciler({
      getTaskContexts,
      localHistoryFailure: failure,
    });

    await waitFor(() => {
      expect(queriesSettled(queryClient, reconcileQueryKeys(queryClient))).toBe(
        true,
      );
      const localHomeKeys = reconcileLocalHomeQueryKeys(queryClient);
      expect(localHomeKeys.length).toBeGreaterThan(0);
      expect(
        localHomeKeys.every(
          (queryKey) =>
            queryClient.getQueryCache().find({ queryKey })?.state.status ===
            "error",
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(collectOpenEpicIds()).toContain(STALE_EPIC_ID);
    queryClient.clear();
  }

  it("closes nothing on a host that predates the local History read", async () => {
    // Such a host answers `E_HOST_UNSUPPORTED`; without a local-rows answer
    // the reconciler closes nothing.
    await expectNoTabClosedWhenLocalHistoryRejects(
      unsupportedError("epic.localHistory.read"),
    );
  });

  it("closes nothing when the local History read fails for an ordinary transport reason", async () => {
    await expectNoTabClosedWhenLocalHistoryRejects(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "connection reset",
        requestId: "req-local-history",
        method: "epic.localHistory.read",
        fatalDetails: null,
      }),
    );
  });

  it("keeps an epic the host could not classify open, so a promotion racing the reconcile cannot force-close it", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore.getState().openEpicTab(LOCAL_HOME_EPIC_ID, "Promoted");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    // The race this closes: `getTaskContexts` answered from BEFORE the
    // promotion, when the cloud side it consults has no row yet. The honest
    // wire answer there is the explicit `unknown` resolution arm - never
    // `confirmed-absent`, which is reserved for a positively-known deletion -
    // and only a positive absence may force-close. The `listTasks` page from
    // after the promotion carries the row cloud-homed (no `home` marker), so
    // the durable exemption set rightly does not include it either.
    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          if (taskId === LOCAL_HOME_EPIC_ID) {
            tasks[taskId] = {
              status: "unknown" as const,
              reason: "not-found-or-not-permitted" as const,
            };
            continue;
          }
          tasks[taskId] =
            taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const listTasks = vi.fn((_params: ListTasksRequest): ListTasksResponse =>
      completeListTasksResponse([cloudHomedListTasksRow(LOCAL_HOME_EPIC_ID)]),
    );

    const { queryClient } = mountReconciler({ getTaskContexts, listTasks });

    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(STALE_EPIC_ID);
    });
    expect(collectOpenEpicIds()).toContain(LOCAL_HOME_EPIC_ID);
    queryClient.clear();
  });

  it("keeps a preserved orphan open even when home, cloud, and registry are absent", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore
      .getState()
      .openEpicTab(PRESERVED_ORPHAN_EPIC_ID, "Preserved orphan");
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Stale Epic");

    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === PRESERVED_ORPHAN_EPIC_ID || taskId === STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const listTasks = vi.fn((_params: ListTasksRequest): ListTasksResponse =>
      // The preserved marker is the only protection in this fixture: the
      // row is cloud-homed (no `home`), has no cloud task-context answer,
      // and no live registry/session exemption has been installed.
      completeListTasksResponse([
        preservedOrphanListTasksRow(PRESERVED_ORPHAN_EPIC_ID),
      ]),
    );

    const { queryClient } = mountReconciler({ getTaskContexts, listTasks });

    await waitFor(() => {
      expect(collectOpenEpicIds()).not.toContain(STALE_EPIC_ID);
    });
    expect(collectOpenEpicIds()).toContain(PRESERVED_ORPHAN_EPIC_ID);
    queryClient.clear();
  });

  it("issues no per-computer epic.listTasks at mount when no restored tab needs an absence answer, and still refuses to close on an incomplete local answer", async () => {
    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    const getTaskContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] = confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    // Two dialable computers. If the per-computer read ran at mount, both
    // would be asked. Every restored tab is present, so none of them is.
    const listTasksByHost = vi.fn(
      (_hostId: string, _params: ListTasksRequest): ListTasksResponse =>
        completeListTasksResponse([]),
    );
    const present = mountReconciler({
      getTaskContexts,
      listTasksByHost,
      remoteEntries: [SECOND_HOST],
    });
    await waitFor(() => {
      expect(getTaskContexts).toHaveBeenCalled();
      expect(
        queriesSettled(
          present.queryClient,
          reconcileQueryKeys(present.queryClient),
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTasksByHost).not.toHaveBeenCalled();
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    present.queryClient.clear();
    cleanup();

    recordNegotiatedHostMethods(localSnapshot.hostId, [
      "host.status",
      "epic.getTaskContexts",
    ]);
    useEpicCanvasStore.getState().openEpicTab(STALE_EPIC_ID, "Maybe Stale");
    useEpicCanvasStore
      .getState()
      .openEpicTab(SECOND_STALE_EPIC_ID, "Also Maybe Stale");
    const absentContexts = vi.fn(
      (params: GetTaskContextsRequest): GetTaskContextsResponse => {
        const tasks: GetTaskContextsResponse["tasks"] = {};
        for (const taskId of params.taskIds) {
          tasks[taskId] =
            taskId === STALE_EPIC_ID || taskId === SECOND_STALE_EPIC_ID
              ? { status: "confirmed-absent" as const }
              : confirmedRow(taskId);
        }
        return { tasks };
      },
    );
    const truncated = vi.fn((_params: ListTasksRequest): ListTasksResponse => ({
      tasks: [],
      hasMore: false,
      completeness: {
        cloudPage: "settled",
        facets: "server",
        localRows: "truncated",
        sort: "loaded-union",
      },
    }));
    const incomplete = mountReconciler({
      getTaskContexts: absentContexts,
      listTasks: truncated,
    });
    await waitFor(() => {
      expect(
        queriesSettled(
          incomplete.queryClient,
          reconcileQueryKeys(incomplete.queryClient),
        ),
      ).toBe(true);
      expect(
        queriesSettled(
          incomplete.queryClient,
          reconcileLocalHomeQueryKeys(incomplete.queryClient),
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(collectOpenEpicIds()).toContain(STALE_EPIC_ID);
    expect(collectOpenEpicIds()).toContain(SECOND_STALE_EPIC_ID);
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    incomplete.queryClient.clear();
  });
});
