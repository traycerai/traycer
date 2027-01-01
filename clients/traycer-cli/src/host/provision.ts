import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  missingRuntimeFile,
  requiredRuntimeFiles,
} from "../installer/runtime-files";
import { writeTextAtomically } from "./lifecycle-probe";
import { readHostHeldVersion } from "@traycer/protocol/config/installation";
import type { UpdateMutationCapabilityAdoption } from "@traycer-clients/shared/host-update";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  discardStagedHostInstallSource,
  NO_INSTALL_PHASE_HOOKS,
  stageHostInstallSource,
  type InstallSourceArg,
  type StagedHostInstallSource,
} from "../installer";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import { installDirectoryIsEmpty } from "./swap-quiescence";
import {
  refuseInstallRecovery,
  restoreInstallFromAside,
} from "../installer/restore-install";
import { hostInstallDir } from "../store/paths";
import { readInstalledFloorOperands } from "./installed-store-formats";
import type { Environment } from "../runner/environment";
import type { ProgressInfo } from "../runner/output";
import type { RuntimeContext } from "../runner/runtime";
import { errorFromUnknown } from "../logger";
import {
  createServiceController,
  serviceLabelFor,
  type ServiceController,
  type ServiceLabel,
  type ServiceState,
} from "../service";
import { resolveServiceCliInvocation } from "../service/cli-binary";
import {
  readServiceRegistrationDisabled,
  serviceRegistrationDisabledError,
  type ServiceRegistrationDisabled,
} from "../service/registration-disabled";
import { readWindowsServiceTaskOwnership } from "../service/platforms/windows";
import { withServiceInstallReport } from "../service/registration-repair";
import {
  isServiceTaskNotOwnedError,
  serviceTaskNotOwnedError,
} from "../service/platforms/windows-task-gate";
import {
  releasedHostUpdateShutdown,
  updateShutdownDeferred,
} from "../service/platforms/required-cooperative-stop";
import {
  createBytesOnlyInstallLifecycle,
  createServiceInstallLifecycle,
} from "../service/install-lifecycle";
import { createMacSwapLifecycle } from "../service/mac-swap-lifecycle";
import {
  macSwapAdmissionFor,
  retryWhileHostStarts,
  type MacSwapAdmission,
} from "./mac-swap-admission";
import {
  requireCliUpdateMutationCapability,
  withCliAttemptMutation,
  withCliSupervisorRelaunchSegment,
  withCliUpdateExecutionSegment,
} from "./update-contender";
import {
  commitHostInstallSourceWithAttempt,
  installHostServiceWithAttempt,
  restartHostServiceWithAttempt,
  startHostServiceWithAttempt,
} from "./update-mutation";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import {
  createRegistryYankLookup,
  type RegistryYankLookup,
} from "../registry/client";
import {
  compareHostVersions,
  isStrictlyNewerHostVersion,
} from "@traycer-clients/shared/host-version/compare-host-versions";
import {
  holdVersionOnSwapCommitted,
  setHeldHostVersion,
} from "./held-host-version";
import type { HostInstallCommitObserver } from "../installer/install";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";
import {
  defaultSupervisorRelaunchWaitDeps,
  findLiveServiceSupervisor,
  MAX_SUPERVISOR_RELAUNCH_WAITS,
  waitForSupervisorRelaunch,
  type SupervisorRelaunchWaitDeps,
} from "./service-supervisor-relaunch";
import { assertHostNotBusy } from "./busy-check";
import { refuseDesktopDisruptionOfForegroundRun } from "./foreground-host-run";
import type { HostStartOrigin } from "./lifecycle-origin";
import { hostHomeDir } from "../store/paths";
import { resolveChatStoreSurveyRoots } from "./chat-store-survey-roots";
import { isStoreFormatFloorRefusal } from "./team-custody-floor";
import {
  gateStoreFormatFloor,
  ungatedStoreFormatFloorEvidence,
  type StoreFormatFloorEvidence,
} from "./store-format-floor";

// The single host-provisioning core behind `host ensure` (the desktop's
// post-auth call and the CLI's convergent provisioning verb). It reads the
// current state, then does the minimal work to reach installed + registered
// + running, reporting exactly what it did.
//
// Provision only on explicit request. Login and status must never install
// software.
//
// Source resolution and idempotency policy differ per caller, so both are
// injected: `resolveInstallSource` is only invoked on the install branch,
// and `satisfaction` (presence / viability / exact / own-build-minimum /
// implicit-registry-minimum)
// controls the fast no-op.

export type HostProvisionAction =
  | "noop"
  | "installed"
  | "service-registered"
  | "started";

export interface HostProvisionServiceLifecycle {
  readonly priorServiceState: ServiceState;
  readonly stoppedBeforeSwap: boolean;
  // Wider than `service/install-lifecycle.ts`'s own
  // `ServiceInstallLifecycleState.postSwapAction` (`"install" | "none"` -
  // narrowed there because a binary swap must never plain start/restart a
  // cached macOS launchd definition). The install branch's value here is
  // still transitively constrained to that narrower set (it's copied
  // straight from the lifecycle handle below), but `runServiceRegister`/
  // `runStart` never touch a swap at all - `"install"` accurately reports
  // a first-time register+start, and `"start"` accurately reports a plain
  // start of an already-correctly-configured, already-registered service.
  // Neither is the unsafe post-swap case the narrower type guards against;
  // `"restart"` is omitted because nothing on this path ever produces it.
  readonly postSwapAction: "start" | "install" | "none";
  readonly postSwapError: string | null;
}

export interface HostProvisionResult {
  readonly installed: boolean;
  readonly registered: boolean;
  readonly running: boolean;
  readonly version: string | null;
  // The installed archive's own build stamp (install record
  // `runtimeVersion`) - what the running host will actually report. Display
  // truth only; `version` remains the idempotency identity.
  readonly runtimeVersion: string | null;
  readonly action: HostProvisionAction;
  // Present on every branch that starts or cycles the service (install,
  // service-register, start) so the caller can attribute a subsequent
  // readiness observation to THIS command's cycle; `null` only on noop,
  // where nothing was touched, or on installs without a service lifecycle.
  readonly serviceLifecycle: HostProvisionServiceLifecycle | null;
  readonly postSwapError: string | null;
  // The canonical install-generation fingerprint, read/minted under the
  // lock on every branch that starts or cycles the service - never a
  // later disk re-read, so the controller can't race a subsequent
  // mutation. `null` on noop: nothing was attested because nothing ran.
  readonly installGeneration: string | null;
}

// The installed-version predicate for a provisioning run.
// An explicit `--release` request demands an exact match; the build-stamped
// registry default accepts an installed version NEWER than the target (a host
// updated out-of-band must not be downgraded back to the stamped build),
// yank-checked against the manifest and fail-open; an own build (the packaged
// archive, or an explicit `--from`) demands the exact stamp EXCEPT in that
// same newer direction, for the same reason - see `own-build-minimum`.
export type HostSatisfactionPolicy =
  | { readonly kind: "presence" }
  /**
   * Liveness-only: ANY installed, non-yanked version satisfies - older, newer,
   * or equal - so a background converge that fires on a "host down" gap keeps
   * whatever is installed rather than reinstalling the client's preferred pin
   * over it (the downgrade-revert RCA). It asks NOTHING about which version:
   * genuine incompatibility is left to where it is actually decided - the
   * runtime admits-or-rejects at handshake, the selection authority marks an
   * unusable host dead, and the host's own reconciler plus the server support
   * floor move a genuinely-too-old host forward. Deliberately NOT a version
   * floor: host compatibility is a host-admits-client epoch and per-method
   * protocol negotiation, never a `hostVersion` ordering, so a static semver
   * floor would proxy the wrong quantity.
   */
  | {
      readonly kind: "viability";
      readonly preserveWithdrawn?: boolean;
      readonly explicitRepair?: boolean;
    }
  | { readonly kind: "exact"; readonly version: string }
  /**
   * This build's own host archive: converge to `version`, but never BACKWARDS
   * over a comparably newer install. Otherwise convergence after an outage
   * could silently downgrade an out-of-band update.
   *
   * Deliberately NOT the registry arm's predicate. That one also accepts a
   * comparator-EQUAL different build string (`2.0.0+bar` installed for
   * `2.0.0+foo`), and an own build promises the opposite: a rebuilt host of
   * the same release is replaced. Only the strictly-greater direction moves.
   */
  | { readonly kind: "own-build-minimum"; readonly version: string }
  | { readonly kind: "implicit-registry-minimum"; readonly version: string };

export interface ProvisionHostOptions {
  readonly runtime: RuntimeContext;
  // Invoked only when an install is actually required.
  readonly resolveInstallSource: () => Promise<InstallSourceArg>;
  // Local files use own-build-minimum to detect rebuilds. Bundled archives
  // normally use the registry minimum. Both accept newer comparable versions
  // unless explicitly yanked.
  readonly satisfaction: HostSatisfactionPolicy;
  readonly bundledSource?: Extract<
    InstallSourceArg,
    { readonly kind: "bundled" }
  > | null;
  // Recorded as the install version for a local-file install (the
  // bundled-host callers pass `config.version` so the recorded version is the
  // one their satisfaction policy asks for, and the next launch is a no-op
  // until the build changes). `null` keeps the installer's derived default.
  //
  // It is only ever WRITTEN on the install branch, which is why a kept newer
  // install survives with its own record: nothing restamps a host this run
  // decided not to replace.
  readonly recordVersionOverride: string | null;
  readonly enableLinger: boolean;
  readonly allowSelfInvocation: boolean;
  // When false, install the host BYTES only and never touch the OS service
  // (no plist write, no launchctl, no start). The desktop sets this because
  // it registers the macOS login item via SMAppService itself; otherwise the
  // CLI registers and starts the service.
  readonly registerService: boolean;
  readonly lockReason: string;
  /**
   * A parent executor's live-lock proof, when this provision runs as one step
   * inside a held segment. Ordinary invocations pass undefined to acquire or
   * refuse.
   */
  readonly adoption: UpdateMutationCapabilityAdoption | undefined;
  /**
   * `--lifecycle-origin` of the command provisioning this host, recorded in
   * every adoption proof a start here publishes (`host/lifecycle-origin.ts`).
   * It never decides whether the supervisor runs. Under `desktop` it does
   * prevent disruption of a terminal host and limit unattended repair attempts.
   */
  readonly lifecycleOrigin: HostStartOrigin;
  readonly onProgress: ((info: ProgressInfo) => void) | null;
  // When true, skip the pre-reinstall busy probe and replace a running host
  // unconditionally (the desktop's "Force restart"). Default callers pass
  // false so in-progress chat/terminal/CLI work is protected.
  readonly force: boolean;
  /**
   * Provision even when a chat store on this machine is stamped in a format
   * the target build cannot read, losing access to those chats.
   *
   * Deliberately NOT folded into `force`. `--force` is the desktop's "Force
   * restart" and the CLI's "replace a busy host", and Force restart is what a
   * user presses when their chats hang - which IS this failure's symptom. A
   * force that also waived the floor would make the recovery button the thing
   * that completes the data loss.
   */
  readonly acceptStoreFormatLoss: boolean;
  /**
   * The registry yank lookup, or `null` to construct the real one.
   *
   * A REQUIRED seam, `null` rather than optional on purpose. The real lookup
   * fetches the versions manifest under a 10 s watchdog, twice vitest's
   * default test timeout, so a suite that reaches this function for real
   * without stating the dependency makes a genuine network call and, on a
   * runner with no egress, is killed by the test timeout where a laptop's
   * refused connect merely looks slow. Tests can inject a stub to avoid
   * the network request.
   */
  readonly yankLookup: RegistryYankLookup | null;
  /**
   * How a start that finds the service's supervisor relaunching its host
   * waits for that relaunch, or `null` for the real clock and budget
   * (`SUPERVISOR_RELAUNCH_WAIT_MS`). A required seam for the reason
   * `yankLookup` is one: the real wait is longer than a test timeout, so a
   * suite that reaches it states the dependency instead of sleeping.
   */
  readonly supervisorRelaunchWait: SupervisorRelaunchWaitDeps | null;
  // When true, record a version hold if this run's install branch commits a
  // strict DOWNGRADE (committed version below the previous install). Set by
  // `host ensure --release <concrete>` - the other explicit-version install
  // verb - so a deliberate downgrade through ensure is held just like one
  // through `host install`/`host update`, at the committed-install boundary
  // UNDER this lock (never a post-return write). Every implicit convergence
  // (background/viability, first-install, the default pin) leaves it false, so
  // a liveness converge can never create a hold.
  readonly holdExplicitDowngrade: boolean;
  // Invoked once this call has committed to MUTATING the host (install,
  // register or start) and never on the no-op fast path - so a caller can
  // run a step that is only warranted when a host will actually be started.
  // `host ensure` hangs its sign-in pre-flight here: prompting a signed-out
  // operator before the no-op decision would interrogate them for a command
  // that then does nothing.
  //
  // The hook point is sound in the direction that matters: the fast path
  // above RETURNS on a satisfied read, so "no-op predicted" can never become
  // a start, and a caller that skips its step on no-op cannot be surprised
  // by one. The reverse (this fires, then the locked re-read finds the state
  // satisfied after all) needs a genuinely concurrent provisioner and costs
  // only a redundant call, never a missed one.
  //
  // Runs OUTSIDE cli-lock and before staging, so a hook that blocks on a
  // human neither holds the lock nor waits out a download.
  readonly beforeMutate: (() => Promise<void>) | null;
  // Called under the lock as this call is about to stop, swap, register or
  // start a host, after everything that only reads or downloads. A throw
  // ends the call with nothing of the host touched.
  readonly beforeLifecycleMutation: (() => void) | null;
}

interface ProvisionState {
  readonly repairKey: string | null;
  readonly installId: string | null;
  readonly installed: boolean;
  readonly registered: boolean;
  readonly running: boolean;
  /**
   * Whether the service status probe answered. `false` when it threw: then
   * `registered` and `running` are only "not known to be", and the register
   * branch - whose re-registration replaces one that exists, settings and
   * all - is closed to it (`provisionUnderLock`).
   */
  readonly statusReadable: boolean;
  readonly version: string | null;
  readonly runtimeVersion: string | null;
}

export async function provisionHost(
  opts: ProvisionHostOptions,
): Promise<HostProvisionResult> {
  const progress = opts.onProgress ?? noopProgress;
  const controller = createServiceController();
  const label = serviceLabelFor(opts.runtime.environment);
  // The manifest fetch is shareable across state snapshots within this run
  // and reused during locked re-reads so a
  // lock-race loser re-evaluates the winner's install record without a
  // second network probe.
  const yankLookup =
    opts.yankLookup ?? createRegistryYankLookup(opts.runtime.environment);
  opts.runtime.logger.info("Host provisioning started", {
    environment: opts.runtime.environment,
    registerService: opts.registerService,
    force: opts.force,
    satisfactionKind: opts.satisfaction.kind,
    satisfactionVersion:
      opts.satisfaction.kind === "presence" ||
      opts.satisfaction.kind === "viability"
        ? opts.satisfaction.kind
        : opts.satisfaction.version,
    recordVersionOverride: opts.recordVersionOverride !== null,
    lockReason: opts.lockReason,
  });

  // Lock-free fast path: a healthy, already-provisioned host is the
  // overwhelmingly common case (persistent service across launches).
  const fast = await readProvisionState(controller, label, opts);
  opts.runtime.logger.debug("Host provisioning fast-path state read", {
    environment: opts.runtime.environment,
    installed: fast.installed,
    registered: fast.registered,
    running: fast.running,
    hasVersion: fast.version !== null,
  });
  // `--force` (the desktop "Force restart", D5) must reinstall + restart even
  // when the install record already matches, so it never takes the satisfied
  // no-op fast path.
  if (
    !opts.force &&
    (await isSatisfied(
      fast,
      opts.satisfaction,
      opts.registerService,
      yankLookup,
      opts.recordVersionOverride,
    ))
  ) {
    opts.runtime.logger.debug("Host provisioning fast-path satisfied", {
      environment: opts.runtime.environment,
      installed: fast.installed,
      registered: fast.registered,
      running: fast.running,
      registerService: opts.registerService,
    });
    return noopResult(fast);
  }
  // Only provisioning requires registration to succeed. A plain install
  // can keep the new files and warn. Registration checks again at the write.
  if (
    opts.registerService &&
    !fast.registered &&
    process.platform === "win32"
  ) {
    const owner = await readWindowsServiceTaskOwnership(label);
    if (owner.kind === "not-owned" && owner.reason === "other-owner") {
      // Denied access to the definition does not identify its principal.
      throw serviceTaskNotOwnedError(
        label,
        "create",
        owner.probe === "hidden-from-caller" ? "unconfirmed" : owner.reason,
      );
    }
  }
  const contenderOptions = {
    environment: opts.runtime.environment,
    reason: opts.lockReason,
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission: "legacy-update-shadow" as const,
    adoption: opts.adoption,
  };
  const macSwap = macSwapAdmissionFor("host ensure", opts.runtime.environment, {
    changesOnlyFiles: !opts.registerService,
    force: opts.force,
    origin: opts.lifecycleOrigin,
  });
  let beforeMutateRan = false;
  const beforeMutate = async (): Promise<void> => {
    if (beforeMutateRan || opts.beforeMutate === null) return;
    beforeMutateRan = true;
    await opts.beforeMutate();
  };
  for (let relaunchWaits = 0; ; relaunchWaits += 1) {
    const outcome = await retryWhileHostStarts(macSwap, () =>
      provisionOrStartOverUpdateAttempt(
        opts,
        controller,
        label,
        progress,
        fast,
        yankLookup,
        contenderOptions,
        beforeMutate,
        macSwap,
      ),
    );
    if (outcome.kind === "result") return outcome.result;
    // The service's supervisor is alive and relaunching its host, so the
    // start started nothing. Wait for that relaunch HERE, with the execution
    // segment released: the relaunch contends for the same update-attempt
    // lock (`withSupervisorRelaunchContender`), so waiting inside the segment
    // would hold off the very spawn this is waiting for.
    const settled = await awaitSupervisorRelaunch(
      opts,
      controller,
      label,
      outcome.supervisorPid,
      relaunchWaits,
    );
    switch (settled.kind) {
      case "result":
        return settled.result;
      case "timed-out":
        return restartServiceOverStalledSupervisor(
          opts,
          controller,
          label,
          progress,
          yankLookup,
          contenderOptions,
          outcome.supervisorPid,
        );
      case "supervisor-gone":
        // The supervisor exited without bringing the host back (budget
        // spent, or it was stopped): nothing is relaunching any more, so
        // provision again - its start now takes the ordinary path, or finds
        // and waits for a NEW supervisor (a service manager restarting a
        // failed unit).
        break;
    }
  }
}

/**
 * `provisionInSegment` - and, when its shadow admission yielded to a standing
 * update attempt and all this call has left to do is START the installed
 * host, that start again under the admission the service's own supervisor
 * relaunches under (`startOverUpdateAttempt`).
 *
 * Without it the host could stay down for good: under a mode that parks
 * unattended starts, with an update record standing (parked, or interrupted)
 * and the host down - after a Linked teardown over a parked update, or a
 * reboot while one was parked - the login start parks, and this start, the
 * desktop's only other way to bring the host back, yielded on every retry.
 */
async function provisionOrStartOverUpdateAttempt(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  fast: ProvisionState,
  yankLookup: RegistryYankLookup,
  contenderOptions: ProvisionSegmentOptions & {
    readonly admission: "legacy-update-shadow";
    readonly adoption: UpdateMutationCapabilityAdoption | undefined;
  },
  beforeMutate: () => Promise<void>,
  macSwap: MacSwapAdmission | null,
): Promise<ProvisionUnderLockOutcome> {
  try {
    return await provisionInSegment(
      opts,
      controller,
      label,
      progress,
      fast,
      yankLookup,
      contenderOptions,
      beforeMutate,
      macSwap,
    );
  } catch (cause) {
    if (
      !isYieldToUpdateAttempt(cause) ||
      !(await predictsStartOnly(opts, fast, yankLookup))
    ) {
      throw cause;
    }
    return startOverUpdateAttempt(
      opts,
      controller,
      label,
      progress,
      yankLookup,
      beforeMutate,
      cause,
    );
  }
}

function isYieldToUpdateAttempt(cause: unknown): cause is CliError {
  return (
    cause instanceof CliError &&
    cause.code === CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE &&
    cause.details !== null &&
    cause.details.disposition === "yield"
  );
}

/**
 * Whether the fast read says this call only has to start the installed
 * host: installed at a satisfying version, registered, not running, and
 * nothing forced. An adopted child runs inside its parent's segment and is
 * never here.
 */
async function predictsStartOnly(
  opts: ProvisionHostOptions,
  fast: ProvisionState,
  yankLookup: RegistryYankLookup,
): Promise<boolean> {
  return (
    !opts.force &&
    opts.registerService &&
    opts.adoption === undefined &&
    fast.installed &&
    fast.registered &&
    !fast.running &&
    (await versionSatisfied(
      fast,
      opts.satisfaction,
      yankLookup,
      opts.recordVersionOverride,
    ))
  );
}

/**
 * Start the installed host beside a standing update attempt, admitted as the
 * service's own supervisor relaunch is (`withCliSupervisorRelaunchSegment`,
 * `supervisorRelaunchDisposition`): only where the record admits exactly this
 * start - parked for work, parked on an activation of the INSTALLED
 * generation, or interrupted in a phase whose own next act is starting the
 * host. The record is left standing, as the supervisor's relaunch leaves it.
 *
 * A record the disposition refuses, and a locked re-read that finds more to
 * do than a start (bytes to install, a service to register), both end in the
 * shadow admission's own yield - the error this call reported before.
 */
async function startOverUpdateAttempt(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  yankLookup: RegistryYankLookup,
  beforeMutate: () => Promise<void>,
  yielded: CliError,
): Promise<ProvisionUnderLockOutcome> {
  const relaunchOptions = {
    environment: opts.runtime.environment,
    reason: opts.lockReason,
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission: "supervisor-relaunch-maintenance" as const,
  };
  try {
    return await withCliSupervisorRelaunchSegment(
      relaunchOptions,
      async (capability, context) => {
        await beforeMutate();
        return withCliAttemptMutation(
          capability,
          relaunchOptions,
          async (): Promise<ProvisionUnderLockOutcome> => {
            const state = await readProvisionState(controller, label, opts);
            if (
              await isSatisfied(
                state,
                opts.satisfaction,
                opts.registerService,
                yankLookup,
                opts.recordVersionOverride,
              )
            ) {
              return { kind: "result", result: noopResult(state) };
            }
            if (
              !state.installed ||
              state.running ||
              !(await versionSatisfied(
                state,
                opts.satisfaction,
                yankLookup,
                opts.recordVersionOverride,
              )) ||
              // The start's own question, not `status`: the manager may hold
              // a registration loaded whose file is gone.
              (await controller.relaunchRegistration(label)).kind === "none"
            ) {
              throw yielded;
            }
            await assertHostNotBusy(opts.runtime.environment);
            opts.beforeLifecycleMutation?.();
            if (context.activeAttempt !== null) {
              opts.runtime.logger.info(
                "Host provisioning is starting the installed host beside a standing update attempt",
                {
                  environment: opts.runtime.environment,
                  attemptId: context.activeAttempt.attemptId,
                  phase: context.activeAttempt.phase,
                },
              );
            }
            return runStart(
              opts,
              controller,
              label,
              state,
              progress,
              capability,
              relaunchOptions,
            );
          },
        );
      },
    );
  } catch (cause) {
    if (
      cause instanceof CliError &&
      cause.code === CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE
    ) {
      throw yielded;
    }
    throw cause;
  }
}

/** How a wait for a live service supervisor's relaunch ended. */
type SupervisorRelaunchSettlement =
  /** The host came back: the no-op result over a fresh read. */
  | { readonly kind: "result"; readonly result: HostProvisionResult }
  /** The supervisor exited without it: provision again. */
  | { readonly kind: "supervisor-gone" }
  /**
   * The supervisor outlived the whole wait with no host. Its liveness said it
   * was relaunching; a full backoff plus a boot's allowance says it is not.
   */
  | { readonly kind: "timed-out" };

/**
 * Wait out a live service supervisor's relaunch - ONCE. Throws
 * `E_SERVICE_SUPERVISOR_RELAUNCHING` when this call has already waited its
 * share across supervisors that keep coming and going.
 */
async function awaitSupervisorRelaunch(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  supervisorPid: number,
  waitsSoFar: number,
): Promise<SupervisorRelaunchSettlement> {
  const deps = opts.supervisorRelaunchWait ?? defaultSupervisorRelaunchWaitDeps;
  if (waitsSoFar >= MAX_SUPERVISOR_RELAUNCH_WAITS) {
    throw supervisorRelaunchingError(opts, supervisorPid, deps.waitMs);
  }
  opts.runtime.logger.info(
    "Host provisioning found the service's supervisor relaunching the host; waiting for it instead of starting",
    {
      environment: opts.runtime.environment,
      supervisorPid,
      waitMs: deps.waitMs,
    },
  );
  const wait = await waitForSupervisorRelaunch(opts.runtime.environment, deps);
  opts.runtime.logger.info("Host provisioning supervisor relaunch wait ended", {
    environment: opts.runtime.environment,
    supervisorPid,
    result: wait.kind,
  });
  switch (wait.kind) {
    case "host-ready":
      return {
        kind: "result",
        result: noopResult(await readProvisionState(controller, label, opts)),
      };
    case "supervisor-gone":
      return { kind: "supervisor-gone" };
    case "timed-out":
      return { kind: "timed-out" };
  }
}

/**
 * The service's supervisor is alive and a whole relaunch wait brought no
 * host: "relaunching" was only ever inferred from its liveness, and the wait
 * - the longest backoff plus a boot's allowance - has now disproved it. Its
 * child is wedged (booting and never publishing), or the supervisor is stuck
 * outside its ladder. An ordinary start cannot reach it - the service manager
 * starts nothing for a service that is running - and a second wait would only
 * repeat the first. Restart the service to replace the stalled supervisor with
 * one started on a published proof.
 *
 * Under the lock it re-reads first: a host that came up meanwhile is the
 * no-op, and a supervisor that exited meanwhile takes the ordinary start.
 */
async function restartServiceOverStalledSupervisor(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  yankLookup: RegistryYankLookup,
  contenderOptions: ProvisionSegmentOptions & {
    readonly admission: "legacy-update-shadow";
    readonly adoption: UpdateMutationCapabilityAdoption | undefined;
  },
  stalledSupervisorPid: number,
): Promise<HostProvisionResult> {
  const deps = opts.supervisorRelaunchWait ?? defaultSupervisorRelaunchWaitDeps;
  opts.runtime.logger.warn(
    "Host provisioning waited out the service supervisor's relaunch with no host; restarting the service",
    {
      environment: opts.runtime.environment,
      supervisorPid: stalledSupervisorPid,
      waitMs: deps.waitMs,
    },
  );
  const outcome = await withCliUpdateExecutionSegment(
    contenderOptions,
    (capability) =>
      withCliAttemptMutation(
        capability,
        contenderOptions,
        async (): Promise<ProvisionUnderLockOutcome> => {
          const state = await readProvisionState(controller, label, opts);
          if (
            await isSatisfied(
              state,
              opts.satisfaction,
              opts.registerService,
              yankLookup,
              opts.recordVersionOverride,
            )
          ) {
            return { kind: "result", result: noopResult(state) };
          }
          if (
            !state.installed ||
            (await controller.relaunchRegistration(label)).kind === "none"
          ) {
            throw supervisorRelaunchingError(
              opts,
              stalledSupervisorPid,
              deps.waitMs,
            );
          }
          await assertHostNotBusy(opts.runtime.environment);
          opts.beforeLifecycleMutation?.();
          const supervisor = await findLiveServiceSupervisor(
            opts.runtime.environment,
          );
          if (supervisor === null) {
            return runStart(
              opts,
              controller,
              label,
              state,
              progress,
              capability,
              contenderOptions,
            );
          }
          progress({
            stage: "host-provision",
            message:
              "restarting the host service: its supervisor is not bringing the host back",
            percent: null,
            bytes: null,
            totalBytes: null,
            workUnits: null,
          });
          if (
            !opts.force &&
            (await releasedHostUpdateShutdown(opts.runtime.environment)) !==
              undefined
          ) {
            throw updateShutdownDeferred();
          }
          await restartHostServiceWithAttempt(
            capability,
            contenderOptions,
            opts.lifecycleOrigin,
            controller,
            label,
          );
          return {
            kind: "result",
            result: await startedResult(
              opts,
              controller,
              label,
              state,
              "running",
            ),
          };
        },
      ),
  );
  if (outcome.kind === "result") return outcome.result;
  // The stalled supervisor exited under the lock and the ordinary start then
  // found yet another one alive: supervisors keep coming and going without a
  // host, which is a failure to report, not to wait out again.
  throw supervisorRelaunchingError(opts, outcome.supervisorPid, deps.waitMs);
}

function supervisorRelaunchingError(
  opts: ProvisionHostOptions,
  supervisorPid: number,
  waitMs: number,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_SUPERVISOR_RELAUNCHING,
    message: `the host's service supervisor (pid ${String(supervisorPid)}) is relaunching the host and it has not come back within ${String(Math.round(waitMs / 1000))}s; nothing was changed. Run 'traycer host status' to follow it, or 'traycer host restart' to replace the supervisor`,
    details: {
      environment: opts.runtime.environment,
      supervisorPid,
    },
    exitCode: 1,
  });
}

/**
 * Everything past the fast path, inside one execution segment: the
 * install/register/start decision and its mutation. Returns the result, or
 * `supervisor-relaunching` for `provisionHost` to wait out once the segment
 * has been released.
 */
async function provisionInSegment(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  fast: ProvisionState,
  yankLookup: RegistryYankLookup,
  contenderOptions: {
    readonly environment: Environment;
    readonly reason: string;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
    readonly admission: "legacy-update-shadow";
    readonly adoption: UpdateMutationCapabilityAdoption | undefined;
  },
  beforeMutate: () => Promise<void>,
  macSwap: MacSwapAdmission | null,
): Promise<ProvisionUnderLockOutcome> {
  return withCliUpdateExecutionSegment(contenderOptions, async (capability) => {
    // A swap moves the old folder aside before publishing the new one.
    // Recheck an apparent gap under the execution lock before staging.
    const current = fast.installed
      ? fast
      : opts.satisfaction.kind === "viability" &&
          opts.satisfaction.preserveWithdrawn
        ? await withCliAttemptMutation(capability, contenderOptions, () =>
            readLockedProvisionState(controller, label, opts, () =>
              requireCliUpdateMutationCapability(capability, contenderOptions),
            ),
          )
        : await readProvisionState(controller, label, opts);
    if (
      !fast.installed &&
      !opts.force &&
      (await isSatisfied(
        current,
        opts.satisfaction,
        opts.registerService,
        yankLookup,
        opts.recordVersionOverride,
      ))
    ) {
      return { kind: "result", result: noopResult(current) };
    }
    const predictedInstall =
      opts.force ||
      !current.installed ||
      !(await versionSatisfied(
        current,
        opts.satisfaction,
        yankLookup,
        opts.recordVersionOverride,
      ));
    if (!predictedInstall) await beforeMutate();
    // A desktop ensure never replaces a host a person started in a terminal:
    // refused before the floor gate and the staging download below. This
    // segment holds the update-attempt lock every host spawn takes, so no
    // foreground run can start behind this check; `provisionUnderLock`
    // repeats it for the install branch this prediction missed.
    if (predictedInstall && opts.registerService) {
      await refuseDesktopDisruptionOfForegroundRun(
        "host ensure",
        opts.runtime.environment,
        opts.lifecycleOrigin,
      );
    }
    // Before the download. The commit asks again.
    if (predictedInstall) await macSwap?.admit();
    // THE STORE-FORMAT FLOOR, before staging - and reached on the `--force`
    // branch above like every other. This is the path the desktop's Force
    // restart drives (`host ensure --force`), and force is exactly what skips
    // the version check here, so without this gate the recovery button is an
    // ungated downgrade onto data the bundled build may not be able to read.
    const storeFormatFloor = predictedInstall
      ? await gateProvisionStoreFormatFloor(opts)
      : ungatedStoreFormatFloorEvidence(
          "host ensure",
          opts.acceptStoreFormatLoss,
        );
    const preStaged = predictedInstall
      ? await prepareInstallStage(
          opts,
          current,
          beforeMutate,
          progress,
          capability,
          contenderOptions,
        )
      : null;

    return provisionUnderLock(
      opts,
      controller,
      label,
      progress,
      preStaged,
      yankLookup,
      capability,
      contenderOptions,
      storeFormatFloor,
      macSwap,
    );
  });
}

/**
 * The floor's operands for a provisioning run, derived from the satisfaction
 * policy - the one place this core states which version it is converging to.
 *
 * `presence` (a registry `latest`) names no version, so nothing can be gated
 * before the manifest resolves and the run carries ungated evidence to the
 * commit tail. `own-build-minimum` is an unpinned bundled/`--from` archive:
 * a build stamp with no manifest entry behind it, so the registry is not
 * consulted, and a target the fixed table cannot place waits for the archive's
 * own declaration at the commit tail. The two registry policies name a real
 * catalog version and may have published formats.
 */
async function gateProvisionStoreFormatFloor(
  opts: ProvisionHostOptions,
): Promise<StoreFormatFloorEvidence> {
  const targetVersion =
    opts.bundledSource?.descriptor.version ??
    (opts.satisfaction.kind === "presence" ||
    opts.satisfaction.kind === "viability"
      ? null
      : opts.satisfaction.version);
  if (targetVersion === null) {
    return ungatedStoreFormatFloorEvidence(
      "host ensure",
      opts.acceptStoreFormatLoss,
    );
  }
  // The installed tree's own declaration, read once here. `host ensure` is
  // the site that most needs it: the desktop converges onto its bundled host
  // from an install stamped `<target>.<epochMs>.<sha>`, which the fixed table
  // cannot place, so without the declaration even a FORWARD move would walk
  // every epic and could be refused by one unreadable store - with no
  // `--accept-store-format-loss` anywhere in that flow to get past it.
  const installed = await readInstalledFloorOperands(
    opts.runtime.environment,
    opts.runtime.logger,
  );
  return await gateStoreFormatFloor({
    environment: opts.runtime.environment,
    surveyRoots: await resolveChatStoreSurveyRoots(opts.runtime.environment),
    targetVersion,
    // Both operands from that ONE read, never the version from `fast` and the
    // formats from here: a mix could describe two different installs if a
    // concurrent actor swapped one in between. Being a read behind the fast
    // state costs nothing - this gate runs outside the lock, the locked
    // re-read below re-derives the install branch, and the commit tail asks
    // again against whatever record is on disk at the swap.
    installedVersion: installed.version,
    installedStoreFormats: installed.storeFormats,
    installedProvenance: installed.provenance,
    consultRegistry:
      opts.bundledSource == null &&
      opts.satisfaction.kind !== "own-build-minimum",
    publishedEntry:
      opts.bundledSource == null
        ? null
        : {
            storeFormats: opts.bundledSource.descriptor.storeFormats,
            archiveSha256: opts.bundledSource.descriptor.sha256,
          },
    acceptStoreFormatLoss: opts.acceptStoreFormatLoss,
    site: "host ensure",
    logger: opts.runtime.logger,
  });
}

// Never stage a network transfer under cli-lock. If the locked read newly
// requires installation, return need-stage, unlock and retry once with
// preStaged populated.
//
// `"supervisor-relaunching"` leaves the lock the same way, and further: a
// start found the service's own supervisor alive, relaunching its host
// (`startHostServiceWithAttempt`), so nothing was started, and the wait for
// that relaunch belongs outside the execution segment too (`provisionHost`).
type ProvisionAttemptOutcome =
  | { readonly kind: "result"; readonly result: HostProvisionResult }
  | { readonly kind: "need-stage"; readonly state: ProvisionState }
  | {
      readonly kind: "supervisor-relaunching";
      readonly supervisorPid: number;
    };

/** What leaves `provisionUnderLock`: `"need-stage"` is resolved inside it. */
type ProvisionUnderLockOutcome = Exclude<
  ProvisionAttemptOutcome,
  { readonly kind: "need-stage" }
>;

async function provisionUnderLock(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  preStaged: StagedHostInstallSource | null,
  yankLookup: RegistryYankLookup,
  capability: UpdateMutationCapability,
  contenderOptions: {
    readonly environment: Environment;
    readonly reason: string;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
    readonly admission: "legacy-update-shadow";
  },
  storeFormatFloor: StoreFormatFloorEvidence,
  macSwap: MacSwapAdmission | null,
): Promise<ProvisionUnderLockOutcome> {
  let stagedConsumed = false;
  opts.runtime.logger.debug("Host provisioning entering CLI lock", {
    environment: opts.runtime.environment,
    lockReason: opts.lockReason,
    force: opts.force,
    preStaged: preStaged !== null,
  });
  try {
    const outcome = await withCliAttemptMutation(
      capability,
      contenderOptions,
      async (): Promise<ProvisionAttemptOutcome> => {
        // Re-read inside the lock so a caller that lost the race observes the
        // now-provisioned state and short-circuits instead of redundantly
        // downloading.
        const state = await readLockedProvisionState(
          controller,
          label,
          opts,
          () =>
            requireCliUpdateMutationCapability(capability, contenderOptions),
        );
        opts.runtime.logger.debug("Host provisioning locked state read", {
          environment: opts.runtime.environment,
          installed: state.installed,
          registered: state.registered,
          running: state.running,
          hasVersion: state.version !== null,
        });
        if (
          !opts.force &&
          (await isSatisfied(
            state,
            opts.satisfaction,
            opts.registerService,
            yankLookup,
            opts.recordVersionOverride,
          ))
        ) {
          opts.runtime.logger.debug(
            "Host provisioning satisfied after lock recheck",
            {
              environment: opts.runtime.environment,
              installed: state.installed,
              registered: state.registered,
              running: state.running,
            },
          );
          return { kind: "result", result: noopResult(state) };
        }
        // Bytes present + at target with host-owned registration: there is
        // nothing to cycle, so no teardown and no busy check are needed.
        //
        // This is the SECOND of two independent guards on that outcome - the
        // first is `isSatisfied`'s own host-owned arm on the fast path above -
        // and it deliberately re-derives the predicate instead of calling
        // `isSatisfied`, because by here the service state is no longer the
        // question. The consequence for anyone editing either one: the pin
        // that covers this (`provision.test.ts`, "keeps a newer install when
        // the host is NOT running") stays GREEN under a single-conjunct
        // change to either guard, since the other still returns `noop`. A
        // green suite is not evidence that this branch still fires.
        if (
          !opts.force &&
          state.installed &&
          (await versionSatisfied(
            state,
            opts.satisfaction,
            yankLookup,
            opts.recordVersionOverride,
          )) &&
          !opts.registerService
        ) {
          opts.runtime.logger.debug(
            "Host provisioning no-op for host-owned service registration",
            {
              environment: opts.runtime.environment,
              installed: state.installed,
              hasVersion: state.version !== null,
            },
          );
          return { kind: "result", result: noopResult(state) };
        }
        // Reinstall when the bytes are absent/stale, OR when forced (D5: Force =
        // reinstall + restart onto this build even if the install record matches).
        // Evaluate the (async, yank-checked) predicate once and reuse it for
        // both the branch decision and the log so the manifest lookup runs at
        // most once here.
        const reinstallVersionSatisfied = await versionSatisfied(
          state,
          opts.satisfaction,
          yankLookup,
          opts.recordVersionOverride,
        );
        const reinstall =
          opts.force || !state.installed || !reinstallVersionSatisfied;
        // A desktop ensure never replaces a host a person started in a
        // terminal. Refused here, before the busy guard below and before the
        // install branch releases the lock to stage, so nothing is probed,
        // downloaded or stopped; the next ensure once that host has exited
        // installs as usual. `provisionInSegment` already refused a PREDICTED
        // install before staging it; this covers the install the locked
        // re-read finds when the prediction did not. The Mac lifecycle performs
        // the same check immediately before stopping the host.
        if (reinstall && opts.registerService) {
          await refuseDesktopDisruptionOfForegroundRun(
            "host ensure",
            opts.runtime.environment,
            opts.lifecycleOrigin,
          );
        }
        // Every remaining path replaces or cycles a LIVE host - reinstall
        // (forced, or bytes absent/stale), (re)register, or (re)start - so the
        // busy guard must cover ALL of them, not just the install branch.
        // Unless forced, refuse if a live host reports busy (or can't be
        // confirmed idle - fail safe). `assertHostNotBusy` returns when there
        // is no live host to protect, judging liveness from pid.json + the
        // process rather than the OS service-controller `running` flag
        // (unreliable on the macOS host-owned path where the CLI does not own
        // the service registration, and on a status drift where the
        // controller reports stopped while a process is still live and busy).
        if (!opts.force) {
          opts.runtime.logger.debug("Host provisioning running busy guard", {
            environment: opts.runtime.environment,
            reason: opts.lockReason,
          });
          await assertHostNotBusy(opts.runtime.environment);
        } else {
          opts.runtime.logger.warn(
            "Host provisioning skipped busy guard because force=true",
            {
              environment: opts.runtime.environment,
              reason: opts.lockReason,
            },
          );
        }
        if (reinstall) {
          if (preStaged === null) {
            opts.runtime.logger.debug(
              "Host provisioning lost the fast-path prediction; releasing the lock to stage outside it",
              { environment: opts.runtime.environment },
            );
            return { kind: "need-stage", state };
          }
          await checkRepairVersion(opts, state, preStaged.version);
          opts.beforeLifecycleMutation?.();
          opts.runtime.logger.debug(
            "Host provisioning selected install branch",
            {
              environment: opts.runtime.environment,
              force: opts.force,
              installed: state.installed,
              versionSatisfied: reinstallVersionSatisfied,
            },
          );
          // Log version changes at INFO before the swap hides the old version.
          // Include environment, versions and source kind only. Omit install
          // id, generation and path. Keep first installs and same-version
          // writes quiet.
          if (state.installed && state.version !== preStaged.version) {
            opts.runtime.logger.info(
              "Host provisioning replacing a different installed version",
              {
                environment: opts.runtime.environment,
                installedVersion: state.version,
                targetVersion: preStaged.version,
                sourceKind: preStaged.source.kind,
              },
            );
          }
          stagedConsumed = true;
          return {
            kind: "result",
            result: await commitInstall(
              opts,
              state,
              controller,
              label,
              progress,
              preStaged,
              capability,
              contenderOptions,
              storeFormatFloor,
              macSwap,
            ),
          };
        }
        opts.beforeLifecycleMutation?.();
        if (!state.registered && state.statusReadable) {
          opts.runtime.logger.debug(
            "Host provisioning selected service-register branch",
            {
              environment: opts.runtime.environment,
            },
          );
          return {
            kind: "result",
            result: await runServiceRegister(
              opts,
              controller,
              label,
              progress,
              capability,
              contenderOptions,
            ),
          };
        }
        if (!state.statusReadable) {
          // The status probe failed, so whether the service is registered is
          // unknown - and registering replaces a registration that exists,
          // settings and all (on Windows a `/Create /F` re-enables a task the
          // user disabled). Start what is registered instead: a start that
          // cannot find or run the registration fails, and `runStart`'s own
          // escalation re-registers on THAT evidence.
          opts.runtime.logger.info(
            "Host provisioning could not read the service status; starting the registered service instead of re-registering it",
            {
              environment: opts.runtime.environment,
            },
          );
        }
        // installed + registered (or unreadable) + stopped → start.
        opts.runtime.logger.debug(
          "Host provisioning selected service-start branch",
          {
            environment: opts.runtime.environment,
          },
        );
        return runStart(
          opts,
          controller,
          label,
          state,
          progress,
          capability,
          contenderOptions,
        );
      },
    );
    if (outcome.kind !== "need-stage") {
      return outcome;
    }
    // Lock released. Stage outside it (network transfer never runs inside
    // cli-lock), then reacquire and retry - `preStaged` is non-null on this
    // retry, so the callback above cannot select `"need-stage"` again.
    const staged = await prepareInstallStage(
      opts,
      outcome.state,
      null,
      progress,
      capability,
      contenderOptions,
    );
    return provisionUnderLock(
      opts,
      controller,
      label,
      progress,
      staged,
      yankLookup,
      capability,
      contenderOptions,
      storeFormatFloor,
      macSwap,
    );
  } finally {
    // Anything staged in anticipation of the install branch that the lock
    // callback never consumed (raced to noop/register/start, or an earlier
    // step inside the callback threw before reaching `commitInstall`) must
    // be scrubbed here. Once `commitInstall` runs, `commitHostInstallSource`
    // owns cleanup itself - never double-discard.
    if (preStaged !== null && !stagedConsumed) {
      await discardStagedHostInstallSource(
        opts.runtime.environment,
        preStaged,
        () => requireCliUpdateMutationCapability(capability, contenderOptions),
      );
    }
  }
}

// Missing bytes authorize repair, not a change to a protected version.
// Check again at swap because staging can race a different installation.
async function checkRepairVersion(
  opts: ProvisionHostOptions,
  state: ProvisionState,
  target: string,
): Promise<void> {
  if (
    state.installed ||
    state.version === null ||
    opts.holdExplicitDowngrade ||
    state.version === target
  )
    return;
  if (
    opts.satisfaction.kind === "viability" ||
    isStrictlyNewerHostVersion(state.version, target) ||
    (state.installId !== null &&
      (await readHostHeldVersion(opts.runtime.environment))?.installId ===
        state.installId)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `host ensure: cannot repair host ${state.version} with ${target}. Choose a release explicitly.`,
      details: { version: state.version, target },
      exitCode: 1,
    });
  }
}

// Under the execution lock, reserve both sides of the swap before transfer.
// A crash can leave either install in place. An independent installation,
// even of the same version, has a different ID and gets a fresh attempt.
async function beginRepair(
  opts: ProvisionHostOptions,
  version: string,
  key: string,
  verify: () => Promise<void>,
): Promise<string> {
  const environment = opts.runtime.environment;
  const path = join(hostHomeDir(environment), "runtime-repair-attempt");
  const automatic =
    !opts.force &&
    opts.lifecycleOrigin === "desktop" &&
    opts.satisfaction.kind === "viability" &&
    !opts.satisfaction.explicitRepair;
  if (automatic) {
    const previous = await readFile(path, "utf8").catch((error: unknown) => {
      if (isErrnoException(error) && error.code === "ENOENT") return "";
      throw error;
    });
    if (previous.split("\n").includes(JSON.stringify(key))) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
        message: `Host ${version} is still incomplete after a repair attempt. Run 'traycer host ensure --release ${version}' to retry.`,
        details: { version },
        exitCode: 1,
      });
    }
  }
  if (!opts.force) await assertHostNotBusy(environment);
  await verify();
  const next = randomUUID();
  await writeTextAtomically(
    path,
    `${JSON.stringify(key)}\n${JSON.stringify(next)}\n`,
  );
  return next;
}

async function prepareInstallStage(
  opts: ProvisionHostOptions,
  state: ProvisionState,
  beforeMutate: (() => Promise<void>) | null,
  progress: (info: ProgressInfo) => void,
  capability: UpdateMutationCapability,
  contenderOptions: {
    readonly environment: Environment;
    readonly reason: string;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
    readonly admission: "legacy-update-shadow";
  },
): Promise<StagedHostInstallSource> {
  let source = await opts.resolveInstallSource();
  // Without a build pin, never download "latest" just to discover at
  // commit that unattended repair was only allowed the installed version.
  if (
    !state.installed &&
    state.version !== null &&
    opts.satisfaction.kind === "viability" &&
    source.kind === "registry" &&
    source.versionRequest === "latest"
  ) {
    source = { kind: "registry", versionRequest: state.version };
  }
  const target =
    source.kind === "registry"
      ? source.versionRequest
      : source.kind === "bundled"
        ? source.descriptor.version
        : opts.recordVersionOverride;
  if (target !== null && target !== "latest")
    await checkRepairVersion(opts, state, target);
  // A known version refusal needs no sign-in. On a lost prediction the
  // caller already ran this check before entering the CLI lock.
  await beforeMutate?.();
  const repairInstallId =
    state.repairKey !== null &&
    state.version !== null &&
    (state.version === target || target === "latest")
      ? await beginRepair(opts, state.version, state.repairKey, () =>
          requireCliUpdateMutationCapability(capability, contenderOptions),
        )
      : undefined;
  opts.runtime.logger.debug("Host provisioning install source resolved", {
    environment: opts.runtime.environment,
    sourceKind: source.kind,
    versionRequest:
      source.kind === "registry" ? source.versionRequest : "local-file",
    registerService: opts.registerService,
  });
  progress({
    stage: "host-provision",
    message:
      source.kind !== "registry"
        ? `installing host from ${source.path}`
        : `installing host (${source.versionRequest})`,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  const staged = await stageHostInstallSource({
    environment: opts.runtime.environment,
    source,
    onProgress: progress,
    recordVersionOverride: opts.recordVersionOverride,
    verifyMutationCapability: () =>
      requireCliUpdateMutationCapability(capability, contenderOptions),
    // Provisioning advances no attempt record; see `hooks` at the commit.
    beforeExtract: async () => {},
  });
  // An explicit "latest" can resolve to an update with its own repair budget.
  return repairInstallId === undefined || staged.version !== state.version
    ? staged
    : { ...staged, repairInstallId };
}

function installHoldObserver(
  opts: ProvisionHostOptions,
  state: ProvisionState,
): HostInstallCommitObserver | null {
  const environment = opts.runtime.environment;
  const downgrade = opts.holdExplicitDowngrade
    ? holdVersionOnSwapCommitted(environment)
    : null;
  if (state.installed || state.installId === null) return downgrade;

  // Repair gives the held version a new ID. Only carry the hold across
  // the same-version swap of the instance we found missing under the lock.
  return async ({ record, previous }) => {
    if (
      previous?.installId !== state.installId ||
      previous.version !== record.version
    )
      return downgrade?.({ record, previous });
    const held = await readHostHeldVersion(environment);
    if (
      record.installId !== null &&
      held?.installId === previous.installId &&
      held.version === record.version
    )
      await setHeldHostVersion(environment, record.version, record.installId);
  };
}

async function commitInstall(
  opts: ProvisionHostOptions,
  state: ProvisionState,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  staged: StagedHostInstallSource,
  capability: UpdateMutationCapability,
  contenderOptions: {
    readonly environment: Environment;
    readonly reason: string;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
    readonly admission: "legacy-update-shadow";
  },
  storeFormatFloor: StoreFormatFloorEvidence,
  macSwap: MacSwapAdmission | null,
): Promise<HostProvisionResult> {
  // When the host owns service registration, install the bytes without service
  // bootstrap. On Windows, still stop the slot first so stale processes do not
  // keep the install directory open during the swap.
  const shutdown =
    opts.registerService && !opts.force
      ? await releasedHostUpdateShutdown(opts.runtime.environment)
      : undefined;
  const handle =
    macSwap !== null
      ? createMacSwapLifecycle({
          environment: opts.runtime.environment,
          command: "host ensure",
          stagedUpdate: false,
          admission: macSwap,
          onWillStopHost: null,
        })
      : opts.registerService
        ? createServiceInstallLifecycle({
            stagedUpdate: false,
            environment: opts.runtime.environment,
            command: "host ensure",
            bootstrap: {
              enableLinger: opts.enableLinger,
              allowSelfInvocation: opts.allowSelfInvocation,
            },
            // Threaded through to the pre-swap stop, not just the busy
            // pre-check above: without it, a busy Desktop-managed host still
            // denied the cooperative shutdown claim and `--force` aborted
            // anyway.
            force: opts.force,
            ...(shutdown === undefined ? {} : { shutdown }),
            onWillStopHost: null,
            // `host ensure` provisions bytes; it drives no attempt record, so
            // it observes neither swap barrier.
            hooks: NO_INSTALL_PHASE_HOOKS,
          })
        : null;
  const lifecycle =
    handle !== null
      ? handle.lifecycle
      : createBytesOnlyInstallLifecycle(
          controller,
          label,
          opts.force,
          NO_INSTALL_PHASE_HOOKS,
        );
  opts.runtime.logger.debug("Host provisioning install lifecycle prepared", {
    environment: opts.runtime.environment,
    lifecycleEnabled: handle !== null,
    preSwapCleanupEnabled: handle === null && process.platform === "win32",
  });
  const result = await commitHostInstallSourceWithAttempt(
    capability,
    contenderOptions,
    opts.lifecycleOrigin,
    {
      freshWindowsSlot: false,
      environment: opts.runtime.environment,
      staged,
      onProgress: progress,
      lifecycle,
      onWillSwap: null,
      storeFormatFloor,
      onSwapCommitted: installHoldObserver(opts, state),
    },
  );
  // The bytes are in, but ensure promises a RUNNING host, and a registration
  // refused as another user's or kept disabled as its owner left it starts
  // none. `host install` reports that as a warning beside its success; ensure
  // fails with the typed code, so the desktop can say why and stop asking -
  // `E_SERVICE_REGISTRATION_DISABLED` is what ensure already answers over a
  // disabled task on its start path.
  if (handle !== null && handle.state.postSwapWarning !== null) {
    throw cliError({
      code:
        handle.state.postSwapWarning.code ===
        CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED
          ? CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED
          : CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
      message: handle.state.postSwapWarning.message,
      details: {
        environment: opts.runtime.environment,
        version: result.record.version,
        // The not-owned refusal's reason, carried through: which of another
        // user's task or an unconfirmed owner this is.
        ...handle.state.postSwapWarning.details,
      },
      exitCode: 1,
    });
  }
  const post = await readProvisionState(controller, label, opts);
  if (!post.installed) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message:
        "host ensure: a required host file is missing after installation.",
      details: {
        environment: opts.runtime.environment,
        version: result.record.version,
      },
      exitCode: 1,
    });
  }
  opts.runtime.logger.info("Host provisioning install branch completed", {
    environment: opts.runtime.environment,
    version: result.record.version,
    previousVersion: result.previous?.version ?? null,
    registered: post.registered,
    running: post.running,
    postSwapAction: handle !== null ? handle.state.postSwapAction : "none",
    hasPostSwapError: handle !== null && handle.state.postSwapError !== null,
  });
  return {
    installed: true,
    registered: post.registered,
    running: post.running,
    version: result.record.version,
    runtimeVersion: result.record.runtimeVersion,
    action: "installed",
    serviceLifecycle:
      handle !== null
        ? {
            priorServiceState: handle.state.priorState,
            stoppedBeforeSwap: handle.state.stoppedBeforeSwap,
            postSwapAction: handle.state.postSwapAction,
            postSwapError: handle.state.postSwapError,
          }
        : null,
    postSwapError: handle !== null ? handle.state.postSwapError : null,
    installGeneration: result.installGeneration,
  };
}

async function runServiceRegister(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  progress: (info: ProgressInfo) => void,
  capability: UpdateMutationCapability,
  contenderOptions: {
    readonly environment: Environment;
    readonly reason: string;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
    readonly admission: "legacy-update-shadow";
  },
): Promise<HostProvisionResult> {
  progress({
    stage: "host-provision",
    message: "registering OS service for installed host",
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  const cli = await resolveServiceCliInvocation({
    environment: opts.runtime.environment,
    override: null,
    allowSelfInvocation: opts.allowSelfInvocation,
  });
  opts.runtime.logger.debug(
    "Host provisioning service CLI invocation resolved",
    {
      environment: opts.runtime.environment,
      argCount: cli.args.length,
      enableLinger: opts.enableLinger,
      allowSelfInvocation: opts.allowSelfInvocation,
    },
  );
  if (
    !opts.force &&
    (await releasedHostUpdateShutdown(opts.runtime.environment)) !== undefined
  ) {
    throw updateShutdownDeferred();
  }
  const report = await withServiceInstallReport(() =>
    installHostServiceWithAttempt(
      capability,
      contenderOptions,
      opts.lifecycleOrigin,
      controller,
      {
        label,
        cli,
        enableLinger: opts.enableLinger,
        windowsBootRunLevel: null,
      },
    ),
  );
  if (report.keptDisabled) {
    throw serviceRegistrationDisabledError(
      opts.runtime.environment,
      label,
      "Registration kept the task disabled",
    );
  }
  const post = await readProvisionState(controller, label, opts);
  const installGeneration = await attestedGenerationFromCurrentRecord(
    opts.runtime.environment,
  );
  opts.runtime.logger.info(
    "Host provisioning service-register branch completed",
    {
      environment: opts.runtime.environment,
      registered: post.registered,
      running: post.running,
    },
  );
  return {
    installed: post.installed,
    registered: post.registered,
    running: post.running,
    version: post.version,
    runtimeVersion: post.runtimeVersion,
    action: "service-registered",
    // `controller.install` both registers and starts the service -
    // `postSwapAction: "install"` mirrors the install branch's own
    // bootstrap-registration facts (`service/install-lifecycle.ts`'s
    // `afterSwap`) for the same first-registration case.
    serviceLifecycle: {
      priorServiceState: "not-installed",
      stoppedBeforeSwap: false,
      postSwapAction: "install",
      postSwapError: null,
    },
    postSwapError: null,
    installGeneration,
  };
}

/** The contender options every provisioning segment carries. */
interface ProvisionSegmentOptions {
  readonly environment: Environment;
  readonly reason: string;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
}

// `supervisor-relaunch-maintenance` only from `startOverUpdateAttempt`: the
// one mutation that admission covers is this start.
/**
 * What a failed Windows start already knows about the task it could not run:
 * its `/Run` refusal carries `registrationDisabled` from the ownership gate's
 * read of that task. `null` for any failure that does not carry it, and for a
 * refusal whose gate read produced no definition to answer from - which is
 * the answer that sends the caller below to read for itself, rather than let
 * it act on a `false` nothing established.
 */
function startRefusedOverDisabledRegistration(error: unknown): boolean | null {
  if (!(error instanceof CliError) || error.details === null) return null;
  const verdict = error.details.registrationDisabled;
  return typeof verdict === "boolean" ? verdict : null;
}

async function runStart(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  state: ProvisionState,
  progress: (info: ProgressInfo) => void,
  capability: UpdateMutationCapability,
  contenderOptions: ProvisionSegmentOptions & {
    readonly admission:
      | "legacy-update-shadow"
      | "supervisor-relaunch-maintenance";
  },
): Promise<ProvisionUnderLockOutcome> {
  progress({
    stage: "host-provision",
    message: "starting the registered host service",
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  // After Windows accepts /Run, poll for post-baseline spawn evidence.
  // On timeout report Last Run Result if available.
  try {
    const started = await startHostServiceWithAttempt(
      capability,
      contenderOptions,
      opts.lifecycleOrigin,
      controller,
      label,
      undefined,
    );
    // The service's supervisor is alive and relaunching its host: nothing was
    // started, and nothing is wrong with the definition, so there is nothing
    // to escalate. `provisionHost` waits for the relaunch.
    if (started.kind === "supervisor-relaunching") return started;
  } catch (firstError) {
    // Another user's task under this name: the start was refused before any
    // `/Run`, and the rewrite below is a `/Create /F` of that same task - the
    // takeover the ownership gate exists to stop. Nothing to escalate, nothing
    // else to read.
    if (
      isServiceTaskNotOwnedError(firstError) ||
      isStoreFormatFloorRefusal(firstError)
    )
      throw firstError;
    // A registration its owner switched off (Task Scheduler's "Disable") is
    // theirs to turn back on. An automatic re-registration carries it over
    // disabled and starts nothing, so the rewrite below could not bring the
    // host up either: refuse and name the repairs instead. A read that fails
    // keeps the escalation, as before this check. A Windows `/Run` refusal
    // already says whether the task was disabled, from its own gate read, so
    // only a failure that does not say costs a read here.
    const startVerdict = startRefusedOverDisabledRegistration(firstError);
    const registration: ServiceRegistrationDisabled =
      startVerdict === null
        ? await readServiceRegistrationDisabled(label, process.platform)
        : startVerdict
          ? { kind: "disabled" }
          : { kind: "not-disabled" };
    if (registration.kind === "disabled") {
      opts.runtime.logger.warn(
        "Host provisioning start failed on a service registration its owner disabled; not re-registering it",
        {
          environment: opts.runtime.environment,
          errorName: errorFromUnknown(firstError).name,
          errorMessage: errorFromUnknown(firstError).message,
        },
      );
      throw serviceRegistrationDisabledError(
        opts.runtime.environment,
        label,
        errorFromUnknown(firstError).message,
      );
    }
    if (registration.kind === "unknown") {
      opts.runtime.logger.info(
        "Host provisioning could not read whether the service registration is disabled; escalating as before",
        {
          environment: opts.runtime.environment,
          reason: registration.reason,
        },
      );
    }
    // Rewrite registration once. Retry start only if the rewrite's own
    // launch failed, since another /Run can hide a successful launch.
    opts.runtime.logger.warn(
      "Host provisioning start failed; escalating once with full service re-register",
      {
        environment: opts.runtime.environment,
        errorName: errorFromUnknown(firstError).name,
        errorMessage: errorFromUnknown(firstError).message,
      },
    );
    progress({
      stage: "host-provision",
      message: "repairing host service definition and retrying start",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    const cli = await resolveServiceCliInvocation({
      environment: opts.runtime.environment,
      override: null,
      allowSelfInvocation: opts.allowSelfInvocation,
    });
    if (
      !opts.force &&
      (await releasedHostUpdateShutdown(opts.runtime.environment)) !== undefined
    ) {
      throw updateShutdownDeferred();
    }
    let rewriteError: unknown = null;
    let rewriteKeptDisabled = false;
    try {
      const report = await withServiceInstallReport(() =>
        installHostServiceWithAttempt(
          capability,
          contenderOptions,
          opts.lifecycleOrigin,
          controller,
          {
            label,
            cli,
            enableLinger: opts.enableLinger,
            windowsBootRunLevel: null,
          },
        ),
      );
      rewriteKeptDisabled = report.keptDisabled;
    } catch (cause) {
      // A retry is valid only after the rewritten task was successfully
      // registered and its own `/Run`/verification failed. Retrying after a
      // failed definition write would start the stale task and mask the repair
      // failure as success.
      if (
        !(cause instanceof CliError) ||
        cause.code !== CLI_ERROR_CODES.SERVICE_CONTROL_FAILED
      ) {
        opts.runtime.logger.error(
          "Host provisioning service definition rewrite failed after start failure",
          {
            environment: opts.runtime.environment,
            firstErrorName: errorFromUnknown(firstError).name,
            firstErrorMessage: errorFromUnknown(firstError).message,
          },
          errorFromUnknown(cause),
        );
        throw cause;
      }
      rewriteError = cause;
      opts.runtime.logger.error(
        "Host provisioning service rewrite launch failed after start failure; retrying the rewritten service once",
        {
          environment: opts.runtime.environment,
          firstErrorName: errorFromUnknown(firstError).name,
          firstErrorMessage: errorFromUnknown(firstError).message,
        },
        errorFromUnknown(cause),
      );
    }
    // Service installation is itself the recovery launch: Windows verifies
    // the `/Run` issued while recreating its task, and the other controllers
    // start as part of registration. A second Windows `/Run` would baseline
    // after that evidence; IgnoreNew then suppresses it and reports a healthy
    // repaired host as failed. Only retry when install's own launch failed.
    if (rewriteError !== null) {
      try {
        const retried = await startHostServiceWithAttempt(
          capability,
          contenderOptions,
          opts.lifecycleOrigin,
          controller,
          label,
          undefined,
        );
        // The rewrite's own launch reported failure, yet a supervisor it
        // started is alive now: that one brings the host up, so wait for it
        // rather than start over it.
        if (retried.kind === "supervisor-relaunching") return retried;
      } catch (retryError) {
        opts.runtime.logger.error(
          "Host provisioning start still failed after service rewrite",
          {
            environment: opts.runtime.environment,
            firstErrorName: errorFromUnknown(firstError).name,
            firstErrorMessage: errorFromUnknown(firstError).message,
          },
          errorFromUnknown(retryError),
        );
        throw retryError;
      }
    }
    // The rewrite read the task itself, and a task its owner disabled was
    // carried over disabled and not started (the read above could not tell):
    // there is no host coming, so say why rather than wait for one.
    if (rewriteError === null && rewriteKeptDisabled) {
      throw serviceRegistrationDisabledError(
        opts.runtime.environment,
        label,
        errorFromUnknown(firstError).message,
      );
    }
    opts.runtime.logger.info(
      "Host provisioning start recovered via one-shot service rewrite",
      {
        environment: opts.runtime.environment,
      },
    );
  }
  return {
    kind: "result",
    result: await startedResult(opts, controller, label, state, "stopped"),
  };
}

/**
 * The result of a branch that started the registered service - a plain start
 * (`priorServiceState: "stopped"`) or the restart over a stalled supervisor
 * (`"running"`: its supervisor was up, its host was not).
 */
async function startedResult(
  opts: ProvisionHostOptions,
  controller: ServiceController,
  label: ServiceLabel,
  state: ProvisionState,
  priorServiceState: ServiceState,
): Promise<HostProvisionResult> {
  const post = await readProvisionState(controller, label, opts);
  const installGeneration = await attestedGenerationFromCurrentRecord(
    opts.runtime.environment,
  );
  opts.runtime.logger.info("Host provisioning service-start branch completed", {
    environment: opts.runtime.environment,
    registered: post.registered,
    running: post.running,
  });
  return {
    installed: post.installed,
    registered: post.registered,
    running: post.running,
    version: state.version,
    runtimeVersion: state.runtimeVersion,
    action: "started",
    serviceLifecycle: {
      priorServiceState,
      stoppedBeforeSwap: false,
      postSwapAction: "start",
      postSwapError: null,
    },
    postSwapError: null,
    installGeneration,
  };
}

// Reads the current install record under the caller's already-held
// cli-lock and encodes its canonical generation - used by the
// service-register/start branches, which don't touch install bytes but
// still owe the caller an attested generation for the record that is
// about to start/cycle (Tech Plan: "Attested generation in results").
async function attestedGenerationFromCurrentRecord(
  environment: Environment,
): Promise<string | null> {
  const record = await readHostInstallRecord(environment);
  if (record === null) return null;
  return encodeInstallGeneration(record);
}

// Under both locks, before staging and again at the install decision.
// An interrupted swap can leave only install.old-*. Waiting for the
// installer's own recovery would admit a replacement over those bytes.
async function readLockedProvisionState(
  controller: ServiceController,
  label: ServiceLabel,
  opts: ProvisionHostOptions,
  verify: () => Promise<void>,
): Promise<ProvisionState> {
  const state = await readProvisionState(controller, label, opts);
  if (
    state.installed ||
    opts.satisfaction.kind !== "viability" ||
    !opts.satisfaction.preserveWithdrawn
  )
    return state;

  const environment = opts.runtime.environment;
  const recovery = await restoreInstallFromAside(
    environment,
    verify,
    "preserve",
  );
  if (recovery.kind === "intact" || recovery.kind === "restored") {
    const recovered = await readProvisionState(controller, label, opts);
    if (recovered.installed) return recovered;
    // Recovery verifies the executable. Missing runtime files can still
    // take the normal repair path if the reread confirms that version.
    const expectedVersion =
      recovery.kind === "restored" ? recovery.version : state.version;
    if (recovered.version !== null && recovered.version === expectedVersion)
      return recovered;
  }
  if (recovery.kind === "no-aside") {
    // A known version can still be repaired with that exact version.
    if (
      state.version !== null ||
      (await installDirectoryIsEmpty(hostInstallDir(environment)))
    )
      return state;
  }
  return refuseInstallRecovery(environment);
}

async function readProvisionState(
  controller: ServiceController,
  label: ServiceLabel,
  { runtime, satisfaction }: ProvisionHostOptions,
): Promise<ProvisionState> {
  // With no permission to change versions, an unreadable record cannot
  // prove first install. Otherwise keep the existing self-healing path.
  // A status probe that fails reads as not
  // registered and not running too, but is marked unreadable: the register
  // branch is closed to it (see `ProvisionState.statusReadable`).
  let record: HostInstallRecord | null = null;
  try {
    record = await readHostInstallRecord(runtime.environment);
  } catch (err) {
    if (
      !(err instanceof CliError) ||
      err.code !== CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID ||
      (satisfaction.kind === "viability" && satisfaction.preserveWithdrawn)
    )
      throw err;
    runtime.logger.warn("Host provisioning install record probe failed", {
      environment: runtime.environment,
      errorMessage: err.message,
    });
  }
  const installed =
    record !== null &&
    (await missingRuntimeFile(
      await requiredRuntimeFiles(record.executablePath, record),
    )) === null;
  let registered = false;
  let running = false;
  let statusReadable = true;
  try {
    const status = await controller.status(label);
    registered = status.state !== "not-installed";
    running = status.state === "running";
  } catch (err) {
    runtime.logger.warn("Host provisioning service status probe failed", {
      environment: runtime.environment,
      errorName: errorFromUnknown(err).name,
      errorMessage: errorFromUnknown(err).message,
    });
    registered = false;
    running = false;
    statusReadable = false;
  }
  return {
    installed,
    registered,
    running,
    statusReadable,
    repairKey:
      !installed && record
        ? (record.installId ?? encodeInstallGeneration(record))
        : null,
    installId: record?.installId ?? null,
    version: record?.version ?? null,
    runtimeVersion: record?.runtimeVersion ?? null,
  };
}

// The installed-version predicate (RCA finding D, narrowed by Q7). Five
// policies, one per shape of request:
//
//   - `latest` carries no version to compare against, so it is `presence`;
//   - a background liveness converge (`host ensure --keep-installed`) is
//     `viability`: installed + not-yanked, whatever the version - it never
//     moves a viable install's version as a matter of client preference;
//   - an explicit `--release <semver>` is `exact` - a pin is a pin;
//   - the build-stamped registry default is `implicit-registry-minimum`,
//     which accepts an installed version NEWER than the target (an
//     out-of-band host update must not be downgraded) unless the manifest has
//     explicitly yanked it - an absent entry or a failed/expired lookup
//     deliberately fails open;
//   - this build's OWN archive - packaged, or the `--from` the Windows
//     desktop passes for it - is `own-build-minimum`: `exact` in every
//     direction except that same newer one.
async function versionSatisfied(
  state: ProvisionState,
  satisfaction: HostSatisfactionPolicy,
  yankLookup: RegistryYankLookup,
  ownBuildVersion: string | null,
): Promise<boolean> {
  if (!state.installed) return false;
  // THE SOURCE IS THIS SAME BUILD: `ownBuildVersion` is what a local-file
  // (bundled / `--from`) install would record, so an installed host already
  // carrying it can only be "unsatisfied" here through a registry yank - and
  // reinstalling identical withdrawn bytes with a fresh `installId` neither
  // heals the yank nor changes what runs; it just restarts the host and, on
  // the next liveness converge, does it again. Keep the install and let the
  // channel's own replacement (a different, non-yanked version) move it. A
  // `--force` bypasses satisfaction altogether (every caller ORs it in ahead
  // of this predicate), so an operator can still redo the bytes on purpose.
  // Registry sources pass `null`: their target is resolved from the manifest,
  // which never points at a withdrawn release.
  if (ownBuildVersion !== null && state.version === ownBuildVersion) {
    return true;
  }
  if (satisfaction.kind === "presence") return true;
  if (satisfaction.kind === "exact") {
    return state.version === satisfaction.version;
  }
  if (state.version === null) return false;
  if (satisfaction.kind === "viability") {
    // An unattended Desktop start without consent may only repair the
    // installed version. checkRepairVersion also enforces this for missing bytes.
    if (satisfaction.preserveWithdrawn) return true;
    // Installed + not-yanked: any readable installed version is viable unless
    // the registry has explicitly withdrawn it. The yank check fails open (a
    // registry miss/outage reads as not-yanked), which is the right bias for a
    // liveness path - keep a working host alive over a network blip rather than
    // tear it down. (`state.version === null` was excluded by the guard above;
    // `readProvisionState` only reports `installed` for a record with a real
    // version, so a null-version-yet-installed state is unreachable here.)
    return !(await yankLookup.isVersionYanked(state.version));
  }
  if (satisfaction.kind === "own-build-minimum") {
    // The requested stamp itself, decided BEFORE the comparator so a rebuilt
    // same-release host (another build string the comparator ranks equal) does
    // not slip through as satisfied - that case must still be replaced.
    if (state.version === satisfaction.version) return true;
    const ownComparison = compareHostVersions(
      state.version,
      satisfaction.version,
    );
    // Unordered stamps (`staging.<epoch>.<sha>`, a dev build) cannot be shown
    // to be newer, so they converge exactly as they did under `exact`. Only a
    // version this comparator positively ranks ABOVE the bundle is kept.
    if (!ownComparison.comparable) return false;
    if (ownComparison.ordering !== "greater") return false;
    return !(await yankLookup.isVersionYanked(state.version));
  }
  const comparison = compareHostVersions(state.version, satisfaction.version);
  // `comparable: false` = a malformed version on either side; never let an
  // install record we can't reason about look current.
  if (!comparison.comparable) return false;
  if (comparison.ordering === "less") return false;
  // The exact requested string is satisfied outright. Another build of the
  // same release (`2.0.0+bar` installed, `2.0.0+foo` asked for) is a
  // DIFFERENT artifact the comparator merely ranks equal: it is accepted the
  // way a newer install is, unless the registry has withdrawn it - the yank
  // check a comparator-equal shortcut used to skip.
  if (
    comparison.ordering === "equal" &&
    state.version === satisfaction.version
  ) {
    return true;
  }
  // A newer install, or another build of the requested release, is normally
  // accepted; only an explicit yank rejects it.
  return !(await yankLookup.isVersionYanked(state.version));
}

async function isSatisfied(
  state: ProvisionState,
  satisfaction: HostSatisfactionPolicy,
  registerService: boolean,
  yankLookup: RegistryYankLookup,
  ownBuildVersion: string | null,
): Promise<boolean> {
  if (
    !(await versionSatisfied(state, satisfaction, yankLookup, ownBuildVersion))
  ) {
    return false;
  }
  // Host-owned registration: only the bytes are the CLI's concern.
  if (!registerService) {
    return state.installed;
  }
  return state.installed && state.registered && state.running;
}

function noopResult(state: ProvisionState): HostProvisionResult {
  return {
    installed: state.installed,
    registered: state.registered,
    running: state.running,
    version: state.version,
    runtimeVersion: state.runtimeVersion,
    action: "noop",
    serviceLifecycle: null,
    postSwapError: null,
    installGeneration: null,
  };
}

function noopProgress(_info: ProgressInfo): void {
  // Default sink - provisioning should never be louder than the command
  // that triggered it.
}
