import { log } from "../app/logger";
import { refreshRegistryUpdateState } from "../ipc/host-management-ipc";
import { isHostRemovedByUser } from "../host/host-removal-state";
import {
  AUTOMATIC_INTENTS_HELD_MESSAGE,
  AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  LAUNCH_APPLY_RECOVERY_BLOCKED,
  isServiceTaskNotOwnedMessage,
  backgroundMutationOutcome,
  type ActivateInstalledOk,
  type ApplyStagedOk,
  type ApplyStagedOutcome,
  type ConvergeReadyOk,
  type HostControllerStatus,
  type MutationOutcome,
} from "../host/host-controller-types";
import type { HostActivationState } from "../host/host-state";
import type { IpcHostController } from "../ipc/runner-ipc-bridge";

/**
 * Whether an account is signed in, and a way to hear when that changes.
 *
 * Narrow on purpose: {@link armLocalHostBootOnSignIn} needs consent, not
 * identity. Main already has this fact - the selection authority's
 * `DesktopAuthorityIdentitySource` is built from the same `authSession` - and
 * declaring the shape here keeps this module from importing the authority to
 * ask one boolean.
 */
export interface SignedInGate {
  isSignedIn(): boolean;
  /** Returns an unsubscribe. */
  onChanged(listener: (signedIn: boolean) => void): () => void;
}

/** The production {@link SignedInGate}, over main's own auth session. */
export function signedInGateFromAuthSession(session: {
  get(): { readonly status: string };
  on(event: "change", listener: () => void): void;
  off(event: "change", listener: () => void): void;
}): SignedInGate {
  const isSignedIn = (): boolean => session.get().status === "signed-in";
  return {
    isSignedIn,
    onChanged: (listener) => {
      const forward = (): void => {
        listener(isSignedIn());
      };
      session.on("change", forward);
      return () => {
        session.off("change", forward);
      };
    },
  };
}

export interface HostUpdateMenuSurface {
  setHostUpdateAvailableVersion(version: string | null): void;
}

const ACTIVATION_DEBT_STATES: ReadonlySet<HostActivationState> = new Set([
  "pendingActivation",
  "activationUnknown",
]);

// "unavailable" describes the runtime. A fresh machine reports it too.
// Require an installed version for recovery so a first install cannot
// bypass the sign-in gate.
function isUnavailableInstalledHost(status: HostControllerStatus): boolean {
  return (
    status.activation === "unavailable" && status.installedVersion !== null
  );
}

// A ready update takes priority over activating the installed version.
// Without either action, null hides the row. Unavailability alone is
// handled by recovery.
export function deriveHostUpdateMenuVersion(
  status: HostControllerStatus,
): string | null {
  if (status.updateReady) {
    return status.stagedVersion;
  }
  if (ACTIVATION_DEBT_STATES.has(status.activation)) {
    return status.installedVersion;
  }
  return null;
}

interface HostUpdateMenuOrder {
  nextRevision: number;
  appliedRevision: number;
}

// Per-menu write ordering, keyed by surface so state collects with its menu.
// Broadcast publications advance `appliedRevision` immediately; a direct
// `getStatus()` caller claims a `readRevision` before starting the read and
// drops its write if a later publication or read applied while its probe was
// in flight.
const hostUpdateMenuOrders = new WeakMap<
  HostUpdateMenuSurface,
  HostUpdateMenuOrder
>();

function menuOrderFor(menu: HostUpdateMenuSurface): HostUpdateMenuOrder {
  let order = hostUpdateMenuOrders.get(menu);
  if (order === undefined) {
    order = { nextRevision: 0, appliedRevision: 0 };
    hostUpdateMenuOrders.set(menu, order);
  }
  return order;
}

// Broadcasts and direct reads share the same menu revision order.
export function applyHostUpdateMenuState(
  menu: HostUpdateMenuSurface,
  status: HostControllerStatus,
): void {
  const order = menuOrderFor(menu);
  order.nextRevision += 1;
  order.appliedRevision = order.nextRevision;
  menu.setHostUpdateAvailableVersion(deriveHostUpdateMenuVersion(status));
}

// Reads a fresh `HostControllerStatus` and applies it to `menu` only if no
// status broadcast publication (or newer direct read) applied to `menu` while
// `getStatus()` was in flight.
export async function refreshHostUpdateMenuState(
  hostController: Pick<IpcHostController, "getStatus">,
  menu: HostUpdateMenuSurface,
): Promise<void> {
  const order = menuOrderFor(menu);
  order.nextRevision += 1;
  const readRevision = order.nextRevision;
  const status = await hostController.getStatus();
  if (readRevision <= order.appliedRevision) {
    return;
  }
  order.appliedRevision = readRevision;
  menu.setHostUpdateAvailableVersion(deriveHostUpdateMenuVersion(status));
}

// Registry refreshes are serialized and handle probe failures internally.
// The probe lacks activation state and can start staging in the background,
// so read fresh status for the menu after the probe.
export async function refreshHostRegistryIfNotRemoved(
  hostController: IpcHostController,
  menu: HostUpdateMenuSurface,
  opts: { readonly force: boolean; readonly maxAgeMs: number | null },
): Promise<void> {
  if (await isHostRemovedByUser()) return;
  await refreshRegistryUpdateState(hostController, opts);
  await refreshHostUpdateMenuState(hostController, menu);
}

/**
 * Match the selection authority's LOCAL_ENSURE_RETRY_COOLDOWN_MS on the
 * first retry. Keep retrying at most once every five minutes at the last
 * rung so a user waiting on macOS background permission can still recover.
 */
export const LOCAL_HOST_BOOT_RETRY_LADDER_MS: readonly number[] = [
  30_000, 60_000, 120_000, 300_000,
];

/**
 * Install or start this machine's host for a signed-in user. The returned
 * disposer cancels the subscription and any pending retry.
 *
 * ## Why main performs it at all
 *
 * Before the first run, neither enrollment nor PID metadata supplies the
 * host ID the selection authority needs. Main owns initial boot. Once the
 * fleet knows the ID, the authority can handle outages independently of
 * which host a window targets. The launch reconciler gates recovery on an
 * installed version. The controller coalesces matching background requests
 * for keep-installed recovery.
 *
 * ## Why it retries on a timer, not only on a sign-in edge
 *
 * A signed-in user may never sign in again. Retry transient failures,
 * busy hosts and temporary holds. Retire on a live runtime, successful
 * converge, removal, lifecycle quiescence or a task ownership refusal.
 *
 * ## Consent is the precondition, and it is not decoration
 *
 * Check sign-in and removal before provisioning a background service.
 * A removed host can look just like a fresh install.
 */
export function armLocalHostBootOnSignIn(
  hostController: IpcHostController,
  identity: SignedInGate,
): () => void {
  let settled = false;
  let unsubscribe: (() => void) | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryRung = 0;

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const dispose = (): void => {
    // Mark disposal before cleanup so an in-flight attempt cannot schedule
    // another retry during bridge teardown.
    settled = true;
    clearRetry();
    if (unsubscribe !== null) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  // Reaching a terminal outcome and being torn down are now the SAME
  // operation. The name is kept because the call sites below mean "this actor
  // is done", not "someone asked it to stop".
  const settle = (): void => {
    dispose();
  };

  const scheduleRetry = (): void => {
    // Sign-out may have cleared the timer while converge was in flight.
    // Check consent again before scheduling.
    if (settled || retryTimer !== null || !identity.isSignedIn()) return;
    const delayMs =
      LOCAL_HOST_BOOT_RETRY_LADDER_MS[
        Math.min(retryRung, LOCAL_HOST_BOOT_RETRY_LADDER_MS.length - 1)
      ];
    retryRung += 1;
    const timer = setTimeout(() => {
      retryTimer = null;
      attempt();
    }, delayMs);
    // The retry ladder must never be what keeps the main process alive.
    timer.unref();
    retryTimer = timer;
    log.info("[host-controller] local host boot retry scheduled", { delayMs });
  };

  let inFlight = false;
  const attempt = (): void => {
    if (settled || inFlight) return;
    inFlight = true;
    void (async () => {
      try {
        const status = await hostController.getStatus();
        // Teardown can race the status read. Check before starting a mutation
        // even though disposal also prevents retries.
        if (settled) return;
        if (status.removedByUser) {
          log.info(
            "[host-controller] local host boot skipped for removed host",
          );
          settle();
          return;
        }
        if (status.activation !== "unavailable") {
          // Any other state means a live runtime. The reconciler handles
          // activation debt. Installed bytes alone cannot prove the service
          // started, so a partial install still needs a boot attempt.
          settle();
          return;
        }
        if (!identity.isSignedIn()) {
          // Sign-out during getStatus cancels timers but cannot cancel this
          // continuation. Wait for the next sign-in before provisioning.
          log.info("[host-controller] local host boot deferred to a sign-in");
          return;
        }
        // The sign-in edge that starts a cold launch's host: with the job
        // and activation lines after it, a packaged log's start timeline.
        const bootStartedMs = performance.now();
        log.info("[host-controller] local host boot starting", {
          msSinceStart: Math.round(bootStartedMs),
        });
        const outcome = await hostController.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        );
        if (outcome.kind === "ok") {
          settle();
          log.info("[host-controller] local host boot complete", {
            kind: outcome.kind,
            ms: Math.round(performance.now() - bootStartedMs),
          });
          return;
        }
        // Neither lifecycle deferral warrants a warning. Quiescence commits
        // to no more automatic starts this session. A held stop can still
        // be refused or cancelled, so keep retrying.
        if (outcome.kind === "deferred") {
          if (outcome.message === AUTOMATIC_INTENTS_QUIESCED_MESSAGE) {
            log.info("[host-controller] local host boot retired", {
              reason: "host-lifecycle",
            });
            settle();
            return;
          }
          if (outcome.message === AUTOMATIC_INTENTS_HELD_MESSAGE) {
            scheduleRetry();
            return;
          }
          // Stop retrying if the Windows task owner differs or is unknown.
          // The lifecycle card shows lastEnsureFailure and a relaunch checks
          // ownership again.
          if (isServiceTaskNotOwnedMessage(outcome.message)) {
            log.info("[host-controller] local host boot retired", {
              reason: "service-task-not-owned",
            });
            settle();
            return;
          }
        }
        // A RESOLVED non-ok is not a running host, and `busy` is the one that
        // argues otherwise. It reads as "a live host with active work declined
        // a byte swap" - but `E_HOST_BUSY` is a FAIL-SAFE, raised by
        // `assertHostNotBusy` whenever a live PID's idle state cannot be
        // determined at all (`/activity` timed out, refused, answered
        // malformed, or 404'd), which is exactly what a WEDGED host looks
        // like. Settling on it retired this process's only retry ladder for a
        // host that may never serve, and nothing downstream necessarily
        // covers that: the authority can only ensure a host the fleet can
        // NAME, and `readLastKnownLocalHostId` answers null outright for an
        // UNUSABLE enrollment record - it deliberately does not fall back to
        // `pid.json` there - so the wedge would wait for a relaunch.
        //
        // `deferred` (CLI lock held by another Traycer process), `failed`,
        // `installed-not-converged` and `stage-fingerprint-mismatch` are
        // ordinary return values too, so none of them reach the catch below -
        // and every one of them, `busy` included, can clear on its own, so
        // every one earns the next rung. `inFlight` clears in `finally`, so
        // nothing blocks that retry.
        log.warn("[host-controller] local host boot did not complete", {
          kind: outcome.kind,
        });
        scheduleRetry();
      } catch (error: unknown) {
        // A rejected IPC call can be transient too.
        log.warn("[host-controller] local host boot attempt failed", {
          error: String(error),
        });
        scheduleRetry();
      } finally {
        inFlight = false;
      }
    })();
  };

  // Even a signed-in launch must observe sign-out until boot settles.
  unsubscribe = identity.onChanged((signedIn) => {
    if (!signedIn) {
      // The next sign-in starts at the first rung.
      clearRetry();
      retryRung = 0;
      return;
    }
    // Token refresh also emits signedIn=true. Preserve the retry delay
    // unless sign-out cleared it for a new login.
    if (retryTimer === null) attempt();
  });
  if (identity.isSignedIn()) {
    attempt();
  }
  return dispose;
}

// Launch-time boot reconcile (Fixup B1 + B2): converges any pre-existing
// activation debt AND applies an eligible staged update, in the correct
// priority order. `applyStaged`'s own no-op fast path is broader than
// `activateInstalled`'s internal "ready update supersedes debt" branch (the
// former also short-circuits on `staged === null`), so the boot policy is
// decided explicitly here - apply when a stage is ready, activate when not -
// rather than delegating to `activateInstalled`'s narrower internal check.
// Exported (and kept in its own Electron-free module) so this can be
// exercised directly with `IpcHostController` / `HostUpdateMenuSurface`
// fakes, through the same path `runDeferred` calls - per the ticket, B1/B2
// must be proven through the production startup wiring, not by calling
// controller methods directly.
export async function runLaunchHostConvergeReconcile(
  hostController: IpcHostController,
  menu: HostUpdateMenuSurface,
): Promise<void> {
  const initialStatus = await hostController.getStatus();
  if (initialStatus.removedByUser) {
    log.info("[host-controller] launch converge skipped for removed host");
    return;
  }

  // Restore an installed host before a release download can leave the
  // user waiting for minutes. A ready update takes priority because applying
  // it can re-register the service. First install and boot retries belong
  // to armLocalHostBootOnSignIn.
  const recovery =
    !initialStatus.updateReady && isUnavailableInstalledHost(initialStatus)
      ? await hostController.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        )
      : null;
  if (recovery !== null) {
    log.info("[host-controller] launch converge recovered an absent service", {
      kind: recovery.kind,
    });
  }

  // Registry discovery stages asynchronously so a generic refresh never
  // blocks its caller on a WAN download. At launch that is insufficient: a
  // reconcile which samples status before staging finishes would leave the
  // new release dormant until a later launch. Join (or start) the same
  // controller-owned staging work, then make the apply/activate decision
  // from the post-stage status.
  const stageStartedMs = performance.now();
  await hostController.stageLatest();
  log.info("[host-controller] launch converge staged", {
    ms: Math.round(performance.now() - stageStartedMs),
  });
  const status = await hostController.getStatus();
  if (status.removedByUser) {
    log.info("[host-controller] launch converge skipped after staging removal");
    return;
  }

  let outcome: MutationOutcome<
    ApplyStagedOk | ActivateInstalledOk | ConvergeReadyOk
  > | null = null;
  // The status the activation/recovery arms below decide from. Re-sampled
  // when the launch apply turns out to be a no-op (see `applied`), because
  // that apply started nothing and the arms must see the host as it is now.
  let armStatus = status;
  if (status.updateReady) {
    // A ready stage ALWAYS reaches the CLI. The version hold - a deliberately
    // downgraded install that the launch-time apply must not revert - is
    // decided by `host apply --respect-hold` UNDER the CLI mutation lock, keyed
    // on the install record as it is at that moment, not by any desktop-side
    // snapshot: a terminal downgrade can commit between any sample this
    // process takes and the apply, and a snapshot that suppressed the call
    // would let that race park a withdrawn (yanked) host or revert a fresh
    // downgrade. The CLI keeps a held, viable host and answers `applied:
    // false`; it applies over a held host the registry has yanked; and an
    // explicit "Update now" is not this path and always applies.
    const applyStartedMs = performance.now();
    const applied = await hostController.applyStaged("launch", false);
    log.info("[host-controller] launch converge applied", {
      kind: applied.kind,
      ms: Math.round(performance.now() - applyStartedMs),
    });
    if (applied.kind === "ok" && !applied.value.applied) {
      // A no-op starts nothing. Recheck for activation debt on the reachable
      // host. An unreachable host instead yields installed-not-converged
      // and goes through keep-installed recovery below.
      log.info(
        "[host-controller] launch converge left the installed host in place; continuing to activation/recovery",
        {
          installedVersion: applied.value.appliedVersion,
          stagedVersion: status.stagedVersion,
        },
      );
      armStatus = await hostController.getStatus();
      if (armStatus.removedByUser) {
        log.info(
          "[host-controller] launch converge skipped after apply removal",
        );
        return;
      }
    } else {
      outcome = await recoverAfterFailedApply(hostController, applied);
    }
  }
  if (outcome === null) {
    if (
      armStatus.activation === "pendingActivation" ||
      armStatus.activation === "activationUnknown"
    ) {
      // Disable promotion. activateInstalled stages again and could otherwise
      // promote a newly ready stage without checking the hold, undoing a
      // downgrade. Leave it for the next launch's guarded apply.
      outcome = await hostController.activateInstalled(false, false);
    } else if (isUnavailableInstalledHost(armStatus) && recovery === null) {
      // `recovery === null` keeps this from re-running a recovery the
      // pre-stage pass already attempted, since repeating a failure seconds
      // later helps nobody.
      outcome = backgroundMutationOutcome(
        await hostController.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        ),
      );
    }
  }

  const effectiveOutcome = outcome ?? recovery;
  if (effectiveOutcome === null) {
    log.info("[host-controller] launch converge has no activation debt", {
      activation: armStatus.activation,
    });
    return;
  }

  hostController.followLaunchUpdate?.(effectiveOutcome);
  log.info("[host-controller] launch converge reconcile complete", {
    updateReady: status.updateReady,
    kind: effectiveOutcome.kind,
    recoveredBeforeStaging: recovery !== null,
  });
  // Applying can move installedVersion and clear the stage. Refresh the
  // registry and menu so they stop advertising an installed update.
  if (status.updateReady && effectiveOutcome.kind === "ok") {
    await refreshHostRegistryIfNotRemoved(hostController, menu, {
      force: true,
      maxAgeMs: null,
    });
  }
}

/**
 * A ready stage can suppress pre-stage recovery. Apply failures resolve
 * as outcomes, so check again for a missing service here.
 *
 * Respect blocked recovery after a committed apply with failed activation
 * or an uncertain result. A retry could bypass activation authority.
 * Busy passes through because converge checks the same work gate.
 *
 * A deferral can mean a registry outage, removal or CLI lock contention.
 * The outage need not prevent recovery. Recheck removal after a potentially
 * long apply to avoid reinstalling, and let converge bound its lock retries.
 */
async function recoverAfterFailedApply(
  hostController: IpcHostController,
  applied: ApplyStagedOutcome,
): Promise<MutationOutcome<ApplyStagedOk | ConvergeReadyOk>> {
  if (
    applied.kind === "ok" ||
    applied.kind === "busy" ||
    applied[LAUNCH_APPLY_RECOVERY_BLOCKED] === true
  ) {
    return applied;
  }
  // Ensure would also refuse a disabled registration or a Windows task
  // this account cannot claim. Avoid another refused spawn on each launch.
  // The update row explains the refusal and can offer to enable the task.
  if (
    applied.kind === "deferred" &&
    (applied.message === HOST_UPDATE_SERVICE_DISABLED_MESSAGE ||
      isServiceTaskNotOwnedMessage(applied.message))
  ) {
    return applied;
  }
  const status = await hostController.getStatus();
  if (status.removedByUser) {
    log.info("[host-controller] launch converge skipped after apply removal");
    return applied;
  }
  // A failed apply is not by itself an activation problem - without this gate
  // the arm would cycle the service on every unsuccessful update.
  if (!isUnavailableInstalledHost(status)) {
    return applied;
  }
  log.info(
    "[host-controller] launch converge recovering an absent service after a failed apply",
    { applyKind: applied.kind },
  );
  return backgroundMutationOutcome(
    await hostController.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    ),
  );
}
