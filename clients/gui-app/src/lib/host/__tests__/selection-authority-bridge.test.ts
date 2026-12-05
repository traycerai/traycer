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
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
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
  type LiveSessionAnnouncement,
  type SelectionAttachResult,
  type SelectionAuthorityClient,
  type SelectionChange,
  type SelectionRevisioned,
  type SelectionSubscription,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  RETURN_TO_TARGET_STABILITY_MS,
  SelectionAuthorityEngineImpl,
  createIncrementingIncarnationIds,
  silentAuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { BufferedSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/buffered-selection-authority-client";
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

function reportAttachLifecycle(
  kernel: SelectionEvidenceKernel,
  scenario: string,
  phase: "before" | "during",
): void {
  if (phase === "before") {
    if (scenario === "before-start" || scenario === "attach-due")
      kernel.reportFinalStop("a", "a-process");
    if (["restart-before-start", "restart-attach-due"].includes(scenario))
      kernel.reportRestartIntent("a", "restart-a", null);
    return;
  }
  if (scenario === "restart-after-snapshot")
    kernel.reportRestartIntent("a", "restart-a", null);
  else if (
    [
      "during-attach",
      "after-snapshot",
      "old-instance",
      "stop-after-covered",
      "stale-stop-after-snapshot",
      "replacement-after-stop",
    ].includes(scenario)
  )
    kernel.reportFinalStop(
      "a",
      ["old-instance", "stale-stop-after-snapshot"].includes(scenario)
        ? "old-process"
        : "a-process",
    );
}

function preRecordOldStop(
  engine: SelectionAuthorityEngineImpl,
  incarnationId: string,
  when: string,
  at: number,
): void {
  if (when !== "stale-stop-with-soft-loss") return;
  engine.ingestEvidence("source", incarnationId, {
    kind: "final-stop",
    hostId: "a",
    hostInstanceId: "old-process",
    at,
  });
}

function reportSoftLossScenario(
  when: string,
  lose: () => void,
  kernel: SelectionEvidenceKernel,
): void {
  if (!["stale-stop-with-soft-loss", "soft-loss-only"].includes(when)) return;
  lose();
  if (when === "stale-stop-with-soft-loss")
    kernel.reportFinalStop("a", "old-process");
}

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

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  useSelectionAuthorityStore.getState().reset();
});

describe("mountSelectionAuthorityBridge", () => {
  it("narrates a marked return once when the raw listener runs before the kernel", async () => {
    const listeners: Array<
      (event: SelectionRevisioned<SelectionChange>) => void
    > = [];
    const noSub: SelectionSubscription = { dispose: () => undefined };
    const client: SelectionAuthorityClient = {
      attach: () =>
        Promise.resolve({
          ok: true,
          incarnationId: "inc",
          snapshot: {
            contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            revision: 0,
            preferredHostId: null,
            targetHostId: null,
            effectiveHostId: "b",
            servingPeer: { kind: "computer", hostId: "b" },
            noPeerPresentation: null,
            awaitedHostIds: [],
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
    const kernel = await startKernel(client);
    const bridge = mountBridge({ client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const resets: unknown[] = [];
    const stop = subscribeFollowingSurfaceReset((event) => resets.push(event));
    const event: SelectionRevisioned<SelectionChange> = {
      revision: 1,
      change: {
        preferredHostId: null,
        targetHostId: null,
        previousEffectiveHostId: "b",
        effectiveHostId: "a",
        servingPeer: { kind: "computer", hostId: "a" },
        noPeerPresentation: null,
        awaitedHostIds: [],
        cause: "recovery",
        returnedToLeftHost: true,
      },
    };
    for (const listener of [...listeners].reverse()) listener(event);
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(resets).toHaveLength(1);
    toastSpy.mockClear();
    trackSpy.mockClear();
    const ready = {
      revision: 2,
      change: { ...event.change, previousEffectiveHostId: "a" },
    };
    for (const listener of [...listeners].reverse()) listener(ready);
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
    expect(trackSpy).not.toHaveBeenCalled();
    expect(resets).toHaveLength(1);
    stop();
    bridge.dispose();
    kernel.dispose();
  });
  it.each(["ready-first", "deadline-first"] as const)(
    "emits one return toast after readiness and proof in %s order",
    async (order) => {
      const authority = buildAuthority({
        localHostId: null,
        hosts: ["a", "b"].map((hostId) => ({
          hostId,
          kind: "remote" as const,
          teamOwned: false,
          route: "relay" as const,
        })),
        identityKey: "acct-ready-order",
        poolConfigured: false,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountBridge({ client: authority.client, kernel });
      const toastSpy = vi.spyOn(toast, "info");
      onTestFinished(() => {
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      });
      const session = async (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        authority.client.reportEvidence({
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind: "remote-relay",
          at: authority.clock.now(),
        });
      await session("a", "a1", "established");
      await session("b", "b1", "established");
      await session("a", "a1", "lost");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().effectiveHostId).toBe("b");
      toastSpy.mockClear();
      await authority.client.reportEvidence({
        kind: "dial",
        hostId: "a",
        attemptId: "return-dial",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
      if (order === "ready-first") {
        authority.clock.advance(10_000);
        await session("a", "a2", "established");
        expect(toastSpy).not.toHaveBeenCalled();
        authority.clock.advance(10_000);
      } else {
        authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
        expect(toastSpy).not.toHaveBeenCalled();
        await session("a", "a2", "established");
      }
      expect(authority.engine.snapshot().effectiveHostId).toBe("a");
      expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
    },
  );

  it("replays retained stop evidence when the desktop-v1.5.4 preload ignores the third attach argument", async () => {
    const downstream = vi
      .fn<
        (
          version: number,
          sessions: readonly LiveSessionAnnouncement[],
        ) => Promise<SelectionAttachResult>
      >()
      .mockResolvedValue({
        ok: true,
        incarnationId: "old",
        snapshot: {
          contractVersion: 1,
          revision: 0,
          preferredHostId: null,
          targetHostId: null,
          effectiveHostId: null,
          servingPeer: null,
          noPeerPresentation: null,
          awaitedHostIds: [],
          leases: [],
        },
      });
    // This two-argument forwarding shape is from desktop-v1.5.4's preload.
    const client = {
      attach: (version: number, sessions: readonly LiveSessionAnnouncement[]) =>
        downstream(version, sessions),
      reportEvidence: vi.fn().mockResolvedValue(undefined),
      activate: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: "unrecognized" }),
      onSelectionChanged: () => ({ dispose() {} }),
      onLeasesChanged: () => ({ dispose() {} }),
      onReattachRequired: () => ({ dispose() {} }),
    } satisfies SelectionAuthorityClient;
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 7,
      log: silentAuthorityLog,
    });
    kernel.reportFinalStop("a", "instance");
    await kernel.start();
    expect(downstream).toHaveBeenCalledExactlyOnceWith(1, []);
    expect(client.reportEvidence).toHaveBeenCalledExactlyOnceWith({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "instance",
      at: 7,
    });
    kernel.dispose();
  });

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
      awaitedHostIds: [],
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
        hostId: "Q",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ]);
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
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe("L");

    // Land on P first (M5: no preference yet means target=local), the same
    // way test (c) does, so P is actually the target/preferred and killing
    // it is a real failover rather than a no-op on an unselected host.
    expect(await authority.client.activate("P")).toEqual({ ok: true });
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
            awaitedHostIds: [],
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
        noPeerPresentation: null,
        awaitedHostIds: [],
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });
    expect(g4Events.length).toBe(0);
    expect(trackSpy).not.toHaveBeenCalled();

    // cause: recovery, effective unchanged (already sitting on the target).
    emit({
      revision: 6,
      change: {
        preferredHostId: "H",
        targetHostId: "H",
        effectiveHostId: "H",
        servingPeer: { kind: "computer", hostId: "H" },
        noPeerPresentation: null,
        awaitedHostIds: [],
        previousEffectiveHostId: "H",
        cause: "recovery",
      },
    });
    expect(g4Events.length).toBe(0);
    expect(trackSpy).not.toHaveBeenCalled();

    unsubscribeG4();
    bridge.dispose();
    kernel.dispose();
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
            awaitedHostIds: [],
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
      noPeerPresentation: null,
      awaitedHostIds: [],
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
      expect(onReset).toHaveBeenCalledExactlyOnceWith({
        previousEffectiveHostId: "target",
        nextEffectiveHostId: "candidate",
      });
    },
  );

  it("narrates a sole computer's real relay reattachment once", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      identityKey: "acct-real-relay",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    const relay = new FakeRelayHost();
    const edges: string[] = [];
    let nextId = 0;
    const evidence: TransportEvidenceReporter = {
      reportDialSuccess: (...args) => {
        edges.push("dial");
        kernel.reportDialSuccess(...args);
      },
      sessionEstablished: (...args) => {
        edges.push("session");
        kernel.sessionEstablished(...args);
      },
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
    const whenReady = (start: () => void): Promise<void> =>
      new Promise((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        start();
      });
    try {
      kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
      await whenReady(() => session.start());
      expect(authority.engine.snapshot().effectiveHostId).toBe("host-1");
      expect(toastSpy).not.toHaveBeenCalled();
      relay.sendHostAttachment("host_detached");
      authority.clock.advance(90_000);
      expect(authority.engine.snapshot().effectiveHostId).toBeNull();
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      edges.length = 0;
      toastSpy.mockClear();
      await whenReady(() => relay.sendHostAttachment("host_attached"));
      expect(edges).toEqual(["dial", "session"]);
      expect(authority.engine.snapshot().effectiveHostId).toBe("host-1");
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to host-1");
      authority.clock.advance(5_000);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "host-1",
      });
      expect(toastSpy).toHaveBeenCalledTimes(1);
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    }
  });

  it("does not narrate a never-answered target's sessionless discovery while the pool serves", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: ["a", "b"].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      identityKey: "acct-new-target",
      seedPreferred: "a",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    onTestFinished(() => {
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    });
    await authority.client.reportEvidence({
      kind: "session",
      hostId: POOL_HOST_ID,
      sessionId: "pool",
      transition: "established",
      transportKind: "pool-direct",
      at: 0,
    });
    killHost(authority.engine, "a");
    await authority.client.reportEvidence({
      kind: "session",
      hostId: "b",
      sessionId: "b",
      transition: "established",
      transportKind: "remote-relay",
      at: 0,
    });
    expect(authority.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "b",
    });
    authority.clock.advance(5_000);
    toastSpy.mockClear();
    await authority.client.reportEvidence({
      kind: "dial",
      hostId: "a",
      attemptId: "sessionless",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: authority.clock.now(),
    });
    authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(authority.engine.snapshot().effectiveHostId).toBe("a");
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it.each([
    "covered",
    "live",
    "superseded",
    "same-host",
    "covered-activate",
  ] as const)("handles a %s return before the bridge mounts", async (when) => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: ["a", "b", "c"].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      identityKey: "acct-covered-notice",
      seedPreferred: "a",
    });
    const engine = authority.engine;
    const reporter = "reconnecting-window";
    const first = engine.attach(reporter, {
      attachSeq: engine.allocateAttachSeq(reporter),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!first.ok) throw new Error("attach refused");
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      engine.ingestEvidence(reporter, first.incarnationId, {
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
    session("a", "a1", "established");
    session("b", "b1", "established");
    session("a", "a1", "lost");
    killHost(engine, "a");
    session("a", "a2", "established");
    expect(engine.snapshot().effectiveHostId).toBe("b");
    if (when === "covered" || when === "covered-activate")
      authority.clock.elapseWithoutFiring(RETURN_TO_TARGET_STABILITY_MS);
    const client = new BufferedSelectionAuthorityClient(
      {
        allocateAttachSeq: () => engine.allocateAttachSeq(reporter),
        attach: async (request) => {
          const result = engine.attach(reporter, request);
          if (when !== "covered-activate" || !result.ok) return result;
          await engine.activate(reporter, result.incarnationId, "a");
          return { ...result, snapshot: engine.snapshot() };
        },
        reportEvidence: (inc, report) => {
          engine.ingestEvidence(reporter, inc, report);
          return Promise.resolve();
        },
        activate: (inc, hostId) => engine.activate(reporter, inc, hostId),
        onSelectionChanged: (listener) => engine.onSelectionChanged(listener),
        onLeasesChanged: (listener) => engine.onLeasesChanged(listener),
        onReattachRequired: (listener) => engine.onReattachRequired(listener),
      },
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => authority.clock.now(),
      log: silentAuthorityLog,
    });
    kernel.sessionEstablished("a", "a2", "remote-relay", undefined);
    kernel.sessionEstablished("b", "b1", "remote-relay", undefined);
    kernel.sessionEstablished("c", "c1", "remote-relay", undefined);
    await kernel.start();
    if (when !== "covered" && when !== "covered-activate")
      authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    if (when === "superseded") await client.activate("b");
    if (when === "same-host") await client.activate("a");
    const toastSpy = vi.spyOn(toast, "info");
    const bridge = mountBridge({ client, kernel });
    if (
      when === "superseded" ||
      when === "same-host" ||
      when === "covered-activate"
    )
      expect(toastSpy).not.toHaveBeenCalled();
    else expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
    bridge.dispose();
    const replacement = mountBridge({ client, kernel });
    expect(toastSpy).toHaveBeenCalledTimes(
      when === "superseded" ||
        when === "same-host" ||
        when === "covered-activate"
        ? 0
        : 1,
    );
    replacement.dispose();
    kernel.dispose();
    client.dispose();
    authority.dispose();
  });

  it.each([
    "before-start",
    "during-attach",
    "after-snapshot",
    "old-instance",
    "restart-before-start",
    "restart-after-snapshot",
    "attach-due",
    "restart-attach-due",
    "activate-after-snapshot",
    "activate-b-after-snapshot",
    "restart-during-replay",
    "stop-after-covered",
    "stale-stop-after-snapshot",
    "stale-stop-with-soft-loss",
    "soft-loss-only",
    "replacement-after-stop",
    "restart-after-timer",
  ] as const)(
    "reconciles %s before narrating an attached return",
    async (when) => {
      const authority = buildAuthority({
        localHostId: null,
        hosts: ["a", "b", "c"].map((hostId) => ({
          hostId,
          kind: "remote" as const,
          teamOwned: false,
          route: "relay" as const,
        })),
        identityKey: "acct-attach-stop",
        seedPreferred: "a",
      });
      const engine = authority.engine;
      const first = engine.attach("source", {
        attachSeq: engine.allocateAttachSeq("source"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!first.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence("source", first.incarnationId, {
          kind: "session",
          hostId,
          sessionId,
          hostInstanceId: `${hostId}-process`,
          transition,
          transportKind: "remote-relay",
          at: authority.clock.now(),
        });
      session("a", "a1", "established");
      session("b", "b1", "established");
      session("a", "a1", "lost");
      killHost(engine, "a");
      session("a", "a2", "established");
      preRecordOldStop(
        engine,
        first.incarnationId,
        when,
        authority.clock.now(),
      );
      let finishAttach: (() => void) | undefined;
      const client = new BufferedSelectionAuthorityClient(
        {
          allocateAttachSeq: () => engine.allocateAttachSeq("observer"),
          attach: (request) =>
            new Promise((resolve) => {
              const captured = [
                "after-snapshot",
                "restart-after-snapshot",
                "activate-after-snapshot",
                "activate-b-after-snapshot",
                "restart-during-replay",
                "stop-after-covered",
                "stale-stop-after-snapshot",
                "stale-stop-with-soft-loss",
                "soft-loss-only",
                "replacement-after-stop",
                "restart-after-timer",
              ].includes(when)
                ? engine.attach("observer", request)
                : null;
              finishAttach = () =>
                resolve(captured ?? engine.attach("observer", request));
            }),
          reportEvidence: (inc, report) => {
            return Promise.resolve(
              engine.ingestEvidence("observer", inc, report),
            );
          },
          activate: (inc, hostId) => engine.activate("observer", inc, hostId),
          onSelectionChanged: (listener) => engine.onSelectionChanged(listener),
          onLeasesChanged: (listener) => engine.onLeasesChanged(listener),
          onReattachRequired: (listener) => engine.onReattachRequired(listener),
        },
        silentAuthorityLog,
      );
      const kernel = new SelectionEvidenceKernel({
        client,
        now: () => authority.clock.now(),
        log: silentAuthorityLog,
      });
      const toastSpy = vi.spyOn(toast, "info");
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      const onReset = vi.fn<FollowingSurfaceResetListener>();
      const unsubscribeResets = subscribeFollowingSurfaceReset(onReset);
      const bridge = mountBridge({ client, kernel });
      const globalSelections: Array<[string | null, string | null]> = [];
      engine.onSelectionChanged(({ change }) =>
        globalSelections.push([
          change.previousEffectiveHostId,
          change.effectiveHostId,
        ]),
      );
      if (
        [
          "attach-due",
          "restart-attach-due",
          "restart-during-replay",
          "stop-after-covered",
        ].includes(when)
      ) {
        authority.clock.elapseWithoutFiring(RETURN_TO_TARGET_STABILITY_MS);
      }
      reportAttachLifecycle(kernel, when, "before");
      const attached = kernel.start();
      reportAttachLifecycle(kernel, when, "during");
      if (when === "replacement-after-stop")
        kernel.sessionEstablished("a", "a3", "remote-relay", "new-process");
      if (when === "restart-during-replay") {
        client.onLeasesChanged(({ change }) => {
          if (
            change.some(
              (lease) => lease.hostId === "c" && lease.status === "ready",
            )
          )
            kernel.reportRestartIntent("a", "during-replay", null);
        });
        session("c", "c1", "established");
      }
      if (
        ![
          "attach-due",
          "restart-attach-due",
          "restart-during-replay",
          "stop-after-covered",
        ].includes(when)
      )
        authority.clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      if (when === "restart-after-timer")
        kernel.reportRestartIntent("a", "restart-after-timer", null);
      reportSoftLossScenario(when, () => session("a", "a2", "lost"), kernel);
      const activateTarget = new Map([
        ["activate-after-snapshot", "a"],
        ["activate-b-after-snapshot", "b"],
      ]).get(when);
      if (activateTarget !== undefined)
        expect(
          await engine.activate("source", first.incarnationId, activateTarget),
        ).toEqual({ ok: true });
      if (finishAttach === undefined) throw new Error("attach not started");
      finishAttach();
      await attached;
      if (when === "restart-after-timer")
        expect(kernel.snapshot().effectiveHostId).toBe("a");
      if (when.startsWith("restart-")) {
        expect(
          engine.snapshot().leases.find((lease) => lease.hostId === "a")
            ?.status,
        ).toBe("restarting-expected");
      } else
        expect(engine.snapshot().effectiveHostId).toBe(
          [
            "old-instance",
            "activate-after-snapshot",
            "stale-stop-after-snapshot",
            "stale-stop-with-soft-loss",
            "soft-loss-only",
          ].includes(when)
            ? "a"
            : "b",
        );
      if (
        [
          "old-instance",
          "stale-stop-after-snapshot",
          "stale-stop-with-soft-loss",
          "soft-loss-only",
        ].includes(when)
      )
        expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
      else
        expect(toastSpy.mock.calls.map(([text]) => text)).not.toContain(
          "Switched to a",
        );
      if (["attach-due", "restart-attach-due"].includes(when))
        expect(globalSelections).toEqual([]);
      if (
        [
          "attach-due",
          "restart-attach-due",
          "after-snapshot",
          "activate-after-snapshot",
          "activate-b-after-snapshot",
          "restart-during-replay",
          "stop-after-covered",
          "replacement-after-stop",
          "restart-after-timer",
        ].includes(when)
      ) {
        expect(toastSpy).not.toHaveBeenCalled();
        expect(trackSpy).not.toHaveBeenCalled();
        expect(onReset).not.toHaveBeenCalled();
      }
      unsubscribeResets();
      bridge.dispose();
      kernel.dispose();
      client.dispose();
      authority.dispose();
    },
  );

  it("narrates a speculative return only when it becomes ready", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: ["a", "b"].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      identityKey: "acct-speculative-toast",
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    onTestFinished(() => {
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    });
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      authority.client.reportEvidence({
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
    await session("a", "a1", "established");
    await session("b", "b1", "established");
    await session("a", "a1", "lost");
    killHost(authority.engine, "a");
    await session("a", "a2", "established");
    await session("a", "a2", "lost");
    await session("b", "b1", "lost");
    toastSpy.mockClear();
    killHost(authority.engine, "b");
    expect(authority.engine.snapshot().effectiveHostId).toBe("a");
    expect(toastSpy).not.toHaveBeenCalled();
    await session("a", "a3", "established");
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
  });

  it.each([false, true])(
    "narrates a sole computer's return after an empty window (restart=%s)",
    async (restart) => {
      const authority = buildAuthority({
        localHostId: null,
        hosts: [
          { hostId: "a", kind: "remote", teamOwned: false, route: "relay" },
        ],
        identityKey: "acct-sole-return",
        poolConfigured: true,
      });
      const kernel = await startKernel(authority.client);
      const bridge = mountBridge({ client: authority.client, kernel });
      const toastSpy = vi.spyOn(toast, "info");
      onTestFinished(() => {
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      });
      const session = async (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) => {
        await authority.client.reportEvidence({
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind:
            hostId === POOL_HOST_ID ? "pool-direct" : "remote-relay",
          at: authority.clock.now(),
        });
      };
      await session(POOL_HOST_ID, "pool", "established");
      toastSpy.mockClear();
      await session("a", "a1", "established");
      expect(toastSpy).not.toHaveBeenCalled();
      await session("a", "a1", "lost");
      killHost(authority.engine, "a");
      expect(authority.engine.snapshot().effectiveHostId).toBeNull();
      toastSpy.mockClear();
      await authority.client.reportEvidence({
        kind: "dial",
        hostId: "a",
        attemptId: "return-dial",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
      expect(authority.engine.snapshot().effectiveHostId).toBe("a");
      expect(toastSpy).not.toHaveBeenCalled();
      if (restart) {
        await authority.client.reportEvidence({
          kind: "restart-intent",
          hostId: "a",
          tombstoneId: "restart-a",
          expiresAt: null,
          at: authority.clock.now(),
        });
      }
      await session("a", "a2", "established");
      expect(authority.engine.snapshot().effectiveHostId).toBe("a");
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
      authority.clock.advance(5_000);
      expect(toastSpy).toHaveBeenCalledTimes(1);
    },
  );

  it("narrates a real return while the pool completes its serving credit", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: ["a", "b"].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      identityKey: "acct-pool-early-return",
      poolConfigured: true,
    });
    const kernel = await startKernel(authority.client);
    const bridge = mountBridge({ client: authority.client, kernel });
    const toastSpy = vi.spyOn(toast, "info");
    onTestFinished(() => {
      bridge.dispose();
      kernel.dispose();
      authority.dispose();
    });
    const session = async (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) => {
      await authority.client.reportEvidence({
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: hostId === POOL_HOST_ID ? "pool-direct" : "remote-relay",
        at: authority.clock.now(),
      });
    };
    await session(POOL_HOST_ID, "pool", "established");
    await session("a", "a1", "established");
    await session("a", "a1", "lost");
    killHost(authority.engine, "a");
    expect(authority.engine.snapshot().effectiveHostId).toBe("b");
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    toastSpy.mockClear();
    await session("a", "a2", "established");
    expect(authority.engine.snapshot().effectiveHostId).toBe("a");
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(toastSpy).toHaveBeenCalledExactlyOnceWith("Switched to a");
  });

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

  it("narrates nothing when a computer the window never left goes offline", async () => {
    const authority = buildAuthority({
      localHostId: null,
      hosts: [
        {
          hostId: "second",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: "third",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      identityKey: "acct-awaited-only",
      poolConfigured: true,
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
    const session = async (
      hostId: string,
      transition: "established" | "lost",
    ): Promise<void> => {
      await authority.client.reportEvidence({
        kind: "session",
        hostId,
        sessionId: `${hostId}-s`,
        transition,
        transportKind: hostId === POOL_HOST_ID ? "pool-direct" : "remote-relay",
        at: 0,
      });
    };
    await session(POOL_HOST_ID, "established");
    await session("second", "established");
    await session("third", "established");
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "second",
    );
    await session("third", "lost");
    const settledEvents = selectionEvents.length;
    toastSpy.mockClear();
    trackSpy.mockClear();
    onReset.mockClear();

    killHost(authority.engine, "third");
    // In-process evidence commits and delivers synchronously. The lease is
    // the observable completion of the three refusals before the negative check.
    expect(
      authority.engine
        .snapshot()
        .leases.find((lease) => lease.hostId === "third")?.status,
    ).toBe("dead");

    const added = selectionEvents.slice(settledEvents);
    expect(added).toHaveLength(0);
    const store = useSelectionAuthorityStore.getState();
    expect(store.awaitedHostIds).toEqual([]);
    expect(store.effectiveHostId).toBe("second");
    expect(store.servingPeer).toEqual({ kind: "computer", hostId: "second" });
    expect(toastSpy).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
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
    expect(pushes.calls.length).toBe(pushesAtDispose);
    expect(useSelectionAuthorityStore.getState().attached).toBe(false);

    pushes.unsubscribe();
    kernel.dispose();
    authority.dispose();
  });
});
