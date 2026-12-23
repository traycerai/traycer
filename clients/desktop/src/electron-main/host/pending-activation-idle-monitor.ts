import { log } from "../app/logger";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type {
  ActivateInstalledOk,
  HostControllerStatus,
  MutationOutcome,
} from "./host-controller-types";
import type { HostBusyVerdict } from "./host-state";

export type BoundIdleTarget = Extract<
  HostActivationDeferTarget,
  { readonly kind: "host" }
>;
export type BoundIdlePark =
  | { readonly kind: "gone" | "wait" }
  | {
      readonly kind: "parked";
      readonly target: BoundIdleTarget;
      readonly origin: RestartTargetHost | null;
    };
export type IdleHandoffOutcome = MutationOutcome<ActivateInstalledOk> & {
  readonly activationTarget?: BoundIdleTarget;
};

// "Restart when idle" for an installed update whose restart found the host
// busy. Without it the busy dialog's only two answers are Force restart, which
// ends the work, and Defer, which schedules nothing: the next automatic
// attempt is the single idle-gated one the NEXT app launch makes
// (`host-launch-converge.ts`), so a person who never quits the app keeps
// running the old host.
//
// A bound poll retries the same durable attempt through the CLI. The legacy
// poll uses the controller's idle-gated `activateInstalled(false, false)`
// and leaves staged bytes alone.
//
// The timer lives in memory. A bound activation request also lives on disk
// and can be claimed by the host while the app is closed.

const PENDING_ACTIVATION_POLL_INTERVAL_MS = 30_000;
// Covers attempts that THREW or settled as anything but `ok` / `busy`. A host
// that is still busy is the state this monitor exists to wait out and never
// spends it. After the budget is spent the activation debt is still on disk
// for the next launch's attempt.
const MAX_ATTEMPTS_WITHOUT_SUCCESS = 3;

const NOTHING_PENDING: MutationOutcome<ActivateInstalledOk> = {
  kind: "ok",
  value: { activated: false },
};

export const IDLE_ACTIVATION_ARMED = {
  kind: "busy",
  continuation: "activate",
  message:
    "The update was installed, but the host has work in progress; it will restart when that work finishes.",
} satisfies MutationOutcome<ActivateInstalledOk>;

/**
 * Narrow structural surface this monitor depends on - not the full
 * `IpcHostController` - so tests can pin exactly these two calls.
 */
export interface PendingActivationIdleMonitorHostController {
  getStatus(): Promise<HostControllerStatus>;
  readIdleActivationPark?(target: BoundIdleTarget): Promise<BoundIdlePark>;
  activateIdleHandoffWhenIdle?(
    target: BoundIdleTarget,
    origin: RestartTargetHost,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  activateInstalled(
    force: boolean,
    promoteReadyStage: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
}

export interface PendingActivationIdleMonitorDeps {
  readonly hostController: PendingActivationIdleMonitorHostController;
  /**
   * The busy read, asked BEFORE the activation: a non-forced
   * `activateInstalled` reconciles the registry first, which is a CLI
   * subprocess and a network request this monitor must not make every 30
   * seconds for as long as the host stays busy. Not free either - for a
   * record carrying a creation stamp the verdict's liveness gate reads the
   * publisher's stamp, a `ps` (or `tasklist` plus PowerShell) spawn - but a
   * fraction of what it stands in for.
   */
  readonly probeHostBusy: () => Promise<HostBusyVerdict>;
  /** Test seam; production callers pass undefined. */
  readonly intervalMs: number | undefined;
}

export interface PendingActivationIdleMonitor {
  /**
   * Attempts the idle-gated activation now and resolves its outcome. A `busy`
   * outcome leaves the monitor armed: it retries on its interval until the
   * activation lands, nothing is pending any more, or the budget is spent.
   * Every other outcome leaves it disarmed.
   */
  arm(
    handoff: (() => Promise<IdleHandoffOutcome | null> | undefined) | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  armExisting(
    target: BoundIdleTarget,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  armBound(target: BoundIdleTarget): void;
  armedGenerationForStatus(status: HostControllerStatus): number | null;
  disarmBound(target: BoundIdleTarget): void;
  defer(expectedGeneration: number): boolean;
  /** Invalidates an in-flight read for Force and keeps any exact retry alive. */
  disarm(): void;
  dispose(): void;
}

function activationPending(status: HostControllerStatus): boolean {
  // The launch reconcile's own gate. Activating a host that carries no debt
  // would restart it for nothing.
  return (
    !status.removedByUser &&
    (status.activation === "pendingActivation" ||
      status.activation === "activationUnknown")
  );
}

export function createPendingActivationIdleMonitor(
  deps: PendingActivationIdleMonitorDeps,
): PendingActivationIdleMonitor {
  let timer: NodeJS.Timeout | null = null;
  let ticking = false;
  let disposed = false;
  let failedAttempts = 0;
  let bound: BoundIdleTarget | null = null;
  // Bumped by every arm and disarm, so an attempt that settles after either
  // cannot act on an arm it no longer belongs to.
  let generation = 0;

  const stop = (): void => {
    generation += 1;
    bound = null;
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  // `null` = superseded: a disarm, a re-arm or a dispose landed while this
  // attempt was reading. Checked after every read and BEFORE the activation is
  // submitted, because the activation restarts the host without asking again
  // whether one is still owed: an attempt that outlived a Force restart would
  // otherwise restart the freshly activated host a second time.
  const attempt = async (
    armed: number,
  ): Promise<MutationOutcome<ActivateInstalledOk> | null> => {
    const target = bound;
    if (target !== null) {
      const park = await deps.hostController.readIdleActivationPark?.(target);
      if (armed !== generation) return null;
      if (park?.kind === "gone") return NOTHING_PENDING;
      if (park?.kind !== "parked" || park.origin === null)
        return IDLE_ACTIVATION_ARMED;
      const verdict = await deps.probeHostBusy();
      if (armed !== generation) return null;
      if (verdict !== "idle") return IDLE_ACTIVATION_ARMED;
      return (
        (await deps.hostController.activateIdleHandoffWhenIdle?.(
          park.target,
          park.origin,
        )) ?? NOTHING_PENDING
      );
    }
    const status = await deps.hostController.getStatus();
    if (armed !== generation) return null;
    if (!activationPending(status)) return NOTHING_PENDING;
    const verdict = await deps.probeHostBusy();
    if (armed !== generation) return null;
    if (verdict === "busy") return IDLE_ACTIVATION_ARMED;
    return deps.hostController.activateInstalled(false, false);
  };

  const tick = async (): Promise<void> => {
    // A tick that outlives its interval must not stack a second one.
    if (ticking || timer === null) return;
    ticking = true;
    const armed = generation;
    try {
      const outcome = await attempt(armed);
      if (outcome === null || armed !== generation) return;
      if (outcome.kind === "busy") return;
      if (outcome.kind !== "ok") {
        throw new Error(outcome.message);
      }
      // A lost exact claim may mean the host is about to re-park. Only a
      // read proving gone or successful activation ends the bound monitor.
      if (
        bound !== null &&
        outcome !== NOTHING_PENDING &&
        !outcome.value.activated
      )
        return;
      stop();
      log.info(
        "[pending-activation-idle-monitor] activation settled - stopping",
        { activated: outcome.value.activated },
      );
    } catch (err) {
      if (armed !== generation) return;
      failedAttempts += 1;
      if (bound === null && failedAttempts >= MAX_ATTEMPTS_WITHOUT_SUCCESS) {
        stop();
        log.warn(
          "[pending-activation-idle-monitor] attempt budget exhausted - stopping; the next launch retries the activation",
          { failedAttempts, err },
        );
      } else if (failedAttempts <= MAX_ATTEMPTS_WITHOUT_SUCCESS) {
        log.warn("[pending-activation-idle-monitor] attempt failed", {
          failedAttempts,
          err,
        });
      }
    } finally {
      ticking = false;
    }
  };

  const start = (target: BoundIdleTarget | null): void => {
    bound = target;
    failedAttempts = 0;
    timer = setInterval(() => {
      void tick();
    }, deps.intervalMs ?? PENDING_ACTIVATION_POLL_INTERVAL_MS);
    // The monitor must never keep the Electron main process alive.
    timer.unref();
  };

  const matchesBound = (target: BoundIdleTarget): boolean =>
    bound?.attemptId === target.attemptId &&
    bound.installGeneration === target.installGeneration;

  const armBound = (target: BoundIdleTarget): void => {
    stop();
    if (!disposed) start(target);
  };

  const armExisting = async (
    target: BoundIdleTarget,
  ): Promise<MutationOutcome<ActivateInstalledOk>> => {
    if (disposed) return NOTHING_PENDING;
    const armed = generation;
    let park: BoundIdlePark | undefined;
    try {
      park = await deps.hostController.readIdleActivationPark?.(target);
    } catch (err) {
      if (armed !== generation) return NOTHING_PENDING;
      throw err;
    }
    if (armed !== generation || park === undefined) return NOTHING_PENDING;
    if (park.kind === "gone") {
      if (matchesBound(target)) stop();
      return NOTHING_PENDING;
    }
    if (matchesBound(target)) return IDLE_ACTIVATION_ARMED;
    if (park.kind === "parked") {
      armBound(park.target);
    } else if (bound === null) {
      // Keep the named attempt pending while its record is being read or
      // claimed. A transient read cannot replace a different bound retry.
      armBound(target);
    } else {
      return NOTHING_PENDING;
    }
    return IDLE_ACTIVATION_ARMED;
  };

  return {
    arm: async (handoff) => {
      if (bound !== null) return armExisting(bound);
      stop();
      failedAttempts = 0;
      const armed = generation;
      if (disposed) return NOTHING_PENDING;
      let outcome: MutationOutcome<ActivateInstalledOk> | null;
      try {
        if (handoff !== null) {
          const handoffOutcome = await handoff();
          if (armed !== generation) {
            // Force can supersede this response after the CLI has committed
            // an exact park. Keep its retry if that park survives.
            if (handoffOutcome?.activationTarget !== undefined)
              await armExisting(handoffOutcome.activationTarget);
            return NOTHING_PENDING;
          }
          if (handoffOutcome !== null && handoffOutcome !== undefined) {
            if (handoffOutcome.activationTarget !== undefined) {
              armBound(handoffOutcome.activationTarget);
              return IDLE_ACTIVATION_ARMED;
            }
            return handoffOutcome;
          }
        }
        outcome = await attempt(armed);
      } catch (err) {
        if (armed !== generation) return NOTHING_PENDING;
        throw err;
      }
      if (outcome === null || armed !== generation) return NOTHING_PENDING;
      if (outcome.kind !== "busy") return outcome;
      start(null);
      log.info(
        "[pending-activation-idle-monitor] host busy - will restart it when idle",
      );
      return outcome;
    },
    armExisting,
    armBound,
    armedGenerationForStatus: (status) => {
      if (timer === null || status.removedByUser) return null;
      const record = status.localAttempt;
      if (bound === null) {
        return record?.phase === "waiting-to-activate" ? null : generation;
      }
      return record?.phase === "waiting-to-activate" &&
        record.attemptId === bound.attemptId &&
        record.activationInstallGeneration === bound.installGeneration
        ? generation
        : null;
    },
    disarmBound: (target) => {
      if (matchesBound(target)) {
        stop();
      } else if (bound === null) {
        // A successful Defer can beat an exact observation to its first arm.
        generation += 1;
      }
    },
    defer: (expectedGeneration) => {
      if (
        timer === null ||
        bound !== null ||
        ticking ||
        expectedGeneration !== generation
      )
        return false;
      stop();
      return true;
    },
    disarm: () => {
      if (bound === null) {
        stop();
        return;
      }
      // An exact Force and this poll use the same ledger. Invalidate an
      // already-reading tick, but keep the taker for a park that survives
      // a refused Force. Its next tick observes the fresh position.
      generation += 1;
    },
    dispose: () => {
      disposed = true;
      stop();
    },
  };
}
