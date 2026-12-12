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
  type SelectionAuthorityClient,
  type SelectionChange,
  type SelectionReattachRequired,
  type SelectionRevisioned,
  type SelectionSubscription,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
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
  InMemoryPreferredHostStore,
  createInProcessSelectionAuthorityClient,
  inertLocalHostOutageSignal,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  createFakeAuthorityClock,
  type FakeAuthorityClock,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  mountSelectionAuthorityBridge,
  type SelectionAuthorityBridge,
} from "@/lib/host/selection-authority-bridge";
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
 * Records every `applyKernelSnapshot` push into the store (P4.2: the bridge's
 * only remaining write path, now that `directory.selectById` is gone), the
 * same way the deleted `RecordingDirectory` fixture recorded every
 * `selectById` call - one entry per `apply`, in order.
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

const HOST_LABELS = {
  labelFor: (hostId: string): string => hostId,
};

interface TestAuthority {
  readonly engine: SelectionAuthorityEngineImpl;
  readonly fleet: InMemoryHostFleetSource;
  readonly identity: InMemoryAuthorityIdentitySource;
  readonly preferredStore: InMemoryPreferredHostStore;
  readonly client: SelectionAuthorityClient;
  readonly clock: FakeAuthorityClock;
  dispose(): void;
}

function buildAuthority(input: {
  readonly localHostId: string | null;
  readonly hosts: readonly HostFleetEntry[];
  readonly identityKey: string;
  /** Pre-seed the preferred store BEFORE the engine reads it at construction. */
  readonly seedPreferred?: string | null;
  readonly poolConfigured?: boolean;
}): TestAuthority {
  const preferredStore = new InMemoryPreferredHostStore();
  if (input.seedPreferred !== undefined) {
    preferredStore.save(input.identityKey, input.seedPreferred);
  }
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
    // A PROVISIONABLE local host. The `unavailable` port models a machine
    // whose host cannot be started, and since P1.3's F3(b)/(c) rulings such a
    // host honestly reads `dead` as soon as the engine's own ensure comes back
    // unavailable (the ∅ definition made real). Every test below is
    // about what the BRIDGE does with a derivation, so leaving that port in
    // place would silently rewrite the derivation under each of them - the
    // window lands on ∅ or on the remote, and the bridge assertions end up
    // measuring the local host's provisionability instead of the seam.
    localHostEnsure: { ensureReady: () => Promise.resolve({ ok: true }) },
    localOutage: inertLocalHostOutageSignal,
    preferredStore,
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
    preferredStore,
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

function mountBridge(input: {
  readonly client: SelectionAuthorityClient;
  readonly kernel: SelectionEvidenceKernel;
}): SelectionAuthorityBridge {
  return mountSelectionAuthorityBridge({
    client: input.client,
    kernel: input.kernel,
    hostLabels: HOST_LABELS,
  });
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

/** Proves a dead host alive again from the same synthetic second window. */
function reviveHost(
  engine: SelectionAuthorityEngineImpl,
  hostId: string,
): void {
  const seq = engine.allocateAttachSeq("other-window");
  const attach = engine.attach("other-window", {
    attachSeq: seq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attach.ok) throw new Error("expected the synthetic window to re-attach");
  engine.ingestEvidence("other-window", attach.incarnationId, {
    kind: "dial",
    hostId,
    attemptId: "revive",
    outcome: "success",
    absentParkId: null,
    transportKind: "remote-relay",
    at: 0,
  });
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
  it("keeps a desktop-v1.5.4 attach and event usable by the serving decision", async () => {
    const selectionListeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const legacyAttach = {
      ok: true,
      incarnationId: "inc-desktop-1.5.4",
      snapshot: {
        contractVersion: 1,
        revision: 4,
        preferredHostId: "host-legacy",
        targetHostId: "host-legacy",
        effectiveHostId: "host-legacy",
        leases: [],
      },
    };
    const client = {
      attach: vi.fn().mockResolvedValue(legacyAttach),
      reportEvidence: vi.fn().mockResolvedValue(undefined),
      activate: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: "unrecognized" }),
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
    const bridge = mountBridge({ client, kernel });
    const host = remoteEntry("host-legacy", null);

    expect(client.attach).toHaveBeenCalledWith(1, []);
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

    const legacyEvent = {
      revision: 5,
      change: {
        preferredHostId: null,
        targetHostId: "host-legacy",
        effectiveHostId: null,
        previousEffectiveHostId: "host-legacy",
        cause: "deregister-clear",
      },
    };
    for (const listener of selectionListeners) {
      Reflect.apply(listener, undefined, [legacyEvent]);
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
    const bridge = mountBridge({
      client: authority.client,
      kernel,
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

  it("(b) the attach's OWN snapshot carries an already-settled preference - no subsequent change event is needed", async () => {
    // The preference is seeded into the store BEFORE the engine is
    // constructed, the way a restart finds it already on disk (G1). Nothing
    // in this test ever calls `activate` or otherwise emits a NEW
    // selectionChanged event - the only thing that can move the store is
    // the bridge's own initial `apply(kernel.snapshot())` /
    // `kernel.start()` installing the attach's snapshot.
    const authority = buildAuthority({
      localHostId: "L",
      hosts: [
        {
          hostId: "L",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
        {
          hostId: "P",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      identityKey: "acct-1",
      seedPreferred: "P",
    });
    expect(authority.engine.snapshot().preferredHostId).toBe("P");
    const kernel = await startKernel(authority.client);
    expect(kernel.snapshot().effectiveHostId).toBe("P");
    const pushes = subscribeEffectiveHostIdPushes();
    const bridge = mountBridge({
      client: authority.client,
      kernel,
    });

    expect(pushes.calls.length).toBe(1);
    expect(pushes.calls.at(-1)).toBe("P");
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("P");
    await flushMicrotasks();
    expect(pushes.calls.length).toBe(1);

    pushes.unsubscribe();
    bridge.dispose();
    kernel.dispose();
    authority.dispose();
  });

  it("(c) fires HostFailover on a failover cause, HostRecovered on a recovery cause, and neither on activate/fleet-shift - the G4 hook fires on every effective change", async () => {
    const authority = buildAuthority({
      localHostId: "L",
      hosts: [
        {
          hostId: "L",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
        {
          hostId: "P",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      identityKey: "acct-1",
    });
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const g4Events: Array<{
      previousEffectiveHostId: string | null;
      nextEffectiveHostId: string | null;
    }> = [];
    const g4Listener: FollowingSurfaceResetListener = (event) => {
      g4Events.push(event);
    };
    const unsubscribeG4 = subscribeFollowingSurfaceReset(g4Listener);
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({
      client: authority.client,
      kernel,
    });
    await flushMicrotasks();
    // Settled on L (M5, no preference yet).
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");

    // cause: activate - moves effective from L to P. Neither analytics event
    // fires for it, but the G4 hook does (it fires on ANY effective change).
    const seqA = authority.engine.allocateAttachSeq("this-window-probe");
    // Use the bridge's OWN attached window to activate rather than a second
    // one, matching how Settings ▸ Activate really calls it: through the
    // SAME client this bridge wraps.
    void seqA; // not used directly; activate goes through the client below.
    expect(await authority.client.activate("P")).toEqual({ ok: true });
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("P");
    expect(g4Events.at(-1)).toEqual({
      previousEffectiveHostId: "L",
      nextEffectiveHostId: "P",
    });
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostFailover,
      null,
    );
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostRecovered,
      null,
    );

    // cause: failover - P (preferred, target) dies; effective moves off it
    // to L, which is NOT the target, so the engine's own resolveCause names
    // this "failover".
    killHost(authority.engine, "P");
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    expect(g4Events.at(-1)).toEqual({
      previousEffectiveHostId: "P",
      nextEffectiveHostId: "L",
    });
    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HostFailover, null);
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostRecovered,
      null,
    );

    // cause: recovery - P (still the target/preferred) proves alive again;
    // effective lands back ON the target, which the engine names "recovery".
    trackSpy.mockClear();
    reviveHost(authority.engine, "P");
    authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("P");
    expect(g4Events.at(-1)).toEqual({
      previousEffectiveHostId: "L",
      nextEffectiveHostId: "P",
    });
    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HostRecovered, null);
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.HostFailover,
      null,
    );

    // cause: fleet-shift - a new, unrelated host joins the fleet. Effective
    // stays P throughout, so NEITHER analytics event fires and the G4 hook
    // gets no new entry.
    trackSpy.mockClear();
    const g4CountBeforeFleetShift = g4Events.length;
    authority.fleet.publish(0, "L", [
      { hostId: "L", kind: "local", teamOwned: false, route: "direct" },
      {
        hostId: "P",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: "C",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ]);
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("P");
    expect(g4Events.length).toBe(g4CountBeforeFleetShift);
    expect(trackSpy).not.toHaveBeenCalled();

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
    authority.dispose();
  });

  it("(d1) Suite D - F7: a G4 subscriber reading the store during its notification observes the NEW revision, and narration actually fires", async () => {
    // The mutation this pins: `applySelection` publishing a STALE
    // `selectionRevision` (the kernel's OWN pre-fixed value rather than the
    // incoming `revision`) makes `pending.revision > applied` permanently
    // true - narration would never flush AT ALL, silently, forever. A test
    // that only asserts "if narration fired, the state it saw was fresh"
    // passes vacuously against that mutation, because narration never fires
    // and the conditional body never runs. So this test asserts BOTH halves:
    // narration FIRED, and what it observed was already fresh.
    //
    // This used to also read `directory.calls.at(-1)` from inside the
    // notification, proving the store and the directory agreed. P4.2 deleted
    // the directory's write path - the store is now the only seam, so there
    // is nothing left to cross-check it against; the surviving claim is
    // narrower (store freshness alone).
    const authority = buildAuthority({
      localHostId: "L",
      hosts: [
        {
          hostId: "L",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
        {
          hostId: "P",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      identityKey: "acct-1",
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({
      client: authority.client,
      kernel,
    });
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");

    // Land on P first (M5: no preference yet means target=local), the same
    // way test (c) does, so P is actually the target/preferred and killing
    // it is a real failover rather than a no-op on an unselected host.
    expect(await authority.client.activate("P")).toEqual({ ok: true });
    await flushMicrotasks();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("P");

    let g4FireCount = 0;
    const observedAtNotification: Array<{
      storeEffectiveHostId: string | null;
    }> = [];
    const unsubscribeG4 = subscribeFollowingSurfaceReset(() => {
      g4FireCount += 1;
      // Read the seam from INSIDE the notification, the way a real G4
      // subscriber (following-surface reset) would - it must see the new
      // host, not a store that is still one tick behind.
      observedAtNotification.push({
        storeEffectiveHostId:
          useSelectionAuthorityStore.getState().effectiveHostId,
      });
    });

    // cause: failover - P (preferred, target) dies; effective moves back to L.
    killHost(authority.engine, "P");
    await flushMicrotasks();

    // The positive assertion the vacuity probe defeats if narration never
    // flushes: it must have fired, not merely be consistent IF it fired.
    expect(g4FireCount).toBeGreaterThanOrEqual(1);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");
    for (const observed of observedAtNotification) {
      expect(observed.storeEffectiveHostId).toBe("L");
    }

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
    authority.dispose();
  });

  it("(d) an event whose effectiveHostId equals its previousEffectiveHostId narrates nothing, even when its cause is failover/recovery", async () => {
    // A REAL engine cannot currently produce this shape: on every path that
    // tags a commit "failover" (ingestEvidence/attach/detach/local-outage/
    // the deadline timer), `effectiveHostId` is the only field of the
    // selection tuple those paths can move, so `selectionEquals` guarantees
    // any event they emit has ALREADY changed it - `stage()` never queues an
    // event otherwise. The CONTRACT still allows the shape (`SelectionChange`
    // has no invariant tying `cause` to whether `effectiveHostId` moved), and
    // this guard is what makes that legal-but-inert shape a no-op rather than
    // a misfired `HostFailover`/`HostRecovered`. Isolated at the same fake
    // `SelectionAuthorityClient` boundary as (e), for the same reason.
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
            preferredHostId: null,
            targetHostId: null,
            effectiveHostId: null,
            servingPeer: null,
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      activate: () => Promise.resolve({ ok: false, reason: "not-attached" }),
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
    const bridge = mountBridge({
      client: fakeClient,
      kernel,
    });
    expect(selectionListeners.length).toBeGreaterThanOrEqual(2);
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of selectionListeners) listener(event);
    };

    // cause: failover, effective unchanged at null->null (targetHostId moved
    // to a preferred host that is itself unusable - ∅ throughout).
    emit({
      revision: 5,
      change: {
        preferredHostId: "H",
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
        preferredHostId: "H",
        targetHostId: "H",
        effectiveHostId: "H",
        servingPeer: { kind: "computer", hostId: "H" },
        previousServingPeer: null,
        noPeerPresentation: null,
        previousEffectiveHostId: null,
        cause: "activate",
      },
    });
    expect(g4Events).toEqual([
      { previousEffectiveHostId: null, nextEffectiveHostId: "H" },
    ]);
    expect(trackSpy).not.toHaveBeenCalled();
    emit({
      revision: 7,
      change: {
        preferredHostId: "H",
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
      preferredHostId: "B",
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
      activate: () => Promise.resolve({ ok: false, reason: "not-attached" }),
      onSelectionChanged: () => noSub,
      onLeasesChanged: () => noSub,
      onReattachRequired: (listener) => {
        reattachListeners.push(listener);
        return noSub;
      },
    };
    const kernel = await startKernel(client);
    const bridge = mountBridge({ client, kernel });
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

  it("keeps a silent fleet shift from consuming the later recovery notice", async () => {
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
            preferredHostId: "B",
            targetHostId: "B",
            effectiveHostId: "B",
            servingPeer: { kind: "computer", hostId: "B" },
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      activate: () => Promise.resolve({ ok: false, reason: "not-attached" }),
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
    const bridge = mountBridge({ client, kernel });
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
        preferredHostId: "C",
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
        preferredHostId: "C",
        targetHostId: "C",
        previousEffectiveHostId: "B",
        effectiveHostId: "C",
        previousServingPeer: { kind: "computer", hostId: "C" },
        servingPeer: { kind: "computer", hostId: "C" },
        noPeerPresentation: null,
        cause: "recovery",
      },
    });
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to C");
    expect(trackSpy).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.HostRecovered,
      null,
    );
  });

  it("(e) a replayed/stale revision narrates at most once", async () => {
    // Isolated at the SelectionAuthorityClient contract boundary: a real
    // engine never redelivers a revision, so the guard this pins
    // (`subscribeNarration`'s own monotonic high-water mark) can only be
    // exercised with a controllable fake transport. The bridge registers
    // TWO independent `onSelectionChanged` subscribers (the kernel itself,
    // and `subscribeNarration`), so every listener must be tracked and
    // invoked - narration's is not necessarily the last one registered.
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
            preferredHostId: null,
            targetHostId: null,
            effectiveHostId: null,
            servingPeer: null,
            noPeerPresentation: null,
            leases: [],
          },
        }),
      reportEvidence: () => Promise.resolve(),
      activate: () => Promise.resolve({ ok: false, reason: "not-attached" }),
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
    const bridge = mountBridge({
      client: fakeClient,
      kernel,
    });
    expect(selectionListeners.length).toBe(2);
    const change: SelectionChange = {
      preferredHostId: "H",
      targetHostId: "H",
      effectiveHostId: "H",
      servingPeer: { kind: "computer", hostId: "H" },
      previousServingPeer: null,
      noPeerPresentation: null,
      previousEffectiveHostId: null,
      cause: "activate",
    };
    const emit = (event: SelectionRevisioned<SelectionChange>): void => {
      for (const listener of selectionListeners) listener(event);
    };
    emit({ revision: 5, change });
    expect(g4Events.length).toBe(1);
    // The SAME revision, replayed: must not narrate again.
    emit({ revision: 5, change });
    expect(g4Events.length).toBe(1);
    // A LOWER (stale/reordered) revision: must not narrate either.
    emit({ revision: 3, change });
    expect(g4Events.length).toBe(1);
    void trackSpy;

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
  });

  it.each([
    ["pool serving", true],
    ["no pool", false],
  ] as const)(
    "uses the failover event's serving verdict for narration (%s)",
    async (_label, poolConfigured) => {
      const authority = buildAuthority({
        localHostId: null,
        hosts: [
          {
            hostId: "candidate",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
          {
            hostId: "target",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        identityKey: "acct-pool-narration",
        poolConfigured,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountBridge({ client: authority.client, kernel });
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

      expect(await authority.client.activate("target")).toEqual({ ok: true });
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
        effectiveHostId: "candidate",
        cause: "failover",
        servingPeer: poolConfigured
          ? { kind: "pool" }
          : { kind: "computer", hostId: "candidate" },
      });
      expect(authority.engine.snapshot().leases).toContainEqual({
        hostId: "candidate",
        status: "connecting",
        dead: null,
      });
      // Removing the servingPeer guard leaks a toast in the pool case.
      if (poolConfigured) {
        expect(toastSpy).not.toHaveBeenCalled();
      } else {
        expect(toastSpy).toHaveBeenCalledExactlyOnceWith(
          "Switched to candidate",
        );
      }
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HostFailover, null);
      if (poolConfigured) {
        expect(onReset).not.toHaveBeenCalled();
      } else {
        expect(onReset).toHaveBeenCalledExactlyOnceWith({
          previousEffectiveHostId: "target",
          nextEffectiveHostId: "candidate",
        });
      }
    },
  );

  it("keeps the recovery toast when a ready computer actually takes service", async () => {
    // Suppressing every toast whenever a pool is configured would lose this
    // toast when the event says a ready computer, rather than the pool, serves.
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        {
          hostId: "candidate",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: "target",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      identityKey: "acct-pool-recovery",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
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
    expect(await authority.client.activate("target")).toEqual({ ok: true });
    killHost(authority.engine, "target");
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    await authority.client.reportEvidence({
      kind: "session",
      hostId: "target",
      sessionId: "target-recovered",
      transition: "established",
      transportKind: "remote-relay",
      at: 0,
    });
    authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);

    const recoveryEvent = selectionEvents.find(
      (event) => event.change.cause === "recovery",
    );
    expect(recoveryEvent?.change).toMatchObject({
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
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to target");
  });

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
      const bridge = mountBridge({ client: authority.client, kernel });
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
          hostLabels: HOST_LABELS,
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
        const returned = new Promise<void>((resolve) => {
          const off = session.subscribeAvailabilityRecovered(() => {
            off();
            resolve();
          });
          // The standing watchdog may have the session mid-redial.
          void vi.waitFor(
            () => {
              relay.sendHostAttachment("host_attached");
            },
            { timeout: 5_000 },
          );
        });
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
        expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to host-1");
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

  it("does not return to a departed computer after activating an offline computer", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-b", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-c", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "offline-activate-after-departure",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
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
      authority.clock.advance(1_000);
      toastSpy.mockClear();
      expect(await authority.client.activate("host-c")).toEqual({ ok: true });
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-c",
        servingPeer: { kind: "computer", hostId: "host-b" },
      });
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-c",
        servingPeer: { kind: "computer", hostId: "host-b" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("matches main serving and notice after activating a connecting computer", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-b", kind: "remote", teamOwned: false, route: "relay" },
        { hostId: "host-c", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "connecting-activate-after-departure",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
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
      kernel.sessionEstablished("host-c", "c-ready", "remote-relay", null);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-c",
      });
      expect(kernel.snapshot().departedHostIds).toContain("host-1");
      expect(await authority.client.activate("host-b")).toEqual({ ok: true });
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-b",
        servingPeer: { kind: "computer", hostId: "host-c" },
      });
      toastSpy.mockClear();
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
      // The ready computer serving keeps serving while the pick connects, so
      // the departed computer's return does not move the app on its way to B.
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-b",
        effectiveHostId: "host-b",
        servingPeer: { kind: "computer", hostId: "host-c" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
      kernel.sessionEstablished("host-b", "b-ready", "remote-relay", null);
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-b",
        effectiveHostId: "host-b",
        servingPeer: { kind: "computer", hostId: "host-b" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("keeps a ready Activate choice during a pending relay return", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "acct-real-relay-activate",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    const { relay, session } = makeReturnRelay(kernel);
    try {
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      const initialRecovery = new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
      await initialRecovery;
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });

      toastSpy.mockClear();
      const returned = new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        relay.sendHostAttachment("host_attached");
      });
      await returned;
      expect(await authority.client.activate("host-1")).toEqual({ ok: true });
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-1",
        effectiveHostId: "host-1",
        servingPeer: { kind: "pool" },
      });
      expect(toastSpy).not.toHaveBeenCalled();
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      authority.clock.advance(1);
      expect(authority.engine.snapshot()).toMatchObject({
        preferredHostId: "host-1",
        effectiveHostId: "host-1",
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
    const bridge = mountBridge({ client: authority.client, kernel });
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
        preferredHostId: null,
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
        preferredHostId: null,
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
        activate: (incarnation, hostId) =>
          engine.activate(id, incarnation, hostId),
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
        hostLabels: HOST_LABELS,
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
    const bridge = mountBridge({ client: authority.client, kernel });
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
        "stable:host-1/computer/notice:1",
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
    const bridge = mountBridge({ client: authority.client, kernel });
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
      const bridge = mountBridge({ client: authority.client, kernel });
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

    it("narrates one switch when B takes service after the effective computer moved to B while the pool served", async () => {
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
      expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to host-b");
    });

    it("narrates nothing when the computer that served before the pool serves again", async () => {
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
      // Preferring A makes it the effective computer; with no session of its
      // own, the pool serves, and A has not departed.
      await authority.client.activate("host-b");
      authority.clock.advance(5_000);
      await authority.client.activate("host-a");
      authority.clock.advance(30_000);
      expect(authority.engine.snapshot()).toMatchObject({
        effectiveHostId: "host-a",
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
      ).toBe(false);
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
            preferredHostId: "host-b",
            targetHostId: "host-b",
            effectiveHostId: "host-b",
            servingPeer: { kind: "pool" },
            noPeerPresentation: null,
            leases: [],
          },
        }),
        reportEvidence: vi.fn().mockResolvedValue(undefined),
        activate: vi
          .fn()
          .mockResolvedValue({ ok: false, reason: "not-attached" }),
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
      const bridge = mountBridge({ client, kernel });
      resetSpy.mockClear();
      onTestFinished(() => {
        bridge.dispose();
        kernel.dispose();
        unsubscribeReset();
      });

      const olderMainEvent = {
        revision: 5,
        change: {
          preferredHostId: "host-b",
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
          preferredHostId: "host-b",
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
          preferredHostId: "host-c",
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
    const bridge = mountBridge({
      client: authority.client,
      kernel,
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
