import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { createPendingActivationIdleMonitor } from "../pending-activation-idle-monitor";
import type {
  BoundIdlePark,
  BoundIdleTarget,
  PendingActivationIdleMonitorHostController,
} from "../pending-activation-idle-monitor";
import type {
  ActivateInstalledOk,
  HostControllerStatus,
  MutationOutcome,
} from "../host-controller-types";
import type { HostBusyVerdict } from "../host-state";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The monitor owns only the interval, the failure budget and the armed flag.
// The restart itself is the controller's idle-gated `activateInstalled(false,
// false)`; these tests pin when the monitor calls it and when it stops.

const INTERVAL_MS = 1_000;

type Outcome = MutationOutcome<ActivateInstalledOk>;

const OK_ACTIVATED: Outcome = { kind: "ok", value: { activated: true } };
const FAILED: Outcome = {
  kind: "failed",
  message: "activation failed",
  errorCode: null,
};
const BOUND_TARGET: BoundIdleTarget = {
  kind: "host",
  attemptId: "activation-attempt-1",
  generation: 4,
  sequence: 9,
  installGeneration: "install-generation-1",
};
const BOUND_ORIGIN = { pid: 4242, startIdentity: "linux:boot-a 4242" };

function statusWith(
  activation: HostControllerStatus["activation"],
): HostControllerStatus {
  return {
    download: null,
    mutation: null,
    installedVersion: null,
    latestVersion: null,
    stagedVersion: null,
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady: false,
    activation,
    reachable: true,
    localAttempt: null,
    removedByUser: false,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

function statusWithBoundPark(): HostControllerStatus {
  const localAttempt = {
    attemptId: BOUND_TARGET.attemptId,
    generation: BOUND_TARGET.generation,
    sequence: BOUND_TARGET.sequence,
    activationInstallGeneration: BOUND_TARGET.installGeneration,
    targetVersion: "1.7.0",
    phase: "waiting-to-activate",
    continuation: "activate",
    updatedAt: "2026-01-01T00:00:00.000Z",
    error: null,
    liveness: "unknown",
    livenessObservedAtMs: null,
  } satisfies NonNullable<HostControllerStatus["localAttempt"]>;
  return { ...statusWith("pendingActivation"), localAttempt };
}

describe("createPendingActivationIdleMonitor", () => {
  let activation: HostControllerStatus["activation"];
  let verdict: HostBusyVerdict;
  let activate: Mock<() => Promise<Outcome>>;
  let probe: Mock<() => Promise<HostBusyVerdict>>;
  let activateInstalled: Mock<
    (force: boolean, promote: boolean) => Promise<Outcome>
  >;
  let readBoundPark: Mock<(target: BoundIdleTarget) => Promise<BoundIdlePark>>;
  let activateBound: Mock<
    (target: BoundIdleTarget, origin: typeof BOUND_ORIGIN) => Promise<Outcome>
  >;

  function build() {
    const hostController: PendingActivationIdleMonitorHostController = {
      getStatus: async () => statusWith(activation),
      activateInstalled,
      readIdleActivationPark: readBoundPark,
      activateIdleHandoffWhenIdle: activateBound,
    };
    return createPendingActivationIdleMonitor({
      hostController,
      probeHostBusy: probe,
      intervalMs: INTERVAL_MS,
    });
  }

  async function ticks(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    activation = "pendingActivation";
    verdict = "busy";
    activate = vi.fn(async () => OK_ACTIVATED);
    probe = vi.fn(async () => verdict);
    activateInstalled = vi.fn(async () => activate());
    readBoundPark = vi.fn(
      async (target: BoundIdleTarget): Promise<BoundIdlePark> => ({
        kind: "parked",
        target,
        origin: BOUND_ORIGIN,
      }),
    );
    activateBound = vi.fn(async () => OK_ACTIVATED);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("arm() with nothing pending resolves ok/not-activated and neither activates nor starts ticking", async () => {
    activation = "activated";
    const monitor = build();
    await expect(monitor.arm(null)).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    await ticks(3);
    expect(probe).not.toHaveBeenCalled();
    expect(activateInstalled).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("arm() on a busy host resolves busy/activate without activating, and later ticks retry", async () => {
    const monitor = build();
    const outcome = await monitor.arm(null);
    expect(outcome.kind).toBe("busy");
    expect(outcome.kind === "busy" && outcome.continuation).toBe("activate");
    expect(activateInstalled).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledTimes(1);

    await ticks(2);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(activateInstalled).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("activates exactly once with (false, false) when the host goes idle, then stops", async () => {
    const monitor = build();
    await monitor.arm(null);
    verdict = "idle";
    await ticks(1);
    expect(activateInstalled).toHaveBeenCalledTimes(1);
    expect(activateInstalled).toHaveBeenCalledWith(false, false);

    probe.mockClear();
    await ticks(3);
    expect(probe).not.toHaveBeenCalled();
    expect(activateInstalled).toHaveBeenCalledTimes(1);
    monitor.dispose();
  });

  it("stops when a tick finds nothing pending", async () => {
    const monitor = build();
    await monitor.arm(null);
    activation = "activated";
    await ticks(1);
    probe.mockClear();
    await ticks(3);
    expect(probe).not.toHaveBeenCalled();
    expect(activateInstalled).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("disarm() stops the retries", async () => {
    const monitor = build();
    await monitor.arm(null);
    monitor.disarm();
    probe.mockClear();
    await ticks(3);
    expect(probe).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("dispose() stops the retries", async () => {
    const monitor = build();
    await monitor.arm(null);
    monitor.dispose();
    probe.mockClear();
    await ticks(3);
    expect(probe).not.toHaveBeenCalled();
  });

  it("exhausts the budget after 3 failed or thrown attempts and stops", async () => {
    const monitor = build();
    await monitor.arm(null);
    verdict = "idle";
    activate.mockResolvedValueOnce(FAILED);
    activate.mockRejectedValueOnce(new Error("boom"));
    activate.mockResolvedValueOnce(FAILED);
    await ticks(3);
    expect(activateInstalled).toHaveBeenCalledTimes(3);

    await ticks(3);
    expect(activateInstalled).toHaveBeenCalledTimes(3);
    monitor.dispose();
  });

  it("never spends the budget on busy ticks", async () => {
    const monitor = build();
    await monitor.arm(null);
    await ticks(10);
    expect(probe).toHaveBeenCalledTimes(11);

    verdict = "idle";
    await ticks(1);
    expect(activateInstalled).toHaveBeenCalledTimes(1);
    monitor.dispose();
  });

  it("keeps an exact park armed after three failed activation attempts", async () => {
    const monitor = build();
    monitor.armBound(BOUND_TARGET);
    verdict = "idle";
    activateBound
      .mockResolvedValueOnce(FAILED)
      .mockRejectedValueOnce(new Error("activation transport failed"))
      .mockResolvedValueOnce(FAILED)
      .mockResolvedValueOnce(OK_ACTIVATED);

    await ticks(3);

    expect(activateBound).toHaveBeenCalledTimes(3);
    expect(
      monitor.armedGenerationForStatus(statusWithBoundPark()),
    ).not.toBeNull();
    await ticks(1);
    expect(activateBound).toHaveBeenCalledTimes(4);
    expect(activateBound).toHaveBeenLastCalledWith(BOUND_TARGET, BOUND_ORIGIN);
    expect(monitor.armedGenerationForStatus(statusWithBoundPark())).toBeNull();
    monitor.dispose();
  });

  it("declines a late exact idle activation with its captured origin", async () => {
    const probeStarted = Promise.withResolvers<void>();
    const releaseProbe = Promise.withResolvers<HostBusyVerdict>();
    const activationStarted = Promise.withResolvers<void>();
    probe.mockImplementationOnce(async () => {
      probeStarted.resolve();
      return releaseProbe.promise;
    });
    activateBound.mockImplementationOnce(async () => {
      activationStarted.resolve();
      return { kind: "ok", value: { activated: false } };
    });
    const monitor = build();
    monitor.armBound(BOUND_TARGET);

    const ticking = ticks(1);
    await probeStarted.promise;
    expect(readBoundPark).toHaveBeenCalledWith(BOUND_TARGET);
    releaseProbe.resolve("idle");
    await activationStarted.promise;
    await ticking;

    expect(activateBound).toHaveBeenCalledExactlyOnceWith(
      BOUND_TARGET,
      BOUND_ORIGIN,
    );
    expect(
      monitor.armedGenerationForStatus(statusWithBoundPark()),
    ).not.toBeNull();
    monitor.dispose();

    activateInstalled.mockClear();
    verdict = "idle";
    const explicitMonitor = build();
    await expect(explicitMonitor.arm(null)).resolves.toEqual(OK_ACTIVATED);
    expect(activateInstalled).toHaveBeenCalledExactlyOnceWith(false, false);
    expect(activateBound).toHaveBeenCalledExactlyOnceWith(
      BOUND_TARGET,
      BOUND_ORIGIN,
    );
    explicitMonitor.dispose();
  });

  it("re-reads and follows the newer position when the same park is re-parked", async () => {
    const reparked = { ...BOUND_TARGET, generation: 5, sequence: 10 };
    const monitor = build();
    monitor.armBound(BOUND_TARGET);
    verdict = "idle";
    readBoundPark
      .mockResolvedValueOnce({
        kind: "parked",
        target: BOUND_TARGET,
        origin: BOUND_ORIGIN,
      })
      .mockResolvedValueOnce({
        kind: "parked",
        target: reparked,
        origin: BOUND_ORIGIN,
      });
    activateBound
      .mockResolvedValueOnce({ kind: "ok", value: { activated: false } })
      .mockResolvedValueOnce(OK_ACTIVATED);

    await ticks(1);
    expect(
      monitor.armedGenerationForStatus(statusWithBoundPark()),
    ).not.toBeNull();
    await ticks(1);

    expect(activateBound.mock.calls).toEqual([
      [BOUND_TARGET, BOUND_ORIGIN],
      [reparked, BOUND_ORIGIN],
    ]);
    expect(monitor.armedGenerationForStatus(statusWithBoundPark())).toBeNull();
    monitor.dispose();
  });

  it("stops exact-bound polling when the attempt becomes terminal", async () => {
    const monitor = build();
    monitor.armBound(BOUND_TARGET);
    readBoundPark.mockResolvedValue({ kind: "gone" });

    await ticks(1);
    await ticks(3);

    expect(readBoundPark).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
    expect(activateBound).not.toHaveBeenCalled();
    expect(monitor.armedGenerationForStatus(statusWithBoundPark())).toBeNull();
    monitor.dispose();
  });

  it("disarms the monitor only when Defer withdraws its exact bound park", async () => {
    const monitor = build();
    monitor.armBound(BOUND_TARGET);
    const status = statusWithBoundPark();
    const generation = monitor.armedGenerationForStatus(status);
    if (generation === null) throw new Error("bound monitor did not arm");

    // Without a successful cancellation result, the caller does not disarm.
    expect(monitor.armedGenerationForStatus(status)).toBe(generation);
    monitor.disarmBound({ ...BOUND_TARGET, attemptId: "another-attempt" });
    expect(monitor.armedGenerationForStatus(status)).toBe(generation);

    monitor.disarmBound(BOUND_TARGET);
    expect(monitor.armedGenerationForStatus(status)).toBeNull();
    await ticks(3);
    expect(readBoundPark).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("invalidates a Force read while retaining exact-park polling", async () => {
    const monitor = build();
    monitor.armBound(BOUND_TARGET);
    const status = statusWithBoundPark();
    const beforeForce = monitor.armedGenerationForStatus(status);
    if (beforeForce === null) throw new Error("bound monitor did not arm");

    monitor.disarm();

    const afterForce = monitor.armedGenerationForStatus(status);
    expect(afterForce).not.toBeNull();
    expect(afterForce).not.toBe(beforeForce);
    await ticks(1);
    expect(readBoundPark).toHaveBeenCalledWith(BOUND_TARGET);
    expect(monitor.armedGenerationForStatus(status)).not.toBeNull();
    monitor.dispose();
  });

  describe("an attempt superseded while it reads", () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it("a tick suspended in the probe does not activate after disarm()", async () => {
      const monitor = build();
      await monitor.arm(null);
      const gate = deferred<HostBusyVerdict>();
      probe.mockImplementationOnce(() => gate.promise);
      await ticks(1);
      expect(probe).toHaveBeenCalledTimes(2);

      monitor.disarm();
      gate.resolve("idle");
      await ticks(3);
      expect(activateInstalled).not.toHaveBeenCalled();
      monitor.dispose();
    });

    it("a tick suspended in getStatus() does not activate after disarm()", async () => {
      const gate = deferred<HostControllerStatus>();
      let statusCalls = 0;
      const hostController: PendingActivationIdleMonitorHostController = {
        getStatus: () => {
          statusCalls += 1;
          return statusCalls === 2
            ? gate.promise
            : Promise.resolve(statusWith("pendingActivation"));
        },
        activateInstalled,
      };
      const monitor = createPendingActivationIdleMonitor({
        hostController,
        probeHostBusy: probe,
        intervalMs: INTERVAL_MS,
      });
      await monitor.arm(null);
      await ticks(1);
      expect(statusCalls).toBe(2);

      verdict = "idle";
      monitor.disarm();
      gate.resolve(statusWith("pendingActivation"));
      await ticks(3);
      expect(activateInstalled).not.toHaveBeenCalled();
      monitor.dispose();
    });

    it("an arm() suspended in the probe resolves not-activated after disarm() and starts no timer", async () => {
      const gate = deferred<HostBusyVerdict>();
      probe.mockImplementationOnce(() => gate.promise);
      const monitor = build();
      const arming = monitor.arm(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);

      monitor.disarm();
      gate.resolve("idle");
      const outcome = await arming;
      expect(outcome).toEqual({
        kind: "ok",
        value: { activated: false },
      });
      verdict = "idle";
      probe.mockClear();
      await ticks(3);
      expect(activateInstalled).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      monitor.dispose();
    });
  });
});
