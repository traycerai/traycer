import "fake-indexeddb/auto";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import * as hostRpcRouting from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  createFakeAuthorityClock,
  createTestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type SelectionEvidenceReport,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  FAILOVER_CANDIDATE_STABILITY_MS,
  silentAuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import type {
  HostControllerStatus,
  HostEnsureFailure,
  HostLifecycleSetRequest,
  HostLifecycleSetResult,
  HostLifecycleView,
  IHostLifecycleHost,
  IHostManagement,
  IRunnerHost,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import {
  admitsAppBeforeHost,
  admitsStartPageBeforeHost,
  gateBlocksApp,
  HostReadinessControllerContext,
  projectDefaultHostReadiness,
  resolveSurfaceReadiness,
  useHostReadinessController,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import {
  DefaultHostReadyGate,
  HostReadinessControllerProvider,
  SurfaceReadinessFallback,
} from "@/components/layout/host-readiness-controller";
import { LOCAL_HOST_SLOW_START_THRESHOLD_MS } from "@/components/host/host-provisioning-controller";
import {
  HostCompatibilityProvider,
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  NO_LOCAL_HOST_DESKTOP_LEAD,
  NO_LOCAL_HOST_DESKTOP_TAIL,
  NO_LOCAL_HOST_INSTALL_COMMAND,
  NO_LOCAL_HOST_RUN_HERE_APPLIED,
  NO_LOCAL_HOST_RUN_HERE_LABEL,
} from "@/lib/host/host-lifecycle-copy";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { installAuthValidationFetch } from "../../../../__tests__/test-browser-apis";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => () => undefined,
    useRouter: () => ({ state: { location: { pathname: "/" } } }),
    useRouterState: () => "/",
  };
});

const DEFAULT_PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "local",
  localBootIntent: true,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

describe("projectDefaultHostReadiness", () => {
  it("holds a local default host while provisioning", () => {
    expect(
      projectDefaultHostReadiness({
        readiness: { kind: "ready" },
        presentation: { ...DEFAULT_PRESENTATION, provisioning: true },
      }),
    ).toEqual({ kind: "provisioning-host" });
  });

  it("does not project local provisioning onto a remote default host", () => {
    expect(
      projectDefaultHostReadiness({
        readiness: { kind: "ready" },
        presentation: {
          ...DEFAULT_PRESENTATION,
          targetKind: "remote",
          localBootIntent: false,
          provisioning: true,
        },
      }),
    ).toEqual({ kind: "ready" });
  });

  // D13: the compat verdict is a SELECTION input, and this projection is
  // where it used to be a readiness input instead. Every non-compatible verdict
  // is asserted, not just `incompatible`: `checking` held the window behind a
  // full-screen probe card and `failed` behind an error card, and re-adding any
  // one of the three would put a second narrator back on screen for a fact the
  // authority's lease already owns.
  //
  // Driven through the LOCAL arm on purpose. The remote arm returns early at
  // `presentsLocalHostLifecycle`, so a compat gate reintroduced below that
  // early return would sail past a remote-target assertion - the test would
  // pass because the input never reached the code under test, which is the
  // unreachable-premise trap, not coverage.
  const nonCompatibleVerdicts = ["checking", "failed", "incompatible"] as const;
  for (const status of nonCompatibleVerdicts) {
    it(`leaves a dialable local host READY when the compat verdict is ${status}`, () => {
      expect(
        projectDefaultHostReadiness({
          readiness: { kind: "ready" },
          presentation: {
            ...DEFAULT_PRESENTATION,
            compatibility: {
              ...DEFAULT_PRESENTATION.compatibility,
              status,
              unreachable: status === "failed",
            },
          },
        }),
      ).toEqual({ kind: "ready" });
    });
  }
});

describe("admitsStartPageBeforeHost", () => {
  const admitted: Parameters<typeof admitsStartPageBeforeHost>[0] = {
    startPageShown: true,
    shellAdmitted: true,
    requestContextRestored: true,
    targetsThisMachine: true,
    removalChecked: true,
    readiness: { kind: "unavailable-host" },
  };

  it("admits a narrator-owned wait on this machine's own host", () => {
    for (const kind of [
      "loading-host",
      "unavailable-host",
      "provisioning-host",
    ] as const) {
      expect(
        admitsStartPageBeforeHost({ ...admitted, readiness: { kind } }),
      ).toBe(true);
    }
  });

  it("keeps the block for each input that does not hold", () => {
    const blocked: readonly Parameters<typeof admitsStartPageBeforeHost>[0][] =
      [
        { ...admitted, startPageShown: false },
        { ...admitted, shellAdmitted: false },
        { ...admitted, requestContextRestored: false },
        { ...admitted, targetsThisMachine: false },
        { ...admitted, removalChecked: false },
        { ...admitted, readiness: { kind: "restoring-request-context" } },
        { ...admitted, readiness: { kind: "provisioning-error" } },
        { ...admitted, readiness: { kind: "removed-host" } },
        { ...admitted, readiness: { kind: "mobile-no-host" } },
        { ...admitted, readiness: { kind: "ready" } },
      ];
    for (const input of blocked) {
      expect(admitsStartPageBeforeHost(input)).toBe(false);
    }
  });
});

describe("admitsAppBeforeHost", () => {
  const admitted: Parameters<typeof admitsAppBeforeHost>[0] = {
    shellAdmitted: true,
    requestContextRestored: true,
    authorityAttached: true,
    removalPending: false,
    awaitingDiscovery: false,
    readiness: { kind: "loading-host" },
  };

  it("opens the app for every wait on a host", () => {
    for (const kind of [
      "loading-host",
      "unavailable-host",
      "provisioning-host",
    ] as const) {
      expect(admitsAppBeforeHost({ ...admitted, readiness: { kind } })).toBe(
        true,
      );
    }
  });

  it("holds the app for each input that decides what to show", () => {
    const held: readonly Parameters<typeof admitsAppBeforeHost>[0][] = [
      { ...admitted, shellAdmitted: false },
      { ...admitted, requestContextRestored: false },
      { ...admitted, authorityAttached: false },
      { ...admitted, removalPending: true },
      { ...admitted, awaitingDiscovery: true },
      { ...admitted, readiness: { kind: "provisioning-error" } },
      { ...admitted, readiness: { kind: "removed-host" } },
      { ...admitted, readiness: { kind: "mobile-no-host" } },
    ];
    for (const input of held) {
      expect(admitsAppBeforeHost(input)).toBe(false);
    }
  });
});

describe("pool readiness", () => {
  it("lets a signed-in pool-served app mount instead of drawing a no-host card", () => {
    const readiness = resolveSurfaceReadiness({
      scope: "default-host",
      tabHostId: null,
      authStatus: "signed-in",
      activeHostId: null,
      requestContextUserId: "user-1",
      directoryEntries: [],
      hasLocalHost: false,
      hasMobileNoHost: true,
      poolBuild: true,
      servedElsewhere: true,
      hasReadySessionFor: () => false,
      leases: [],
      authorityAttached: true,
    });

    expect(readiness).toEqual({ kind: "ready" });
    expect(
      gateBlocksApp({
        readiness,
        hasBeenReady: false,
        openedBeforeHost: false,
        signedIn: true,
        bypassed: false,
      }),
    ).toBe(false);
  });
});

/**
 * `canProvision` in `host-readiness-controller.tsx` moved from
 * `authStatus === "signed-in"` to `admitsLocalPlane(authStatus)`. The removal
 * sentinel it arms (`useRunnerHostRemovalStateQuery`) is a purely local
 * question - "did this device's user remove Traycer's background components"
 * - so an `unverified` session (an identity on disk, no held `/api/v3/user`
 * verdict) must reach it exactly like a `signed-in` one. Before the fix that
 * read stayed unarmed for the whole `unverified` cohort, so a removed host on
 * an offline machine surfaced the generic "couldn't reach the host" card with
 * a Retry that could never succeed instead of the removed-host card that
 * tells the user what happened and offers Reinstall / Quit.
 */
describe("local-plane admission for the removal-sentinel read", () => {
  function buildManagementSpy(): {
    readonly management: IHostManagement;
    readonly removalStateCalls: () => number;
  } {
    let removalStateCalls = 0;
    const notImplemented = (name: string) => () =>
      Promise.reject(new Error(`${name} must not run in this test`));
    const management: IHostManagement = {
      getHostControllerStatus: () =>
        Promise.resolve({
          download: null,
          mutation: null,
          installedVersion: "1.2.3",
          latestVersion: "1.2.3",
          stagedVersion: null,
          installedRuntimeVersion: null,
          runningRuntimeVersion: null,
          updateReady: false,
          activation: "activated",
          reachable: true,
          removedByUser: false,
          checkedAt: "2026-05-15T00:00:00Z",
          lastEnsureFailure: null,
          updateDeferral: null,
          localAttempt: null,
        }),
      convergeReady: notImplemented("convergeReady"),
      getRemovalState: () => {
        removalStateCalls += 1;
        return Promise.resolve({ removedByUser: true });
      },
      applyStaged: notImplemented("applyStaged"),
      activateInstalled: notImplemented("activateInstalled"),
      installVersion: notImplemented("installVersion"),
      uninstallHost: notImplemented("uninstallHost"),
      restartHost: notImplemented("restartHost"),
      uninstallTraycer: notImplemented("uninstallTraycer"),
      clearRemoval: notImplemented("clearRemoval"),
      getHostLogs: notImplemented("getHostLogs"),
      runDoctor: notImplemented("runDoctor"),
      availableVersions: notImplemented("availableVersions"),
      installedRecord: () => Promise.resolve(null),
      registerService: notImplemented("registerService"),
      deregisterService: notImplemented("deregisterService"),
      registryCheck: notImplemented("registryCheck"),
      freePortAndRestart: notImplemented("freePortAndRestart"),
      runDoctorRepairQueued: notImplemented("runDoctorRepairQueued"),
      freePortAndRestartIfIdle: notImplemented("freePortAndRestartIfIdle"),
      cliManifest: () => Promise.resolve(null),
      restartHostIfIdle: notImplemented("restartHostIfIdle"),
      restartHostServiceIfHostIdle: notImplemented(
        "restartHostServiceIfHostIdle",
      ),
      runDoctorRepairIfIdle: notImplemented("runDoctorRepairIfIdle"),
      getHostName: () =>
        Promise.resolve({
          systemName: "hardiks-macbook",
          customName: null,
          effectiveName: "hardiks-macbook",
        }),
      setHostName: (input) =>
        Promise.resolve({
          systemName: "hardiks-macbook",
          customName: input.customName,
          effectiveName: input.customName ?? "hardiks-macbook",
        }),
    };
    return { management, removalStateCalls: () => removalStateCalls };
  }

  function buildRunnerHost(
    management: IHostManagement,
    seedCredential: boolean,
  ): MockRunnerHost {
    // No local host up: `localHost: null` keeps `HostProvisioningController`'s
    // internal `state?.kind === "unavailable"`, which is the other half of
    // `useHostProvisioning`'s `enabled` gate this test needs armed alongside
    // `canProvision`.
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: true,
      traycerCli: undefined,
      hostManagement: management,
    });
    // THE credential-on-disk input. Withholding it is the only way to hold a
    // session at `signed-out` through mount - the restoration has nothing to
    // restore, so it never reaches for `/api/v3/user` at all.
    if (seedCredential) {
      void runnerHost.tokenStore.signIn(
        { token: "test-token", refreshToken: "test-refresh-token" },
        { id: "test-user", email: "test@example.com", name: "Test User" },
      );
    }
    return runnerHost;
  }

  function messengerFactory(): MessengerFactory<HostRpcRegistry> {
    return (args) =>
      new MockHostMessenger<HostRpcRegistry>({
        registry: args.registry,
        requestId: () => "req-1",
        handlers: {},
      });
  }

  /**
   * `userOutcome` is what makes the AuthStatus under test REAL rather than
   * asserted. Driving `useAuthStore` directly does not survive mount: the
   * runtime's own restoration runs during `HostRuntimeProvider` startup and
   * overwrites whatever the test set. So each arm stages the two production
   * inputs that actually determine the status and lets `AuthService` derive it:
   *
   *  - `ok` + a seeded credential  -> `signed-in`
   *  - `unreachable` + a seeded credential -> `unverified` (identity on disk,
   *    no verdict held - exactly the cohort this fix is for)
   *  - no seeded credential -> `signed-out`, and `/api/v3/user` is never called
   */
  function installAuthFetch(userOutcome: "ok" | "unreachable"): () => void {
    const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: (input: unknown): Promise<Response> => {
        const url = typeof input === "string" ? input : String(input);
        // "Unreachable" is a property of AUTHN, not of one endpoint. Answering
        // only `/api/v3/user` with a 5xx sends the validation into the locked
        // rotate, whose refresh then hits the unmocked fallback below and
        // fails terminally - clearing the session to `signed-out`, i.e. the
        // opposite of the cohort under test. Every authn call has to be down
        // together for the session to hold as `unverified`; a settled 5xx is
        // what `AuthService` classifies as `network-error`, never a thrown
        // fetch.
        if (userOutcome === "unreachable") {
          return Promise.reject(new Error("authn unreachable"));
        }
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
          new Error(`unexpected fetch in host readiness test: ${url}`),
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

  function mountGate(
    management: IHostManagement,
    seedCredential: boolean,
  ): void {
    const runnerHost = buildRunnerHost(management, seedCredential);
    const queryClient = new QueryClient({
      defaultOptions: {
        // The app's own hash: keys hold live services (the AuthService).
        queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
        mutations: { retry: false },
      },
    });
    render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">runtime loading</div>}
          >
            <HostCompatibilityProvider>
              <HostReadinessControllerProvider
                onConfigureShell={() => undefined}
                onOpenSettings={() => undefined}
                startPageShown={false}
              >
                <DefaultHostReadyGate>
                  <main aria-label="mounted app" data-testid="app-mounted">
                    app
                  </main>
                </DefaultHostReadyGate>
              </HostReadinessControllerProvider>
            </HostCompatibilityProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );
  }

  let restoreFetch: () => void = () => undefined;

  // Installed PER ARM, not here. The whole point of these two tests is that
  // they run under different auth statuses, and the status is derived from
  // this fetch's answer plus the seeded credential - so a single shared
  // install silently collapses both arms onto `signed-in`, which is exactly
  // what it did.

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    restoreFetch();
    window.localStorage.clear();
    useAuthStore.getState().setSignedOut();
  });

  it("arms the removal-sentinel read for an unverified session and surfaces the removed-host card", async () => {
    // A credential on disk that authn cannot be reached to confirm. The status
    // is DERIVED from those two facts rather than written into the store,
    // because a written one does not survive the runtime's own restoration.
    restoreFetch = installAuthFetch("unreachable");
    const spy = buildManagementSpy();

    mountGate(spy.management, true);

    // The real `AuthService` restoration is several async hops (token-store
    // read -> validate -> classify -> apply), and `signed-out` is the store's
    // INITIAL value - so a short poll window reports the starting state and
    // reads exactly like a verdict of "signed-out". Same window the
    // `renderer-local-admission` integration suite uses for this transition.
    await waitFor(
      () => {
        expect(useAuthStore.getState().status).toBe("unverified");
      },
      { timeout: 5000, interval: 50 },
    );

    // `resolveSurfaceReadiness`'s `restoring-request-context` branch also
    // reads `admitsLocalPlane`, so the fix widens the same gate the whole
    // chain runs through before the removed-host card can ever appear -
    // this settle is itself part of the behavior under test, not incidental
    // setup.
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Traycer was removed" }),
      ).not.toBeNull();
    });
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(spy.removalStateCalls()).toBeGreaterThan(0);
    expect(screen.queryByRole("main", { name: "mounted app" })).toBeNull();
  });

  it("does not arm the removal-sentinel read for a signed-out session", async () => {
    // NO credential seeded - nothing to restore, so the session genuinely
    // stays `signed-out` and `/api/v3/user` is never reached. The `ok` answer
    // is staged anyway so that a regression which DOES call it produces a
    // signed-in session and fails this test loudly, rather than an unmocked
    // `fetch` throwing something unrelated.
    restoreFetch = installAuthFetch("ok");
    const spy = buildManagementSpy();

    mountGate(spy.management, false);

    // DEPTH FIRST, then the absence. `removalStateCalls() === 0` is true both
    // when admission correctly withholds the read AND when the harness never
    // got far enough to attempt it, so the second assertion is worthless
    // without the first: prove the host runtime actually bound (its fallback
    // is gone), which is the point past which `HostProvisioningController`
    // is mounted and `canProvision` has been evaluated.
    await waitFor(() => {
      expect(screen.queryByTestId("runtime-fallback")).toBeNull();
    });
    // And prove the harness did not re-authenticate us out of the state under
    // test before the predicate was read.
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(spy.removalStateCalls()).toBe(0);
  });
});

/**
 * `SurfaceReadinessFallback`'s desktop-shaped `mobile-no-host` card - a
 * desktop launched in the `none` lifecycle mode (no local host of its own)
 * hits the same readiness kind mobile's zero-host case does, but must render
 * the desktop copy (`DesktopNoLocalHostFallback`) rather than the "connect a
 * host from this device" line that makes sense only on a phone.
 *
 * Rendered directly against the card rather than through the whole
 * `HostReadinessControllerProvider` stack: the card's own behavior depends
 * only on `runnerHost.hostLifecycle` and the readiness controller context, so
 * a lighter harness pins the card without re-deriving admission/auth/directory
 * wiring the earlier suite in this file already exercises.
 */
describe("SurfaceReadinessFallback - desktop no-local-host card", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  type SetResultBuilder = (
    request: HostLifecycleSetRequest,
    currentView: HostLifecycleView,
  ) => HostLifecycleSetResult;

  /**
   * `buildResult: null` answers every `set` with `applied` at the requested
   * mode. `notifyChange: false` withholds the `onChange` push, so the only
   * way a new view reaches the card is the mutation writing the RESULT's view
   * into the cache.
   */
  function createFakeHostLifecycleHost(
    initialMode: HostLifecycleView["desired"]["mode"],
    buildResult: SetResultBuilder | null,
    notifyChange: boolean,
  ): {
    readonly host: IHostLifecycleHost;
    readonly setRequests: () => readonly HostLifecycleSetRequest[];
  } {
    let view: HostLifecycleView = {
      desired: { mode: initialMode, rev: 1, updatedBy: null, updatedAt: null },
      applied: {
        localHostCapability: "none",
        supervisor: "not-running",
        admittedAs: null,
      },
      pending: "none",
    };
    const listeners = new Set<(view: HostLifecycleView) => void>();
    const setRequests: HostLifecycleSetRequest[] = [];
    const host: IHostLifecycleHost = {
      get: () => Promise.resolve(view),
      set: (request: HostLifecycleSetRequest) => {
        setRequests.push(request);
        const result: HostLifecycleSetResult =
          buildResult === null
            ? {
                kind: "applied",
                view: {
                  ...view,
                  desired: { ...view.desired, mode: request.mode },
                },
              }
            : buildResult(request, view);
        view = result.view;
        if (notifyChange) {
          for (const listener of listeners) listener(view);
        }
        return Promise.resolve(result);
      },
      onChange: (handler: (view: HostLifecycleView) => void) => {
        listeners.add(handler);
        return {
          dispose: () => {
            listeners.delete(handler);
          },
        };
      },
      quit: null,
    };
    return { host, setRequests: () => setRequests };
  }

  function renderNoHostFallback(runnerHost: IRunnerHost) {
    const queryClient = new QueryClient({
      defaultOptions: {
        // The app's own hash: keys hold live services (the AuthService).
        queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
        mutations: { retry: false },
      },
    });
    const controller: HostReadinessController = {
      readinessFor: () => ({ kind: "mobile-no-host" }),
      defaultHostPresentation: DEFAULT_PRESENTATION,
      hasBeenDefaultHostReady: false,
      startPageAwaitingHost: false,
    };
    return render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <HostReadinessControllerContext.Provider value={controller}>
            <SurfaceReadinessFallback readiness={{ kind: "mobile-no-host" }} />
          </HostReadinessControllerContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );
  }

  it("renders the desktop copy with the install command in a <code> element when hostLifecycle is present", async () => {
    const { host } = createFakeHostLifecycleHost("none", null, true);
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    renderNoHostFallback(runnerHost);

    const card = await screen.findByTestId("desktop-no-local-host");
    expect(card.textContent).toContain(NO_LOCAL_HOST_DESKTOP_LEAD);
    expect(card.textContent).toContain(NO_LOCAL_HOST_DESKTOP_TAIL);
    const code = card.querySelector("code");
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe(NO_LOCAL_HOST_INSTALL_COMMAND);
    expect(
      screen.getByRole("button", { name: NO_LOCAL_HOST_RUN_HERE_LABEL }),
    ).toBeTruthy();
  });

  it("clicking 'Run a host here instead' calls hostLifecycle.set and fires host_lifecycle_mode_set with source no-host-card", async () => {
    const { host, setRequests } = createFakeHostLifecycleHost(
      "none",
      null,
      true,
    );
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    renderNoHostFallback(runnerHost);

    const button = await screen.findByRole("button", {
      name: NO_LOCAL_HOST_RUN_HERE_LABEL,
    });
    // The button starts disabled until `useRunnerHostLifecycleQuery` resolves
    // its first `get()` read (`disabled: view === undefined || ...`) - wait
    // for that settle before clicking, else the click lands on a disabled
    // button and never reaches the mutation.
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(setRequests()).toEqual([{ mode: "background", stop: null }]);
    });
    await waitFor(() => {
      expect(trackSpy).toHaveBeenCalledWith(
        AnalyticsEvent.HostLifecycleModeSet,
        { mode: "background", source: "no-host-card" },
      );
    });
  });

  it("shows the applied note and 'Quit Traycer' instead of the run-here button once desired.mode is no longer none", async () => {
    const { host } = createFakeHostLifecycleHost("background", null, true);
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    renderNoHostFallback(runnerHost);

    await waitFor(() => {
      expect(screen.getByTestId("desktop-no-local-host").textContent).toBe(
        NO_LOCAL_HOST_RUN_HERE_APPLIED,
      );
    });
    expect(screen.getByRole("button", { name: "Quit Traycer" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: NO_LOCAL_HOST_RUN_HERE_LABEL }),
    ).toBeNull();
  });

  it("a 'failed' result shows curated copy inline (never the raw path/error text), keeps the run-here button, and fires no analytics", async () => {
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const WRITE_FAILED_HOME =
      "The host lifecycle setting could not be saved: Error: EACCES: permission denied, open '/Users/someone/.traycer/host/lifecycle-policy.json'";
    const { host } = createFakeHostLifecycleHost(
      "none",
      (_request, currentView) => ({
        kind: "failed",
        reason: "write-failed",
        message: WRITE_FAILED_HOME,
        view: currentView,
      }),
      true,
    );
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    renderNoHostFallback(runnerHost);

    const button = await screen.findByRole("button", {
      name: NO_LOCAL_HOST_RUN_HERE_LABEL,
    });
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(
        screen.getByTestId("no-local-host-run-here-error").textContent,
      ).toBe(
        "Couldn't save this setting. Try again, or change it from the command line with `traycer host lifecycle set <mode>`.",
      );
    });
    expect(document.body.textContent).not.toContain("/Users/someone");
    expect(document.body.textContent).not.toContain("EACCES");
    expect(
      screen.getByRole("button", { name: NO_LOCAL_HOST_RUN_HERE_LABEL }),
    ).toBeTruthy();
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostLifecycleModeSet,
      expect.anything(),
    );
  });

  it("a 'superseded' result whose view is still desired.mode 'none' shows no error line and keeps the run-here button, no analytics", async () => {
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { host, setRequests } = createFakeHostLifecycleHost(
      "none",
      (_request, currentView) => ({ kind: "superseded", view: currentView }),
      true,
    );
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    renderNoHostFallback(runnerHost);

    const button = await screen.findByRole("button", {
      name: NO_LOCAL_HOST_RUN_HERE_LABEL,
    });
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(setRequests()).toHaveLength(1);
    });
    expect(screen.queryByTestId("no-local-host-run-here-error")).toBeNull();
    expect(
      screen.getByRole("button", { name: NO_LOCAL_HOST_RUN_HERE_LABEL }),
    ).toBeTruthy();
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostLifecycleModeSet,
      expect.anything(),
    );
  });

  it("a 'superseded' result whose view has desired.mode 'linked' switches the card to the applied note and Quit Traycer, driven by the result's view", async () => {
    const { host } = createFakeHostLifecycleHost(
      "none",
      (_request, currentView) => ({
        kind: "superseded",
        view: {
          ...currentView,
          desired: {
            mode: "linked",
            rev: currentView.desired.rev + 1,
            updatedBy: "cli",
            updatedAt: null,
          },
        },
      }),
      // No `onChange` push: only the result's own view can move the card.
      false,
    );
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: host,
    });
    renderNoHostFallback(runnerHost);

    const button = await screen.findByRole("button", {
      name: NO_LOCAL_HOST_RUN_HERE_LABEL,
    });
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByTestId("desktop-no-local-host").textContent).toBe(
        NO_LOCAL_HOST_RUN_HERE_APPLIED,
      );
    });
    expect(screen.getByRole("button", { name: "Quit Traycer" })).toBeTruthy();
  });

  // `stop-refused` is unreachable from this card: it always sends
  // `stop: null` (never `"if-idle"`/`"force"`), and that result arm is only
  // produced by the host in response to a stop request. No test for it here.

  it("renders the unchanged mobile copy (no desktop testid) when hostLifecycle is null", async () => {
    const runnerHost = createFakeRunnerHost({
      hasLocalHost: false,
      hostLifecycle: null,
    });
    renderNoHostFallback(runnerHost);

    expect(await screen.findByTestId("mobile-no-host")).toBeTruthy();
    expect(screen.queryByTestId("desktop-no-local-host")).toBeNull();
  });
});

describe("HostReadinessControllerProvider - server-pool race and Start page settle latch", () => {
  const LOCAL_HOST_ID = "local-pool-race-1";
  const POOL_URL = "wss://pool.test/v1/session";
  const LOCAL_SNAPSHOT: LocalHostSnapshot = {
    hostId: LOCAL_HOST_ID,
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: MINIMUM_HOST_VERSION,
    pid: 4242,
    systemHostName: "macbook",
    displayName: "MacBook",
    availability: "available",
  };

  class PoolStartingRunnerHost extends MockRunnerHost {
    override readonly poolBaseUrl = POOL_URL;

    constructor(hostManagement: IHostManagement) {
      super({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "https://authn.traycer.invalid",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: true,
        traycerCli: undefined,
        hostManagement,
        lastKnownLocalHostId: LOCAL_HOST_ID,
      });
    }
  }

  function ControllerProbe(props: {
    readonly onCommit:
      | ((awaitingHost: boolean, hasBeenReady: boolean) => void)
      | null;
  }) {
    const controller = useHostReadinessController();
    const laneStage =
      useRunnerHostControllerStatusQuery().data?.mutation?.progress?.stage;
    useLayoutEffect(() => {
      props.onCommit?.(
        controller.startPageAwaitingHost,
        controller.hasBeenDefaultHostReady,
      );
    });
    return (
      <div
        data-testid="pool-controller-probe"
        data-awaiting-host={String(controller.startPageAwaitingHost)}
        data-restored-editor-wait={String(controller.openedBeforeHost === true)}
        data-has-been-ready={String(controller.hasBeenDefaultHostReady)}
        data-stage={controller.defaultHostPresentation.stage}
        data-lane-stage={laneStage}
        data-readiness={controller.readinessFor("default-host", null).kind}
      />
    );
  }

  function createControllableManagement(deferRemoval: boolean) {
    let removedByUser = false;
    let lastEnsureFailure: HostEnsureFailure | null = null;
    let mutation: HostControllerStatus["mutation"] = null;
    let resolveDeferredRemoval:
      | ((value: { readonly removedByUser: boolean }) => void)
      | null = null;
    let removalCalls = 0;

    const notImplemented = (name: string) => () =>
      Promise.reject(new Error(`${name} not implemented in test`));

    const management: IHostManagement = {
      getHostControllerStatus: (): Promise<HostControllerStatus> =>
        Promise.resolve({
          download: null,
          mutation,
          installedVersion: "1.2.3",
          latestVersion: "1.2.3",
          stagedVersion: null,
          installedRuntimeVersion: null,
          runningRuntimeVersion: null,
          updateReady: false,
          activation: "activated",
          reachable: true,
          removedByUser,
          checkedAt: "2026-05-15T00:00:00Z",
          lastEnsureFailure,
          updateDeferral: null,
          localAttempt: null,
        }),
      convergeReady: notImplemented("convergeReady"),
      getRemovalState: () => {
        removalCalls += 1;
        if (deferRemoval && resolveDeferredRemoval === null) {
          return new Promise<{ readonly removedByUser: boolean }>((resolve) => {
            resolveDeferredRemoval = resolve;
          });
        }
        return Promise.resolve({ removedByUser });
      },
      applyStaged: notImplemented("applyStaged"),
      activateInstalled: notImplemented("activateInstalled"),
      installVersion: notImplemented("installVersion"),
      uninstallHost: notImplemented("uninstallHost"),
      restartHost: notImplemented("restartHost"),
      uninstallTraycer: notImplemented("uninstallTraycer"),
      clearRemoval: () => Promise.resolve(),
      getHostLogs: notImplemented("getHostLogs"),
      runDoctor: notImplemented("runDoctor"),
      availableVersions: notImplemented("availableVersions"),
      installedRecord: () => Promise.resolve(null),
      registerService: notImplemented("registerService"),
      deregisterService: notImplemented("deregisterService"),
      registryCheck: notImplemented("registryCheck"),
      freePortAndRestart: notImplemented("freePortAndRestart"),
      runDoctorRepairQueued: notImplemented("runDoctorRepairQueued"),
      freePortAndRestartIfIdle: notImplemented("freePortAndRestartIfIdle"),
      cliManifest: () => Promise.resolve(null),
      restartHostIfIdle: notImplemented("restartHostIfIdle"),
      restartHostServiceIfHostIdle: notImplemented(
        "restartHostServiceIfHostIdle",
      ),
      runDoctorRepairIfIdle: notImplemented("runDoctorRepairIfIdle"),
      getHostName: () =>
        Promise.resolve({
          systemName: "macbook",
          customName: null,
          effectiveName: "MacBook",
        }),
      setHostName: (input) =>
        Promise.resolve({
          systemName: "macbook",
          customName: input.customName,
          effectiveName: input.customName ?? "MacBook",
        }),
    };

    return {
      management,
      removalCalls: () => removalCalls,
      resolveRemoval: (value: boolean) => {
        removedByUser = value;
        const resolver = resolveDeferredRemoval;
        resolveDeferredRemoval = null;
        resolver?.({ removedByUser: value });
      },
      setRemoved: (value: boolean) => {
        removedByUser = value;
      },
      setLaneStage: (stage: string) => {
        mutation = {
          kind: "ensure",
          progress: {
            stage,
            percent: 10,
            bytes: 10,
            totalBytes: 100,
            message: null,
            workUnits: null,
          },
          startedAt: "2026-05-15T00:00:00Z",
        };
      },
      setEnsureFailure: (failure: HostEnsureFailure | null) => {
        lastEnsureFailure = failure;
      },
    };
  }

  let cleanups: Array<() => void> = [];

  afterEach(() => {
    cleanup();
    for (const run of cleanups.reverse()) {
      run();
    }
    cleanups = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useAuthStore.getState().setSignedOut();
    useSelectionAuthorityStore.getState().reset();
    window.localStorage.clear();
  });

  async function mountPoolScenario(options: {
    readonly initialStartPageShown: boolean;
    readonly initialRestoredChatShown?: boolean;
    readonly deferRemoval: boolean;
    readonly withLandingComposer: boolean;
    /** Leaves this machine's host start unanswered for the whole test. */
    readonly localStartPending?: boolean;
    readonly onCommit:
      | ((awaitingHost: boolean, hasBeenReady: boolean) => void)
      | null;
  }) {
    const poolEntry = poolHostDirectoryEntry(POOL_URL);
    if (poolEntry === null) {
      throw new Error("poolHostDirectoryEntry returned null");
    }
    vi.spyOn(hostRpcRouting, "readProcessHostRpcTierPlan").mockReturnValue(
      hostRpcRouting.createHostRpcTierPlan(poolEntry),
    );
    const restoreValidation = installAuthValidationFetch();
    const controllable = createControllableManagement(options.deferRemoval);
    const runnerHost = new PoolStartingRunnerHost(controllable.management);
    await runnerHost.tokenStore.signIn(
      { token: "pool-test-token", refreshToken: "pool-test-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );

    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: LOCAL_HOST_ID,
        hosts: [
          {
            hostId: LOCAL_HOST_ID,
            kind: "local",
            teamOwned: false,
            route: "relay",
          },
        ],
      },
      initialIdentityKey: "user-1",
      clock: createFakeAuthorityClock(0),
      poolConfigured: true,
      ...(options.localStartPending === true
        ? {
            localHostEnsure: {
              ensureReady: () => new Promise<never>(() => undefined),
            },
          }
        : {}),
    });
    const authorityClient = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    Object.defineProperty(runnerHost, "selectionAuthority", {
      configurable: true,
      value: authorityClient,
    });

    const reporterId = "test-pool-race-reporter";
    const attachSeq = authority.engine.allocateAttachSeq(reporterId);
    const attached = authority.engine.attach(reporterId, {
      attachSeq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) {
      throw new Error("failed to attach test reporter to authority");
    }
    const { incarnationId } = attached;

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
        mutations: { retry: false },
      },
    });
    const sessionId = `pool-race-session-${String(Math.random())}`;

    const stableMessengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
      new MockHostMessenger<HostRpcRegistry>({
        registry: args.registry,
        requestId: () => "req-pool-race",
        handlers: {},
      });
    const stableRemoteFetcher = () =>
      Promise.resolve({ kind: "hosts" as const, entries: [] });

    function renderTree(startPageShown: boolean, restoredChatShown: boolean) {
      return (
        <RunnerHostContext.Provider value={runnerHost}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider delayDuration={0}>
              <HostRuntimeProvider
                registry={hostRpcRegistry}
                fallback={<div data-testid="provider-fallback" />}
                messengerFactory={stableMessengerFactory}
                invalidator={null}
                requestId={null}
                remoteFetcher={stableRemoteFetcher}
              >
                <HostCompatibilityProvider>
                  <HostReadinessControllerProvider
                    onConfigureShell={() => undefined}
                    onOpenSettings={() => undefined}
                    startPageShown={startPageShown}
                    restoredChatShown={restoredChatShown}
                  >
                    <ControllerProbe onCommit={options.onCommit} />
                    {options.initialRestoredChatShown ? (
                      <DefaultHostReadyGate>
                        <input aria-label="Restored draft" />
                      </DefaultHostReadyGate>
                    ) : null}
                    {options.withLandingComposer ? (
                      <DefaultHostReadyGate>
                        <LandingComposer
                          draftId={null}
                          pendingCreateId="pool-timing-b-draft"
                          initialSettings={null}
                          workspaceControls={() => null}
                        />
                      </DefaultHostReadyGate>
                    ) : null}
                  </HostReadinessControllerProvider>
                </HostCompatibilityProvider>
              </HostRuntimeProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </RunnerHostContext.Provider>
      );
    }

    const view = render(
      renderTree(
        options.initialStartPageShown,
        options.initialRestoredChatShown === true,
      ),
    );
    cleanups.push(() => {
      act(() => poolSessionPresence.sessionLost(POOL_HOST_ID, sessionId));
      queryClient.clear();
      restoreValidation();
      authorityClient.dispose();
      authority.dispose();
    });

    await waitFor(() => {
      expect(screen.getByTestId("pool-controller-probe")).toBeTruthy();
      expect(useSelectionAuthorityStore.getState().attached).toBe(true);
    });

    function publishFleetTarget(): void {
      authority.fleet.publish(
        authority.identity.current().generation,
        LOCAL_HOST_ID,
        [
          {
            hostId: LOCAL_HOST_ID,
            kind: "local",
            teamOwned: false,
            route: "relay",
          },
        ],
      );
    }

    function connectPool(): void {
      publishFleetTarget();
      poolSessionPresence.sessionEstablished(POOL_HOST_ID, sessionId);
    }

    let localSeq = 0;
    function serveLocalHost(): void {
      const localSessionId = `local-session-${++localSeq}`;
      const at = authority.clock.now();
      const established: SelectionEvidenceReport = {
        kind: "session",
        hostId: LOCAL_HOST_ID,
        sessionId: localSessionId,
        transition: "established",
        hostInstanceId: null,
        transportKind: "local-ws",
        at,
      };
      const dialed: SelectionEvidenceReport = {
        kind: "dial",
        hostId: LOCAL_HOST_ID,
        attemptId: `local-dial-${localSeq}`,
        outcome: "success",
        absentParkId: null,
        transportKind: "local-ws",
        at,
      };
      runnerHost.setLocalHost(LOCAL_SNAPSHOT);
      authority.engine.ingestEvidence(reporterId, incarnationId, established);
      authority.engine.ingestEvidence(reporterId, incarnationId, dialed);
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    }

    function serveRemoteHost(): void {
      const remoteHostId = "remote-serving-host";
      authority.fleet.publish(
        authority.identity.current().generation,
        LOCAL_HOST_ID,
        [
          {
            hostId: LOCAL_HOST_ID,
            kind: "local",
            teamOwned: false,
            route: "relay",
          },
          {
            hostId: remoteHostId,
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
      );
      authority.engine.ingestEvidence(reporterId, incarnationId, {
        kind: "session",
        hostId: remoteHostId,
        sessionId: "remote-session",
        transition: "established",
        hostInstanceId: null,
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
    }

    function loseLocalHost(): void {
      runnerHost.setLocalHost(null);
      const at = authority.clock.now();
      authority.engine.ingestEvidence(reporterId, incarnationId, {
        kind: "session",
        hostId: LOCAL_HOST_ID,
        sessionId: `local-session-${localSeq}`,
        transition: "lost",
        hostInstanceId: null,
        transportKind: "local-ws",
        at,
      });
      for (
        let attempt = 0;
        attempt < CONFIRMED_DEATH_REFUSAL_STREAK;
        attempt += 1
      ) {
        authority.engine.ingestEvidence(reporterId, incarnationId, {
          kind: "dial",
          hostId: LOCAL_HOST_ID,
          attemptId: `local-fail-${localSeq}-${attempt}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "local-ws",
          at,
        });
      }
    }

    return {
      controllable,
      queryClient,
      connectPool,
      publishFleetTarget,
      serveLocalHost,
      serveRemoteHost,
      loseLocalHost,
      setStartPageShown: (startPageShown: boolean) => {
        view.rerender(renderTree(startPageShown, false));
      },
      setRestoredChatShown: (restoredChatShown: boolean) => {
        view.rerender(renderTree(false, restoredChatShown));
      },
      probe: () => screen.getByTestId("pool-controller-probe"),
    };
  }

  function mountPoolProbe(options: {
    readonly initialStartPageShown: boolean;
    readonly deferRemoval: boolean;
  }) {
    return mountPoolScenario({
      ...options,
      withLandingComposer: false,
      onCommit: null,
    });
  }

  it("mounts the restored editor before any host or removal answer, and keeps it when selection moves", async () => {
    const scenario = await mountPoolScenario({
      initialStartPageShown: false,
      initialRestoredChatShown: true,
      deferRemoval: true,
      withLandingComposer: false,
      onCommit: null,
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-restored-editor-wait")).toBe(
        "true",
      );
    });
    expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("false");
    const editor = screen.getByRole("textbox", { name: "Restored draft" });
    fireEvent.change(editor, { target: { value: "unsent during startup" } });

    scenario.setRestoredChatShown(false);
    expect(scenario.probe().getAttribute("data-restored-editor-wait")).toBe(
      "true",
    );
    expect(screen.queryByRole("textbox", { name: "Restored draft" })).toBe(
      editor,
    );
    expect(editor).toHaveProperty("value", "unsent during startup");

    act(() => scenario.serveLocalHost());
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-restored-editor-wait")).toBe(
        "false",
      );
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
    });
    expect(screen.getByRole("textbox", { name: "Restored draft" })).toBe(
      editor,
    );
  });

  it("keeps the app ready when another computer takes over from the pool while this machine's host starts", async () => {
    const scenario = await mountPoolScenario({
      initialStartPageShown: false,
      deferRemoval: false,
      withLandingComposer: false,
      localStartPending: true,
      onCommit: null,
    });
    act(() => scenario.connectPool());
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-readiness")).toBe("ready");
    });

    act(() => scenario.serveRemoteHost());
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: "remote-serving-host",
      });
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      LOCAL_HOST_ID,
    );
    expect(scenario.probe().getAttribute("data-readiness")).toBe("ready");
  });

  it("Timing A: keeps startPageAwaitingHost armed when pool connects during local boot, clears when local host serves, and never re-arms on disconnect", async () => {
    const scenario = await mountPoolProbe({
      initialStartPageShown: true,
      deferRemoval: false,
    });

    act(() => {
      scenario.publishFleetTarget();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
    });
    expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("false");

    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    act(() => {
      scenario.serveLocalHost();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: LOCAL_HOST_ID,
      });
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    // Subsequent disconnect falls back to pool without re-arming the cold-start wait.
    act(() => {
      scenario.loseLocalHost();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("Timing B (pool before removalChecked): arms startPageAwaitingHost on the first pool-served frame before removalChecked settles, stays armed on removal=false, then clears on local serve and never re-arms", async () => {
    const commits: Array<{
      readonly awaitingHost: boolean;
      readonly hasBeenReady: boolean;
    }> = [];
    const scenario = await mountPoolScenario({
      initialStartPageShown: true,
      deferRemoval: true,
      withLandingComposer: false,
      onCommit: (awaitingHost, hasBeenReady) => {
        if (hasBeenReady) {
          commits.push({ awaitingHost, hasBeenReady });
        }
      },
    });

    await waitFor(() => {
      expect(scenario.controllable.removalCalls()).toBeGreaterThan(0);
    });
    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
    });
    // Every pool-served commit before removalChecked settles must already have
    // startPageAwaitingHost === true.
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.every((entry) => entry.awaitingHost)).toBe(true);
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    act(() => {
      scenario.controllable.resolveRemoval(false);
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
    });

    act(() => {
      scenario.serveLocalHost();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    act(() => {
      scenario.loseLocalHost();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("Timing B (pool before removalChecked, removedByUser=true): arms on the first pool-served frame, then settles to false once removal=true answers", async () => {
    const commits: Array<boolean> = [];
    const scenario = await mountPoolScenario({
      initialStartPageShown: true,
      deferRemoval: true,
      withLandingComposer: false,
      onCommit: (awaitingHost, hasBeenReady) => {
        if (hasBeenReady) {
          commits.push(awaitingHost);
        }
      },
    });

    await waitFor(() => {
      expect(scenario.controllable.removalCalls()).toBeGreaterThan(0);
    });
    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
    });
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.every(Boolean)).toBe(true);
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    act(() => {
      scenario.controllable.resolveRemoval(true);
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    act(() => {
      scenario.serveLocalHost();
      scenario.loseLocalHost();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("Timing B (pool before startPageShown): arms startPageAwaitingHost on the first pool-served frame before startPageShown flips true, stays armed on startPageShown=true, then settles on local serve", async () => {
    const commits: Array<boolean> = [];
    const scenario = await mountPoolScenario({
      initialStartPageShown: false,
      deferRemoval: false,
      withLandingComposer: false,
      onCommit: (awaitingHost, hasBeenReady) => {
        if (hasBeenReady) {
          commits.push(awaitingHost);
        }
      },
    });

    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
      expect(scenario.controllable.removalCalls()).toBeGreaterThan(0);
    });
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.every(Boolean)).toBe(true);
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    scenario.setStartPageShown(true);
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
    });

    act(() => {
      scenario.serveLocalHost();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    act(() => {
      scenario.loseLocalHost();
    });
    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("real LandingComposer under Timing B mounts the editor on frame 1 and keeps typing until local serve", async () => {
    let sawConnectComputerWhileAwaiting = false;
    const scenario = await mountPoolScenario({
      initialStartPageShown: false,
      deferRemoval: true,
      withLandingComposer: true,
      onCommit: () => {
        if (
          screen.queryByRole("button", { name: "Connect a computer" }) !== null
        ) {
          sawConnectComputerWhileAwaiting = true;
        }
      },
    });

    await waitFor(() => {
      expect(scenario.controllable.removalCalls()).toBeGreaterThan(0);
    });
    act(() => {
      scenario.connectPool();
    });

    const editor = await screen.findByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await waitFor(() => {
      expect(editor.getAttribute("contenteditable")).toBe("true");
    });
    expect(sawConnectComputerWhileAwaiting).toBe(false);
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    await userEvent.type(editor, "typed before removal");

    act(() => {
      scenario.controllable.resolveRemoval(false);
    });
    scenario.setStartPageShown(true);
    expect(sawConnectComputerWhileAwaiting).toBe(false);
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");

    await userEvent.type(editor, " and after");

    act(() => {
      scenario.serveLocalHost();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(editor.textContent).toContain("typed before removal and after");
    expect(sawConnectComputerWhileAwaiting).toBe(false);
  });

  it("keeps the same draft when removal settles on the pool before the local host answers", async () => {
    const scenario = await mountPoolScenario({
      initialStartPageShown: false,
      deferRemoval: true,
      withLandingComposer: true,
      onCommit: () => undefined,
    });

    await waitFor(() => {
      expect(scenario.controllable.removalCalls()).toBeGreaterThan(0);
    });
    act(() => {
      scenario.connectPool();
    });
    const editor = await screen.findByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await userEvent.type(editor, "keep this draft");
    act(() => {
      scenario.controllable.resolveRemoval(true);
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(editor.textContent).toContain("keep this draft");
  });

  it("clears and latches startPageAwaitingHost when the local host fails while the pool serves, and never re-arms", async () => {
    const scenario = await mountPoolProbe({
      initialStartPageShown: true,
      deferRemoval: false,
    });

    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
      expect(scenario.probe().getAttribute("data-has-been-ready")).toBe("true");
    });

    scenario.controllable.setEnsureFailure({
      code: "E_SPAWN_FAILED",
      message: "failed to spawn host",
    });
    await act(async () => {
      await scenario.queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.hostControllerStatus(
          scenario.controllable.management,
        ),
      });
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    scenario.controllable.setEnsureFailure(null);
    await act(async () => {
      await scenario.queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.hostControllerStatus(
          scenario.controllable.management,
        ),
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("clears and latches startPageAwaitingHost when the local host is removed while the pool serves, and never re-arms", async () => {
    const scenario = await mountPoolProbe({
      initialStartPageShown: true,
      deferRemoval: false,
    });

    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
    });

    scenario.controllable.setRemoved(true);
    await act(async () => {
      await scenario.queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.hostRemovalState(
          scenario.controllable.management,
        ),
      });
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });

    scenario.controllable.setRemoved(false);
    await act(async () => {
      await scenario.queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.hostRemovalState(
          scenario.controllable.management,
        ),
      });
    });
    expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
  });

  it("clears and latches startPageAwaitingHost when local host startup goes slow while the pool serves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const scenario = await mountPoolProbe({
      initialStartPageShown: true,
      deferRemoval: false,
    });

    act(() => {
      scenario.connectPool();
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("true");
      expect(scenario.probe().getAttribute("data-stage")).toBe("loading");
    });

    act(() => {
      vi.advanceTimersByTime(LOCAL_HOST_SLOW_START_THRESHOLD_MS + 50);
    });
    await waitFor(() => {
      expect(scenario.probe().getAttribute("data-stage")).toBe("slow");
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe("false");
    });
  });

  it.each([
    ["download", "false"],
    ["service-start", "true"],
  ])(
    "while the pool serves and this machine's host is at %s, the Start page's wait is %s",
    async (stage, awaiting) => {
      const scenario = await mountPoolProbe({
        initialStartPageShown: true,
        deferRemoval: false,
      });
      act(() => {
        scenario.connectPool();
      });
      await waitFor(() => {
        expect(scenario.probe().getAttribute("data-awaiting-host")).toBe(
          "true",
        );
      });

      scenario.controllable.setLaneStage(stage);
      await act(async () => {
        await scenario.queryClient.invalidateQueries({
          queryKey: runnerQueryKeys.hostControllerStatus(
            scenario.controllable.management,
          ),
        });
      });
      await waitFor(() => {
        expect(scenario.probe().getAttribute("data-lane-stage")).toBe(stage);
      });

      expect(scenario.probe().getAttribute("data-stage")).toBe("loading");
      expect(scenario.probe().getAttribute("data-awaiting-host")).toBe(
        awaiting,
      );
    },
  );

  it("recovers a closed pool session alongside local provisioning when managed-desktop retryProvisioning runs", async () => {
    const poolEntry = poolHostDirectoryEntry(POOL_URL);
    if (poolEntry === null) {
      throw new Error("poolHostDirectoryEntry returned null");
    }
    vi.spyOn(hostRpcRouting, "readProcessHostRpcTierPlan").mockReturnValue(
      hostRpcRouting.createHostRpcTierPlan(poolEntry),
    );
    const restoreValidation = installAuthValidationFetch();
    const controllable = createControllableManagement(false);
    let convergeCalls = 0;
    const management: IHostManagement = {
      ...controllable.management,
      convergeReady: () => {
        convergeCalls += 1;
        return Promise.resolve({
          kind: "ok" as const,
          value: { running: false, version: null },
        });
      },
    };
    const runnerHost = new PoolStartingRunnerHost(management);
    await runnerHost.tokenStore.signIn(
      { token: "pool-test-token", refreshToken: "pool-test-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
        mutations: { retry: false },
      },
    });
    let poolStatusRequests = 0;
    const messengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
      new MockHostMessenger<HostRpcRegistry>({
        registry: args.registry,
        requestId: () => "req-retry-pool",
        handlers: {
          "host.status": () => {
            poolStatusRequests += 1;
            return Promise.reject(new Error("pool closed"));
          },
        },
      });
    const remoteFetcher = () =>
      Promise.resolve({ kind: "hosts" as const, entries: [] });
    let capturedController: HostReadinessController | null = null;
    function CaptureController() {
      capturedController = useHostReadinessController();
      return <div data-testid="retry-probe" />;
    }

    cleanups.push(() => {
      queryClient.clear();
      restoreValidation();
    });

    render(
      <RunnerHostContext.Provider value={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            fallback={<div data-testid="provider-fallback" />}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={remoteFetcher}
          >
            <HostCompatibilityProvider>
              <HostReadinessControllerProvider
                onConfigureShell={() => undefined}
                onOpenSettings={() => undefined}
                startPageShown={false}
              >
                <CaptureController />
              </HostReadinessControllerProvider>
            </HostCompatibilityProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("retry-probe")).toBeTruthy();
      expect(capturedController).not.toBeNull();
    });
    // Initial runtime-start dial already ran once.
    expect(poolStatusRequests).toBe(1);

    act(() => {
      capturedController?.defaultHostPresentation.retryProvisioning();
    });
    await waitFor(() => {
      expect(convergeCalls).toBe(1);
    });
    expect(poolStatusRequests).toBe(2);
  });
});
