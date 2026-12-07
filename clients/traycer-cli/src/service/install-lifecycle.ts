import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import {
  releasedHostUpdateShutdown,
  updateShutdownDeferred,
} from "./platforms/required-cooperative-stop";
import type {
  InstallHostLifecycle,
  InstallPhaseHooks,
  SwapLockRecovery,
} from "../installer";
import { createCliLogger } from "../logger";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import { resolveServiceCliInvocation, type CliInvocation } from "./cli-binary";
import {
  isUnreportedSpawnEdgeRefusal,
  refusedSpawnEdgeError,
  runWithLeaseAtServiceSpawnEdge,
} from "./spawn-edge";
import { isSelfNamingCliInvocation } from "./cli-invocation-shape";
import {
  createServiceController,
  serviceLabelFor,
  type CompetingRegistrationRetirement,
  type RestartStop,
  type ServiceController,
  type ServiceLabel,
  type ServiceState,
  type UpdateShutdownOptions,
} from "./index";
import { readRegisteredCliInvocation } from "./platforms/macos";
import {
  describeSlotLockHolders,
  epochMicrosNow,
  killLingeringSlotProcesses,
} from "./platforms/windows";
import type { Environment } from "../runner/environment";
import {
  isServiceMutationAuthorityError,
  withServiceMutationAuthority,
} from "./mutation-authority";
import type { HostStartAdoptionPublisher } from "../host/host-start-adoption";
import {
  isServiceTaskNotOwnedError,
  serviceTaskNotOwnedReasonOf,
} from "./platforms/windows-task-gate";
import {
  SERVICE_KEPT_DISABLED_WARNING,
  serviceTaskNotOwnedWarning,
  type ServiceRegistrationWarning,
} from "./registration-owner";
import { withServiceInstallReport } from "./registration-repair";
import {
  OS_HOME_PROBE,
  runsAnotherHome,
  serviceManagerRunsThisHome,
} from "./home-binding";

// Windows only: the pre-swap stop kills every process the slot scan can
// see, but a handle it cannot (an orphaned child whose CWD is inside
// `install/`, an AV scan) still fails the swap rename with EBUSY. This
// seam lets the installer re-kill between rename attempts and, when the
// retries exhaust anyway, name the processes still matching the slot in
// the error it throws. POSIX renames don't contend with open handles, so
// other platforms carry no recovery.
function swapLockRecoveryFor(label: ServiceLabel): SwapLockRecovery | null {
  if (process.platform !== "win32") return null;
  return {
    killLingeringProcesses: () =>
      killLingeringSlotProcesses(label, null, { now: epochMicrosNow }),
    describeLockHolders: () => describeSlotLockHolders(label, null),
  };
}

/**
 * Whether a host was actually running before a pre-swap stop, and therefore
 * whether an abandoned swap owes the machine a restart - as far as the STATUS
 * probe can say.
 *
 * `stopped` and `not-installed` are NOT this, even when a stop was issued:
 * Windows stops unconditionally to clear file handles the rename needs, so
 * "we called stop" and "there was a host to put back" are different facts.
 * Conflating them makes a refused install start a host the user had
 * deliberately stopped.
 *
 * `externally-managed` is the one state this cannot settle. It says Desktop
 * owns the loaded label, and the probe reports it with no pid at all
 * (`statusService` in `platforms/macos.ts`), so it is as true of a Desktop
 * host the person stopped as of one that is serving. The service lifecycle
 * therefore asks the stop route to report what it addressed
 * (`StopServiceOptions.onHostAddressed`); this predicate answers only for the
 * states the probe does decide, which is what the bytes-only lifecycle needs.
 */
function hostWasRunningBefore(priorState: ServiceState): boolean {
  return priorState === "running";
}

// State captured by the lifecycle hooks so the command can render an
// accurate `serviceLifecycle` block in its result.
//
//   - `priorState` - the service state observed *before* the swap.
//     `not-installed` means the bootstrap path: depending on the
//     lifecycle's `bootstrap` option we either register the service
//     post-swap (Core Flow 1 / Flow 7 - `host install` on a clean
//     machine) or skip touching the service (`host update`, which
//     assumes the service is already there). `externally-managed`
//     (macOS, SMAppService-owned label) always skips the service work:
//     Desktop owns that registration and the CLI must not touch it.
//   - `stoppedBeforeSwap` - true iff `controller.stop()` RESOLVED (the
//     service was running, or Windows needed a force-kill of stray host
//     processes before the install-dir rename). REPORTING ONLY, and
//     narrower than it reads: the post-swap path does not branch on it,
//     and `restartAfterAbortedSwap` deliberately does not either. That
//     hook gates on whether the stop was DISPATCHED, because a degraded
//     Desktop stop can commit on the host while reporting failure here -
//     see its docblock.
//   - `postSwapAction` - what we actually attempted after the swap.
//     `install` when we rewrote/re-registered the OS service manifest
//     (fresh bootstrap or an existing registration that needs the
//     regenerated definition), `none` if not registered and bootstrap
//     was off. A strict update uses the existing definition because
//     re-registering it can stop a replacement process.
//   - `postSwapError` - non-null iff the post-swap install threw. Per
//     the Tech Plan we do NOT rollback in this case; the new host
//     stays installed and the operator is steered toward
//     `traycer host doctor`.
export interface ServiceInstallLifecycleState {
  priorState: ServiceState;
  stoppedBeforeSwap: boolean;
  // `install` (manifest rewrite + re-register) for CLI-owned registrations -
  // plain start/restart there was removed deliberately (macOS kickstart runs
  // launchd's cached definition and would leave a regenerated plist stale).
  // `start` uses the existing service definition, including strict updates.
  // Renderer-side consumers also tolerate `restart` from older CLIs.
  postSwapAction: "start" | "install" | "none";
  postSwapError: string | null;
  // Non-null when the post-swap re-registration finished WITHOUT starting the
  // host, for a reason that is not a failure: the registration is another
  // user's (Windows: refused by the task ownership gate) or its owner disabled
  // it (carried over, not started). The bytes are committed either way and the
  // command succeeds; this is what it tells the person.
  postSwapWarning: ServiceRegistrationWarning | null;
}

export interface ServiceInstallLifecycleHandle {
  readonly state: ServiceInstallLifecycleState;
  readonly lifecycle: InstallHostLifecycle;
}

// Opt-in payload for bootstrapping the OS service when there is no
// prior registration. `host install` passes this so a clean machine
// (Core Flow 1) ends with a registered, running host without an
// extra `traycer host service install` step. `host update` leaves it
// null - an update implies the service should already be wired up.
export interface BootstrapServiceOptions {
  // Whether to attempt `loginctl enable-linger $USER` on Linux. Mirrors
  // `service install --no-linger` (negated).
  readonly enableLinger: boolean;
  // When true and no CLI manifest is available, register the service
  // against the running process. Used by the dev orchestrator and
  // local-file installs before the packaged CLI is on disk.
  readonly allowSelfInvocation: boolean;
}

export interface CreateServiceInstallLifecycleOptions {
  readonly environment: Environment;
  /** The command a home the service does not run is refused as. */
  readonly command:
    | "host install"
    | "host update"
    | "host apply"
    | "host ensure";
  // When non-null, the lifecycle will register and start the OS
  // service after a successful swap if `priorState === "not-installed"`.
  // When null, the lifecycle leaves an unregistered service alone
  // (legacy `host update` behaviour).
  readonly bootstrap: BootstrapServiceOptions | null;
  // Forwarded to the pre-swap `controller.stop`. `false` keeps the
  // cooperative contract: a busy host denies the shutdown claim and the
  // install aborts with `E_HOST_BUSY` before anything is touched. `true`
  // is the caller's stated consent (`--force`) to kill in-flight work:
  // the stop skips the claim and force-stops the host process, exactly
  // like `host stop --force`. Without this, the `--force` on
  // ensure/update/apply only skipped the busy PRE-check and the
  // cooperative stop's own busy denial still aborted the install.
  readonly force: boolean;
  /** Whether this lifecycle swaps the staged host. */
  readonly stagedUpdate: boolean;
  readonly shutdown?: UpdateShutdownOptions;
  /** The standalone apply command reports the committed swap even if start is deferred. */
  readonly reportPostSwapDeferralInResult?: true;
  /**
   * Runs once the pre-swap stop's mutation-capability check has passed and
   * immediately before the actuator stops the host: the first point at
   * which this lifecycle can have disturbed it. NOT before that check, and
   * not on the status probe: a probe that throws, or an authority that is
   * refused, has touched nothing - and `host update` restores a marker it
   * took over only for a failure that touched nothing. The `service-stop`
   * progress line precedes both and says nothing about either. A lifecycle
   * that decides not to stop (a stopped or unregistered service on POSIX)
   * never calls it; the swap itself reports that boundary
   * (`CommitInstallFromSourceOptions.onWillSwap`). `null` when no caller is
   * tracking the boundary.
   */
  readonly onWillStopHost: (() => void) | null;
  // The caller's two swap barriers (`installer/install.ts`'s
  // `InstallPhaseHooks`). `beforeSwapCommit` becomes the lifecycle member of
  // the same name verbatim; `afterSwap` runs at the TOP of this lifecycle's
  // own `afterSwap`, before any retire/kickstart/register work, so a
  // caller's write always precedes the start request. Callers driving no
  // attempt record pass `NO_INSTALL_PHASE_HOOKS`.
  //
  // Distinct from `onWillStopHost`, which sits a few lines away in
  // `beforeSwap`: that one ANNOUNCES the disruption boundary and may not
  // fail the install, while `beforeSwapCommit` is a durable record advance
  // the executor must land before the swap. They also fire in different
  // places - `onWillStopHost` immediately before the stop actuator,
  // `beforeSwapCommit` only once that stop has RESOLVED.
  readonly hooks: InstallPhaseHooks;
}

// Build the lifecycle hooks `installHost` needs to keep the OS
// service in sync with the install dir swap. The returned `state` is
// mutated by the hooks; the command reads it after `installHost`
// resolves to populate its result payload.
export function createServiceInstallLifecycle(
  options: CreateServiceInstallLifecycleOptions,
): ServiceInstallLifecycleHandle {
  const controller = createServiceController();
  const label = serviceLabelFor(options.environment);
  // Whether the pre-swap stop was ISSUED, as distinct from whether it
  // resolved (`state.stoppedBeforeSwap`). A degraded Desktop stop may have
  // committed on the host while reporting failure here; see
  // `restartAfterAbortedSwap`.
  let stopDispatched = false;
  // Whether the stop ADDRESSED A RUNNING HOST - what a refused swap's restore
  // owes the machine. Reported by the stop route itself
  // (`StopServiceOptions.onHostAddressed`), from the pid read it acts on, so
  // it fires whether the stop then resolves or degrades: `externally-managed`
  // carries no pid, a resolved stop covers both `stopped` and `no-host`, and
  // a read of our own taken before the stop would miss a host that publishes
  // in the gap. `running` also sets it, since that probe answered from a live
  // record already.
  let hostRunningBeforeStop = false;
  const onHostAddressed = (): void => {
    hostRunningBeforeStop = true;
  };
  const state: ServiceInstallLifecycleState = {
    priorState: "not-installed",
    stoppedBeforeSwap: false,
    postSwapAction: "none",
    postSwapError: null,
    postSwapWarning: null,
  };
  let verifyMutationCapability = async (): Promise<void> => {};
  let publishHostStartAdoption: HostStartAdoptionPublisher = async () => {};
  let strictUpdate =
    !options.force && options.shutdown?.shutdownMode === "require-cooperative";
  const swapLockRecovery = swapLockRecoveryFor(label);
  let cooperativeStop: RestartStop | null = null;
  let startPreparedWindowsTask: (() => Promise<void>) | null = null;
  const lifecycle: InstallHostLifecycle = {
    get swapLockRecovery() {
      return strictUpdate ? null : swapLockRecovery;
    },
    setMutationVerifier: (verify) => {
      verifyMutationCapability = verify;
    },
    setHostStartAdoptionPublisher: (publish) => {
      publishHostStartAdoption = publish;
    },
    // The stop below either resolved or threw; a denial never reaches this.
    beforeSwapCommit: () => options.hooks.beforeSwapCommit(),
    beforeSwap: async () => {
      // Before the service's status is read: for a home the service does not
      // run, that status is the other home's host. Every way on from here
      // stops a host for a swap and then starts it through the service, which
      // would refuse after this home's host was already down.
      if (!serviceManagerRunsThisHome(OS_HOME_PROBE)) {
        throw runsAnotherHome(options.command, label);
      }
      const status = await controller.status(label);
      state.priorState = status.state;
      const shutdown = options.force
        ? undefined
        : (options.shutdown ??
          (await releasedHostUpdateShutdown(options.environment)));
      strictUpdate = shutdown?.shutdownMode === "require-cooperative";
      if (strictUpdate) {
        // A host stopped here is started again only by `relaunchAfterRestart`
        // after the swap, so the stop is skipped only when the relaunch's own
        // question finds nothing either: the manager may hold a registration
        // loaded whose file is gone. A file with nothing loaded behind it is
        // refused by `stopForRestart` before it stops anything.
        if (
          status.state === "not-installed" &&
          (await controller.relaunchRegistration(label)).kind === "none"
        ) {
          if (
            shutdown?.expectedShutdownHost !== undefined ||
            (options.shutdown !== undefined &&
              (await releasedHostUpdateShutdown(options.environment)) !==
                undefined)
          ) {
            throw updateShutdownDeferred();
          }
          return;
        }
        const stopped = await withServiceMutationAuthority(
          verifyMutationCapability,
          () =>
            controller.stopForRestart(label, {
              stagedUpdate: options.stagedUpdate,
              force: false,
              ...shutdown,
              onHostAddressed,
            }),
        );
        cooperativeStop = stopped;
        if (hostRunningBeforeStop) {
          options.onWillStopHost?.();
          stopDispatched = true;
          state.stoppedBeforeSwap = true;
        }
        return;
      }
      if ("prepareUnattendedHostSwap" in controller) {
        startPreparedWindowsTask = await withServiceMutationAuthority(
          verifyMutationCapability,
          () => controller.prepareUnattendedHostSwap(label),
        );
      }
      // Only stop a host we actually saw running. A
      // registered-but-stopped service has no process to evict, and
      // `not-installed` means there's no service to talk to at all -
      // we'll register it post-swap if bootstrap was requested. Windows is
      // the exception: its stop also force-kills stray host processes whose
      // open handles inside the install dir would fail the swap rename, so
      // it runs even when the service wasn't observed running.
      if (status.state === "running" || process.platform === "win32") {
        hostRunningBeforeStop = hostWasRunningBefore(status.state);
        await withServiceMutationAuthority(verifyMutationCapability, () => {
          if (options.onWillStopHost !== null) options.onWillStopHost();
          stopDispatched = true;
          return controller.stop(label, {
            force: options.force,
            stagedUpdate: options.stagedUpdate,
            onHostAddressed,
          });
        });
        state.stoppedBeforeSwap = true;
        return;
      }
      // Desktop-managed macOS machines report `externally-managed` even
      // while a host is live underneath. This used to skip the stop
      // silently - the install printed "stopping service", swapped under
      // the running host, and the new bytes went live only at Desktop's
      // next register cycle, which users reasonably read as "the install
      // fixed it". `controller.stop` performs a cooperative shutdown
      // through the host's own lifecycle RPCs - or, when the caller
      // passed `--force`, a forced kill of the host child - so use it: a
      // busy denial still aborts (never swap over live work without the
      // user's stated `--force` consent), and a typed verification refusal
      // ends the run. A host that cannot be stopped - already gone with its
      // pid metadata purged, or too broken to answer its RPC - degrades to
      // swapping anyway. Installing is strictly better than refusing there,
      // and `afterSwap` kickstarts the agent either way, so the degrade never
      // leaves the machine hostless.
      //
      // THAT DEGRADE IS NOT THE WHOLE STORY ANY MORE, and both halves have
      // to be read together. It still holds for every move the store-format
      // floor does not apply to - an upgrade, a same-version reinstall - and
      // those are the overwhelming majority. But a `hung` outcome here means
      // the pid was observed STILL ALIVE after the full grace, and swallowing
      // it leaves a live 1.3 host writing chat stores while older bytes land
      // underneath. So for a move the floor DOES apply to, the commit tail
      // refuses instead: `observeSwapQuiescence` cannot prove the writer is
      // gone, and `assertStoreFormatFloorAfterStop` turns that into a refusal
      // naming the reason, with `--accept-store-format-loss` the only way
      // past. The decision lives there rather than here because only the tail
      // knows whether the floor applies - this branch cannot see the target
      // version at all.
      if (
        status.state === "externally-managed" &&
        process.platform === "darwin"
      ) {
        try {
          await withServiceMutationAuthority(verifyMutationCapability, () => {
            // A busy denial parks; a typed verification refusal ends the run
            // and retains this disturbance boundary.
            if (options.onWillStopHost !== null) options.onWillStopHost();
            stopDispatched = true;
            // `externally-managed` says nothing about a process, so the
            // route's own read is the only word on whether a host is being
            // taken down here; see `onHostAddressed`.
            return controller.stop(label, {
              force: options.force,
              stagedUpdate: options.stagedUpdate,
              onHostAddressed,
            });
          });
          state.stoppedBeforeSwap = true;
        } catch (cause) {
          if (isServiceMutationAuthorityError(cause)) throw cause;
          if (
            cause instanceof CliError &&
            (cause.code === CLI_ERROR_CODES.HOST_BUSY ||
              cause.code === CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED ||
              cause.code === CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED)
          ) {
            throw cause;
          }
          createCliLogger(options.environment).warn(
            "Stopping the Desktop-managed host was unavailable; swapping the install anyway (the post-swap kickstart starts a stopped host; a live one picks the new bytes up at its next restart).",
            {
              cause: cause instanceof Error ? cause.message : String(cause),
            },
          );
        }
      }
    },
    /**
     * Put back the host `beforeSwap` stopped, for a swap that was abandoned
     * between the two.
     *
     * The SAME recycle route `afterSwap` takes after a resolved stop, not a
     * plain start. An earlier version of this used `controller.start` on the
     * reasoning that nothing was replaced so no new generation needs forcing
     * onto the job. That reasoning was about the wrong thing: on macOS
     * `stopService` waits on the HOST pid from `pid.json`, while the launchd
     * job is the SUPERVISOR, which outlives its child by the whole post-mortem
     * - so there is a window where the host is gone, the stop has returned,
     * and launchd still considers the job running. A plain kickstart against a
     * running job is a silent no-op (see `relaunchServiceAfterRestart` in
     * `platforms/macos.ts`, which names this hazard). The recovery would then
     * report success and leave the machine HOSTLESS on the old, untouched
     * install - the worst outcome available to a refusal whose whole promise
     * is that it changed nothing.
     *
     * Gated on TWO things, because `stoppedBeforeSwap` alone is not the
     * question. It is set whenever `controller.stop` was issued - and on
     * Windows that happens even for a service the probe found `stopped`,
     * because the stop there is a force-kill of stray processes whose handles
     * inside the install directory would fail the rename, not a host
     * shutdown. Restoring on that alone would START a host the user had
     * deliberately stopped. So the stop has to have ADDRESSED a running host:
     * the probe's `running`, or the stop route's own report that its pid
     * read found a live host (`onHostAddressed`) - the only word there is for
     * `externally-managed`, which the probe reports without a pid whether or
     * not a Desktop host is up.
     *
     * The other gate is DISPATCH, not success, and the difference is a machine
     * left hostless. `stoppedBeforeSwap` is assigned only after
     * `controller.stop` RESOLVES, so a Desktop-managed stop that degraded -
     * the claim committed on the host but its acknowledgement was lost, so the
     * route reported `unreachable` or `hung` - leaves that flag false while the
     * host goes on to finish the shutdown it already committed to. A committed
     * claim cannot be released, the supervisor's clean-exit arm does not
     * relaunch without a restart intent, and `withStopIntent` recorded reason
     * `stop`, so no manager owes a comeback either. Gating the restore on
     * success would therefore skip it in exactly the case where the host is
     * about to disappear and nothing else will bring it back.
     *
     * So this tracks whether the stop was DISPATCHED - set where
     * `onWillStopHost` fires, which is the documented first point at which
     * this lifecycle can have disturbed the host, and after the mutation
     * authority check that can refuse before touching anything.
     */
    restartAfterAbortedSwap: async () => {
      if (!stopDispatched) return;
      if (!hostRunningBeforeStop) return;
      await withServiceMutationAuthority(verifyMutationCapability, () =>
        runWithPublishedHostStartAdoption(
          publishHostStartAdoption,
          controller,
          label,
          async () =>
            controller.relaunchAfterRestart(
              label,
              cooperativeStop ?? { forcedRecycle: true },
            ),
        ),
      ).catch((cause: unknown) => {
        throw reportRelaunchRefusedAfterInstallStop(label, cause);
      });
    },
    afterSwap: async () => {
      // At the TOP, before every branch below: the bytes are committed and
      // nothing has been asked to start yet. That holds on every prior
      // state, `externally-managed` included - which does NOT mean nothing
      // starts there. That branch declines to re-register Desktop's
      // SMAppService label, but on darwin it still kickstarts it below
      // (`relaunchAfterRestart` with `forcedRecycle` after a resolved stop,
      // `controller.start` after a degraded one) and records
      // `postSwapAction: "start"`. A caller marking "restarting" here is
      // therefore naming a CLI-requested relaunch in the ordinary case; the
      // machine waits for Desktop's own register cycle only when that
      // kickstart throws (`postSwapError`, `postSwapAction` left "none").
      //
      // The hook is CAPTURED here rather than allowed to propagate
      // (CodeRabbit T6). It runs at the top, so a rejection from it used to
      // skip every actuator below - leaving the machine on NEW bytes with
      // nothing registered and nothing started, because a durable
      // bookkeeping write was refused. The bytes are already committed by
      // now; bringing the host back is not optional, and the error is
      // rethrown once the actuators have run.
      let hookFailure: unknown = null;
      try {
        await options.hooks.afterSwap();
      } catch (err) {
        hookFailure = err;
      }
      // Extracted verbatim so the branches keep their early returns; every
      // one of them has to stay reachable with a hook failure pending.
      const runPostSwapActuators = async (): Promise<void> => {
        if (strictUpdate) {
          const stopped = cooperativeStop;
          if (stopped === null) return;
          try {
            await withServiceMutationAuthority(verifyMutationCapability, () =>
              runWithPublishedHostStartAdoption(
                publishHostStartAdoption,
                controller,
                label,
                () => controller.relaunchAfterRestart(label, stopped),
              ),
            );
            state.postSwapAction = "start";
          } catch (cause) {
            if (
              isServiceMutationAuthorityError(cause) ||
              (options.reportPostSwapDeferralInResult !== true &&
                cause instanceof CliError &&
                cause.code === CLI_ERROR_CODES.HOST_BUSY)
            ) {
              throw cause;
            }
            state.postSwapError =
              cause instanceof Error ? cause.message : String(cause);
          }
          return;
        }
        const startWindowsTask = startPreparedWindowsTask;
        if (startWindowsTask !== null) {
          try {
            const report = await withServiceInstallReport(() =>
              withServiceMutationAuthority(verifyMutationCapability, () =>
                runWithPublishedHostStartAdoption(
                  publishHostStartAdoption,
                  controller,
                  label,
                  startWindowsTask,
                ),
              ),
            );
            state.postSwapAction = report.keptDisabled ? "none" : "start";
            state.postSwapWarning = report.keptDisabled
              ? SERVICE_KEPT_DISABLED_WARNING
              : null;
          } catch (cause) {
            if (isServiceMutationAuthorityError(cause)) throw cause;
            state.postSwapError =
              cause instanceof Error ? cause.message : String(cause);
          }
          return;
        }
        if (state.priorState === "externally-managed") {
          // Traycer Desktop's SMAppService owns registration here. Any
          // launchctl bootstrap/bootout (or manifest rewrite) against ITS
          // label would corrupt the BTM registration it manages -
          // `installService` refuses exactly that. Leave the service alone:
          // the swapped bytes go live at Desktop's next SMAppService register
          // cycle (ensure fast path / pending-revision monitor / relaunch).
          state.postSwapAction = "none";
          // ...but a COMPETING CLI-label registration is a different object
          // from the one Desktop owns, and leaving it alone is what produced
          // the dual-host bug. Retire it here rather than merely declining to
          // add another: this is the one routine flow that both reaches a
          // poisoned machine (`host install` / `host update` on a
          // desktop-owned host) and is already an explicit host-lifecycle
          // operation the user asked for. `retireCompetingRegistration`
          // re-probes ownership itself and no-ops unless Desktop's agent is
          // the registered owner and the CLI label is genuinely a competitor
          // - `externally-managed` alone cannot distinguish that from a
          // pre-split machine whose CLI label IS Desktop's registration.
          // This is a destructive service edge even though it is a repair. It
          // must consume the exact same live verifier as the swap itself; do
          // not catch-and-log a lost capability and continue into a later
          // registration edge.
          let retirement: CompetingRegistrationRetirement | null = null;
          try {
            retirement = await withServiceMutationAuthority(
              verifyMutationCapability,
              () => controller.retireCompetingRegistration(label),
            );
          } catch (cause) {
            // An unexpected best-effort repair error keeps the historical
            // post-swap doctor path. Authority loss is different: it is a hard
            // stop and must never be converted into that best-effort outcome.
            if (isServiceMutationAuthorityError(cause)) throw cause;
            createCliLogger(options.environment).warn(
              "Competing-registration repair threw unexpectedly; the host install itself was unaffected.",
              { cause: cause instanceof Error ? cause.message : String(cause) },
            );
          }
          // The retired CLI-label host may still be running (it outlived the
          // wait, or could not be identified). Starting the agent now would
          // only have its host decline beside the old one and stay down, so
          // nothing starts here; Desktop brings its host up once the old one
          // is gone. A failed manifest removal beside it does not change that.
          if (
            retirement?.kind === "removed-host-still-exiting" ||
            (retirement?.kind === "retire-failed" &&
              retirement.retiredHostStillExiting)
          ) {
            state.postSwapError =
              "the previous CLI-registered host may still be running, so the host was not started";
            return;
          }
          if (process.platform === "darwin") {
            // Bring the host up on the NEW bytes now instead of leaving the
            // machine hostless until Desktop's next register cycle. Both
            // routes kickstart the agent label - the bundle-owned definition
            // is unchanged by a host-bytes swap, so this is not the cached-
            // definition staleness case that forbids start-after-swap on
            // CLI-owned registrations.
            //
            // Unconditional on purpose, NOT gated on whether beforeSwap's
            // stop stopped anything. The gated version left a machine whose
            // host was already down (a prior `host stop --force` purges
            // pid.json, so the pre-swap stop throws no-metadata and degrades)
            // with a completed install, a printed "starting service", and no
            // host until someone ran `host restart` by hand.
            //
            // Which kickstart depends on what the stop PROVED, and the split
            // is `stoppedBeforeSwap` exactly:
            //   - the stop RESOLVED: the host child is proven gone, but its
            //     supervisor can outlive it through the whole post-mortem
            //     (stderr drain; crash-report scan after a forced kill), and
            //     a plain kickstart against a job launchd still considers
            //     running is a silent no-op - the machine would stay
            //     hostless. Recycle (`kickstart -k`) instead: it starts a
            //     stopped job and replaces a winding-down supervisor, and
            //     the only thing it can kill is a supervisor whose child is
            //     already dead (same reasoning as `stopServiceForRestart`).
            //   - the stop THREW (degraded): a host MAY still be live and
            //     was never asked/consented to die, so recycling would kill
            //     live work. Plain kickstart: starts a genuinely stopped
            //     job, silent no-op on a live one, which then picks the new
            //     bytes up at its next restart.
            //
            // A failure must not abort the completed install - record it and
            // steer to doctor like every other post-swap error.
            try {
              await withServiceMutationAuthority(verifyMutationCapability, () =>
                (async () => {
                  await runWithPublishedHostStartAdoption(
                    publishHostStartAdoption,
                    controller,
                    label,
                    async () =>
                      state.stoppedBeforeSwap
                        ? controller.relaunchAfterRestart(label, {
                            forcedRecycle: true,
                          })
                        : controller.start(label, traycerDataRoot()),
                  );
                })(),
              );
              state.postSwapAction = "start";
            } catch (cause) {
              if (isServiceMutationAuthorityError(cause)) throw cause;
              // Only a RESOLVED stop proves the host is down; after a
              // degraded one it may still be live, and the refusal is
              // reported as itself.
              const reported = state.stoppedBeforeSwap
                ? reportRelaunchRefusedAfterInstallStop(label, cause)
                : cause;
              state.postSwapError =
                reported instanceof Error ? reported.message : String(reported);
            }
          }
          return;
        }
        if (state.priorState === "not-installed") {
          const bootstrap = options.bootstrap;
          if (bootstrap === null) {
            // Update / non-bootstrap callers leave registration to the
            // operator (`traycer host service install`).
            state.postSwapAction = "none";
            return;
          }
          state.postSwapAction = "install";
          try {
            const report = await withServiceInstallReport(() =>
              registerService({
                controller,
                label,
                environment: options.environment,
                bootstrap,
                preservedCli: null,
                verifyMutationCapability,
                publishHostStartAdoption,
              }),
            );
            // Not installed when this command looked, but this account's task
            // - disabled by its owner - can appear before the registration's
            // own read (`createGatedTask`). That write keeps it disabled and
            // starts nothing, and the command says so, exactly as it does for
            // an existing registration below.
            state.postSwapWarning = report.keptDisabled
              ? SERVICE_KEPT_DISABLED_WARNING
              : null;
          } catch (cause) {
            if (isServiceMutationAuthorityError(cause)) throw cause;
            // Another user's task under this name: this account's bytes are
            // in, its registration was refused and nothing of theirs was
            // touched. A warning, not a failure.
            if (isServiceTaskNotOwnedError(cause)) {
              state.postSwapWarning = serviceTaskNotOwnedWarning(
                serviceTaskNotOwnedReasonOf(cause),
              );
              return;
            }
            // No rollback - the new host stays in place. The command
            // surfaces this as a warning and steers the user toward
            // `traycer host doctor` / `traycer host service install`
            // for recovery.
            state.postSwapError =
              cause instanceof Error ? cause.message : String(cause);
          }
          return;
        }
        // Existing registration: rewrite the OS service manifest and
        // re-load it so the supervisor picks up definition changes
        // (descriptor soft limits, ProgramArguments, env, ...). Plain
        // start/restart only instructs the already-loaded job to run -
        // on macOS that is launchctl kickstart of a cached definition.
        // Linux/Windows install paths already daemon-reload / recreate
        // the unit/task, so re-registering is the common cross-platform
        // post-swap action for both stopped and previously-running
        // services (the process was stopped in beforeSwap when needed).
        state.postSwapAction = "install";
        try {
          // `host update` (bootstrap null) refreshes the DEFINITION of an
          // existing registration (descriptor limits, env), but must not
          // silently REPOINT it: on macOS, re-resolving the CLI here can
          // prefer a stale staged `~/.traycer/cli` binary over the brew /
          // manual binary the registered plist actually invokes. Reuse the
          // registered command when it still exists; fall through to normal
          // resolution when the manifest is missing/unreadable or its
          // command is gone. Explicit `host install` (bootstrap non-null)
          // keeps re-resolving - a reinstall is allowed to repoint.
          //
          // Deliberately darwin-only (accepted trade-off, not an oversight):
          // Linux/Windows updates DO re-resolve, so the same repoint hazard
          // exists there in principle - but the affected cohort (a manual /
          // package-manager CLI install that ALSO once ran Desktop's setup,
          // leaving a stale staged binary) is overwhelmingly a
          // macOS/Homebrew phenomenon, and preserving would need bespoke
          // systemd-unit / Scheduled-Task-XML parsers for a failure mode
          // whose worst case is the service running a stale-but-functional
          // CLI. Revisit with real parsers if a non-macOS cohort surfaces.
          //
          // One registration is never worth preserving: the self-naming
          // `<SEA> traycer host start` vector the pre-fix packaged fallback
          // emitted, which cannot launch at all. Preserving it is how a
          // machine that registered under `cli-v1.2.0-rc.1` would stay broken
          // across every subsequent `host update` - `launchctl kickstart`
          // reports success as soon as the binary spawns, so no failure path
          // downstream ever rewrites it. Dropping it here falls through to
          // normal resolution, which emits the corrected vector.
          const registeredCli =
            options.bootstrap === null && process.platform === "darwin"
              ? await readRegisteredCliInvocation(label)
              : null;
          const preservedCli =
            registeredCli !== null &&
            (await isSelfNamingCliInvocation(registeredCli))
              ? null
              : registeredCli;
          const report = await withServiceInstallReport(() =>
            registerService({
              controller,
              label,
              environment: options.environment,
              // host update leaves bootstrap null (it must not invent a
              // registration on a clean machine). For an already-registered
              // service, reuse the caller's bootstrap flags when present;
              // otherwise re-resolve the CLI with linger off and self-
              // invocation permitted. Manifest / well-known bin still win
              // when present (cli-binary.ts steps 1–2); self-invocation is
              // only the Brew/manual fallback documented there. Without it,
              // host update stops an existing service and then fails to
              // re-register on installs that never staged ~/.traycer/cli.
              bootstrap: options.bootstrap ?? {
                enableLinger: false,
                allowSelfInvocation: true,
              },
              preservedCli,
              verifyMutationCapability,
              publishHostStartAdoption,
              ...(process.platform === "win32" && stopDispatched
                ? { windowsStartAfterStop: true }
                : {}),
            }),
          );
          // A registration its owner disabled was carried over and NOT
          // started (the explicit repair alone turns it back on): the bytes
          // are in, the host is stopped, and the command says why - from the
          // install's own read, not a second one.
          state.postSwapWarning = report.keptDisabled
            ? SERVICE_KEPT_DISABLED_WARNING
            : null;
        } catch (cause) {
          if (isServiceMutationAuthorityError(cause)) throw cause;
          if (isServiceTaskNotOwnedError(cause)) {
            state.postSwapWarning = serviceTaskNotOwnedWarning(
              serviceTaskNotOwnedReasonOf(cause),
            );
            return;
          }
          // No rollback. New host is in place; surface the failure
          // so the command can warn the user and Doctor can flag it.
          state.postSwapError =
            cause instanceof Error ? cause.message : String(cause);
        }
      };
      try {
        await runPostSwapActuators();
      } catch (cause) {
        // An actuator throw is only ever an authority loss here - every other
        // failure above is recorded as `postSwapError` instead. That is the
        // harder stop, so it wins the throw; the captured hook error is
        // logged rather than dropped, so neither fact is lost.
        if (hookFailure !== null) {
          createCliLogger(options.environment).error(
            "The install phase hook rejected and a post-swap actuator then failed; surfacing the actuator error.",
            {
              hookFailure:
                hookFailure instanceof Error
                  ? hookFailure.message
                  : String(hookFailure),
            },
            hookFailure instanceof Error ? hookFailure : null,
          );
        }
        throw cause;
      }
      if (hookFailure !== null) throw hookFailure;
    },
  };
  return { state, lifecycle };
}

// The truly-bytes-only counterpart to `createServiceInstallLifecycle`: no
// status probe, no register/rewrite, no start - ever, on any prior service
// state. The single exception is Windows, where a stray host process
// holding the install dir open would fail the swap rename regardless of
// whether the caller wants the service touched, so `beforeSwap` still force-
// stops there. Used by callers whose bytes-only contract must hold even
// when a service is already registered (`host install --no-service-
// register`, `host ensure` with `registerService: false`) - unlike
// `createServiceInstallLifecycle`'s `bootstrap: null`, which still rewrites
// and re-loads an EXISTING registration post-swap.
export function createBytesOnlyInstallLifecycle(
  controller: ServiceController,
  label: ServiceLabel,
  force: boolean,
  // Same contract as `CreateServiceInstallLifecycleOptions.hooks`. This
  // lifecycle starts nothing, so its `afterSwap` is the caller's barrier and
  // nothing else - the swap is committed and no relaunch follows from here.
  hooks: InstallPhaseHooks,
): InstallHostLifecycle {
  let verifyMutationCapability = async (): Promise<void> => {};
  // The same publisher seam `createServiceInstallLifecycle` carries, and for
  // the same start: the Windows restore below is a service start, and one
  // with no proof reads as unattended - under a parking mode with no live
  // desktop the supervisor it launches parks, and a host that was running
  // before this install is left stopped.
  let publishHostStartAdoption: HostStartAdoptionPublisher = async () => {};
  let hostWasRunning = false;
  let strictUpdate = false;
  const swapLockRecovery = swapLockRecoveryFor(label);
  return {
    bytesOnly: true,
    get swapLockRecovery() {
      return strictUpdate ? null : swapLockRecovery;
    },
    setMutationVerifier: (verify) => {
      verifyMutationCapability = verify;
    },
    setHostStartAdoptionPublisher: (publish) => {
      publishHostStartAdoption = publish;
    },
    beforeSwap: async (): Promise<void> => {
      if (process.platform !== "win32") return;
      // Probed BEFORE the stop, and only to answer "was a host running?" -
      // never to decide whether to stop. The Windows stop runs regardless,
      // because it force-kills stray processes whose open handles inside the
      // install directory would fail the rename, and those outlive a service
      // the probe calls `stopped`.
      const status = await controller.status(label);
      const shutdown = force
        ? undefined
        : await releasedHostUpdateShutdown(label.environment);
      strictUpdate = shutdown !== undefined;
      await withServiceMutationAuthority(verifyMutationCapability, () =>
        controller.stop(label, {
          force: false,
          stagedUpdate: false,
          ...shutdown,
        }),
      );
      // A service that runs another home reports that home's host; its
      // start would be refused, so there is nothing of ours to put back.
      hostWasRunning =
        serviceManagerRunsThisHome(OS_HOME_PROBE) &&
        hostWasRunningBefore(status.state);
    },
    // Only Windows ever stopped anything here, so only Windows has anything
    // to put back - and only when a host was actually RUNNING to begin with.
    // On POSIX this lifecycle is bytes-only by contract: it leaves the running
    // host alone, and starting one after an abandoned swap would be this path
    // doing the very thing it promises not to. On Windows the same promise
    // binds one step further in: a refused `host install --no-service-register`
    // over a deliberately stopped service must leave it stopped, even though
    // the rename's force-kill did issue a stop.
    restartAfterAbortedSwap: async (): Promise<void> => {
      if (!hostWasRunning) return;
      await withServiceMutationAuthority(verifyMutationCapability, () =>
        runWithPublishedHostStartAdoption(
          publishHostStartAdoption,
          controller,
          label,
          () => controller.start(label, traycerDataRoot()),
        ),
      ).catch((cause: unknown) => {
        throw reportRelaunchRefusedAfterInstallStop(label, cause);
      });
    },
    beforeSwapCommit: () => hooks.beforeSwapCommit(),
    afterSwap: () => hooks.afterSwap(),
  };
}

interface RegisterServiceOptions {
  readonly controller: ServiceController;
  readonly label: ServiceLabel;
  readonly environment: Environment;
  readonly bootstrap: BootstrapServiceOptions;
  // Non-null when the caller wants the registered manifest's existing CLI
  // invocation kept verbatim (host update's no-repoint contract) instead of
  // re-resolving it.
  readonly preservedCli: CliInvocation | null;
  readonly verifyMutationCapability: () => Promise<void>;
  readonly publishHostStartAdoption: HostStartAdoptionPublisher;
  readonly windowsStartAfterStop?: true;
}

async function registerService(opts: RegisterServiceOptions): Promise<void> {
  // CLI invocation resolution happens here (post-swap) so an unresolvable
  // path becomes a `postSwapError` rather than rolling back a successful
  // host install. Doctor + `traycer host service install` are the recovery
  // paths.
  const cli =
    opts.preservedCli ??
    (await resolveServiceCliInvocation({
      environment: opts.environment,
      override: null,
      allowSelfInvocation: opts.bootstrap.allowSelfInvocation,
    }));
  // `ServiceController.install` writes the manifest, registers with the
  // OS service manager, and starts the host - matching Core Flow 1
  // / Flow 7 expectations that first-launch ends with a running host,
  // and matching the existing-registration update path that must
  // re-load the regenerated definition rather than kickstart a cache.
  await withServiceMutationAuthority(opts.verifyMutationCapability, () =>
    (async () => {
      await runWithPublishedHostStartAdoption(
        opts.publishHostStartAdoption,
        opts.controller,
        opts.label,
        () =>
          opts.controller.install({
            label: opts.label,
            cli,
            enableLinger: opts.bootstrap.enableLinger,
            windowsBootRunLevel: null,
            ...(opts.windowsStartAfterStop === true
              ? { windowsStartAfterStop: true }
              : {}),
          }),
      );
    })(),
  );
}

// A relaunch this lifecycle requests after its OWN stop - the pre-swap
// `controller.stop`, whose intent is `stop`, so no service manager owes the
// host a comeback. A publication refused at that relaunch's edge therefore
// leaves the host stopped, and the error says so. Any other error, and a
// refusal a controller already reported, is returned as itself.
function reportRelaunchRefusedAfterInstallStop(
  label: ServiceLabel,
  cause: unknown,
): unknown {
  if (!isUnreportedSpawnEdgeRefusal(cause)) return cause;
  return refusedSpawnEdgeError(cause, {
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    operation: `relaunch of '${label.id}' after the install stopped it`,
    leaves: "The host was stopped for the install and is still stopped.",
    recovery: "Run 'traycer host service start' to start it again.",
  });
}

async function runWithPublishedHostStartAdoption(
  publish: HostStartAdoptionPublisher,
  controller: Pick<ServiceController, "hostStartAdoptionLabel">,
  label: ServiceLabel,
  start: () => Promise<void>,
): Promise<void> {
  const serviceLabel = await controller.hostStartAdoptionLabel(label);
  // Published at the controller's first spawn edge, not here - see
  // `runWithLeaseAtServiceSpawnEdge`, which also honours a lease through the
  // invocation-record decorator's post-registration rejections (record
  // commit, lifecycle write, stale-marker clear) before surfacing them.
  await runWithLeaseAtServiceSpawnEdge(async () => {
    const lease = await publish(serviceLabel);
    return lease === undefined ? null : lease;
  }, start);
}
