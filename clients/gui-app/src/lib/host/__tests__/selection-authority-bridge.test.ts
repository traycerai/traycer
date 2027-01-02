import { keylessSessionPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import {
  BufferedSelectionAuthorityClient,
  type SelectionAuthorityClientTransport,
} from "@traycer-clients/shared/host-selection/buffered-selection-authority-client";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { HOST_STANDING_BOUND_MS } from "@traycer/protocol/host-transport/remote/config";
import {
  defineVersionedRpcRegistry,
  HOST_STOPPING_FATAL_CODE,
} from "@traycer/protocol/framework/index";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  FakeRelayHost,
  emptyStreamRegistry,
} from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type { TransportEvidenceReporter } from "@traycer-clients/shared/host-selection/transport-evidence";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostFleetEntry,
  type HostLeaseSnapshot,
  type HostLossReason,
  type SelectionAuthorityClient,
  type SelectionChange,
  type SelectionReattachRequired,
  type SelectionRevisioned,
  type SelectionSubscription,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
  SelectionAuthorityEngineImpl,
  createIncrementingIncarnationIds,
  silentAuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  createInProcessSelectionAuthorityClient,
  inertLocalHostOutageSignal,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  createFakeAuthorityClock,
  fleetHost,
  type FakeAuthorityClock,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { isMobileApp, setMobileApp } from "@/lib/mobile-app";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { mountSelectionAuthorityBridge } from "@/lib/host/selection-authority-bridge";
import {
  subscribeFollowingSurfaceReset,
  type FollowingSurfaceResetListener,
} from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

/** Flushes the microtask queue enough times for the attach choreography to settle. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

/**
 * Record effective IDs in store notification order, including repeats.
 */
function subscribeEffectiveHostIdPushes(): {
  readonly calls: Array<string | null>;
  readonly unsubscribe: () => void;
} {
  const calls: Array<string | null> = [];
  const unsubscribe = useSelectionAuthorityStore.subscribe((state) => {
    calls.push(state.effectiveHostId);
  });
  return { calls, unsubscribe };
}

interface TestAuthority {
  readonly engine: SelectionAuthorityEngineImpl;
  readonly fleet: InMemoryHostFleetSource;
  readonly identity: InMemoryAuthorityIdentitySource;
  readonly client: SelectionAuthorityClient;
  readonly clock: FakeAuthorityClock;
  dispose(): void;
}

function buildAuthority(input: {
  readonly localHostId: string | null;
  readonly hosts: readonly HostFleetEntry[];
  readonly identityKey: string;
  readonly poolConfigured?: boolean;
}): TestAuthority {
  const fleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: input.localHostId,
    hosts: input.hosts,
  });
  const identity = new InMemoryAuthorityIdentitySource(input.identityKey);
  const clock = createFakeAuthorityClock(0);
  const engine = new SelectionAuthorityEngineImpl({
    fleet,
    identity,
    // Keep local provisionable. An unavailable ensure marks it dead and
    // changes the bridge input to no host or the remote.
    localHostEnsure: { ensureReady: () => Promise.resolve({ ok: true }) },
    localOutage: inertLocalHostOutageSignal,
    clock,
    newIncarnationId: createIncrementingIncarnationIds(),
    log: silentAuthorityLog,
    poolConfigured: input.poolConfigured ?? false,
  });
  const client = createInProcessSelectionAuthorityClient(
    engine,
    silentAuthorityLog,
  );
  return {
    engine,
    fleet,
    identity,
    client,
    clock,
    dispose: () => {
      client.dispose();
      engine.dispose();
    },
  };
}

async function startKernel(
  client: SelectionAuthorityClient,
): Promise<SelectionEvidenceKernel> {
  const kernel = new SelectionEvidenceKernel({
    client,
    now: () => 0,
    log: silentAuthorityLog,
  });
  await kernel.start();
  return kernel;
}

/** Feeds `CONFIRMED_DEATH_REFUSAL_STREAK` refusals from a second, synthetic window. */
function killHost(engine: SelectionAuthorityEngineImpl, hostId: string): void {
  const seq = engine.allocateAttachSeq("other-window");
  const attach = engine.attach("other-window", {
    attachSeq: seq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attach.ok) throw new Error("expected the synthetic window to attach");
  for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
    engine.ingestEvidence("other-window", attach.incarnationId, {
      kind: "dial",
      hostId,
      attemptId: `kill-${i}`,
      outcome: "confirmed-refusal",
      absentParkId: null,
      transportKind: "remote-relay",
      at: i,
    });
  }
}

const relayRegistry = defineVersionedRpcRegistry({});

function makeReturnRelay(kernel: SelectionEvidenceKernel): {
  relay: FakeRelayHost;
  session: RemoteSession<typeof relayRegistry, typeof emptyStreamRegistry>;
} {
  const relay = new FakeRelayHost();
  let nextId = 0;
  const evidence: TransportEvidenceReporter = {
    reportDialSuccess: (...args) => kernel.reportDialSuccess(...args),
    sessionEstablished: (...args) => kernel.sessionEstablished(...args),
    sessionLost: (...args) => kernel.sessionLost(...args),
    reportDialRefusal: (...args) => kernel.reportDialRefusal(...args),
    reportDialHostAbsent: (...args) => kernel.reportDialHostAbsent(...args),
    reportHostAbsenceEnded: (...args) => kernel.reportHostAbsenceEnded(...args),
    reportDialTimeout: (...args) => kernel.reportDialTimeout(...args),
    reportDialIndeterminate: (...args) =>
      kernel.reportDialIndeterminate(...args),
    reportCompatVerdict: (input) => kernel.reportCompatVerdict(input),
    reportRestartIntent: (...args) => kernel.reportRestartIntent(...args),
    reportFinalStop: (...args) => kernel.reportFinalStop(...args),
  };
  const session = new RemoteSession({
    hostId: "host-1",
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok",
        grant: { grant: "fake-grant", expiresInSeconds: 300 },
      }),
    releasedSignOn: null,
    hostToken: () => "fake-host-token",
    auth: null,
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry: relayRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `request-${++nextId}`,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
    evidence,
  });
  return { relay, session };
}

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  useSelectionAuthorityStore.getState().reset();
});

describe("mountSelectionAuthorityBridge", () => {
  it("uses the effective computer when legacy attach and fleet events omit serving fields", async () => {
    const selectionListeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const legacyAttach = {
      ok: true,
      incarnationId: "inc-desktop-1.5.4",
      snapshot: {
        contractVersion: 1,
        revision: 4,
        targetHostId: "host-legacy",
        effectiveHostId: "host-legacy",
        leases: [],
      },
    };
    const client = {
      attach: vi.fn().mockResolvedValue(legacyAttach),
      reportEvidence: vi.fn().mockResolvedValue(undefined),
      onSelectionChanged: vi.fn(
        (listener: (event: SelectionRevisioned<SelectionChange>) => void) => {
          selectionListeners.push(listener);
          return { dispose: () => undefined };
        },
      ),
      onLeasesChanged: vi.fn(() => ({ dispose: () => undefined })),
      onReattachRequired: vi.fn(() => ({ dispose: () => undefined })),
    } satisfies SelectionAuthorityClient;
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();
    const bridge = mountSelectionAuthorityBridge({
      client,
      kernel,
      hostVersionOf: () => null,
    });
    const host = remoteEntry("host-legacy", null);

    expect(client.attach).toHaveBeenCalledWith(
      SELECTION_AUTHORITY_CONTRACT_VERSION,
      [],
    );
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "host-legacy",
    });
    expect(kernel.snapshot().noPeerPresentation).toBeNull();
    expect(
      readHostServingDecision((hostId) =>
        hostId === host.hostId ? host : null,
      ).servingPeer,
    ).toBe(host);

    const fleetEvent = {
      revision: 5,
      change: {
        targetHostId: null,
        effectiveHostId: null,
        previousEffectiveHostId: "host-legacy",
        cause: "fleet-shift",
      },
    };
    for (const listener of selectionListeners) {
      Reflect.apply(listener, undefined, [fleetEvent]);
    }
    expect(
      readHostServingDecision((hostId) =>
        hostId === host.hostId ? host : null,
      ).servingPeer,
    ).toBeNull();
    expect(kernel.snapshot()).toMatchObject({
      effectiveHostId: null,
      servingPeer: null,
      noPeerPresentation: null,
    });

    const nextHost = remoteEntry("host-next", null);
    const nextFleetEvent = {
      revision: 6,
      change: {
        targetHostId: null,
        effectiveHostId: nextHost.hostId,
        previousEffectiveHostId: null,
        cause: "fleet-shift",
      },
    };
    for (const listener of selectionListeners) {
      Reflect.apply(listener, undefined, [nextFleetEvent]);
    }
    expect(
      readHostServingDecision((hostId) =>
        hostId === nextHost.hostId ? nextHost : null,
      ).servingPeer,
    ).toBe(nextHost);
    expect(kernel.snapshot().noPeerPresentation).toBeNull();

    bridge.dispose();
    kernel.dispose();
  });

  it("(a) pushes a kernel snapshot's effectiveHostId into the store", async () => {
    const authority = buildAuthority({
      localHostId: "L",
      hosts: [
        {
          hostId: "L",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      identityKey: "acct-1",
    });
    const kernel = await startKernel(authority.client);
    expect(kernel.snapshot().effectiveHostId).toBe("L");
    const pushes = subscribeEffectiveHostIdPushes();
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });

    // Kernel already started; the opening bind is subscribe-time
    // apply(kernel.snapshot()), not a later change event.
    expect(pushes.calls.length).toBe(1);
    expect(pushes.calls.at(-1)).toBe("L");
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    expect(useSelectionAuthorityStore.getState().attached).toBe(true);
    await flushMicrotasks();
    expect(pushes.calls.length).toBe(1);

    pushes.unsubscribe();
    bridge.dispose();
    kernel.dispose();
    authority.dispose();
  });

  it("publishes failover and recovery before notifying following surfaces and ignores an unrelated fleet change", async () => {
    const hosts = [fleetHost("L", "local"), fleetHost("R", "remote")];
    const authority = buildAuthority({
      localHostId: "L",
      hosts,
      identityKey: "acct-1",
    });
    const kernel = await startKernel(authority.client);
    let directoryVersion = "2.0.0";
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: (hostId) => (hostId === "L" ? directoryVersion : null),
    });
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const observed: Array<{
      previousEffectiveHostId: string | null;
      nextEffectiveHostId: string | null;
      atNotification: string | null;
    }> = [];
    const unsubscribe = subscribeFollowingSurfaceReset((event) => {
      observed.push({
        ...event,
        atNotification: useSelectionAuthorityStore.getState().effectiveHostId,
      });
    });
    onTestFinished(() => {
      unsubscribe();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    kernel.sessionEstablished("R", "remote-ready", "remote-relay", null);
    kernel.sessionEstablished("L", "local-first", "local-ws", null);
    kernel.sessionLost("L", "local-first", "local-ws");
    // An update starts another version before the app gives the host up.
    directoryVersion = "2.0.1";
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("R");
    expect(observed).toEqual([
      {
        previousEffectiveHostId: "L",
        nextEffectiveHostId: "R",
        atNotification: "R",
      },
    ]);
    expect(trackSpy).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.HostFailover,
      { reason: "connection_lost", host_version: "2.0.0" },
    );

    trackSpy.mockClear();
    kernel.sessionEstablished("L", "local-ready", "local-ws", null);
    authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    expect(observed.at(-1)).toEqual({
      previousEffectiveHostId: "R",
      nextEffectiveHostId: "L",
      atNotification: "L",
    });
    expect(trackSpy).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.HostRecovered,
      { host_version: "2.0.1" },
    );

    trackSpy.mockClear();
    authority.fleet.publish(0, "L", [...hosts, fleetHost("C", "remote")]);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    expect(observed).toHaveLength(2);
    expect(trackSpy).not.toHaveBeenCalled();
  });

  it("(d) an event whose effectiveHostId equals its previousEffectiveHostId narrates nothing, even when its cause is failover/recovery", async () => {
    // SelectionChange permits equal IDs even on failover or recovery. The
    // engine compares the whole selection, including the serving peer. Use
    // a fake client to isolate the equal-ID guard for both notifications.
    const selectionListeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const NO_SUB: SelectionSubscription = { dispose: () => undefined };
    const fakeClient: SelectionAuthorityClient = {
      attach: () =>
        Promise.resolve({
          ok: true,
          incarnationId: "inc-1",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 0,
            targetHostId: null,
            effectiveHostId: null,
            servingPeer: null,
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: (listener) => {
        selectionListeners.push(listener);
        return NO_SUB;
      },
      onLeasesChanged: () => NO_SUB,
      onReattachRequired: () => NO_SUB,
    };
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const g4Events: unknown[] = [];
    const unsubscribeG4 = subscribeFollowingSurfaceReset((event) => {
      g4Events.push(event);
    });
    const kernel = await startKernel(fakeClient);
    const bridge = mountSelectionAuthorityBridge({
      client: fakeClient,
      kernel,
      hostVersionOf: () => null,
    });
    expect(selectionListeners.length).toBeGreaterThanOrEqual(2);
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of selectionListeners) listener(event);
    };

    // The local target changed while no computer was available. This does
    // not change effective service or narrate a failover.
    emit({
      revision: 5,
      change: {
        targetHostId: "H",
        effectiveHostId: null,
        servingPeer: null,
        previousServingPeer: null,
        noPeerPresentation: null,
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });
    expect(g4Events.length).toBe(0);
    expect(trackSpy).not.toHaveBeenCalled();

    // An applied null->H arrival resets surfaces, but it is not itself proof
    // of recovery from an earlier effective host.
    emit({
      revision: 6,
      change: {
        targetHostId: "H",
        effectiveHostId: "H",
        servingPeer: { kind: "computer", hostId: "H" },
        previousServingPeer: null,
        noPeerPresentation: null,
        previousEffectiveHostId: null,
        cause: "fleet-shift",
      },
    });
    expect(g4Events).toEqual([
      { previousEffectiveHostId: null, nextEffectiveHostId: "H" },
    ]);
    expect(trackSpy).not.toHaveBeenCalled();
    emit({
      revision: 7,
      change: {
        targetHostId: "H",
        effectiveHostId: "H",
        servingPeer: { kind: "computer", hostId: "H" },
        previousServingPeer: { kind: "computer", hostId: "H" },
        noPeerPresentation: null,
        previousEffectiveHostId: "H",
        cause: "recovery",
      },
    });
    expect(g4Events).toHaveLength(1);
    expect(trackSpy).not.toHaveBeenCalled();

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
  });

  it("resets surfaces when a reattach snapshot changes service from pool to B", async () => {
    const reattachListeners: Array<(event: SelectionReattachRequired) => void> =
      [];
    let attachCount = 0;
    const noSub: SelectionSubscription = { dispose: () => undefined };
    const snapshot = (
      servingPeer: SelectionRevisioned<SelectionChange>["change"]["servingPeer"],
    ) => ({
      contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      revision: attachCount,
      targetHostId: "B",
      effectiveHostId: "B",
      servingPeer,
      noPeerPresentation: null,
      leases: [],
    });
    const client: SelectionAuthorityClient = {
      attach: () => {
        attachCount += 1;
        return Promise.resolve({
          ok: true,
          incarnationId: `reattach-${attachCount}`,
          snapshot: snapshot(
            attachCount === 1
              ? { kind: "pool" }
              : { kind: "computer", hostId: "B" },
          ),
        });
      },
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: () => noSub,
      onLeasesChanged: () => noSub,
      onReattachRequired: (listener) => {
        reattachListeners.push(listener);
        return noSub;
      },
    };
    const kernel = await startKernel(client);
    const bridge = mountSelectionAuthorityBridge({
      client,
      kernel,
      hostVersionOf: () => null,
    });
    const resets: Array<Parameters<FollowingSurfaceResetListener>[0]> = [];
    const unsubscribe = subscribeFollowingSurfaceReset((event) =>
      resets.push(event),
    );
    onTestFinished(() => {
      unsubscribe();
      bridge.dispose();
      kernel.dispose();
    });
    expect(kernel.snapshot().servingPeer).toEqual({ kind: "pool" });
    for (const listener of reattachListeners) listener({ revision: 2 });
    await flushMicrotasks();
    expect(kernel.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "B",
    });
    expect(resets).toEqual([
      { previousEffectiveHostId: null, nextEffectiveHostId: "B" },
    ]);
  });

  it("tracks no recovery for a computer that no failover gave up", async () => {
    const listeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const noSub: SelectionSubscription = { dispose: () => undefined };
    const client: SelectionAuthorityClient = {
      attach: () =>
        Promise.resolve({
          ok: true,
          incarnationId: "inc-fleet-recovery",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 4,
            targetHostId: "B",
            effectiveHostId: "B",
            servingPeer: { kind: "computer", hostId: "B" },
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: (listener) => {
        listeners.push(listener);
        return noSub;
      },
      onLeasesChanged: () => noSub,
      onReattachRequired: () => noSub,
    };
    const toastSpy = vi.spyOn(toast, "info");
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const kernel = await startKernel(client);
    const bridge = mountSelectionAuthorityBridge({
      client,
      kernel,
      hostVersionOf: () => null,
    });
    onTestFinished(() => {
      bridge.dispose();
      kernel.dispose();
    });
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of listeners) listener(event);
    };

    emit({
      revision: 5,
      change: {
        targetHostId: "C",
        previousEffectiveHostId: "B",
        effectiveHostId: "B",
        previousServingPeer: { kind: "computer", hostId: "B" },
        servingPeer: { kind: "computer", hostId: "C" },
        noPeerPresentation: null,
        cause: "fleet-shift",
      },
    });
    expect(trackSpy).not.toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalled();

    emit({
      revision: 6,
      change: {
        targetHostId: "C",
        previousEffectiveHostId: "B",
        effectiveHostId: "C",
        previousServingPeer: { kind: "computer", hostId: "C" },
        servingPeer: { kind: "computer", hostId: "C" },
        noPeerPresentation: null,
        cause: "recovery",
      },
    });
    expect(toastSpy).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
  });

  /**
   * A bridge over a client the test drives, on a computer `L` it never proved.
   * `L` is this computer when it is the target.
   */
  async function drivenBridge(
    hostVersionOf: (hostId: string) => string | null,
    targetHostId: string,
  ): Promise<{
    readonly tracked: () => readonly unknown[];
    readonly lose: (reason: HostLossReason | undefined) => void;
    readonly select: (accountId: string) => void;
    readonly selectWithLateEvent: () => void;
    readonly lease: (status: "connecting" | "ready") => void;
  }> {
    const selectionListeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const leaseListeners: Array<
      (event: SelectionRevisioned<readonly HostLeaseSnapshot[]>) => void
    > = [];
    const noSub: SelectionSubscription = { dispose: () => undefined };
    const client: SelectionAuthorityClient = {
      attach: () =>
        Promise.resolve({
          ok: true,
          incarnationId: "inc-driven",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 0,
            targetHostId,
            effectiveHostId: "L",
            servingPeer: { kind: "computer", hostId: "L" },
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: (listener) => {
        selectionListeners.push(listener);
        return noSub;
      },
      onLeasesChanged: (listener) => {
        leaseListeners.push(listener);
        return noSub;
      },
      onReattachRequired: () => noSub,
    };
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const kernel = await startKernel(client);
    const bridge = mountSelectionAuthorityBridge({
      client,
      kernel,
      hostVersionOf,
    });
    onTestFinished(() => {
      bridge.dispose();
      kernel.dispose();
    });
    let revision = 0;
    const lost = (
      reason: HostLossReason | undefined,
    ): SelectionRevisioned<SelectionChange> => ({
      revision: (revision += 1),
      change: {
        targetHostId,
        previousEffectiveHostId: "L",
        effectiveHostId: null,
        servingPeer: null,
        previousServingPeer: null,
        noPeerPresentation: null,
        cause: "failover",
        previousEffectiveLoss: reason,
      },
    });
    const selected = (
      accountId: string,
    ): SelectionRevisioned<SelectionChange> => ({
      revision: (revision += 1),
      change: {
        targetHostId,
        previousEffectiveHostId: null,
        effectiveHostId: "L",
        servingPeer: { kind: "computer", hostId: "L" },
        previousServingPeer: null,
        noPeerPresentation: null,
        cause: "recovery",
        fleetMembership: { accountId, complete: true, hostIds: ["L"] },
      },
    });
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of selectionListeners) listener(event);
    };
    const lease = (status: "connecting" | "ready"): void => {
      revision += 1;
      for (const listener of leaseListeners) {
        listener({ revision, change: [{ hostId: "L", status, dead: null }] });
      }
    };
    return {
      tracked: () => trackSpy.mock.calls,
      lose: (reason) => emit(lost(reason)),
      select: (accountId) => emit(selected(accountId)),
      selectWithLateEvent: () => {
        // The kernel listens first. It has the loss and the return before the
        // bridge gets the event that says why.
        const [kernelListener, bridgeListener] = selectionListeners;
        const loss = lost("host_stopped");
        kernelListener(loss);
        kernelListener(selected("acct-1"));
        bridgeListener(loss);
      },
      lease,
    };
  }

  it("tracks a recovery only once the lost computer is ready, not each time it is selected again", async () => {
    const { tracked, lose, select, lease } = await drivenBridge(
      () => "/Users/someone/build",
      "L",
    );

    // The computer can't start: the app selects it at every try.
    select("acct-1");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      lose("local_start_failed");
      lease("connecting");
      select("acct-1");
    }
    const failover = [
      AnalyticsEvent.HostFailover,
      { reason: "local_start_failed", host_version: "other" },
    ];
    expect(tracked()).toEqual([failover, failover, failover]);

    lease("ready");
    lease("connecting");
    lease("ready");
    expect(tracked().slice(3)).toEqual([
      [AnalyticsEvent.HostRecovered, { host_version: "other" }],
    ]);
  });

  it("tracks a recovery that came before the event of its failover", async () => {
    const { tracked, selectWithLateEvent, lease } = await drivenBridge(
      () => "2.0.0",
      "L",
    );
    lease("ready");

    selectWithLateEvent();

    expect(tracked()).toEqual([
      [
        AnalyticsEvent.HostFailover,
        { reason: "host_stopped", host_version: "2.0.0" },
      ],
      [AnalyticsEvent.HostRecovered, { host_version: "2.0.0" }],
    ]);
  });

  it.each([
    ["after its connection dropped", true],
    ["in one step", false],
  ])(
    "names the version the directory learned while the computer served, lost %s",
    async (_name, leaseFirst) => {
      let directoryVersion = "1.0.0";
      const { tracked, lose, lease } = await drivenBridge(
        () => directoryVersion,
        "this-computer",
      );
      lease("ready");
      // Another computer's row follows its update up to a minute later.
      directoryVersion = "2.0.0";
      if (leaseFirst) lease("connecting");
      lose("connection_lost");

      expect(tracked()).toEqual([
        [
          AnalyticsEvent.HostFailover,
          { reason: "connection_lost", host_version: "2.0.0" },
        ],
      ]);
    },
  );

  it("names no version when the directory still has the one that served the app before the refusal", async () => {
    const { tracked, lose, lease } = await drivenBridge(
      () => "1.5.4",
      "this-computer",
    );
    lease("ready");
    lease("connecting");

    lose("version_refused");

    expect(tracked()).toEqual([
      [
        AnalyticsEvent.HostFailover,
        { reason: "version_refused", host_version: "unknown" },
      ],
    ]);
  });

  it("names the version that refused the app, not the one it replaced", async () => {
    let directoryVersion = "1.5.4";
    const { tracked, lose, lease } = await drivenBridge(
      () => directoryVersion,
      "this-computer",
    );
    lease("ready");
    lease("connecting");
    directoryVersion = "2.0.0";

    lose("version_refused");

    expect(tracked()).toEqual([
      [
        AnalyticsEvent.HostFailover,
        { reason: "version_refused", host_version: "2.0.0" },
      ],
    ]);
  });

  it("names the version of this computer's host that is ready and then refuses the app", async () => {
    const { tracked, lose, lease } = await drivenBridge(() => "2.0.0", "L");
    // The session opens before the host answers that it refuses this app.
    lease("ready");
    lease("connecting");

    lose("version_refused");

    expect(tracked()).toEqual([
      [
        AnalyticsEvent.HostFailover,
        { reason: "version_refused", host_version: "2.0.0" },
      ],
    ]);
  });

  it("keeps the version this computer's host was ready with", async () => {
    let directoryVersion = "2.0.0";
    const { tracked, lose, lease } = await drivenBridge(
      () => directoryVersion,
      "L",
    );
    lease("ready");
    // Without the running host's own record, the row has the registry's.
    directoryVersion = "1.0.0";
    lease("ready");
    lease("connecting");
    lose("connection_lost");

    expect(tracked()).toEqual([
      [
        AnalyticsEvent.HostFailover,
        { reason: "connection_lost", host_version: "2.0.0" },
      ],
    ]);
  });

  it("sends a failover without a reason, from an older main process, as other", async () => {
    const { tracked, lose } = await drivenBridge(() => "2.0.0", "L");
    lose(undefined);
    expect(tracked()).toEqual([
      [AnalyticsEvent.HostFailover, { reason: "other", host_version: "2.0.0" }],
    ]);
  });

  it.each([
    ["was only replaced", "replaced", "acct-1"],
    ["was lost under another account", "host_stopped", "acct-2"],
  ] as const)(
    "tracks no recovery for a computer that %s",
    async (_name, reason, returnsUnder) => {
      const { tracked, lose, select, lease } = await drivenBridge(
        () => null,
        "L",
      );
      select("acct-1");
      lose(reason);
      select(returnsUnder);
      lease("ready");

      expect(tracked()).toEqual([
        [AnalyticsEvent.HostFailover, { reason, host_version: "unknown" }],
      ]);
    },
  );

  it("(e) a replayed/stale revision is tracked at most once", async () => {
    // A real engine never redelivers a revision. Deliver the same event
    // to both the kernel and the bridge's analytics subscription.
    const selectionListeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const NO_SUB: SelectionSubscription = { dispose: () => undefined };
    const fakeClient: SelectionAuthorityClient = {
      attach: () =>
        Promise.resolve({
          ok: true,
          incarnationId: "inc-1",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 0,
            targetHostId: null,
            effectiveHostId: null,
            servingPeer: null,
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: (listener) => {
        selectionListeners.push(listener);
        return NO_SUB;
      },
      onLeasesChanged: () => NO_SUB,
      onReattachRequired: () => NO_SUB,
    };
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const g4Events: unknown[] = [];
    const unsubscribeG4 = subscribeFollowingSurfaceReset((event) => {
      g4Events.push(event);
    });
    const kernel = await startKernel(fakeClient);
    const bridge = mountSelectionAuthorityBridge({
      client: fakeClient,
      kernel,
      hostVersionOf: () => null,
    });
    expect(selectionListeners.length).toBe(2);
    const change: SelectionChange = {
      targetHostId: "H",
      effectiveHostId: "H",
      servingPeer: { kind: "computer", hostId: "H" },
      previousServingPeer: null,
      noPeerPresentation: null,
      previousEffectiveHostId: "G",
      previousEffectiveLoss: "host_stopped",
      cause: "failover",
    };
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of selectionListeners) listener(event);
    };
    emit({ revision: 5, change });
    expect(g4Events.length).toBe(1);
    // The SAME revision, replayed: must not be tracked again.
    emit({ revision: 5, change });
    expect(g4Events.length).toBe(1);
    // A LOWER (stale/reordered) revision: must not be tracked either.
    emit({ revision: 3, change });
    expect(g4Events.length).toBe(1);
    expect(trackSpy).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.HostFailover,
      { reason: "host_stopped", host_version: "unknown" },
    );

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
  });

  it.each([
    ["desktop, pool serving", true, false],
    ["desktop, no pool", false, false],
    ["mobile, pool serving", true, true],
    ["mobile, no pool", false, true],
  ] as const)(
    "updates the serving state silently on failover (%s)",
    async (_label, poolConfigured, mobile) => {
      const original = isMobileApp();
      setMobileApp(mobile);
      onTestFinished(() => setMobileApp(original));
      const authority = buildAuthority({
        hosts: [
          {
            hostId: "target",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
          {
            hostId: "z-candidate",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        localHostId: null,
        identityKey: "acct-pool-tracking",
        poolConfigured,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountSelectionAuthorityBridge({
        client: authority.client,
        kernel,
        hostVersionOf: () => null,
      });
      const toastSpy = vi.spyOn(toast, "info");
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      const onReset = vi.fn<FollowingSurfaceResetListener>();
      const unsubscribeResets = subscribeFollowingSurfaceReset(onReset);
      const selectionEvents: SelectionRevisioned<SelectionChange>[] = [];
      const eventSubscription = authority.client.onSelectionChanged((event) => {
        selectionEvents.push(event);
      });
      onTestFinished(() => {
        eventSubscription.dispose();
        unsubscribeResets();
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      });

      if (poolConfigured) {
        await authority.client.reportEvidence({
          kind: "session",
          hostId: POOL_HOST_ID,
          sessionId: "pool-serving",
          transition: "established",
          transportKind: "pool-direct",
          at: 0,
        });
      }
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
        "target",
      );
      expect(authority.engine.snapshot().servingPeer).toEqual(
        poolConfigured
          ? { kind: "pool" }
          : { kind: "computer", hostId: "target" },
      );

      selectionEvents.length = 0;
      onReset.mockClear();
      killHost(authority.engine, "target");

      const failoverEvent = selectionEvents.find(
        (event) => event.change.cause === "failover",
      );
      expect(failoverEvent?.change).toMatchObject({
        previousEffectiveHostId: "target",
        effectiveHostId: "z-candidate",
        cause: "failover",
        servingPeer: poolConfigured
          ? { kind: "pool" }
          : { kind: "computer", hostId: "z-candidate" },
      });
      expect(authority.engine.snapshot().leases).toContainEqual({
        hostId: "z-candidate",
        status: "connecting",
        dead: null,
      });
      expect(toastSpy).not.toHaveBeenCalled();
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HostFailover, {
        reason: "connections_refused",
        host_version: "unknown",
      });
      if (poolConfigured) {
        expect(onReset).not.toHaveBeenCalled();
      } else {
        expect(onReset).toHaveBeenCalledExactlyOnceWith({
          previousEffectiveHostId: "target",
          nextEffectiveHostId: "z-candidate",
        });
      }
    },
  );

  it.each([
    ["desktop", false],
    ["mobile", true],
  ] as const)(
    "recovers to the local target silently on %s",
    async (_shell, mobile) => {
      const original = isMobileApp();
      setMobileApp(mobile);
      onTestFinished(() => setMobileApp(original));
      const authority = buildAuthority({
        hosts: [fleetHost("target", "local"), fleetHost("candidate", "remote")],
        localHostId: "target",
        identityKey: "acct-pool-recovery",
        poolConfigured: true,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountSelectionAuthorityBridge({
        client: authority.client,
        kernel,
        hostVersionOf: () => null,
      });
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      const toastSpy = vi.spyOn(toast, "info");
      const selectionEvents: SelectionRevisioned<SelectionChange>[] = [];
      const eventSubscription = authority.client.onSelectionChanged((event) => {
        selectionEvents.push(event);
      });
      onTestFinished(() => {
        eventSubscription.dispose();
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      });
      await authority.client.reportEvidence({
        kind: "session",
        hostId: POOL_HOST_ID,
        sessionId: "pool-serving",
        transition: "established",
        transportKind: "pool-direct",
        at: 0,
      });
      kernel.sessionEstablished("target", "local-first", "local-ws", null);
      kernel.sessionLost("target", "local-first", "local-ws");
      authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });

      await authority.client.reportEvidence({
        kind: "session",
        hostId: "target",
        sessionId: "target-recovered",
        transition: "established",
        transportKind: "local-ws",
        at: 0,
      });
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);

      const returnEvent = selectionEvents.find(
        (event) =>
          event.change.previousEffectiveHostId === "candidate" &&
          event.change.effectiveHostId === "target",
      );
      expect(returnEvent?.change).toMatchObject({
        previousEffectiveHostId: "candidate",
        effectiveHostId: "target",
        cause: "recovery",
        servingPeer: { kind: "computer", hostId: "target" },
      });
      expect(authority.engine.snapshot().leases).toContainEqual({
        hostId: "target",
        status: "ready",
        dead: null,
      });
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HostRecovered, {
        host_version: "unknown",
      });
      expect(toastSpy).not.toHaveBeenCalled();
    },
  );

  it.each(["unannounced", "managed-stop"])(
    "returns after stability to a computer whose session the window held through a %s long outage",
    async (mode) => {
      vi.useFakeTimers({
        toFake: [
          "Date",
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
        ],
      });
      const authority = buildAuthority({
        localHostId: null,
        hosts: [
          {
            hostId: "host-1",
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
        identityKey: "long-outage",
        poolConfigured: true,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountSelectionAuthorityBridge({
        client: authority.client,
        kernel,
        hostVersionOf: () => null,
      });
      const toastSpy = vi.spyOn(toast, "info");
      const { relay, session } = makeReturnRelay(kernel);
      relay.openAckHostInstanceId = "old-instance";
      const identity = {
        ...keylessSessionPq,
        hostId: "host-1",
        userId: "long-outage",
        hostPublicKey: "11".repeat(32),
        relayAttachUrl: "wss://relay.test/attach",
        authRecovery: "revalidate" as const,
        authEpoch: "lease",
        openAuth: "session-grant-or-sign-in" as const,
        localGeneration: "",
        context: null,
      };
      // Stands in for the return watch's reference on the departed computer.
      const view = acquireRemoteSession(
        identity,
        { proactiveWakeEligible: true },
        () => session,
      );
      let closeOther: (() => void) | null = null;
      try {
        kernel.sessionEstablished(
          POOL_HOST_ID,
          "pool",
          "pool-direct",
          undefined,
        );
        await new Promise<void>((resolve) => {
          const off = session.subscribeAvailabilityRecovered(() => {
            off();
            resolve();
          });
          session.start();
        });
        expect(authority.engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "host-1",
        });
        if (mode === "managed-stop") {
          relay.hostAvailable = false;
          const stopped = new Promise<void>((resolve) => {
            const off = session.subscribeReadinessLost(() => {
              off();
              resolve();
            });
          });
          await relay.sendSessionFatal({
            code: HOST_STOPPING_FATAL_CODE,
            reason: "The host is shutting down",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
            finalStop: { hostInstanceId: "old-instance" },
          });
          await stopped;
          await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(2), {
            timeout: 5_000,
          });
          relay.openAckHostInstanceId = "new-instance";
        } else {
          relay.hostAvailable = false;
          relay.sendHostAttachment("host_detached");
        }
        authority.clock.advance(90_000);
        expect(authority.engine.snapshot().servingPeer).toEqual({
          kind: "pool",
        });
        expect(kernel.snapshot().departedHostIds).toContain("host-1");
        const other = buildAuthority({
          localHostId: null,
          hosts: [
            {
              hostId: "host-1",
              kind: "remote",
              teamOwned: false,
              route: "relay",
            },
          ],
          identityKey: "opened-during-outage",
          poolConfigured: true,
        });
        const otherKernel = await startKernel(other.client);
        vi.resetModules();
        const { mountSelectionAuthorityBridge: mountOtherBridge } =
          await import("@/lib/host/selection-authority-bridge");
        const { useSelectionAuthorityStore: otherStore } =
          // The second renderer is an isolated module graph; this store is read only.
          // eslint-disable-next-line selection-test/no-store-write
          await import("@/stores/host/selection-authority-store");
        const { toast: otherToast } = await import("sonner");
        const otherNotice = vi.spyOn(otherToast, "info");
        const otherBridge = mountOtherBridge({
          client: other.client,
          kernel: otherKernel,
          hostVersionOf: () => null,
        });
        closeOther = () => {
          otherBridge.dispose();
          otherKernel.dispose();
          other.dispose();
        };
        otherKernel.sessionEstablished(
          POOL_HOST_ID,
          "other-pool",
          "pool-direct",
          undefined,
        );
        expect(otherStore.getState().servingPeer).toEqual({ kind: "pool" });
        expect(otherKernel.snapshot().departedHostIds ?? []).toEqual([]);
        otherNotice.mockClear();
        toastSpy.mockClear();
        await vi.advanceTimersByTimeAsync(HOST_STANDING_BOUND_MS + 60_000);
        authority.clock.advance(HOST_STANDING_BOUND_MS + 60_000);
        expect(session.isClosed()).toBe(false);
        relay.hostAvailable = true;
        let recovered = false;
        const returned = new Promise<void>((resolve) => {
          const off = session.subscribeAvailabilityRecovered(() => {
            off();
            recovered = true;
            resolve();
          });
        });
        // The standing watchdog may have the session mid-redial, and that
        // redial can recover it alone. A poll left running would go on into the
        // next file and move that file's fake clock.
        await vi.waitFor(
          () => {
            if (!recovered) relay.sendHostAttachment("host_attached");
          },
          { timeout: 5_000 },
        );
        await returned;
        expect(authority.engine.snapshot().servingPeer).toEqual({
          kind: "pool",
        });
        expect(toastSpy).not.toHaveBeenCalled();
        authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
        expect(authority.engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "host-1",
        });
        expect(toastSpy).not.toHaveBeenCalled();
        other.clock.advance(
          HOST_STANDING_BOUND_MS + 60_000 + RETURN_TO_TARGET_STABILITY_MS,
        );
        expect(otherStore.getState().servingPeer).toEqual({ kind: "pool" });
        expect(otherKernel.snapshot().departedHostIds ?? []).toEqual([]);
        expect(otherNotice).not.toHaveBeenCalled();
      } finally {
        closeOther?.();
        view.close();
        retireAllRemoteSessions();
        session.close();
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("returns to a registered computer after another computer serves", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-b", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-c", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "offline-fallback-after-departure",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });
    const toastSpy = vi.spyOn(toast, "info");
    const { relay, session } = makeReturnRelay(kernel);
    relay.openAckHostInstanceId = "instance-a";
    try {
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
      kernel.sessionEstablished("host-b", "b-ready", "remote-relay", null);
      killHost(authority.engine, "host-c");
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      expect(
        authority.engine
          .snapshot()
          .leases.find((lease) => lease.hostId === "host-c")?.status,
      ).toBe("dead");
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-b",
      });
      expect(kernel.snapshot().departedHostIds).toContain("host-1");
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        relay.sendHostAttachment("host_attached");
      });
      expect(
        authority.engine
          .snapshot()
          .leases.find((lease) => lease.hostId === "host-1")?.status,
      ).toBe("ready");
      toastSpy.mockClear();
      expect(authority.engine.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-b" },
      });
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-b",
      });
      authority.clock.advance(1);
      expect(authority.engine.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-1" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("keeps implicit ready local priority after a relay return", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "acct-real-relay-local-priority",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });
    const toastSpy = vi.spyOn(toast, "info");
    const { relay, session } = makeReturnRelay(kernel);
    try {
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
        "host-1",
      );
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      authority.fleet.publish(0, "local-1", [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "local-1", kind: "local", teamOwned: false, route: "direct" },
      ]);
      kernel.sessionEstablished(
        "local-1",
        "local-ready",
        "local-ws",
        undefined,
      );
      authority.clock.advance(5_000);
      expect(useSelectionAuthorityStore.getState()).toMatchObject({
        effectiveHostId: "local-1",
        servingPeer: { kind: "computer", hostId: "local-1" },
      });
      toastSpy.mockClear();
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        relay.sendHostAttachment("host_attached");
      });
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(useSelectionAuthorityStore.getState()).toMatchObject({
        effectiveHostId: "local-1",
        servingPeer: { kind: "computer", hostId: "local-1" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("keeps the surviving window on pool until its parked relay returns", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "two-windows",
      poolConfigured: true,
    });
    function windowClient(id: string): BufferedSelectionAuthorityClient {
      const engine = authority.engine;
      const transport: SelectionAuthorityClientTransport = {
        allocateAttachSeq: () => engine.allocateAttachSeq(id),
        attach: (request) => Promise.resolve(engine.attach(id, request)),
        reportEvidence: (incarnation, report) => {
          engine.ingestEvidence(id, incarnation, report);
          return Promise.resolve();
        },
        onSelectionChanged: (listener) => engine.onSelectionChanged(listener),
        onLeasesChanged: (listener) => engine.onLeasesChanged(listener),
        onReattachRequired: (listener) => engine.onReattachRequired(listener),
      };
      return new BufferedSelectionAuthorityClient(
        transport,
        silentAuthorityLog,
      );
    }
    async function openWindow(id: string) {
      const client = windowClient(id);
      const kernel = await startKernel(client);
      vi.resetModules();
      const { mountSelectionAuthorityBridge } =
        await import("@/lib/host/selection-authority-bridge");
      const { useSelectionAuthorityStore } =
        // Separate module graphs model separate renderer stores; the test only reads them.
        // eslint-disable-next-line selection-test/no-store-write
        await import("@/stores/host/selection-authority-store");
      const bridge = mountSelectionAuthorityBridge({
        client,
        kernel,
        hostVersionOf: () => null,
      });
      return { client, kernel, bridge, store: useSelectionAuthorityStore };
    }
    const first = await openWindow("window-one");
    const second = await openWindow("window-two");
    const firstRelay = makeReturnRelay(first.kernel);
    const secondRelay = makeReturnRelay(second.kernel);
    const start = (session: typeof firstRelay.session): Promise<void> =>
      new Promise((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
    try {
      first.kernel.sessionEstablished(
        POOL_HOST_ID,
        "pool-one",
        "pool-direct",
        undefined,
      );
      second.kernel.sessionEstablished(
        POOL_HOST_ID,
        "pool-two",
        "pool-direct",
        undefined,
      );
      await start(firstRelay.session);
      await start(secondRelay.session);
      expect(first.store.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      expect(second.store.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      firstRelay.relay.sendHostAttachment("host_detached");
      secondRelay.relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(first.store.getState().servingPeer).toEqual({ kind: "pool" });
      expect(second.store.getState().servingPeer).toEqual({ kind: "pool" });
      firstRelay.session.close();
      first.bridge.dispose();
      first.kernel.dispose();
      first.client.dispose();
      authority.engine.reporterDetached("window-one");
      await new Promise<void>((resolve) => {
        const off = secondRelay.session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        secondRelay.relay.sendHostAttachment("host_attached");
      });
      expect(second.store.getState().servingPeer).toEqual({ kind: "pool" });
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(second.store.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      const reopened = await openWindow("window-three");
      expect(reopened.store.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      reopened.bridge.dispose();
      reopened.kernel.dispose();
      reopened.client.dispose();
      authority.engine.reporterDetached("window-three");
    } finally {
      firstRelay.session.close();
      secondRelay.session.close();
      second.bridge.dispose();
      second.kernel.dispose();
      second.client.dispose();
      authority.engine.reporterDetached("window-two");
      authority.dispose();
    }
  });

  it("holds pool service through 20 seconds before a real relay return", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "acct-real-relay-return",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });
    const toastSpy = vi.spyOn(toast, "info");
    const relay = new FakeRelayHost();
    let nextId = 0;
    const evidence: TransportEvidenceReporter = {
      reportDialSuccess: (...args) => kernel.reportDialSuccess(...args),
      sessionEstablished: (...args) => kernel.sessionEstablished(...args),
      sessionLost: (...args) => kernel.sessionLost(...args),
      reportDialRefusal: (...args) => kernel.reportDialRefusal(...args),
      reportDialHostAbsent: (...args) => kernel.reportDialHostAbsent(...args),
      reportHostAbsenceEnded: (...args) =>
        kernel.reportHostAbsenceEnded(...args),
      reportDialTimeout: (...args) => kernel.reportDialTimeout(...args),
      reportDialIndeterminate: (...args) =>
        kernel.reportDialIndeterminate(...args),
      reportCompatVerdict: (input) => kernel.reportCompatVerdict(input),
      reportRestartIntent: (...args) => kernel.reportRestartIntent(...args),
      reportFinalStop: (...args) => kernel.reportFinalStop(...args),
    };
    const session = new RemoteSession({
      hostId: "host-1",
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok",
          grant: { grant: "fake-grant", expiresInSeconds: 300 },
        }),
      releasedSignOn: null,
      hostToken: () => "fake-host-token",
      auth: null,
      door: null,
      showsNobodySignedIn: false,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `request-${++nextId}`,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
      evidence,
    });
    const start = (): Promise<void> =>
      new Promise((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
    const sequence: string[] = [];
    try {
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      await start();
      sequence.push(
        `ready:${authority.engine.snapshot().effectiveHostId}/${authority.engine.snapshot().servingPeer?.kind}`,
      );
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      sequence.push(
        `lost:${authority.engine.snapshot().effectiveHostId}/${authority.engine.snapshot().servingPeer?.kind}`,
      );
      toastSpy.mockClear();
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        relay.sendHostAttachment("host_attached");
      });
      sequence.push(
        `returned:${authority.engine.snapshot().effectiveHostId}/${authority.engine.snapshot().servingPeer?.kind}/notice:${toastSpy.mock.calls.length}`,
      );
      authority.clock.advance(5_000);
      sequence.push(
        `credit:${authority.engine.snapshot().effectiveHostId}/${authority.engine.snapshot().servingPeer?.kind}/notice:${toastSpy.mock.calls.length}`,
      );
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS - 5_000);
      sequence.push(
        `stable:${authority.engine.snapshot().effectiveHostId}/${authority.engine.snapshot().servingPeer?.kind}/notice:${toastSpy.mock.calls.length}`,
      );
      expect(sequence).toEqual([
        "ready:host-1/computer",
        "lost:null/pool",
        "returned:null/pool/notice:0",
        "credit:null/pool/notice:0",
        "stable:host-1/computer/notice:0",
      ]);
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("keeps a ready fallback serving through a brief real relay return and loss", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-b", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "acct-brief-relay-return",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });
    const toastSpy = vi.spyOn(toast, "info");
    const relay = new FakeRelayHost();
    let nextId = 0;
    const evidence: TransportEvidenceReporter = {
      reportDialSuccess: (...args) => kernel.reportDialSuccess(...args),
      sessionEstablished: (...args) => kernel.sessionEstablished(...args),
      sessionLost: (...args) => kernel.sessionLost(...args),
      reportDialRefusal: (...args) => kernel.reportDialRefusal(...args),
      reportDialHostAbsent: (...args) => kernel.reportDialHostAbsent(...args),
      reportHostAbsenceEnded: (...args) =>
        kernel.reportHostAbsenceEnded(...args),
      reportDialTimeout: (...args) => kernel.reportDialTimeout(...args),
      reportDialIndeterminate: (...args) =>
        kernel.reportDialIndeterminate(...args),
      reportCompatVerdict: (input) => kernel.reportCompatVerdict(input),
      reportRestartIntent: (...args) => kernel.reportRestartIntent(...args),
      reportFinalStop: (...args) => kernel.reportFinalStop(...args),
    };
    const session = new RemoteSession({
      hostId: "host-a",
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok",
          grant: { grant: "fake-grant", expiresInSeconds: 300 },
        }),
      releasedSignOn: null,
      hostToken: () => "fake-host-token",
      auth: null,
      door: null,
      showsNobodySignedIn: false,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `request-${++nextId}`,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
      evidence,
    });
    const waitForReady = (): Promise<void> =>
      new Promise((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
    const sequence: string[] = [];
    const snapshot = (): string => {
      const value = authority.engine.snapshot();
      const serving = value.servingPeer;
      const servingHostId =
        serving?.kind === "computer" ? serving.hostId : "none";
      return `${value.effectiveHostId}/${serving?.kind}:${servingHostId}`;
    };
    try {
      await waitForReady();
      kernel.sessionEstablished(
        POOL_HOST_ID,
        "pool-ready",
        "pool-direct",
        undefined,
      );
      kernel.sessionEstablished(
        "host-b",
        "window-b",
        "remote-relay",
        "session-b",
      );
      sequence.push(`ready-a:${snapshot()}`);
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      sequence.push(`a-lost:${snapshot()}`);
      toastSpy.mockClear();
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        relay.sendHostAttachment("host_attached");
      });
      sequence.push(
        `a-returned:${snapshot()}:notice:${toastSpy.mock.calls.length}`,
      );
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(1_000);
      sequence.push(
        `a-lost-again:${snapshot()}:notice:${toastSpy.mock.calls.length}`,
      );
      expect(sequence).toEqual([
        "ready-a:host-a/computer:host-a",
        "a-lost:host-b/computer:host-b",
        "a-returned:host-b/computer:host-b:notice:0",
        "a-lost-again:host-b/computer:host-b:notice:0",
      ]);
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  describe("a computer taking service over from the pool", () => {
    async function mountServingWindow(
      identityKey: string,
      hostIds: readonly string[],
    ): Promise<{
      readonly authority: TestAuthority;
      readonly kernel: SelectionEvidenceKernel;
      readonly selectionEvents: SelectionRevisioned<SelectionChange>[];
    }> {
      const authority = buildAuthority({
        localHostId: null,
        hosts: hostIds.map((hostId) => ({
          hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        })),
        identityKey,
        poolConfigured: true,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountSelectionAuthorityBridge({
        client: authority.client,
        kernel,
        hostVersionOf: () => null,
      });
      const selectionEvents: SelectionRevisioned<SelectionChange>[] = [];
      const eventSubscription = authority.client.onSelectionChanged((event) => {
        selectionEvents.push(event);
      });
      onTestFinished(() => {
        eventSubscription.dispose();
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      });
      return { authority, kernel, selectionEvents };
    }

    it("silently hands service to B when it became effective while the pool served", async () => {
      const { authority, kernel } = await mountServingWindow("pool-to-b", [
        "host-a",
        "host-b",
      ]);
      const toastSpy = vi.spyOn(toast, "info");
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      kernel.sessionEstablished("host-a", "a-ready", "remote-relay", null);
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-a",
        servingPeer: { kind: "computer", hostId: "host-a" },
      });

      kernel.sessionLost("host-a", "a-ready", "remote-relay");
      killHost(authority.engine, "host-a");
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-b",
        servingPeer: { kind: "pool" },
      });
      expect(toastSpy).not.toHaveBeenCalled();

      kernel.sessionEstablished("host-b", "b-ready", "remote-relay", null);
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-b",
        servingPeer: { kind: "computer", hostId: "host-b" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    });

    it("returns to the first eligible computer after a temporary outage", async () => {
      const { authority, kernel, selectionEvents } = await mountServingWindow(
        "pool-to-a-again",
        ["host-a", "host-b"],
      );
      const toastSpy = vi.spyOn(toast, "info");
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      kernel.sessionEstablished("host-a", "a-ready", "remote-relay", null);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-a",
      });

      kernel.sessionLost("host-a", "a-ready", "remote-relay");
      killHost(authority.engine, "host-a");
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-b",
        servingPeer: { kind: "pool" },
      });
      selectionEvents.length = 0;

      kernel.sessionEstablished("host-a", "a-again", "remote-relay", null);
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-a",
        servingPeer: { kind: "computer", hostId: "host-a" },
      });
      expect(selectionEvents.map((event) => event.change)).toContainEqual(
        expect.objectContaining({
          previousServingPeer: { kind: "pool" },
          servingPeer: { kind: "computer", hostId: "host-a" },
        }),
      );
      expect(
        selectionEvents.some((event) => event.change.returnedToDepartedHost),
      ).toBe(true);
      expect(toastSpy).not.toHaveBeenCalled();
    });

    it("narrates nothing when another account's computer takes service after an account switch", async () => {
      const { authority, kernel } = await mountServingWindow("acct-1", [
        "host-a",
      ]);
      const toastSpy = vi.spyOn(toast, "info");
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      kernel.sessionEstablished("host-a", "a-ready", "remote-relay", null);
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-a",
        servingPeer: { kind: "computer", hostId: "host-a" },
      });

      authority.identity.set("acct-2");
      authority.fleet.publish(1, null, [
        { hostId: "host-c", kind: "remote", teamOwned: false, route: "relay" },
      ]);
      await flushMicrotasks();
      expect(authority.engine.snapshot()).toMatchObject({
        servingPeer: { kind: "pool" },
      });
      expect(
        authority.engine.snapshot().leases.map((lease) => lease.hostId),
      ).toEqual(["host-c"]);
      expect(toastSpy).not.toHaveBeenCalled();

      kernel.sessionEstablished("host-c", "c-ready", "remote-relay", null);
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      await flushMicrotasks();
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-c",
        servingPeer: { kind: "computer", hostId: "host-c" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    });

    it("narrates nothing for ten failed attempts on offline computers while the pool serves", async () => {
      const { authority, kernel, selectionEvents } = await mountServingWindow(
        "pool-failed-attempts",
        Array.from({ length: 11 }, (_, index) => `host-${index}`),
      );
      const toastSpy = vi.spyOn(toast, "info");
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      kernel.sessionEstablished("host-0", "host-0-ready", "remote-relay", null);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-0",
      });
      // A computer has served this window before the pool takes over.
      kernel.sessionLost("host-0", "host-0-ready", "remote-relay");
      selectionEvents.length = 0;

      for (let attempt = 0; attempt < 10; attempt += 1) {
        const failed = authority.engine.snapshot().effectiveHostId;
        if (failed === null) throw new Error("expected an effective computer");
        killHost(authority.engine, failed);
        expect(authority.engine.snapshot()).toMatchObject({
          servingPeer: { kind: "pool" },
        });
        expect(authority.engine.snapshot().effectiveHostId).not.toBe(failed);
      }

      const effectiveMoves = selectionEvents.filter(
        (event) =>
          event.change.effectiveHostId !== event.change.previousEffectiveHostId,
      );
      expect(effectiveMoves).toHaveLength(10);
      expect(
        effectiveMoves.every((event) => event.change.cause === "failover"),
      ).toBe(true);
      expect(
        selectionEvents.every(
          (event) => event.change.servingPeer?.kind === "pool",
        ),
      ).toBe(true);
      expect(toastSpy).not.toHaveBeenCalled();
    });

    it("narrates nothing for an event from a main process that omits previousServingPeer", async () => {
      const selectionListeners: Array<
        (event: SelectionRevisioned<SelectionChange>) => void
      > = [];
      const client = {
        attach: vi.fn().mockResolvedValue({
          ok: true,
          incarnationId: "inc-older-main",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 4,
            targetHostId: "host-b",
            effectiveHostId: "host-b",
            servingPeer: { kind: "pool" },
            noPeerPresentation: null,
            leases: [],
          },
        }),
        reportEvidence: vi.fn().mockResolvedValue(undefined),
        onSelectionChanged: vi.fn(
          (listener: (event: SelectionRevisioned<SelectionChange>) => void) => {
            selectionListeners.push(listener);
            return { dispose: () => undefined };
          },
        ),
        onLeasesChanged: vi.fn(() => ({ dispose: () => undefined })),
        onReattachRequired: vi.fn(() => ({ dispose: () => undefined })),
      } satisfies SelectionAuthorityClient;
      const toastSpy = vi.spyOn(toast, "info");
      const resetSpy = vi.fn<FollowingSurfaceResetListener>();
      const unsubscribeReset = subscribeFollowingSurfaceReset(resetSpy);
      const kernel = await startKernel(client);
      const bridge = mountSelectionAuthorityBridge({
        client,
        kernel,
        hostVersionOf: () => null,
      });
      resetSpy.mockClear();
      onTestFinished(() => {
        bridge.dispose();
        kernel.dispose();
        unsubscribeReset();
      });

      const olderMainEvent = {
        revision: 5,
        change: {
          targetHostId: "host-b",
          effectiveHostId: "host-b",
          previousEffectiveHostId: "host-b",
          servingPeer: { kind: "computer", hostId: "host-b" },
          noPeerPresentation: null,
          cause: "recovery",
        },
      };
      expect(() => {
        for (const listener of selectionListeners) {
          Reflect.apply(listener, undefined, [olderMainEvent]);
        }
      }).not.toThrow();

      expect(kernel.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-b",
      });
      expect(toastSpy).not.toHaveBeenCalled();
      expect(resetSpy).toHaveBeenCalledExactlyOnceWith({
        previousEffectiveHostId: null,
        nextEffectiveHostId: "host-b",
      });

      const poolResumed = {
        revision: 6,
        change: {
          targetHostId: "host-b",
          effectiveHostId: "host-b",
          previousEffectiveHostId: "host-b",
          servingPeer: { kind: "pool" },
          noPeerPresentation: null,
          cause: "failover",
        },
      };
      for (const listener of selectionListeners) {
        Reflect.apply(listener, undefined, [poolResumed]);
      }
      expect(resetSpy).toHaveBeenCalledTimes(2);
      resetSpy.mockClear();
      const poolPickChange = {
        revision: 7,
        change: {
          targetHostId: "host-c",
          effectiveHostId: "host-c",
          previousEffectiveHostId: "host-b",
          servingPeer: { kind: "pool" },
          noPeerPresentation: null,
          cause: "fleet-shift",
        },
      };
      for (const listener of selectionListeners) {
        Reflect.apply(listener, undefined, [poolPickChange]);
      }
      expect(resetSpy).not.toHaveBeenCalled();
      expect(toastSpy).not.toHaveBeenCalled();
    });
  });

  it("(f) dispose unsubscribes and resets the store", async () => {
    const authority = buildAuthority({
      localHostId: "L",
      hosts: [
        {
          hostId: "L",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      identityKey: "acct-1",
    });
    const pushes = subscribeEffectiveHostIdPushes();
    const kernel = await startKernel(authority.client);
    const bridge = mountSelectionAuthorityBridge({
      client: authority.client,
      kernel,
      hostVersionOf: () => null,
    });
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().attached).toBe(true);

    bridge.dispose();
    expect(useSelectionAuthorityStore.getState().attached).toBe(false);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();

    // Unsubscribed: further activity on the underlying authority must not
    // move the store again.
    const pushesAtDispose = pushes.calls.length;
    authority.fleet.publish(0, "L", [
      { hostId: "L", kind: "local", teamOwned: false, route: "direct" },
      {
        hostId: "M",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ]);
    await flushMicrotasks();
    expect(pushes.calls.length).toBe(pushesAtDispose);
    expect(useSelectionAuthorityStore.getState().attached).toBe(false);

    pushes.unsubscribe();
    kernel.dispose();
    authority.dispose();
  });
});
