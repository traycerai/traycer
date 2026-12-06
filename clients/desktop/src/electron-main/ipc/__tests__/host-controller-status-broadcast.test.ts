import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcHostController } from "../runner-ipc-bridge";
import type {
  HostControllerStatus,
  LocalAttemptFacts,
  MutationLaneStatus,
  MutationProgress,
} from "../../host/host-controller-types";
import {
  noteHostControllerStatusServed,
  onHostControllerStatusBroadcast,
  registerHostControllerStatusBroadcast,
  type HostControllerStatusBroadcastBridge,
} from "../host-controller-status-broadcast";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// `localAttempt` is a second REQUIRED parameter (no optional params - see
// CLAUDE.md's type-safety rules) so every existing call site must say
// explicitly what it means by "no local attempt" rather than leaning on a
// default. The D13 pins that need a live/parked/interrupted record use
// `fakeLocalAttempt` below instead.
function fakeStatus(
  download: HostControllerStatus["download"],
  localAttempt: LocalAttemptFacts | null,
): HostControllerStatus {
  return {
    download,
    mutation: null,
    installedVersion: "1.4.0",
    latestVersion: "1.4.0",
    stagedVersion: null,
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady: false,
    activation: "activated",
    reachable: true,
    localAttempt,
    removedByUser: false,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: new Date().toISOString(),
  };
}

function fakeLocalAttempt(
  overrides: Partial<LocalAttemptFacts>,
): LocalAttemptFacts {
  return {
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.0.0",
    phase: "restarting",
    continuation: null,
    updatedAt: new Date().toISOString(),
    error: null,
    liveness: "live",
    livenessObservedAtMs: Date.now(),
    ...overrides,
  };
}

// The broadcaster only exercises `getStatus`, `onMutationProgress`, and
// optionally `onMutationStatus` (`hasMutationStatus` feature-detects it at
// runtime); every other `IpcHostController` member is stubbed to throw so
// the fake stays honestly typed without asserting.
// `emitProgress`/`emitMutationStatus` drive the module under test the
// same way `HostController`'s real observers would.
type FakeHostController = IpcHostController & {
  status: HostControllerStatus;
  getStatusError: Error | null;
  getStatusCallCount(): number;
  emitProgress(): void;
  emitMutationStatus(status: MutationLaneStatus | null): void;
};

function notUsedByBroadcaster(): never {
  throw new Error("not used by the status broadcaster");
}

function fakeHostController(withMutationStatus: boolean): FakeHostController {
  const progressListeners = new Set<(progress: MutationProgress) => void>();
  const mutationStatusListeners = new Set<
    (status: MutationLaneStatus | null) => void
  >();
  let statusReads = 0;
  const base: FakeHostController = {
    lifecycleAdmissionBlock: null,
    status: fakeStatus(null, null),
    getStatusError: null,
    getStatusCallCount(): number {
      return statusReads;
    },
    async getStatus(): Promise<HostControllerStatus> {
      statusReads += 1;
      if (base.getStatusError !== null) throw base.getStatusError;
      return base.status;
    },
    convergeReady: notUsedByBroadcaster,
    stageLatest: notUsedByBroadcaster,
    applyStaged: notUsedByBroadcaster,
    activateInstalled: notUsedByBroadcaster,
    installVersion: notUsedByBroadcaster,
    installVersionFromSettingsFallback: notUsedByBroadcaster,
    registerService: notUsedByBroadcaster,
    deregisterService: notUsedByBroadcaster,
    refreshServiceDefinition: notUsedByBroadcaster,
    respawn: notUsedByBroadcaster,
    recoverIfDown: notUsedByBroadcaster,
    freePortAndRestart: notUsedByBroadcaster,
    uninstallHost: notUsedByBroadcaster,
    removeTraycer: notUsedByBroadcaster,
    isPendingRevisionRefreshQuarantined: notUsedByBroadcaster,
    onMutationProgress(
      listener: (progress: MutationProgress) => void,
    ): () => void {
      progressListeners.add(listener);
      return () => {
        progressListeners.delete(listener);
      };
    },
    emitProgress(): void {
      const progress: MutationProgress = {
        stage: null,
        percent: null,
        bytes: null,
        totalBytes: null,
        message: null,
        workUnits: null,
      };
      for (const listener of progressListeners) listener(progress);
    },
    emitMutationStatus(status: MutationLaneStatus | null): void {
      for (const listener of mutationStatusListeners) listener(status);
    },
  };
  if (!withMutationStatus) {
    return base;
  }
  const withStatusObserver: FakeHostController & {
    onMutationStatus(
      listener: (status: MutationLaneStatus | null) => void,
    ): () => void;
  } = {
    ...base,
    onMutationStatus(
      listener: (status: MutationLaneStatus | null) => void,
    ): () => void {
      mutationStatusListeners.add(listener);
      return () => {
        mutationStatusListeners.delete(listener);
      };
    },
  };
  return withStatusObserver;
}

function fakeBridge(
  hostController: IpcHostController,
): HostControllerStatusBroadcastBridge & {
  readonly fanOutCalls: Array<readonly [string, unknown]>;
} {
  const fanOutCalls: Array<readonly [string, unknown]> = [];
  return {
    options: { hostController },
    disposeFns: [],
    fanOut(channel: string, payload: unknown): void {
      fanOutCalls.push([channel, payload]);
    },
    fanOutCalls,
  };
}

function dispose(bridge: { readonly disposeFns: Array<() => void> }): void {
  for (const fn of bridge.disposeFns) fn();
}

describe("registerHostControllerStatusBroadcast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("scrubs nested diagnostics in the status event and retains their codes", async () => {
    const host = fakeHostController(false);
    const message = "cannot read /projects/private folder/settings.json";
    host.status = {
      ...fakeStatus(
        { version: "1.4.0", progress: null, lastError: message },
        fakeLocalAttempt({
          error: { code: "EIO", phase: "restarting", message },
        }),
      ),
      lastEnsureFailure: { code: "EACCES", message },
    };
    const bridge = fakeBridge(host);
    registerHostControllerStatusBroadcast(bridge);
    try {
      host.emitProgress();
      await vi.waitFor(() =>
        expect(bridge.fanOutCalls).toEqual([
          [
            "runnerHost:event:host:controllerStatusChange",
            expect.objectContaining({
              download: expect.objectContaining({
                lastError: "cannot read <path-1>",
              }),
              localAttempt: expect.objectContaining({
                error: {
                  code: "EIO",
                  phase: "restarting",
                  message: "cannot read <path-1>",
                },
              }),
              lastEnsureFailure: {
                code: "EACCES",
                message: "cannot read <path-1>",
              },
            }),
          ],
        ]),
      );
    } finally {
      dispose(bridge);
    }
  });

  it("does not broadcast on registration - every surface primes itself via its own getStatus/getStatus-after-probe read", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);

    registerHostControllerStatusBroadcast(bridge);
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.fanOutCalls).toHaveLength(0);
  });

  it("broadcasts the current status to every window when HostController reports mutation progress", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.fanOutCalls).toHaveLength(1);
    expect(bridge.fanOutCalls[0]).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      hostController.status,
    ]);
  });

  it("also broadcasts on onMutationStatus ticks when the controller exposes it", async () => {
    const hostController = fakeHostController(true);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.emitMutationStatus(null);
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.fanOutCalls).toHaveLength(1);
  });

  // A host install streams progress far faster than `getStatus()` (three JSON
  // reads plus a reachability probe) can resolve. Letting one read start per
  // tick piled thousands of concurrent fs operations onto libuv's threadpool
  // and stalled the main process, so a burst must collapse to a bounded
  // number of reads. Publishing the newest status is a property of that
  // serialization rather than a separate ordering guard.
  it("collapses a burst of mutation ticks into one in-flight read plus one trailing re-read", async () => {
    const progressListeners = new Set<() => void>();
    const resolvers: Array<(status: HostControllerStatus) => void> = [];
    const hostController = {
      getStatus: () =>
        new Promise<HostControllerStatus>((resolve) => {
          resolvers.push(resolve);
        }),
      onMutationProgress(listener: () => void): () => void {
        progressListeners.add(listener);
        return () => progressListeners.delete(listener);
      },
      emitProgress(): void {
        for (const listener of progressListeners) listener();
      },
    } as IpcHostController & { emitProgress(): void };
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    for (let tick = 0; tick < 50; tick += 1) hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    // Only the first tick started a read; the other 49 collapsed into a
    // single pending re-read rather than 49 concurrent ones.
    expect(resolvers).toHaveLength(1);

    resolvers[0]!(fakeStatus(null, null));
    await vi.advanceTimersByTimeAsync(0);
    expect(resolvers).toHaveLength(2);

    const newest = { ...fakeStatus(null, null), stagedVersion: "2.0.0" };
    resolvers[1]!(newest);
    await vi.advanceTimersByTimeAsync(0);

    // The burst drains to exactly two reads and leaves the renderer holding
    // the newest status - no third read queued behind it.
    expect(resolvers).toHaveLength(2);
    expect(bridge.fanOutCalls.at(-1)).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      newest,
    ]);
  });

  // The tick queued behind a failed read may carry the mutation's terminal
  // status. Dropping it would leave the renderer showing the operation as
  // active (controls disabled) until the idle interval fires, so the drain
  // loop must survive a failed read and still run the trailing re-read.
  it("services the queued re-read after a failed in-flight read", async () => {
    const progressListeners = new Set<() => void>();
    const reads: Array<{
      resolve: (status: HostControllerStatus) => void;
      reject: (err: Error) => void;
    }> = [];
    const hostController = {
      getStatus: () =>
        new Promise<HostControllerStatus>((resolve, reject) => {
          reads.push({ resolve, reject });
        }),
      onMutationProgress(listener: () => void): () => void {
        progressListeners.add(listener);
        return () => progressListeners.delete(listener);
      },
      emitProgress(): void {
        for (const listener of progressListeners) listener();
      },
    } as IpcHostController & { emitProgress(): void };
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(1);

    // A second tick lands while the first read is in flight, then that read
    // fails.
    hostController.emitProgress();
    reads[0]!.reject(new Error("transient getStatus failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);

    const terminal = { ...fakeStatus(null, null), stagedVersion: "2.0.0" };
    reads[1]!.resolve(terminal);
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.fanOutCalls.at(-1)).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      terminal,
    ]);
  });

  it("registers without throwing when the controller does not expose onMutationStatus", () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);

    expect(() => registerHostControllerStatusBroadcast(bridge)).not.toThrow();
  });

  it("delivers the same ticks to in-process listeners registered via onHostControllerStatusBroadcast", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    const received: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      received.push(status);
    });

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    expect(received).toEqual([hostController.status]);
  });

  it("an in-process listener that throws does not stop the fan-out or crash the broadcast", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    const secondListenerCalls: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, () => {
      throw new Error("listener boom");
    });
    onHostControllerStatusBroadcast(bridge, (status) => {
      secondListenerCalls.push(status);
    });

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.fanOutCalls).toHaveLength(1);
    expect(secondListenerCalls).toHaveLength(1);
  });

  it("falls back to the idle poll floor when nothing else triggers a tick", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    await vi.advanceTimersByTimeAsync(5_000);

    expect(bridge.fanOutCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("starts active polling while a download is in flight and stops once it clears", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      {
        version: "1.5.0",
        progress: null,
        lastError: null,
      },
      null,
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterFirstTick = hostController.getStatusCallCount();

    // Active-download cadence (750ms) is tighter than the idle floor (5s) -
    // advancing by ~2.5 active intervals should produce multiple more ticks
    // without waiting anywhere near the idle floor.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBeGreaterThan(
      afterFirstTick + 1,
    );

    hostController.status = fakeStatus(null, null);
    const afterDownloadCleared = hostController.getStatusCallCount();
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    // One more tick lands (the emitProgress that cleared `download`), then
    // active polling must have stopped - advancing well past its old cadence
    // produces no further ticks until the idle floor.
    const afterClearTick = hostController.getStatusCallCount();
    expect(afterClearTick).toBeGreaterThan(afterDownloadCleared);
    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBe(afterClearTick);
  });

  it("uses the idle poll floor after a terminal download error", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.status = fakeStatus(
      {
        version: "1.5.0",
        progress: null,
        lastError: "download failed",
      },
      null,
    );

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterError = hostController.getStatusCallCount();
    await vi.advanceTimersByTimeAsync(1_900);

    expect(hostController.getStatusCallCount()).toBe(afterError);
  });

  it("disposing stops both timers and the extra-listener registration", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    const received: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      received.push(status);
    });

    dispose(bridge);
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(bridge.fanOutCalls).toHaveLength(0);
    expect(received).toHaveLength(0);
  });

  it("warns and does not throw or broadcast when getStatus rejects", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.getStatusError = new Error("controller unreachable");

    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.fanOutCalls).toHaveLength(0);
  });

  it("falls back to the idle cadence when getStatus keeps failing during active polling", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.status = fakeStatus(
      {
        version: "1.5.0",
        progress: null,
        lastError: null,
      },
      null,
    );

    // Engage the 750ms active cadence via an in-flight download tick.
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    // The next active tick observes the failure and must drop the tight
    // cadence rather than keep hammering an unhealthy controller.
    hostController.getStatusError = new Error("controller unreachable");
    await vi.advanceTimersByTimeAsync(750);
    const readsAfterFailure = hostController.getStatusCallCount();

    // Still short of the 5s idle floor: an intact active timer would have
    // produced several more reads here.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(hostController.getStatusCallCount()).toBe(readsAfterFailure);
  });
});

// D13: `localAttempt.liveness === "live"` is the fast poll's second trigger,
// independent of the download lane - the host-down window where no
// `host.status` answers and this poll is the renderer's only source of
// phase movement. Ablation (c) - keying the fast poll on the download leg
// only - reddens `B1` below: a `live` record with `download: null` would
// never leave the idle floor.
describe("registerHostControllerStatusBroadcast: liveness-keyed fast poll (D13)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // B1: a live active record alone (no download) engages the 750ms cadence.
  it("starts active polling for a live local attempt with no download in flight", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        generation: 1,
        sequence: 1,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterFirstTick = hostController.getStatusCallCount();

    // Same shape as the download-lane cadence assertion above: ~2.5 active
    // intervals must produce more than one extra tick well inside the 5s
    // idle floor.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBeGreaterThan(
      afterFirstTick + 1,
    );
  });

  // B2: a parked record is never `live` (D13: parked is not probed), so it
  // must never leave the idle floor.
  it("stays at the idle floor for a parked local attempt", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        phase: "waiting-for-work",
        continuation: "resume-apply",
        liveness: "unknown",
        livenessObservedAtMs: null,
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterFirstTick = hostController.getStatusCallCount();

    // Well short of the 5s idle floor: an engaged active timer would have
    // produced further ticks here.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBe(afterFirstTick);
  });

  // B3: liveness alone is not progress. A held lock whose record never
  // advances must fall back to the idle floor once the 60s advance window
  // elapses, or a wedged executor would be polled at 750ms forever.
  it("drops from 750ms to the idle floor once the attempt stops advancing for 60s", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        generation: 1,
        sequence: 1,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    // Run the unchanged `(generation, sequence)` through the whole 60s
    // advance window - the active timer keeps re-publishing the identical
    // identity until the window's own elapsed check drops it.
    await vi.advanceTimersByTimeAsync(60_000);
    const afterWindowExpired = hostController.getStatusCallCount();

    // Well inside the 5s idle floor: if the active timer were still armed,
    // this would produce several more ticks.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBe(afterWindowExpired);
  });

  // B4: an advance (`sequence` moving forward) re-arms the fast cadence even
  // after the window has already dropped it to idle.
  it("re-arms the 750ms cadence when the attempt advances after the window expired", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        generation: 1,
        sequence: 1,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);

    // A fresh `sequence` on the SAME attempt is an advance - it must land
    // via a mutation-progress tick (which always publishes) and re-engage
    // the timer, independent of whether the active timer is currently armed.
    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        generation: 1,
        sequence: 2,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterAdvanceTick = hostController.getStatusCallCount();

    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBeGreaterThan(
      afterAdvanceTick + 1,
    );
  });

  // B5: a NEW `attemptId` also re-arms the window, even without a higher
  // `(generation, sequence)` than the window's own anchor - the window is
  // about "this attempt still moving", not a monotonic counter.
  it("resets the advance window on a new attemptId with no higher sequence", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a1",
        generation: 1,
        sequence: 1,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);

    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({
        attemptId: "a2",
        generation: 1,
        sequence: 1,
        liveness: "live",
      }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const afterNewAttemptTick = hostController.getStatusCallCount();

    await vi.advanceTimersByTimeAsync(1_900);
    expect(hostController.getStatusCallCount()).toBeGreaterThan(
      afterNewAttemptTick + 1,
    );
  });
});

describe("registerHostControllerStatusBroadcast: unchanged statuses", () => {
  const IDLE_POLL_MS = 5_000;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not send an idle tick whose status differs only in checkedAt, yet still tells in-process listeners", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    const received: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      received.push(status);
    });
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.fanOutCalls).toHaveLength(1);

    hostController.status = {
      ...hostController.status,
      checkedAt: "2031-01-01T00:00:00.000Z",
    };
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);

    expect(bridge.fanOutCalls).toHaveLength(1);
    expect(received.at(-1)?.checkedAt).toBe("2031-01-01T00:00:00.000Z");
    expect(received).toHaveLength(2);
    dispose(bridge);
  });

  it("sends an idle tick whose status changed", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    hostController.status = {
      ...hostController.status,
      stagedVersion: "2.0.0",
    };
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);

    expect(bridge.fanOutCalls).toHaveLength(2);
    expect(bridge.fanOutCalls[1]).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      hostController.status,
    ]);
    dispose(bridge);
  });

  it("sends the next publication after a served status read even when unchanged, then goes quiet again", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.fanOutCalls).toHaveLength(1);

    noteHostControllerStatusServed(bridge);
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.fanOutCalls).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
    expect(bridge.fanOutCalls).toHaveLength(2);
    dispose(bridge);
  });

  it("sends the next unchanged publication after a failed getStatus", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.fanOutCalls).toHaveLength(1);

    hostController.getStatusError = new Error("controller unreachable");
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    hostController.getStatusError = null;
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);

    expect(bridge.fanOutCalls).toHaveLength(2);
    dispose(bridge);
  });

  it("sends the next unchanged publication after a fanOut that threw", async () => {
    const hostController = fakeHostController(false);
    const delivered: unknown[] = [];
    let failNext = true;
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController },
      disposeFns: [],
      fanOut(_channel: string, payload: unknown): void {
        if (failNext) {
          failNext = false;
          throw new Error("window destroyed");
        }
        delivered.push(payload);
      },
    };
    registerHostControllerStatusBroadcast(bridge);
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(delivered).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);

    expect(delivered).toEqual([hostController.status]);
    dispose(bridge);
  });
});
