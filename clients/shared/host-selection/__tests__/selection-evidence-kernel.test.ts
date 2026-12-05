import { describe, expect, it } from "vitest";
import {
  type ActivateResult,
  type HostLeaseSnapshot,
  type LiveSessionAnnouncement,
  type SelectionAttachResult,
  type SelectionAuthorityClient,
  type SelectionChange,
  type SelectionEvidenceReport,
  type SelectionReattachRequired,
  type SelectionRevisioned,
  type SelectionSubscription,
} from "../selection-authority-contract";
import { silentAuthorityLog } from "../selection-authority-engine";
import {
  SelectionEvidenceKernel,
  type SelectionKernelSnapshot,
} from "../selection-evidence-kernel";

/**
 * Records every call the kernel makes, in order, and gives the test full
 * control over the attach result - the plan wants a fake
 * `SelectionAuthorityClient`, not a real engine, for this file.
 */
class FakeAuthorityClient implements SelectionAuthorityClient {
  readonly callOrder: string[] = [];
  readonly attachCalls: Array<{
    readonly callerContractVersion: number;
    readonly liveSessions: readonly LiveSessionAnnouncement[];
  }> = [];
  readonly reportEvidenceCalls: SelectionEvidenceReport[] = [];
  readonly activateCalls: string[] = [];

  attachImpl: (
    callerContractVersion: number,
    liveSessions: readonly LiveSessionAnnouncement[],
  ) => Promise<SelectionAttachResult> = () =>
    Promise.resolve({ ok: false, kind: "superseded" });

  private readonly selectionListeners = new Set<
    (event: SelectionRevisioned<SelectionChange>) => void
  >();
  private readonly leaseListeners = new Set<
    (event: SelectionRevisioned<readonly HostLeaseSnapshot[]>) => void
  >();
  private readonly reattachListeners = new Set<
    (event: SelectionReattachRequired) => void
  >();

  attach(
    callerContractVersion: number,
    liveSessions: readonly LiveSessionAnnouncement[],
  ): Promise<SelectionAttachResult> {
    this.callOrder.push("attach");
    this.attachCalls.push({ callerContractVersion, liveSessions });
    return this.attachImpl(callerContractVersion, liveSessions);
  }

  reportEvidence(report: SelectionEvidenceReport): Promise<void> {
    this.reportEvidenceCalls.push(report);
    return Promise.resolve();
  }

  activate(hostId: string): Promise<ActivateResult> {
    this.activateCalls.push(hostId);
    return Promise.resolve({ ok: false, reason: "unrecognized" });
  }

  onSelectionChanged(
    listener: (event: SelectionRevisioned<SelectionChange>) => void,
  ): SelectionSubscription {
    this.callOrder.push("onSelectionChanged");
    this.selectionListeners.add(listener);
    return { dispose: () => this.selectionListeners.delete(listener) };
  }

  onLeasesChanged(
    listener: (
      event: SelectionRevisioned<readonly HostLeaseSnapshot[]>,
    ) => void,
  ): SelectionSubscription {
    this.callOrder.push("onLeasesChanged");
    this.leaseListeners.add(listener);
    return { dispose: () => this.leaseListeners.delete(listener) };
  }

  onReattachRequired(
    listener: (event: SelectionReattachRequired) => void,
  ): SelectionSubscription {
    this.callOrder.push("onReattachRequired");
    this.reattachListeners.add(listener);
    return { dispose: () => this.reattachListeners.delete(listener) };
  }

  emitSelection(event: SelectionRevisioned<SelectionChange>): void {
    for (const listener of Array.from(this.selectionListeners)) listener(event);
  }

  emitLeases(event: SelectionRevisioned<readonly HostLeaseSnapshot[]>): void {
    for (const listener of Array.from(this.leaseListeners)) listener(event);
  }

  emitReattach(event: SelectionReattachRequired): void {
    for (const listener of Array.from(this.reattachListeners)) listener(event);
  }
}

function okAttach(revision: number): SelectionAttachResult {
  return {
    ok: true,
    incarnationId: "inc-1",
    snapshot: {
      contractVersion: 1,
      revision,
      preferredHostId: null,
      targetHostId: null,
      effectiveHostId: null,
      servingPeer: null,
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: [],
    },
  };
}

describe("SelectionEvidenceKernel - start choreography", () => {
  it("registers the three listeners before calling attach", () => {
    const client = new FakeAuthorityClient();
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    void kernel.start();
    expect(client.callOrder.slice(0, 4)).toEqual([
      "onSelectionChanged",
      "onLeasesChanged",
      "onReattachRequired",
      "attach",
    ]);
  });

  it("sessions established before start() are carried in the attach inventory", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    kernel.sessionEstablished("H", "s1", "local-ws", undefined);
    await kernel.start();

    expect(client.attachCalls[0]?.liveSessions).toEqual([
      { hostId: "H", sessionId: "s1", transportKind: "local-ws" },
    ]);
  });
});

describe("SelectionEvidenceKernel - session evidence", () => {
  it("sessionEstablished/sessionLost update the inventory and report the matching evidence", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();

    kernel.sessionEstablished("H", "s1", "local-ws", undefined);
    expect(
      client.reportEvidenceCalls[client.reportEvidenceCalls.length - 1],
    ).toEqual({
      kind: "session",
      hostId: "H",
      sessionId: "s1",
      transition: "established",
      transportKind: "local-ws",
      at: 0,
    });
    expect(kernel.localSessionCount("H")).toBe(1);

    kernel.sessionLost("H", "s1", "local-ws");
    expect(
      client.reportEvidenceCalls[client.reportEvidenceCalls.length - 1],
    ).toEqual({
      kind: "session",
      hostId: "H",
      sessionId: "s1",
      transition: "lost",
      transportKind: "local-ws",
      at: 0,
    });
    expect(kernel.localSessionCount("H")).toBe(0);
  });
});

describe("SelectionEvidenceKernel - dial evidence shapes", () => {
  it("each reportDial* produces the exact contract shape; confirmed-refusal only comes from reportDialRefusal and reportDialHostAbsent", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 42,
      log: silentAuthorityLog,
    });
    await kernel.start();
    client.reportEvidenceCalls.length = 0;

    kernel.reportDialSuccess("H", "a1", "local-ws", undefined);
    kernel.reportDialTimeout("H", "a2", "local-ws");
    kernel.reportDialIndeterminate("H", "a3", "local-ws");
    kernel.reportDialRefusal("H", "a4", "local-ws");
    kernel.reportDialHostAbsent("H", "a5", "park-1", "remote-relay");

    expect(client.reportEvidenceCalls).toEqual([
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a1",
        outcome: "success",
        absentParkId: null,
        transportKind: "local-ws",
        at: 42,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a2",
        outcome: "timeout",
        absentParkId: null,
        transportKind: "local-ws",
        at: 42,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a3",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "local-ws",
        at: 42,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a4",
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "local-ws",
        at: 42,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a5",
        outcome: "confirmed-refusal",
        absentParkId: "park-1",
        transportKind: "remote-relay",
        at: 42,
      },
    ]);
  });
});

describe("SelectionEvidenceKernel - host absence ended", () => {
  it("sends the exact host-absence-ended shape, awake or asleep", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 42,
      log: silentAuthorityLog,
    });
    await kernel.start();
    client.reportEvidenceCalls.length = 0;

    kernel.reportHostAbsenceEnded("H", "park-1", "remote-relay");
    kernel.noteSuspended();
    kernel.reportHostAbsenceEnded("G", "park-2", "remote-relay");

    expect(client.reportEvidenceCalls).toEqual([
      {
        kind: "host-absence-ended",
        hostId: "H",
        parkId: "park-1",
        transportKind: "remote-relay",
        at: 42,
      },
      {
        kind: "host-absence-ended",
        hostId: "G",
        parkId: "park-2",
        transportKind: "remote-relay",
        at: 42,
      },
    ]);
  });
});

describe("SelectionEvidenceKernel - the window's sleep is not host evidence", () => {
  async function startedKernel(): Promise<{
    readonly client: FakeAuthorityClient;
    readonly kernel: SelectionEvidenceKernel;
    readonly clock: { now: number };
  }> {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const clock = { now: 0 };
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => clock.now,
      log: silentAuthorityLog,
    });
    await kernel.start();
    return { client, kernel, clock };
  }

  function dialOutcomes(
    client: FakeAuthorityClient,
  ): Array<{ readonly attemptId: string; readonly outcome: string }> {
    return client.reportEvidenceCalls.flatMap((report) =>
      report.kind === "dial"
        ? [{ attemptId: report.attemptId, outcome: report.outcome }]
        : [],
    );
  }

  it("holds a loss seen while asleep until the wake, and no failure while asleep counts", async () => {
    const { client, kernel, clock } = await startedKernel();
    kernel.sessionEstablished("H", "s1", "remote-relay", undefined);
    clock.now = 10;
    kernel.noteSuspended();
    client.reportEvidenceCalls.length = 0;

    clock.now = 100;
    kernel.sessionLost("H", "s1", "remote-relay");
    kernel.reportDialRefusal("H", "s1-lost", "remote-relay");
    kernel.reportDialTimeout("H", "a2", "remote-relay");
    kernel.reportDialHostAbsent("H", "a3", "park-1", "remote-relay");
    expect(client.reportEvidenceCalls).toEqual([
      {
        kind: "dial",
        hostId: "H",
        attemptId: "s1-lost",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "remote-relay",
        at: 100,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a2",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "remote-relay",
        at: 100,
      },
      {
        kind: "dial",
        hostId: "H",
        attemptId: "a3",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "remote-relay",
        at: 100,
      },
    ]);

    clock.now = 200;
    kernel.noteResumed();
    expect(client.reportEvidenceCalls.slice(3)).toEqual([
      {
        kind: "session",
        hostId: "H",
        sessionId: "s1",
        transition: "lost",
        transportKind: "remote-relay",
        at: 200,
      },
    ]);
  });

  it("after the wake, the failure that follows losing a session from before the sleep is inert, and the next one counts", async () => {
    const { client, kernel, clock } = await startedKernel();
    kernel.sessionEstablished("H", "s1", "remote-relay", undefined);
    clock.now = 10;
    kernel.noteSuspended();
    clock.now = 200;
    kernel.noteResumed();
    client.reportEvidenceCalls.length = 0;

    // The transport retracts the session before it reports the refusal.
    kernel.sessionLost("H", "s1", "remote-relay");
    kernel.reportDialRefusal("H", "s1-lost", "remote-relay");
    kernel.reportDialRefusal("H", "a2", "remote-relay");

    expect(dialOutcomes(client)).toEqual([
      { attemptId: "s1-lost", outcome: "indeterminate" },
      { attemptId: "a2", outcome: "confirmed-refusal" },
    ]);
  });

  it("orders sessions and sleeps by when they happened, whatever the clock reads", async () => {
    const { client, kernel, clock } = await startedKernel();
    clock.now = 1000;
    kernel.sessionEstablished("H", "s1", "remote-relay", undefined);
    // The clock moves back before the sleep, then again after the wake.
    clock.now = 900;
    kernel.noteSuspended();
    kernel.noteResumed();
    clock.now = 500;
    kernel.sessionEstablished("H", "s2", "remote-relay", undefined);
    client.reportEvidenceCalls.length = 0;

    kernel.sessionLost("H", "s1", "remote-relay");
    kernel.reportDialRefusal("H", "s1-lost", "remote-relay");
    kernel.sessionLost("H", "s2", "remote-relay");
    kernel.reportDialRefusal("H", "s2-lost", "remote-relay");

    expect(dialOutcomes(client)).toEqual([
      { attemptId: "s1-lost", outcome: "indeterminate" },
      { attemptId: "s2-lost", outcome: "confirmed-refusal" },
    ]);
  });

  it("a session opened after the wake counts when it is lost", async () => {
    const { client, kernel, clock } = await startedKernel();
    clock.now = 10;
    kernel.noteSuspended();
    clock.now = 200;
    kernel.noteResumed();
    kernel.sessionEstablished("H", "s2", "remote-relay", undefined);
    client.reportEvidenceCalls.length = 0;

    kernel.sessionLost("H", "s2", "remote-relay");
    kernel.reportDialRefusal("H", "s2-lost", "remote-relay");

    expect(dialOutcomes(client)).toEqual([
      { attemptId: "s2-lost", outcome: "confirmed-refusal" },
    ]);
  });

  it("a session opening ends a sleep whose wake signal never came", async () => {
    const { client, kernel, clock } = await startedKernel();
    kernel.sessionEstablished("H", "s1", "remote-relay", undefined);
    clock.now = 10;
    kernel.noteSuspended();
    clock.now = 100;
    kernel.sessionLost("H", "s1", "remote-relay");
    client.reportEvidenceCalls.length = 0;

    clock.now = 200;
    kernel.sessionEstablished("H", "s2", "remote-relay", "host-run-after-wake");
    kernel.reportDialTimeout("G", "a1", "remote-relay");

    expect(client.reportEvidenceCalls).toEqual([
      {
        kind: "session",
        hostId: "H",
        sessionId: "s1",
        transition: "lost",
        transportKind: "remote-relay",
        at: 200,
      },
      {
        kind: "session",
        hostId: "H",
        sessionId: "s2",
        transition: "established",
        transportKind: "remote-relay",
        hostInstanceId: "host-run-after-wake",
        at: 200,
      },
      {
        kind: "dial",
        hostId: "G",
        attemptId: "a1",
        outcome: "timeout",
        absentParkId: null,
        transportKind: "remote-relay",
        at: 200,
      },
    ]);
  });
});

describe("SelectionEvidenceKernel - compat evidence", () => {
  it("reportCompatVerdict emits the compatible arm with incompatibility null and the incompatible arm with its detail", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 7,
      log: silentAuthorityLog,
    });
    await kernel.start();
    client.reportEvidenceCalls.length = 0;

    kernel.reportCompatVerdict({
      hostId: "H",
      probedOnSessionId: "s1",
      hostVersion: "1.2.3",
      incompatibility: null,
    });
    kernel.reportCompatVerdict({
      hostId: "H",
      probedOnSessionId: "s1",
      hostVersion: "1.2.3",
      incompatibility: {
        code: "protocol-major-behind",
        hostVersion: "1.2.3",
        minSupportedVersion: "2.0.0",
        clientCompatibility: null,
      },
    });

    expect(client.reportEvidenceCalls).toEqual([
      {
        kind: "compat",
        hostId: "H",
        probedOnSessionId: "s1",
        hostVersion: "1.2.3",
        verdict: "compatible",
        incompatibility: null,
        at: 7,
      },
      {
        kind: "compat",
        hostId: "H",
        probedOnSessionId: "s1",
        hostVersion: "1.2.3",
        verdict: "incompatible",
        incompatibility: {
          code: "protocol-major-behind",
          hostVersion: "1.2.3",
          minSupportedVersion: "2.0.0",
          clientCompatibility: null,
        },
        at: 7,
      },
    ]);
  });
});

describe("SelectionEvidenceKernel - reattach", () => {
  it("re-attaches carrying the current inventory on reattachRequired", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();

    kernel.sessionEstablished("H", "s1", "local-ws", undefined);
    const attachCallsBefore = client.attachCalls.length;

    client.emitReattach({ revision: 1 });

    expect(client.attachCalls.length).toBe(attachCallsBefore + 1);
    expect(
      client.attachCalls[client.attachCalls.length - 1]?.liveSessions,
    ).toEqual([{ hostId: "H", sessionId: "s1", transportKind: "local-ws" }]);
  });
});

describe("SelectionEvidenceKernel - render surface", () => {
  it("drops an unnarrated return when a later Activate chooses the same host", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();
    const change: SelectionChange = {
      preferredHostId: null,
      targetHostId: null,
      effectiveHostId: "a",
      previousEffectiveHostId: "b",
      servingPeer: { kind: "pool" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      cause: "recovery",
      returnedToLeftHost: true,
    };
    client.emitSelection({ revision: 1, change });
    client.emitSelection({
      revision: 2,
      change: {
        ...change,
        previousEffectiveHostId: "a",
        returnedToLeftHost: false,
        cause: "activate",
      },
    });
    expect(kernel.takeReturnNotice()).toBeNull();
    kernel.dispose();
  });
  it("keeps a return notice across serving-only changes until consumed", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();
    const change: SelectionChange = {
      preferredHostId: null,
      targetHostId: null,
      effectiveHostId: "a",
      previousEffectiveHostId: "b",
      servingPeer: { kind: "pool" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      cause: "recovery",
      returnedToLeftHost: true,
    };
    client.emitSelection({ revision: 1, change });
    client.emitSelection({
      revision: 2,
      change: {
        ...change,
        previousEffectiveHostId: "a",
        returnedToLeftHost: false,
        servingPeer: { kind: "computer", hostId: "b" },
      },
    });
    expect(kernel.takeReturnNotice()?.revision).toBe(1);
    expect(kernel.takeReturnNotice()).toBeNull();
    kernel.dispose();
  });
  it("selection and leases events update snapshot() and fire onChange", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () => Promise.resolve(okAttach(0));
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    const changes: SelectionKernelSnapshot[] = [];
    kernel.onChange((snapshot) => changes.push(snapshot));
    await kernel.start();
    expect(kernel.snapshot().attached).toBe(true);

    client.emitSelection({
      revision: 1,
      change: {
        preferredHostId: null,
        targetHostId: "H",
        effectiveHostId: "H",
        servingPeer: { kind: "computer", hostId: "H" },
        noPeerPresentation: null,
        awaitedHostIds: [],
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });
    expect(kernel.snapshot().targetHostId).toBe("H");
    expect(kernel.snapshot().effectiveHostId).toBe("H");

    client.emitLeases({
      revision: 2,
      change: [{ hostId: "H", status: "ready", dead: null }],
    });
    expect(kernel.snapshot().leases).toEqual([
      { hostId: "H", status: "ready", dead: null },
    ]);

    expect(changes.length).toBeGreaterThan(0);
  });

  it("a failed attach leaves attached:false and does not retry", async () => {
    const client = new FakeAuthorityClient();
    client.attachImpl = () =>
      Promise.resolve({ ok: false, kind: "superseded" });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();

    expect(kernel.snapshot().attached).toBe(false);
    expect(client.attachCalls.length).toBe(1);
  });
});

// --------------------------------------------------- P1.1 fixup round (cold
// review blockers C1-C3).

function okAttachWithTarget(
  revision: number,
  targetHostId: string,
): SelectionAttachResult {
  return {
    ok: true,
    incarnationId: `inc-${targetHostId}`,
    snapshot: {
      contractVersion: 1,
      revision,
      preferredHostId: null,
      targetHostId,
      effectiveHostId: null,
      servingPeer: null,
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: [],
    },
  };
}

describe("SelectionEvidenceKernel - C1: applied-revision ordering", () => {
  it("a leases event at R+1 delivered before the pending attach resolves with snapshot R is never overwritten by R", async () => {
    const client = new FakeAuthorityClient();
    let resolveAttach: (result: SelectionAttachResult) => void = () =>
      undefined;
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolveAttach = resolve;
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    const startPromise = kernel.start();

    // Exactly the real order: the client replays buffered events before its
    // attach promise settles.
    const laterLeases: readonly HostLeaseSnapshot[] = [
      { hostId: "H", status: "ready", dead: null },
    ];
    client.emitLeases({ revision: 6, change: laterLeases });

    resolveAttach({
      ok: true,
      incarnationId: "inc-1",
      snapshot: {
        contractVersion: 1,
        revision: 5,
        preferredHostId: null,
        targetHostId: null,
        effectiveHostId: null,
        servingPeer: null,
        noPeerPresentation: null,
        awaitedHostIds: [],
        leases: [{ hostId: "H", status: "connecting", dead: null }],
      },
    });
    await startPromise;

    expect(kernel.snapshot().attached).toBe(true);
    expect(kernel.snapshot().leases).toEqual(laterLeases);
  });
});

describe("SelectionEvidenceKernel - C2: only the latest attach attempt may publish", () => {
  it("an older attempt resolving after a newer one never flips the published state back", async () => {
    const client = new FakeAuthorityClient();
    const resolvers: Array<(result: SelectionAttachResult) => void> = [];
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolvers.push(resolve);
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    const startPromise = kernel.start(); // attempt #1, left pending
    client.emitReattach({ revision: 1 }); // starts attempt #2, also pending
    expect(resolvers.length).toBe(2);

    // #2 (the latest) resolves first with account B's state; #1 (stale)
    // resolves after with account A's state, at a HIGHER revision than B's -
    // so a pure revision-ordering guard alone would let it through. Only the
    // attempt gate (not the revision) is what must reject it.
    const resolveAttempt1 = resolvers[0];
    const resolveAttempt2 = resolvers[1];
    resolveAttempt2(okAttachWithTarget(5, "B-host"));
    resolveAttempt1(okAttachWithTarget(10, "A-host"));
    await startPromise;

    expect(kernel.snapshot().targetHostId).toBe("B-host");

    // Letting further microtask ticks pass does not resurrect A's state.
    await Promise.resolve();
    await Promise.resolve();
    expect(kernel.snapshot().targetHostId).toBe("B-host");
  });
});

function attachSnapshot(input: {
  readonly revision: number;
  readonly preferredHostId: string | null;
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
}): SelectionAttachResult {
  return {
    ok: true,
    incarnationId: `inc-${input.revision}`,
    snapshot: {
      contractVersion: 1,
      revision: input.revision,
      preferredHostId: input.preferredHostId,
      targetHostId: input.targetHostId,
      effectiveHostId: input.effectiveHostId,
      servingPeer:
        input.effectiveHostId === null
          ? null
          : { kind: "computer", hostId: input.effectiveHostId },
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: input.leases,
    },
  };
}

describe("SelectionEvidenceKernel - closure round: per-slice snapshot merge", () => {
  it("a lease-only replay before the pending attach resolves still gets the snapshot's selection tuple", async () => {
    const client = new FakeAuthorityClient();
    let resolveAttach: (result: SelectionAttachResult) => void = () =>
      undefined;
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolveAttach = resolve;
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    const startPromise = kernel.start();

    // Exactly the real order: the client replays buffered events before its
    // attach promise settles. Only leasesChanged is replayed here - the
    // selection slice has nothing newer than the snapshot that is about to
    // land.
    const replayedLeases: readonly HostLeaseSnapshot[] = [
      { hostId: "L1", status: "ready", dead: null },
    ];
    client.emitLeases({ revision: 6, change: replayedLeases });

    resolveAttach(
      attachSnapshot({
        revision: 5,
        preferredHostId: "H",
        targetHostId: "H",
        effectiveHostId: "H",
        leases: [{ hostId: "L0", status: "connecting", dead: null }],
      }),
    );
    await startPromise;

    expect(kernel.snapshot()).toEqual({
      attached: true,
      preferredHostId: "H",
      targetHostId: "H",
      effectiveHostId: "H",
      servingPeer: { kind: "computer", hostId: "H" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: replayedLeases,
      // The selection slice took the SNAPSHOT, so it reports the snapshot's
      // revision - not the replayed leases' higher one. Per-slice is the whole
      // point, and the bridge's narration gate reads exactly this number to
      // decide whether the window has applied the event it is about to
      // narrate.
      selectionRevision: 5,
    });
  });

  it("a selection-only replay before the pending attach resolves still gets the snapshot's leases", async () => {
    const client = new FakeAuthorityClient();
    let resolveAttach: (result: SelectionAttachResult) => void = () =>
      undefined;
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolveAttach = resolve;
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    const startPromise = kernel.start();

    // Mirror of the lease-only case: only selectionChanged is replayed, so
    // the leases slice has nothing newer than the snapshot about to land.
    client.emitSelection({
      revision: 6,
      change: {
        preferredHostId: null,
        targetHostId: "S-host",
        effectiveHostId: "S-host",
        servingPeer: { kind: "computer", hostId: "S-host" },
        noPeerPresentation: null,
        awaitedHostIds: [],
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });

    const snapshotLeases: readonly HostLeaseSnapshot[] = [
      { hostId: "H0", status: "ready", dead: null },
    ];
    resolveAttach(
      attachSnapshot({
        revision: 5,
        preferredHostId: null,
        targetHostId: null,
        effectiveHostId: null,
        leases: snapshotLeases,
      }),
    );
    await startPromise;

    expect(kernel.snapshot()).toEqual({
      attached: true,
      preferredHostId: null,
      targetHostId: "S-host",
      effectiveHostId: "S-host",
      servingPeer: { kind: "computer", hostId: "S-host" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: snapshotLeases,
      // Mirror of the case above: here the REPLAY won the selection slice, so
      // the reported revision is the replay's, not the snapshot's.
      selectionRevision: 6,
    });
  });

  it("a re-attach's higher-revision snapshot replaces BOTH slices - no field of the outgoing identity survives", async () => {
    const client = new FakeAuthorityClient();
    const resolvers: Array<(result: SelectionAttachResult) => void> = [];
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolvers.push(resolve);
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });

    const startPromise = kernel.start();
    expect(resolvers.length).toBe(1);
    const leasesA: readonly HostLeaseSnapshot[] = [
      { hostId: "A-host", status: "ready", dead: null },
    ];
    resolvers[0](
      attachSnapshot({
        revision: 5,
        preferredHostId: "A-host",
        targetHostId: "A-host",
        effectiveHostId: "A-host",
        leases: leasesA,
      }),
    );
    await startPromise;
    expect(kernel.snapshot()).toEqual({
      attached: true,
      preferredHostId: "A-host",
      targetHostId: "A-host",
      effectiveHostId: "A-host",
      servingPeer: { kind: "computer", hostId: "A-host" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: leasesA,
      selectionRevision: 5,
    });

    // The identity transition: the client rotates to a fresh generation and
    // the kernel re-attaches with a strictly higher-revision snapshot
    // carrying account B's state.
    client.emitReattach({ revision: 10 });
    expect(resolvers.length).toBe(2);
    const leasesB: readonly HostLeaseSnapshot[] = [
      { hostId: "B-host", status: "connecting", dead: null },
    ];
    resolvers[1](
      attachSnapshot({
        revision: 20,
        preferredHostId: "B-host",
        targetHostId: "B-host",
        effectiveHostId: "B-host",
        leases: leasesB,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(kernel.snapshot()).toEqual({
      attached: true,
      preferredHostId: "B-host",
      targetHostId: "B-host",
      effectiveHostId: "B-host",
      servingPeer: { kind: "computer", hostId: "B-host" },
      noPeerPresentation: null,
      awaitedHostIds: [],
      leases: leasesB,
      // The re-attach's revision, so nothing of the outgoing identity - not
      // even the revision the window last narrated against - survives.
      selectionRevision: 20,
    });
  });
});

describe("SelectionEvidenceKernel - C3: nothing publishes after dispose", () => {
  it("an attach that resolves ok:true after dispose triggers no onChange notification and leaves the snapshot detached", async () => {
    const client = new FakeAuthorityClient();
    let resolveAttach: (result: SelectionAttachResult) => void = () =>
      undefined;
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolveAttach = resolve;
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    const changes: SelectionKernelSnapshot[] = [];
    kernel.onChange((snapshot) => changes.push(snapshot));

    const startPromise = kernel.start();
    kernel.dispose();

    resolveAttach(okAttachWithTarget(5, "H"));
    await startPromise;

    expect(changes).toEqual([]);
    expect(kernel.snapshot().attached).toBe(false);
  });
});

describe("SelectionEvidenceKernel - awaited computers", () => {
  it("a selection change and a fresher attach snapshot each carry the awaited computers", async () => {
    const client = new FakeAuthorityClient();
    const resolvers: Array<(result: SelectionAttachResult) => void> = [];
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolvers.push(resolve);
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    const startPromise = kernel.start();
    resolvers[0](okAttach(0));
    await startPromise;
    expect(kernel.snapshot().awaitedHostIds).toEqual([]);

    client.emitSelection({
      revision: 1,
      change: {
        preferredHostId: null,
        targetHostId: "H",
        effectiveHostId: "G",
        servingPeer: { kind: "computer", hostId: "G" },
        noPeerPresentation: null,
        awaitedHostIds: ["H"],
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });
    expect(kernel.snapshot().awaitedHostIds).toEqual(["H"]);

    client.emitReattach({ revision: 2 });
    resolvers[1]({
      ok: true,
      incarnationId: "inc-2",
      snapshot: {
        contractVersion: 1,
        revision: 5,
        preferredHostId: null,
        targetHostId: "H",
        effectiveHostId: "G",
        servingPeer: { kind: "computer", hostId: "G" },
        noPeerPresentation: null,
        awaitedHostIds: ["F", "H"],
        leases: [],
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(kernel.snapshot().awaitedHostIds).toEqual(["F", "H"]);
  });

  it("an attach snapshot older than the applied change keeps the change's awaited computers", async () => {
    const client = new FakeAuthorityClient();
    let resolveAttach: (result: SelectionAttachResult) => void = () =>
      undefined;
    client.attachImpl = () =>
      new Promise<SelectionAttachResult>((resolve) => {
        resolveAttach = resolve;
      });
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    const startPromise = kernel.start();
    client.emitSelection({
      revision: 9,
      change: {
        preferredHostId: null,
        targetHostId: null,
        effectiveHostId: "G",
        servingPeer: { kind: "computer", hostId: "G" },
        noPeerPresentation: null,
        awaitedHostIds: ["H"],
        previousEffectiveHostId: null,
        cause: "failover",
      },
    });
    resolveAttach(okAttach(4));
    await startPromise;

    expect(kernel.snapshot().awaitedHostIds).toEqual(["H"]);
  });
});
