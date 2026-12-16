import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import { HOST_ENDPOINT_CHECK_TIMEOUT_MS } from "../../host/host-endpoint-check-timeout";
import { setAppliedLocalHostCapability } from "../../host/local-host-capability";
import {
  probeLocalHostEndpoint,
  type LocalHostEndpointQuestion,
} from "../../host/local-host-endpoint";
import type { IpcHostController } from "../runner-ipc-bridge";
import type {
  HostControllerStatus,
  LocalAttemptFacts,
  MutationLaneStatus,
  IndeterminateHostStatusFiles,
  MutationProgress,
  TimedHostControllerStatus,
  UpdateDeferralBasis,
} from "../../host/host-controller-types";
import {
  onHostControllerStatusBroadcast,
  registerHostControllerStatusBroadcast,
  type HostControllerStatusBroadcastBridge,
} from "../host-controller-status-broadcast";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The change check's two inputs, stubbed at their module seams so that one
// check settles inside the fake clock's advance: `stat` answers from `files`
// (a path not in it is missing), and the shared endpoint probe resolves as
// `answer` says. `"real"` runs the real probe against a real loopback server.
type ProbeAnswer = "answers" | "refused" | "hangs" | "real";

const statStub = vi.hoisted(() => ({
  files: new Map<
    string,
    { readonly ino: number; readonly size: number; readonly mtimeMs: number }
  >(),
}));

interface ProbeCall {
  readonly url: string;
  readonly question: LocalHostEndpointQuestion;
  readonly timeoutMs: number;
}

const probeStub = vi.hoisted(
  (): { answer: ProbeAnswer; calls: ProbeCall[] } => ({
    answer: "answers",
    calls: [],
  }),
);

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  stat: async (path: string) => {
    const stats = statStub.files.get(path);
    if (stats === undefined) {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    }
    return stats;
  },
}));

vi.mock("../../host/local-host-endpoint", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/local-host-endpoint")>();
  return {
    ...actual,
    probeLocalHostEndpoint: (
      url: string,
      question: LocalHostEndpointQuestion,
      timeoutMs: number,
    ): Promise<boolean> => {
      probeStub.calls.push({ url, question, timeoutMs });
      if (probeStub.answer === "real") {
        return actual.probeLocalHostEndpoint(url, question, timeoutMs);
      }
      if (probeStub.answer === "hangs") {
        return new Promise((resolve) => {
          setTimeout(() => resolve(false), timeoutMs);
        });
      }
      return Promise.resolve(probeStub.answer === "answers");
    },
  };
});

// Matches production `CHANGE_CHECK_MS` in host-controller-status-broadcast.ts.
const CHANGE_CHECK_MS = 3_250;
// The broadcast's fast lane while a download or a probed attempt is in flight.
const ACTIVE_POLL_MS = 750;
const INSTALL_FILE = "/status/install.json";
const STAGED_FILE = "/status/staged.json";
const HOST_URL = "ws://127.0.0.1:4000/rpc";
const LIVENESS_PATH = "/desktop-status-liveness";

function snapshotAt(websocketUrl: string): DesktopPublishedHostSnapshot {
  return {
    hostId: "host-1",
    websocketUrl,
    version: "1.4.0",
    pid: 1234,
    systemHostName: "fake-host",
    displayName: "Fake Host",
    availability: "available",
  };
}

type SnapshotListener = (snapshot: DesktopPublishedHostSnapshot | null) => void;

class FakeHost {
  snapshot: DesktopPublishedHostSnapshot | null = null;
  private readonly changeListeners = new Set<SnapshotListener>();
  private readonly recordsListeners = new Set<() => void>();

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return this.snapshot;
  }
  on(_event: "change", listener: SnapshotListener): void {
    this.changeListeners.add(listener);
  }
  off(_event: "change", listener: SnapshotListener): void {
    this.changeListeners.delete(listener);
  }
  onLifecycleRecordsChanged(listener: () => void): () => void {
    this.recordsListeners.add(listener);
    return () => {
      this.recordsListeners.delete(listener);
    };
  }
  emitChange(): void {
    for (const listener of this.changeListeners) listener(this.snapshot);
  }
  emitRecordsChanged(): void {
    for (const listener of this.recordsListeners) listener();
  }
  subscriberCount(): number {
    return this.changeListeners.size + this.recordsListeners.size;
  }
}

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
    // No host is published unless a case says so, which the check reads as
    // `none`: a status that says reachable would disagree with it.
    reachable: false,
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

// The broadcaster only exercises `readTimedStatus`, `statusInputFiles`,
// `onStatusInputsChanged`, `onMutationProgress`, and optionally
// `onMutationStatus` (`hasMutationStatus` feature-detects it at runtime);
// every other `IpcHostController` member is stubbed to throw so the fake stays
// honestly typed without asserting. `emitProgress`/`emitMutationStatus`/
// `emitStatusInputsChanged` drive the module under test the same way
// `HostController`'s real observers would.
type FakeHostController = IpcHostController & {
  status: HostControllerStatus;
  getStatusError: Error | null;
  retryStatusFilesOnChangeCheck: boolean;
  retryAttemptFactsOnChangeCheck: boolean;
  /** The deadline each read names; `null` unless a test sets one. */
  expiresAtMs: number | null;
  /** What a real read reports about each input; unset unless a test sets it. */
  indeterminateStatusFiles: IndeterminateHostStatusFiles | undefined;
  localAttemptExpiresAtMs: number | null;
  stagedStageId: string | null;
  updateDeferralBasis: UpdateDeferralBasis | null;
  directRepairs: number;
  /** The running host's endpoint the read did not refute; unset reads as none. */
  hostEndpoint: string | null | undefined;
  /**
   * The endpoint a read probes after it has taken its status, as the real
   * read does: an unanswered probe costs its whole budget and nothing follows
   * it (the identity step is skipped), an answered one costs nothing here. It
   * reports what it saw when it began. `null`: the read is instant.
   */
  readProbesUrl: string | null;
  files: readonly string[];
  readCount(): number;
  emitStatusInputsChanged(): void;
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
  const statusInputListeners = new Set<() => void>();
  let statusReads = 0;
  const base: FakeHostController = {
    lifecycleAdmissionBlock: null,
    status: fakeStatus(null, null),
    getStatusError: null,
    retryStatusFilesOnChangeCheck: false,
    retryAttemptFactsOnChangeCheck: false,
    expiresAtMs: null,
    indeterminateStatusFiles: undefined,
    localAttemptExpiresAtMs: null,
    stagedStageId: null,
    updateDeferralBasis: null,
    directRepairs: 0,
    hostEndpoint: undefined,
    readProbesUrl: null,
    files: [],
    readCount(): number {
      return statusReads;
    },
    async getStatus(): Promise<HostControllerStatus> {
      return (await base.readTimedStatus()).status;
    },
    async readTimedStatus(): Promise<TimedHostControllerStatus> {
      statusReads += 1;
      if (base.getStatusError !== null) throw base.getStatusError;
      const read: TimedHostControllerStatus = {
        status: base.status,
        expiresAtMs: base.expiresAtMs,
        retryStatusFilesOnChangeCheck: base.retryStatusFilesOnChangeCheck,
        retryAttemptFactsOnChangeCheck: base.retryAttemptFactsOnChangeCheck,
        ...(base.indeterminateStatusFiles === undefined
          ? {}
          : { indeterminateStatusFiles: base.indeterminateStatusFiles }),
        localAttemptExpiresAtMs: base.localAttemptExpiresAtMs,
        stagedStageId: base.stagedStageId,
        updateDeferralBasis: base.updateDeferralBasis,
        directRepairs: base.directRepairs,
        ...(base.hostEndpoint === undefined
          ? {}
          : { hostEndpoint: base.hostEndpoint }),
      };
      if (base.readProbesUrl !== null) {
        await probeLocalHostEndpoint(
          base.readProbesUrl,
          { kind: "upgrade" },
          HOST_ENDPOINT_CHECK_TIMEOUT_MS,
        );
      }
      return read;
    },
    statusInputFiles: () => base.files,
    onStatusInputsChanged(listener: () => void): () => void {
      statusInputListeners.add(listener);
      return () => {
        statusInputListeners.delete(listener);
      };
    },
    emitStatusInputsChanged(): void {
      for (const listener of statusInputListeners) listener();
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

type FakeBridge = HostControllerStatusBroadcastBridge & {
  readonly host: FakeHost;
  readonly fanOutCalls: Array<readonly [string, unknown]>;
  /** What the activation idle monitor's armed generation reads as. */
  activationGeneration: number | null;
};

function fakeBridge(hostController: IpcHostController): FakeBridge {
  const fanOutCalls: Array<readonly [string, unknown]> = [];
  const host = new FakeHost();
  const bridge: FakeBridge = {
    host,
    options: { hostController, host },
    disposeFns: [],
    activationGeneration: null,
    readActivationPollGeneration: () => bridge.activationGeneration,
    fanOut(channel: string, payload: unknown): void {
      fanOutCalls.push([channel, payload]);
    },
    fanOutCalls,
  };
  return bridge;
}

function dispose(bridge: { readonly disposeFns: Array<() => void> }): void {
  for (const fn of bridge.disposeFns) fn();
}

function nextPublication(
  bridge: HostControllerStatusBroadcastBridge,
): Promise<HostControllerStatus> {
  return new Promise((resolve) => {
    const unsubscribe = onHostControllerStatusBroadcast(bridge, (status) => {
      unsubscribe();
      resolve(status);
    });
  });
}

function resetCheckStubs(): void {
  statStub.files.clear();
  probeStub.answer = "answers";
  probeStub.calls.length = 0;
}

// Lands the clock one liveness timeout after a check, so each following
// `runCheck` runs exactly one check and settles it, however it is answered.
async function runFirstCheck(): Promise<void> {
  await vi.advanceTimersByTimeAsync(
    CHANGE_CHECK_MS + HOST_ENDPOINT_CHECK_TIMEOUT_MS,
  );
}

/** What the next read publishes: whether the host was reachable. */
function publishReachable(
  hostController: FakeHostController,
  reachable: boolean,
): void {
  hostController.status = { ...hostController.status, reachable };
}

async function runCheck(): Promise<void> {
  await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
}

describe("registerHostControllerStatusBroadcast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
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

  // A host install streams progress far faster than `getStatus()` (the status
  // files plus a reachability probe) can resolve. Letting one read start per
  // tick piled thousands of concurrent fs operations onto libuv's threadpool
  // and stalled the main process, so a burst must collapse to a bounded
  // number of reads. Publishing the newest status is a property of that
  // serialization rather than a separate ordering guard.
  it("collapses a burst of mutation ticks into one in-flight read plus one trailing re-read", async () => {
    const progressListeners = new Set<() => void>();
    const resolvers: Array<(status: HostControllerStatus) => void> = [];
    const hostController = {
      readTimedStatus: () =>
        new Promise<HostControllerStatus>((resolve) => {
          resolvers.push(resolve);
        }).then((status): TimedHostControllerStatus => ({
          status,
          expiresAtMs: null,
        })),
      statusInputFiles: (): readonly string[] => [],
      onStatusInputsChanged:
        (_listener: () => void): (() => void) =>
        () => {},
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
  // active (controls disabled) until the next change signal, so the drain
  // loop must survive a failed read and still run the trailing re-read.
  it("services the queued re-read after a failed in-flight read", async () => {
    const progressListeners = new Set<() => void>();
    const reads: Array<{
      resolve: (status: HostControllerStatus) => void;
      reject: (err: Error) => void;
    }> = [];
    const hostController = {
      readTimedStatus: () =>
        new Promise<HostControllerStatus>((resolve, reject) => {
          reads.push({ resolve, reject });
        }).then((status): TimedHostControllerStatus => ({
          status,
          expiresAtMs: null,
        })),
      statusInputFiles: (): readonly string[] => [],
      onStatusInputsChanged:
        (_listener: () => void): (() => void) =>
        () => {},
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

  it("publishes on the first change check, then reads and fans out nothing while the files and the host's answer stay the same", async () => {
    const hostController = fakeHostController(false);
    hostController.files = [INSTALL_FILE, STAGED_FILE];
    statStub.files.set(INSTALL_FILE, { ino: 1, size: 10, mtimeMs: 100 });
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = snapshotAt(HOST_URL);
    registerHostControllerStatusBroadcast(bridge);

    await runFirstCheck();
    expect(hostController.readCount()).toBe(1);
    expect(bridge.fanOutCalls).toHaveLength(1);

    await runCheck();
    await runCheck();
    await runCheck();

    // The checks ran, each asking the host's liveness path of the snapshot's
    // URL within the endpoint budget, and none found a reason to read.
    expect(probeStub.calls).toHaveLength(4);
    expect(probeStub.calls[0]).toEqual({
      url: HOST_URL,
      question: { kind: "answer", path: LIVENESS_PATH },
      timeoutMs: HOST_ENDPOINT_CHECK_TIMEOUT_MS,
    });
    expect(hostController.readCount()).toBe(1);
    expect(bridge.fanOutCalls).toHaveLength(1);
    dispose(bridge);
  });

  it("starts active polling while a download is in flight and stops once it clears", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    // With the first check behind it, a check that finds nothing changed reads
    // nothing, so where the next one falls cannot move the count.
    await runFirstCheck();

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
    const afterFirstTick = bridge.fanOutCalls.length;

    // Active-download cadence (750ms): ~2.5 active intervals produce several
    // more ticks.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(bridge.fanOutCalls.length).toBeGreaterThan(afterFirstTick + 1);

    hostController.status = fakeStatus(null, null);
    const afterDownloadCleared = bridge.fanOutCalls.length;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    // One more tick lands (the emitProgress that cleared `download`), then
    // active polling must have stopped - advancing well past its old cadence
    // produces no further ticks.
    const afterClearTick = bridge.fanOutCalls.length;
    expect(afterClearTick).toBeGreaterThan(afterDownloadCleared);
    await vi.advanceTimersByTimeAsync(1_900);
    expect(bridge.fanOutCalls.length).toBe(afterClearTick);
  });

  it("does not re-read on any timer after a terminal download error", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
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
    const afterError = hostController.readCount();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(hostController.readCount()).toBe(afterError);
  });

  it("disposing clears every timer and subscription and the extra-listener registration", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    const received: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      received.push(status);
    });
    // Arms all three timers: the change check, the 750ms cadence and the
    // deadline.
    hostController.status = fakeStatus(
      { version: "1.5.0", progress: null, lastError: null },
      null,
    );
    hostController.expiresAtMs = Date.now() + 60_000;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(3);

    dispose(bridge);

    expect(vi.getTimerCount()).toBe(0);
    expect(bridge.host.subscriberCount()).toBe(0);
    hostController.emitProgress();
    hostController.emitStatusInputsChanged();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostController.readCount()).toBe(1);
    expect(received).toHaveLength(1);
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

  it("drops the 750ms cadence when getStatus keeps failing during active polling", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    // The clock now sits one probe budget past a check.
    await runFirstCheck();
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
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    const readsAfterFailure = hostController.readCount();

    // Up to the next change check, which re-reads after a failed read whatever
    // the cadence: an intact active timer would still read twice here.
    const untilNextCheck =
      CHANGE_CHECK_MS - HOST_ENDPOINT_CHECK_TIMEOUT_MS - ACTIVE_POLL_MS;
    expect(untilNextCheck).toBeGreaterThanOrEqual(2 * ACTIVE_POLL_MS);
    await vi.advanceTimersByTimeAsync(untilNextCheck - 1);
    expect(hostController.readCount()).toBe(readsAfterFailure);
  });
});

describe("registerHostControllerStatusBroadcast: change check", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      change: "a status file's size changes",
      apply: () =>
        statStub.files.set(INSTALL_FILE, { ino: 1, size: 11, mtimeMs: 100 }),
    },
    {
      change: "a status file's mtime changes",
      apply: () =>
        statStub.files.set(INSTALL_FILE, { ino: 1, size: 10, mtimeMs: 101 }),
    },
    {
      change: "a status file's inode changes",
      apply: () =>
        statStub.files.set(INSTALL_FILE, { ino: 2, size: 10, mtimeMs: 100 }),
    },
    {
      change: "a missing status file is created",
      apply: () =>
        statStub.files.set(STAGED_FILE, { ino: 3, size: 5, mtimeMs: 100 }),
    },
    {
      change: "a status file is removed",
      apply: () => statStub.files.delete(INSTALL_FILE),
    },
  ])("re-reads once when $change", async ({ apply }) => {
    const hostController = fakeHostController(false);
    hostController.files = [INSTALL_FILE, STAGED_FILE];
    statStub.files.set(INSTALL_FILE, { ino: 1, size: 10, mtimeMs: 100 });
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(1);

    apply();
    await runCheck();
    expect(hostController.readCount()).toBe(2);
    expect(bridge.fanOutCalls).toHaveLength(2);

    await runCheck();
    expect(hostController.readCount()).toBe(2);
    dispose(bridge);
  });

  // `reachableBefore` and `reachableAfter` are what a read publishes before and
  // after the flip, so the published reachability agrees with the answer
  // except at the flip itself.
  it.each([
    {
      flip: "refuses the connection",
      url: HOST_URL,
      before: (): void => {},
      reachableBefore: true,
      after: (): void => {
        probeStub.answer = "refused";
      },
      reachableAfter: false,
    },
    {
      flip: "stops responding within the timeout",
      url: HOST_URL,
      before: (): void => {},
      reachableBefore: true,
      after: (): void => {
        probeStub.answer = "hangs";
      },
      reachableAfter: false,
    },
    {
      flip: "answers again",
      url: HOST_URL,
      before: (): void => {
        probeStub.answer = "refused";
      },
      reachableBefore: false,
      after: (): void => {
        probeStub.answer = "answers";
      },
      reachableAfter: true,
    },
  ])(
    "re-reads once when the published host $flip, with no file changed",
    async ({ url, before, reachableBefore, after, reachableAfter }) => {
      const hostController = fakeHostController(false);
      publishReachable(hostController, reachableBefore);
      const bridge = fakeBridge(hostController);
      bridge.host.snapshot = snapshotAt(url);
      before();
      registerHostControllerStatusBroadcast(bridge);
      await runFirstCheck();
      await runCheck();
      expect(hostController.readCount()).toBe(1);

      after();
      publishReachable(hostController, reachableAfter);
      await runCheck();
      expect(hostController.readCount()).toBe(2);

      await runCheck();
      expect(hostController.readCount()).toBe(2);
      dispose(bridge);
    },
  );

  it("publishes a host that starts hanging just after a check as unreachable within 5 s, and not before the next check plus both probe budgets", async () => {
    const hostController = fakeHostController(false);
    hostController.readProbesUrl = HOST_URL;
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = snapshotAt(HOST_URL);
    registerHostControllerStatusBroadcast(bridge);
    const published: Array<{
      readonly at: number;
      readonly reachable: boolean;
    }> = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      published.push({ at: Date.now(), reachable: status.reachable });
    });
    // The first check answers; its read is still in flight when the host hangs.
    await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
    const hangStartedAt = Date.now();
    probeStub.answer = "hangs";
    publishReachable(hostController, false);

    // The next check's probe times out, then the read's own probe does.
    await vi.advanceTimersByTimeAsync(
      CHANGE_CHECK_MS + 2 * HOST_ENDPOINT_CHECK_TIMEOUT_MS - 1,
    );
    expect(published.filter((entry) => !entry.reachable)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    const unreachable = published.filter((entry) => !entry.reachable);
    expect(unreachable).toHaveLength(1);
    expect(unreachable[0].at - hangStartedAt).toBe(
      CHANGE_CHECK_MS + 2 * HOST_ENDPOINT_CHECK_TIMEOUT_MS,
    );
    expect(unreachable[0].at - hangStartedAt).toBeLessThanOrEqual(5_000);
    dispose(bridge);
  });

  it("publishes a host that refuses connections as unreachable at the next check, with no probe budget to wait out", async () => {
    const hostController = fakeHostController(false);
    hostController.readProbesUrl = HOST_URL;
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = snapshotAt(HOST_URL);
    registerHostControllerStatusBroadcast(bridge);
    const published: Array<{
      readonly at: number;
      readonly reachable: boolean;
    }> = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      published.push({ at: Date.now(), reachable: status.reachable });
    });
    await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
    const refusedAt = Date.now();
    probeStub.answer = "refused";
    publishReachable(hostController, false);

    await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS - 1);
    expect(published.filter((entry) => !entry.reachable)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    const unreachable = published.filter((entry) => !entry.reachable);
    expect(unreachable).toHaveLength(1);
    expect(unreachable[0].at - refusedAt).toBe(CHANGE_CHECK_MS);
    dispose(bridge);
  });

  // The snapshot is replaced without a `change` event, so only the check can
  // see it.
  it.each([
    {
      flip: "the published host goes away",
      before: snapshotAt(HOST_URL),
      reachableBefore: true,
      after: null,
      reachableAfter: false,
    },
    {
      flip: "a host is published",
      before: null,
      reachableBefore: false,
      after: snapshotAt(HOST_URL),
      reachableAfter: true,
    },
  ])(
    "re-reads once when $flip",
    async ({ before, reachableBefore, after, reachableAfter }) => {
      const hostController = fakeHostController(false);
      publishReachable(hostController, reachableBefore);
      const bridge = fakeBridge(hostController);
      bridge.host.snapshot = before;
      registerHostControllerStatusBroadcast(bridge);
      await runFirstCheck();
      await runCheck();
      expect(hostController.readCount()).toBe(1);

      bridge.host.snapshot = after;
      publishReachable(hostController, reachableAfter);
      await runCheck();
      expect(hostController.readCount()).toBe(2);

      await runCheck();
      expect(hostController.readCount()).toBe(2);
      dispose(bridge);
    },
  );

  it("counts a 404 from the published host's origin as an answer, and a closed server as silence", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(404).end("Not Found");
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a TCP address");
    }
    probeStub.answer = "real";
    const bridge = fakeBridge(fakeHostController(false));
    bridge.host.snapshot = snapshotAt(`ws://127.0.0.1:${address.port}/rpc`);
    registerHostControllerStatusBroadcast(bridge);
    try {
      const first = nextPublication(bridge);
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      await first;
      expect(requests).toEqual(["HEAD /desktop-status-liveness"]);

      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // Publishes only if the 404 counted as an answer: silence followed by
      // silence is no change.
      const second = nextPublication(bridge);
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      await second;
      expect(bridge.fanOutCalls).toHaveLength(2);
    } finally {
      dispose(bridge);
      server.close();
    }
  });

  it("re-reads on the next check after a failed read, with nothing changed", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();

    hostController.getStatusError = new Error("controller unreachable");
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    hostController.getStatusError = null;
    expect(bridge.fanOutCalls).toHaveLength(1);

    await runCheck();
    expect(bridge.fanOutCalls).toHaveLength(2);

    await runCheck();
    expect(bridge.fanOutCalls).toHaveLength(2);
    dispose(bridge);
  });

  it("retries a partial result next check, backs off persistence, then stops after success", async () => {
    const hostController = fakeHostController(false);
    hostController.retryStatusFilesOnChangeCheck = true;
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    try {
      await runFirstCheck();
      expect(hostController.readCount()).toBe(1);

      // A partial read requests one retry at the next change check, not an
      // immediate or active-poll read.
      const untilNextCheck = CHANGE_CHECK_MS - HOST_ENDPOINT_CHECK_TIMEOUT_MS;
      await vi.advanceTimersByTimeAsync(untilNextCheck - 1);
      expect(hostController.readCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(hostController.readCount()).toBe(2);

      // The retry remains partial; the next check is skipped as backoff grows
      // from one to two checks.
      await runCheck();
      expect(hostController.readCount()).toBe(2);

      // The next retry is due after that skipped check. This read succeeds and
      // clears the retry hint.
      hostController.retryStatusFilesOnChangeCheck = false;
      await runCheck();
      expect(hostController.readCount()).toBe(3);

      // Several stable checks after success must not keep the retry alive.
      await runCheck();
      await runCheck();
      await runCheck();
      await runCheck();
      expect(hostController.readCount()).toBe(3);
    } finally {
      dispose(bridge);
    }
  });

  it("does not fanOut when an indeterminate status-file read merges to the same published fields", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    try {
      await runFirstCheck();
      expect(bridge.fanOutCalls).toHaveLength(1);
      const published = bridge.fanOutCalls[0]?.[1] as HostControllerStatus;

      hostController.status = {
        ...hostController.status,
        stagedVersion: null,
        updateReady: false,
      };
      hostController.retryStatusFilesOnChangeCheck = true;
      hostController.emitProgress();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.fanOutCalls).toHaveLength(1);

      hostController.status = published;
      hostController.retryStatusFilesOnChangeCheck = false;
      await runCheck();
      await vi.waitFor(() =>
        expect(bridge.fanOutCalls.length).toBeGreaterThan(1),
      );
    } finally {
      dispose(bridge);
    }
  });

  it("still publishes host unavailability within 5 s when a status-file read stays indeterminate but reachability changes", async () => {
    const hostController = fakeHostController(false);
    hostController.readProbesUrl = HOST_URL;
    hostController.status = {
      ...fakeStatus(null, null),
      installedVersion: "1.7.0",
      stagedVersion: "1.8.0",
      updateReady: true,
      reachable: true,
      activation: "activated",
    };
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = snapshotAt(HOST_URL);
    registerHostControllerStatusBroadcast(bridge);
    const published: HostControllerStatus[] = [];
    onHostControllerStatusBroadcast(bridge, (status) => {
      published.push(status);
    });
    try {
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({
        reachable: true,
        stagedVersion: "1.8.0",
        updateReady: true,
      });

      const hangStartedAt = Date.now();
      probeStub.answer = "hangs";
      publishReachable(hostController, false);
      hostController.status = {
        ...hostController.status,
        activation: "unavailable",
        stagedVersion: null,
        updateReady: false,
      };
      hostController.retryStatusFilesOnChangeCheck = true;

      await vi.advanceTimersByTimeAsync(
        CHANGE_CHECK_MS + 2 * HOST_ENDPOINT_CHECK_TIMEOUT_MS - 1,
      );
      expect(published.filter((status) => !status.reachable)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);

      const unreachable = published.filter((status) => !status.reachable);
      expect(unreachable.length).toBeGreaterThanOrEqual(1);
      expect(unreachable.at(-1)).toMatchObject({
        reachable: false,
        activation: "unavailable",
        stagedVersion: "1.8.0",
        updateReady: true,
      });
      expect(Date.now() - hangStartedAt).toBeLessThanOrEqual(5_000);
    } finally {
      dispose(bridge);
    }
  });
});

// Each case is something the 5 s `getStatus` poll would have changed the answer
// for, without a file or a push behind it.
describe("registerHostControllerStatusBroadcast: what the old poll would have caught", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      disagreement: "answers while the last read said unreachable",
      url: HOST_URL as string | null,
      answer: "answers" as const,
      publishedReachable: false,
    },
    {
      disagreement: "gets no answer while the last read said reachable",
      url: HOST_URL as string | null,
      answer: "refused" as const,
      publishedReachable: true,
    },
    {
      disagreement:
        "finds no published host while the last read said reachable",
      url: null,
      answer: "answers" as const,
      publishedReachable: true,
    },
  ])(
    "re-reads every check until a publication agrees, when the host $disagreement",
    async ({ url, answer, publishedReachable }) => {
      const hostController = fakeHostController(false);
      publishReachable(hostController, publishedReachable);
      const bridge = fakeBridge(hostController);
      bridge.host.snapshot = url === null ? null : snapshotAt(url);
      probeStub.answer = answer;
      registerHostControllerStatusBroadcast(bridge);
      await runFirstCheck();
      expect(hostController.readCount()).toBe(1);

      await runCheck();
      await runCheck();
      expect(hostController.readCount()).toBe(3);

      // The read now finds what the check does.
      publishReachable(hostController, !publishedReachable);
      await runCheck();
      expect(hostController.readCount()).toBe(4);
      await runCheck();
      expect(hostController.readCount()).toBe(4);
      dispose(bridge);
    },
  );

  it("re-reads every check while the host answers and the lifecycle still holds a busy verdict", async () => {
    const hostController = fakeHostController(false);
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = { ...snapshotAt(HOST_URL), availability: "busy" };
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    await runCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(3);

    // What a read's endpoint probe does through `noteEndpointAnswered`.
    bridge.host.snapshot = snapshotAt(HOST_URL);
    await runCheck();
    expect(hostController.readCount()).toBe(3);
    dispose(bridge);
  });

  it("starts a full read when the liveness probe has gone unanswered for the endpoint budget", async () => {
    const hostController = fakeHostController(false);
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    bridge.host.snapshot = snapshotAt(HOST_URL);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    probeStub.answer = "hangs";

    await vi.advanceTimersByTimeAsync(
      CHANGE_CHECK_MS - HOST_ENDPOINT_CHECK_TIMEOUT_MS,
    );
    await vi.advanceTimersByTimeAsync(HOST_ENDPOINT_CHECK_TIMEOUT_MS - 1);
    expect(hostController.readCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(hostController.readCount()).toBe(2);
    dispose(bridge);
  });

  it("re-reads at the next check for a deadline the wall clock passed while the timer slept", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    hostController.expiresAtMs = Date.now() + 12_000;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    hostController.expiresAtMs = null;
    const named = hostController.readCount();

    // The machine sleeps: the wall clock moves, the timer's countdown does not.
    vi.setSystemTime(Date.now() + 60_000);
    await runCheck();
    expect(hostController.readCount()).toBe(named + 1);

    await runCheck();
    expect(hostController.readCount()).toBe(named + 1);
    dispose(bridge);
  });

  it("re-reads once at the next check after a backward wall-clock step, then rests", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();

    hostController.expiresAtMs = Date.now() + 12_000;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const published = hostController.readCount();
    expect(bridge.fanOutCalls).toHaveLength(2);

    try {
      // The already-published deadline is now farther in the future after the
      // clock steps back. The next check should notice the step itself once.
      vi.setSystemTime(Date.now() - 60_000);
      await runCheck();
      expect(hostController.readCount()).toBe(published + 1);

      await runCheck();
      expect(hostController.readCount()).toBe(published + 1);
    } finally {
      dispose(bridge);
    }
  });

  it("re-reads at the next check when the activation poll generation changes, not while it holds", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(1);

    bridge.activationGeneration = 1;
    await runCheck();
    expect(hostController.readCount()).toBe(2);
    expect(bridge.fanOutCalls.at(-1)).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      expect.objectContaining({ activationPollGeneration: 1 }),
    ]);

    await runCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(2);
    dispose(bridge);
  });

  it.each([
    {
      attempt: "an indeterminate one (probed, neither live nor interrupted)",
      liveness: "unknown" as const,
      observed: true,
      rereads: 3,
    },
    {
      attempt: "a parked or terminal one (never probed)",
      liveness: "unknown" as const,
      observed: false,
      rereads: 0,
    },
    {
      attempt: "an interrupted one",
      liveness: "interrupted" as const,
      observed: true,
      rereads: 0,
    },
  ])(
    "for $attempt, re-reads $rereads of the next three unchanged checks",
    async ({ liveness, observed, rereads }) => {
      const hostController = fakeHostController(false);
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      await runFirstCheck();
      hostController.status = fakeStatus(
        null,
        fakeLocalAttempt({
          liveness,
          livenessObservedAtMs: observed ? Date.now() : null,
        }),
      );
      hostController.emitProgress();
      await vi.advanceTimersByTimeAsync(0);
      const published = hostController.readCount();

      await vi.advanceTimersByTimeAsync(3 * CHANGE_CHECK_MS);

      expect(hostController.readCount()).toBe(published + rereads);
      dispose(bridge);
    },
  );

  // 1.9 s past the 24.8 days one timer can count.
  it("arms a deadline past the timer limit at the limit, re-reads there and re-arms", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ loopLimit: 1_000_000 });
    const maxTimerDelayMs = 2 ** 31 - 1;
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    // Neither the limit nor the deadline falls on a change check's tick.
    hostController.expiresAtMs = Date.now() + maxTimerDelayMs + 1_853;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    const named = hostController.readCount();

    // Synchronous, so the 430,000 checks in between never get to settle.
    vi.advanceTimersByTime(maxTimerDelayMs - 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(hostController.readCount()).toBe(named);
    vi.advanceTimersByTime(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(hostController.readCount()).toBe(named + 1);

    hostController.expiresAtMs = null;
    await vi.advanceTimersByTimeAsync(1_852);
    expect(hostController.readCount()).toBe(named + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(hostController.readCount()).toBe(named + 2);
    dispose(bridge);
  });
});

describe("registerHostControllerStatusBroadcast: a host Desktop never tracks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
  });

  afterEach(() => {
    setAppliedLocalHostCapability("managed");
    vi.useRealTimers();
  });

  // A separately started host answers by PID while no snapshot exists. The
  // check probes the endpoint the last read proved, so it neither re-reads at
  // every disagreement (18.5 a minute) nor misses the host going away or back.
  async function warmedUpUntrackedHost() {
    setAppliedLocalHostCapability("none");
    const hostController = fakeHostController(false);
    hostController.hostEndpoint = HOST_URL;
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    expect(hostController.readCount()).toBe(1);
    // The one-time edge from no liveness to an answering endpoint.
    await runCheck();
    expect(hostController.readCount()).toBe(2);
    return { hostController, bridge };
  }

  it("rests at no reads a minute while the proved endpoint keeps answering", async () => {
    const { hostController, bridge } = await warmedUpUntrackedHost();
    for (let check = 0; check < 18; check += 1) await runCheck();
    expect(hostController.readCount()).toBe(2);
    expect(probeStub.calls.every((call) => call.url === HOST_URL)).toBe(true);
    dispose(bridge);
  });

  it("publishes the host going silent and answering again within one check each, with no file change", async () => {
    const { hostController, bridge } = await warmedUpUntrackedHost();

    probeStub.answer = "refused";
    publishReachable(hostController, false);
    await runCheck();
    expect(hostController.readCount()).toBe(3);
    expect(bridge.fanOutCalls.at(-1)?.[1]).toMatchObject({ reachable: false });
    await runCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(3);

    probeStub.answer = "answers";
    publishReachable(hostController, true);
    await runCheck();
    expect(hostController.readCount()).toBe(4);
    expect(bridge.fanOutCalls.at(-1)?.[1]).toMatchObject({ reachable: true });
    await runCheck();
    expect(hostController.readCount()).toBe(4);
    dispose(bridge);
  });

  it("notices a host that was silent at its first read answering again, with no file change", async () => {
    setAppliedLocalHostCapability("none");
    const hostController = fakeHostController(false);
    // The first read finds the host silent but not refuted.
    hostController.hostEndpoint = HOST_URL;
    publishReachable(hostController, false);
    probeStub.answer = "refused";
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    expect(hostController.readCount()).toBe(1);
    await runCheck();
    await runCheck();
    const silentReads = hostController.readCount();

    probeStub.answer = "answers";
    publishReachable(hostController, true);
    await runCheck();
    expect(hostController.readCount()).toBe(silentReads + 1);
    expect(bridge.fanOutCalls.at(-1)?.[1]).toMatchObject({ reachable: true });
    await runCheck();
    expect(hostController.readCount()).toBe(silentReads + 1);
    dispose(bridge);
  });

  it("stops reading and probing once a read refutes the endpoint, however the host then answers", async () => {
    const { hostController, bridge } = await warmedUpUntrackedHost();

    // The proved host goes silent, and the read finds an impostor behind it.
    probeStub.answer = "refused";
    hostController.hostEndpoint = null;
    publishReachable(hostController, false);
    await runCheck();
    expect(hostController.readCount()).toBe(3);
    // One check may still see the liveness edge to nothing.
    await runCheck();
    const settledReads = hostController.readCount();
    const settledProbes = probeStub.calls.length;

    probeStub.answer = "answers";
    for (let check = 0; check < 10; check += 1) await runCheck();
    expect(hostController.readCount()).toBe(settledReads);
    expect(probeStub.calls).toHaveLength(settledProbes);
    dispose(bridge);
  });

  it("never probes the proved endpoint for a managed host whose snapshot is lost", async () => {
    setAppliedLocalHostCapability("managed");
    const hostController = fakeHostController(false);
    hostController.hostEndpoint = HOST_URL;
    publishReachable(hostController, true);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    await runCheck();
    await runCheck();
    expect(hostController.readCount()).toBe(3);
    expect(probeStub.calls).toEqual([]);
    dispose(bridge);
  });
});

describe("registerHostControllerStatusBroadcast: immediate triggers and the deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      trigger: "the published host snapshot changes",
      fire: (host: FakeHost, _controller: FakeHostController) =>
        host.emitChange(),
    },
    {
      trigger: "the lifecycle's watcher reports a record edge",
      fire: (host: FakeHost, _controller: FakeHostController) =>
        host.emitRecordsChanged(),
    },
    {
      trigger: "an in-process status input changes",
      fire: (_host: FakeHost, controller: FakeHostController) =>
        controller.emitStatusInputsChanged(),
    },
  ])("re-reads at once when $trigger", async ({ fire }) => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    fire(bridge.host, hostController);
    await vi.advanceTimersByTimeAsync(0);

    expect(hostController.readCount()).toBe(1);
    expect(bridge.fanOutCalls).toHaveLength(1);
    dispose(bridge);
  });

  it("re-reads at the instant the last read named", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();
    // Off every check tick, so only the timer can read at the instant.
    hostController.expiresAtMs = Date.now() + 12_100;
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);
    hostController.expiresAtMs = null;
    const named = hostController.readCount();

    // Unchanged checks run in between and read nothing.
    await vi.advanceTimersByTimeAsync(12_099);
    expect(hostController.readCount()).toBe(named);
    await vi.advanceTimersByTimeAsync(1);
    expect(hostController.readCount()).toBe(named + 1);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(hostController.readCount()).toBe(named + 1);
    dispose(bridge);
  });

  it.each([
    { next: "a later deadline", laterMs: 20_000, readsAtLater: 1 },
    { next: "no deadline", laterMs: null, readsAtLater: 0 },
  ])(
    "drops a superseded deadline when a later read names $next",
    async ({ laterMs, readsAtLater }) => {
      const hostController = fakeHostController(false);
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      await runFirstCheck();
      const startedAt = Date.now();
      hostController.expiresAtMs = startedAt + 8_000;
      hostController.emitProgress();
      await vi.advanceTimersByTimeAsync(0);

      hostController.expiresAtMs =
        laterMs === null ? null : startedAt + laterMs;
      hostController.emitProgress();
      await vi.advanceTimersByTimeAsync(0);
      hostController.expiresAtMs = null;
      const superseded = hostController.readCount();

      await vi.advanceTimersByTimeAsync(19_999);
      expect(hostController.readCount()).toBe(superseded);
      await vi.advanceTimersByTimeAsync(1);
      expect(hostController.readCount()).toBe(superseded + readsAtLater);
      dispose(bridge);
    },
  );
});

// D13: `localAttempt.liveness === "live"` is the fast poll's second trigger,
// independent of the download lane - the host-down window where no
// `host.status` answers and this poll is the renderer's only source of
// phase movement. Ablation (c) - keying the fast poll on the download leg
// only - reddens `B1` below: a `live` record with `download: null` would
// be read no faster than the change check.
describe("registerHostControllerStatusBroadcast: liveness-keyed fast poll (D13)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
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
    const afterFirstTick = bridge.fanOutCalls.length;

    // Same shape as the download-lane cadence assertion above: ~2.5 active
    // intervals must produce more than one extra tick well before the first
    // change check.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(bridge.fanOutCalls.length).toBeGreaterThan(afterFirstTick + 1);
  });

  // B2: a parked record is never `live` (D13: parked is not probed), so no
  // timer re-reads it.
  it("neither polls nor re-reads on unchanged checks for a parked local attempt", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    await runFirstCheck();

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
    const afterParkTick = hostController.readCount();

    await vi.advanceTimersByTimeAsync(20_000);
    expect(hostController.readCount()).toBe(afterParkTick);
  });

  // B3: liveness alone is not progress. A held lock whose record never
  // advances must leave the 750ms cadence once the 60s advance window
  // elapses, or a wedged executor would be polled at 750ms forever. The
  // renderer still trusts a live proof only briefly, and a crashed holder
  // changes no file, so every change check keeps re-reading while the last
  // publication read `live`.
  it("drops from 750ms after 60s without progress, and re-reads on every unchanged check until a publication is not live", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);

    const attempt = { attemptId: "a1", generation: 1, sequence: 1 };
    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({ ...attempt, liveness: "live" }),
    );
    hostController.emitProgress();
    await vi.advanceTimersByTimeAsync(0);

    // Run the unchanged `(generation, sequence)` through the whole 60s
    // advance window - the active timer keeps re-publishing the identical
    // identity until the window's own elapsed check drops it.
    await vi.advanceTimersByTimeAsync(60_000);
    const afterWindowExpired = hostController.readCount();

    await vi.advanceTimersByTimeAsync(3 * CHANGE_CHECK_MS);
    expect(hostController.readCount()).toBe(afterWindowExpired + 3);

    // The holder is gone: the next check publishes it, and the ones after it
    // have nothing left to re-read for.
    hostController.status = fakeStatus(
      null,
      fakeLocalAttempt({ ...attempt, liveness: "interrupted" }),
    );
    await runCheck();
    expect(bridge.fanOutCalls.at(-1)).toEqual([
      "runnerHost:event:host:controllerStatusChange",
      hostController.status,
    ]);
    const afterNotLive = hostController.readCount();
    await vi.advanceTimersByTimeAsync(3 * CHANGE_CHECK_MS);
    expect(hostController.readCount()).toBe(afterNotLive);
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
    const afterAdvanceTick = bridge.fanOutCalls.length;

    await vi.advanceTimersByTimeAsync(1_900);
    expect(bridge.fanOutCalls.length).toBeGreaterThan(afterAdvanceTick + 1);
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
    const afterNewAttemptTick = bridge.fanOutCalls.length;

    await vi.advanceTimersByTimeAsync(1_900);
    expect(bridge.fanOutCalls.length).toBeGreaterThan(afterNewAttemptTick + 1);
  });
});

describe("registerHostControllerStatusBroadcast: retained facts and direct repairs", () => {
  const DEFERRAL = { message: "Service is disabled", code: "disabled" };

  beforeEach(() => {
    vi.useFakeTimers();
    resetCheckStubs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers the publication once per batch of partial direct reads while another input stays unreadable and the status equals the last one", async () => {
    const hostController = fakeHostController(false);
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    try {
      await runFirstCheck();
      expect(bridge.fanOutCalls).toHaveLength(1);

      // An unrelated input stays unreadable: every retry equals the last
      // publication, which suppresses the fan-out.
      hostController.retryAttemptFactsOnChangeCheck = true;
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.fanOutCalls).toHaveLength(1);

      // A direct caller was handed a partial answer meanwhile.
      hostController.directRepairs = 1;
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.fanOutCalls).toHaveLength(2);

      // Delivered once: the same count and the same status deliver nothing.
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.fanOutCalls).toHaveLength(2);

      hostController.directRepairs = 4;
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.fanOutCalls).toHaveLength(3);
    } finally {
      dispose(bridge);
    }
  });

  it("drops retained attempt facts at their own deadline, once, and does not re-arm the expired timer on repeated failures", async () => {
    const hostController = fakeHostController(false);
    const attempt = fakeLocalAttempt({
      phase: "failed",
      liveness: "unknown",
      livenessObservedAtMs: null,
    });
    const attemptDeadlineMs = Date.now() + 10_000;
    hostController.status = fakeStatus(null, attempt);
    hostController.localAttemptExpiresAtMs = attemptDeadlineMs;
    hostController.expiresAtMs = attemptDeadlineMs;
    const bridge = fakeBridge(hostController);
    registerHostControllerStatusBroadcast(bridge);
    try {
      await runFirstCheck();
      expect(bridge.fanOutCalls).toHaveLength(1);
      const timersWhileHealthy = vi.getTimerCount();

      // The record turns unreadable: nothing is known, so the read names no
      // deadline and carries no facts.
      hostController.status = fakeStatus(null, null);
      hostController.expiresAtMs = null;
      hostController.localAttemptExpiresAtMs = null;
      hostController.retryAttemptFactsOnChangeCheck = true;
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      const retained = bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus;
      expect(retained.localAttempt).toMatchObject({ attemptId: "attempt-1" });
      // The retained facts keep the deadline they were read with.
      expect(vi.getTimerCount()).toBe(timersWhileHealthy);

      await vi.advanceTimersByTimeAsync(attemptDeadlineMs - Date.now() + 1);
      const evicted = bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus;
      expect(evicted.localAttempt).toBeNull();

      // Repeated failures neither bring it back nor re-arm an expired timer.
      const readsAfterEviction = hostController.readCount();
      const timersAfterEviction = vi.getTimerCount();
      hostController.emitStatusInputsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(hostController.readCount()).toBe(readsAfterEviction + 1);
      expect(vi.getTimerCount()).toBe(timersAfterEviction);
      expect(
        (bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus).localAttempt,
      ).toBeNull();
    } finally {
      dispose(bridge);
    }
  });

  describe("a retained deferral", () => {
    function readyStage(
      hostController: FakeHostController,
      stageId: string,
      stagedVersion: string,
      deferral: HostControllerStatus["updateDeferral"],
      expiresAtMs: number,
    ): void {
      hostController.status = {
        ...fakeStatus(null, null),
        installedVersion: "1.7.0",
        stagedVersion,
        updateReady: true,
        updateDeferral: deferral,
      };
      hostController.stagedStageId = stageId;
      hostController.updateDeferralBasis =
        deferral === null ? null : { stageId, expiresAtMs };
    }

    const DEFERRAL_UNREADABLE: IndeterminateHostStatusFiles = {
      install: false,
      staged: false,
      updateDeferral: true,
      reachability: false,
    };

    it("survives a failed latch read for the same stage inside its window", async () => {
      const hostController = fakeHostController(false);
      readyStage(
        hostController,
        "stage-a",
        "1.8.0",
        DEFERRAL,
        Date.now() + 60_000,
      );
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      try {
        await runFirstCheck();
        readyStage(hostController, "stage-a", "1.8.0", null, 0);
        hostController.indeterminateStatusFiles = DEFERRAL_UNREADABLE;
        hostController.retryStatusFilesOnChangeCheck = true;
        hostController.emitStatusInputsChanged();
        await vi.advanceTimersByTimeAsync(0);
        const last = (bridge.fanOutCalls.at(-1)?.[1] ??
          null) as HostControllerStatus;
        expect(last.updateDeferral).toMatchObject(DEFERRAL);
      } finally {
        dispose(bridge);
      }
    });

    it("is not carried onto a different stage when the latch read fails", async () => {
      const hostController = fakeHostController(false);
      readyStage(
        hostController,
        "stage-a",
        "1.8.0",
        DEFERRAL,
        Date.now() + 60_000,
      );
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      try {
        await runFirstCheck();
        readyStage(hostController, "stage-b", "1.9.0", null, 0);
        hostController.indeterminateStatusFiles = DEFERRAL_UNREADABLE;
        hostController.retryStatusFilesOnChangeCheck = true;
        hostController.emitStatusInputsChanged();
        await vi.advanceTimersByTimeAsync(0);
        const last = bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus;
        expect(last).toMatchObject({
          stagedVersion: "1.9.0",
          updateReady: true,
        });
        expect(last.updateDeferral).toBeNull();
      } finally {
        dispose(bridge);
      }
    });

    it("is dropped, not kept, once its window has passed even though the read still fails", async () => {
      const hostController = fakeHostController(false);
      readyStage(
        hostController,
        "stage-a",
        "1.8.0",
        DEFERRAL,
        Date.now() + 10_000,
      );
      hostController.expiresAtMs = Date.now() + 10_000;
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      try {
        await runFirstCheck();
        readyStage(hostController, "stage-a", "1.8.0", null, 0);
        hostController.expiresAtMs = null;
        hostController.indeterminateStatusFiles = DEFERRAL_UNREADABLE;
        hostController.retryStatusFilesOnChangeCheck = true;
        hostController.emitStatusInputsChanged();
        await vi.advanceTimersByTimeAsync(0);
        expect(
          (bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus)
            .updateDeferral,
        ).toMatchObject(DEFERRAL);

        await vi.advanceTimersByTimeAsync(10_001);
        const timers = vi.getTimerCount();
        expect(
          (bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus)
            .updateDeferral,
        ).toBeNull();
        hostController.emitStatusInputsChanged();
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(timers);
      } finally {
        dispose(bridge);
      }
    });

    it("is dropped when the staged record itself cannot be read, since the stage is unknown", async () => {
      const hostController = fakeHostController(false);
      readyStage(
        hostController,
        "stage-a",
        "1.8.0",
        DEFERRAL,
        Date.now() + 60_000,
      );
      const bridge = fakeBridge(hostController);
      registerHostControllerStatusBroadcast(bridge);
      try {
        await runFirstCheck();
        hostController.status = fakeStatus(null, null);
        hostController.stagedStageId = null;
        hostController.updateDeferralBasis = null;
        hostController.indeterminateStatusFiles = {
          install: false,
          staged: true,
          updateDeferral: false,
          reachability: false,
        };
        hostController.retryStatusFilesOnChangeCheck = true;
        hostController.emitStatusInputsChanged();
        await vi.advanceTimersByTimeAsync(0);
        const last = bridge.fanOutCalls.at(-1)?.[1] as HostControllerStatus;
        expect(last).toMatchObject({
          updateReady: true,
          stagedVersion: "1.8.0",
        });
        expect(last.updateDeferral).toBeNull();
      } finally {
        dispose(bridge);
      }
    });
  });
});
