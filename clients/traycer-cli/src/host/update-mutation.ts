import { assertTeamCustodyFloor } from "./team-custody-floor";
import { WindowsStartEvidenceTimeout } from "../service/windows-start-evidence";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import {
  advanceParkSequenceWithCapability,
  attemptIdentityOf,
  isParkedPhase,
  readUpdateAttemptRecord,
  supervisorRelaunchAdmitsStandingRecord,
  updateAttemptLockPath,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import {
  clearHostTeardownProcesses,
  HostTeardownProcessEvidenceError,
  readHostTeardownProcesses,
  rememberHostTeardownProcesses,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import {
  applyHost,
  type ApplyHostOptions,
  type ApplyHostOutcome,
} from "../installer/apply";
import {
  commitHostInstallSource,
  type CommitHostInstallSourceOptions,
  type CommitHostInstallSourceResult,
} from "../installer/install";
import { reportBoundedWait } from "../runner/bounded-wait-progress";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type { WithCliUpdateContenderOptions } from "./update-contender";
import {
  nonterminalCliAttemptError,
  readSupervisorRelaunchInstalledIdentity,
  requireCliUpdateMutationCapability,
  withCliLifecycleTeardownSegment,
} from "./update-contender";
import { withGuardedHostStop } from "../service/guarded-host-stop";
import {
  LIFECYCLE_TEARDOWN_ADMISSION,
  LIFECYCLE_TEARDOWN_LOCK_WAIT_MS,
  LIFECYCLE_TEARDOWN_OPERATION,
  type LifecycleTeardownPlatform,
} from "./lifecycle-teardown";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
  type HostPidMetadata,
  type HostPidMetadataEvidence,
} from "./pid-metadata";
import {
  forceStopHostProcessReporting,
  forceStopExactTeardownProcess,
  removeHostPidMetadataIfUnchanged,
  requestCooperativeShutdown,
  requestRemovalShutdown,
  type CooperativeShutdownOutcome,
} from "../service/platforms/desktop-agent-shutdown";
import {
  epochMicrosNow,
  forceWindowsRemovalTarget,
  killSupervisedHostTree,
  readWindowsServiceTaskAbsent,
  type WindowsServiceController,
} from "../service/platforms/windows";
import { WINDOWS_RESTORE_UNCONFIRMED } from "../service/windows-task-restoration";
import {
  linuxPlainStopFailure,
  linuxServiceTeardownSettled,
} from "../service/platforms/linux";
import { macosServiceTeardownSettled } from "../service/platforms/macos";
import {
  getPublishedProcessIdentityVerdict,
  readProcessStartIdentity,
} from "../store/process-identity";
import { probeCliScopedFileLock } from "../store/cli-lock";
import { cliLockPath, hostHomeDir } from "../store/paths";
import {
  observePublishedProcess,
  waitForPublishedProcessExit,
} from "./published-process-exit";
import {
  earlierTeardownEvidenceUnavailable,
  HOST_STOP_NOT_CONFIRMED_MESSAGE,
  exactTeardownProcess,
  incompleteTeardownEvidence,
  rememberTeardownSuccessor,
  requireRecordedTeardownExit,
} from "./teardown-process-evidence";
import { isStopIntentFresh, readStopIntent } from "./stop-intent";
import type { ForegroundHostRun } from "./foreground-host-run";
import { readSupervisorRecordProvingAbsence } from "./lifecycle-files";
import type { Environment } from "../runner/environment";
import {
  verifyServiceMutationAuthority,
  withServiceMutationAuthority,
} from "../service/mutation-authority";
import {
  isUnacknowledgedSpawn,
  runWithLeaseAtServiceSpawnEdge,
} from "../service/spawn-edge";
import { rearmStopTarget } from "../service/stop-target";
import {
  confirmStartOrRetry,
  type ServiceStartOutcome,
  type StartConfirmation,
} from "../service/start-confirmation";
import { assertHostIdleForStop } from "./busy-check";
import {
  publishHostStartAdoption,
  type PublishedHostStartAdoptionLease,
} from "./host-start-adoption";
import { findLiveIncumbentHost } from "./incumbent-check";
import { readLiveSupervisorRun } from "./live-supervisor-run";
import {
  defaultSupervisorRelaunchWaitDeps,
  findLiveServiceSupervisor,
  MAX_SUPERVISOR_RELAUNCH_WAITS,
  waitForSupervisorRelaunch,
} from "./service-supervisor-relaunch";
import type { HostStartOrigin } from "./lifecycle-origin";
import type {
  BeforeCooperativeCommit,
  DesktopRegistrationTakeover,
  HostShutdownMode,
  InstallServiceOptions,
  RestartStop,
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
  UninstallServiceOptions,
} from "../service";
import type { ServiceDefinitionRefresher } from "../service/definition-refresh";
import type { ServiceDefinitionRefresh } from "../service/service-definition";

/**
 * The only contender-aware way for commands to mutate the install tree.
 *
 * The raw installer functions are intentionally still useful to the legacy
 * installer tests and bootstrapping internals, but command-level execution
 * must come through this module. The verifier is carried down to the exact
 * record-write, stop, rename and start edges in `installer/install.ts`.
 */
export async function applyHostWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  options: Omit<
    ApplyHostOptions,
    "verifyMutationCapability" | "lifecycleOrigin"
  >,
): Promise<ApplyHostOutcome> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  await requireCliUpdateMutationCapability(capability, contenderOptions);
  return applyHost({
    ...options,
    lifecycleOrigin: origin,
    verifyMutationCapability: verify,
    publishHostStartAdoption: (serviceLabel) =>
      publishHostStartAdoption(
        capability,
        contenderOptions,
        serviceLabel,
        origin,
      ),
  });
}

/** See `applyHostWithAttempt`; used by install and provisioning promotion. */
export async function commitHostInstallSourceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  options: Omit<CommitHostInstallSourceOptions, "verifyMutationCapability">,
): Promise<CommitHostInstallSourceResult> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  if (
    options.lifecycle !== null &&
    options.lifecycle.setHostStartAdoptionPublisher !== undefined
  ) {
    options.lifecycle.setHostStartAdoptionPublisher((serviceLabel) =>
      publishHostStartAdoption(
        capability,
        contenderOptions,
        serviceLabel,
        origin,
      ),
    );
  }
  await requireCliUpdateMutationCapability(capability, contenderOptions);
  return commitHostInstallSource({
    ...options,
    verifyMutationCapability: verify,
  });
}

/** Final-actuator facade for an OS-service registration. */
export async function installHostServiceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  controller: Pick<ServiceController, "install" | "hostStartAdoptionLabel">,
  options: InstallServiceOptions,
): Promise<void> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  const install = async (): Promise<void> => {
    await requireCliUpdateMutationCapability(capability, contenderOptions);
    await controller.install(options);
  };
  // `systemctl enable --now` starts nothing for a unit that is running, so a
  // grant published for it has nobody to acknowledge it, and it would hold off
  // the running supervisor's own relaunches. Linux only: a macOS install
  // reloads the job, and a Windows install decides for itself whether anything
  // will start (`withdrawServiceSpawnEdge`).
  const joinsRunningService = process.platform === "linux";
  await withServiceMutationAuthority(verify, async () => {
    if (
      joinsRunningService &&
      (await findLiveServiceSupervisor(options.label.environment)) !== null
    ) {
      await assertTeamCustodyFloor(capability.hostHomeDir, "installed");
      await install();
      return;
    }
    await runWithHostStartAdoption(
      capability,
      contenderOptions,
      origin,
      controller,
      options.label,
      install,
      undefined,
      joinsRunningService,
    );
  });
}

/**
 * Final-actuator facade for a definition-only refresh (`host service
 * refresh`, and the lifecycle mode change that runs it). Unlike
 * {@link installHostServiceWithAttempt} there is no host-start adoption: a
 * refresh starts nothing, so it publishes no grant and waits for no spawn.
 * The authority scope is what every platform write re-checks.
 */
export async function refreshHostServiceDefinitionWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  refresher: Pick<ServiceDefinitionRefresher, "refresh">,
  label: ServiceLabel,
): Promise<ServiceDefinitionRefresh> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  return withServiceMutationAuthority(verify, () => refresher.refresh(label));
}

/** Final-actuator facade for an OS-service deregistration/bootout. */
export async function uninstallHostServiceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  controller: Pick<ServiceController, "uninstall">,
  options: UninstallServiceOptions,
): Promise<void> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  await withServiceMutationAuthority(verify, () =>
    controller.uninstall(options),
  );
}

/** A forced removal targets only the originally identified process. */
export async function forceStopRemovalTarget(
  label: ServiceLabel,
  target: HostTeardownProcess,
  verify: () => Promise<void>,
): Promise<void> {
  await verify();
  if (process.platform === "win32") {
    await forceWindowsRemovalTarget(
      label,
      target.pid,
      target.startIdentity,
      verify,
    );
  } else if (!(await forceStopExactTeardownProcess(target, verify))) {
    throw incompleteTeardownEvidence();
  }
}

/** Stops the host for a removal. A host with anything open refuses. */
export async function stopHostForRemoval(
  verify: () => Promise<void>,
  environment: Environment,
  expectedHost: RestartTargetHost,
  beforeCommit: BeforeCooperativeCommit,
): Promise<CooperativeShutdownOutcome> {
  return withServiceMutationAuthority(verify, () =>
    requestRemovalShutdown(environment, expectedHost, beforeCommit),
  );
}

/**
 * Whether a stop must first find the host idle.
 *
 * - `if-idle` - probe `assertHostIdleForStop` immediately before the
 *   controller's stop, inside the caller's lock and after the capability is
 *   re-proved; busy (or unprovably idle) throws `E_HOST_BUSY` with nothing
 *   touched, not even the stop intent (`withStopIntent` announces inside
 *   `controller.stop`). A plain stop delegates the claim and any fallback
 *   to the platform adapter.
 * - `unconditional` - today's stop, unchanged.
 */
export type HostStopBusyGate = "if-idle" | "unconditional";

/** Final-actuator facade for a stop or force-stop. */
export async function stopHostServiceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  controller: Pick<ServiceController, "stop">,
  label: ServiceLabel,
  options: StopServiceOptions,
  busyGate: HostStopBusyGate,
): Promise<void> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  await withServiceMutationAuthority(verify, async () => {
    if (busyGate === "if-idle") {
      await assertHostIdleForStop(label.environment);
    }
    reportBoundedWait("stopping the host service");
    await controller.stop(label, options);
  });
}

interface ParkFence {
  readonly advance: (verifyPublication: () => Promise<void>) => Promise<void>;
  readonly refuseUnguardedStop: () => Error;
}

async function captureParkFence(
  capability: UpdateMutationCapability,
  options: WithCliUpdateContenderOptions,
  restartAfterIncompleteStop: boolean,
): Promise<ParkFence | null> {
  const state = await readUpdateAttemptRecord(capability.hostHomeDir);
  if (
    state.kind === "absent" ||
    (state.kind === "valid" && !isParkedPhase(state.value.phase))
  ) {
    return null;
  }
  if (state.kind !== "valid") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      message:
        "host update attempt state cannot be verified; refusing a competing mutation",
      details: { reason: options.reason, recordKind: state.kind },
      exitCode: 1,
    });
  }
  const expected = attemptIdentityOf(state.value);
  return {
    refuseUnguardedStop: () =>
      nonterminalCliAttemptError(options.reason, "refuse", state.value),
    advance: async (verifyPublication) => {
      await requireCliUpdateMutationCapability(capability, options);
      await verifyPublication();
      const result = await advanceParkSequenceWithCapability(
        capability,
        expected,
      ).catch(() => {
        throw parkFenceIncomplete(restartAfterIncompleteStop);
      });
      if (result.kind !== "advanced") {
        throw parkFenceIncomplete(restartAfterIncompleteStop);
      }
    },
  };
}

function parkFenceIncomplete(restart: boolean): Error {
  if (restart) return earlierTeardownEvidenceUnavailable();
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message:
      "Could not finish pausing the pending host update. Retry the command.",
    details: null,
    exitCode: 1,
  });
}

async function verifyTeardownPublication(
  environment: Environment,
  checked: HostPidMetadataEvidence,
  hostHome: string,
  verify: () => Promise<void>,
  incomplete: () => Error,
): Promise<void> {
  const current = await readHostPidMetadataEvidence(environment);
  if (
    current.kind === "unreadable" ||
    (current.kind === "read" &&
      (checked.kind !== "read" ||
        !samePublishedHostProcess(checked.metadata, current.metadata)))
  ) {
    if (current.kind === "read") {
      await rememberTeardownSuccessor(
        environment,
        hostHome,
        {
          pid: current.metadata.pid,
          startIdentity: current.metadata.processStartIdentity,
        },
        verify,
      );
    }
    throw incomplete();
  }
}

/** A successful stop must fence older continuations before its lock releases. */
export async function withParkPreservingServiceTeardown(
  capability: UpdateMutationCapability,
  options: WithCliUpdateContenderOptions,
  label: ServiceLabel,
  operation: "stop" | "disable",
  leaveForegroundRun: ForegroundHostRun | null,
  busyGate: HostStopBusyGate,
  force: boolean,
  teardown: () => Promise<void>,
): Promise<void> {
  const completeParkFence = await captureParkFence(
    capability,
    options,
    operation === "stop",
  );
  if (busyGate === "if-idle") await assertHostIdleForStop(label.environment);
  if (completeParkFence === null) return teardown();

  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, options);
  const hostHome = capability.hostHomeDir;
  try {
    await readHostTeardownProcesses(hostHome);
    const before = await readHostPidMetadataEvidence(label.environment);
    const supervisor = await readSupervisorRecordProvingAbsence(
      hostHomeDir(label.environment),
    );
    const guarded = operation === "stop";
    if (
      guarded &&
      (before.kind !== "read" || before.metadata.processStartIdentity === null)
    )
      throw completeParkFence.refuseUnguardedStop();
    if (
      before.kind === "unreadable" ||
      supervisor.kind === "unreadable" ||
      supervisor.kind === "invalid"
    ) {
      throw serviceTeardownIncomplete(label);
    }
    const addressed: HostTeardownProcess[] = [];
    if (
      before.kind === "read" &&
      before.metadata.pid !== leaveForegroundRun?.hostPid
    ) {
      const exact = await exactTeardownProcess(
        {
          pid: before.metadata.pid,
          startIdentity: before.metadata.processStartIdentity,
        },
        getPublishedProcessIdentityVerdict,
        incompleteTeardownEvidence,
      );
      if (exact !== null) addressed.push(exact);
    }
    if (
      supervisor.kind === "valid" &&
      supervisor.record.pid !== leaveForegroundRun?.supervisorPid
    ) {
      const exact = await exactTeardownProcess(
        supervisor.record,
        getPublishedProcessIdentityVerdict,
        incompleteTeardownEvidence,
      );
      if (exact !== null) addressed.push(exact);
    }
    const save = (): Promise<readonly HostTeardownProcess[]> =>
      rememberHostTeardownProcesses(hostHome, addressed, verify);
    let retained: readonly HostTeardownProcess[] = [];
    const apply = async (): Promise<void> => {
      retained = await save();
    };
    if (guarded && before.kind === "read") {
      await withGuardedHostStop(
        label.environment,
        before.metadata,
        completeParkFence.refuseUnguardedStop,
        apply,
        force,
        teardown,
      );
    } else {
      await apply();
      await teardown();
    }
    // A removed pid.json does not settle a previous or this invocation's stop.
    for (const addressedProcess of addressed) {
      const exit = await waitForPublishedProcessExit(
        getPublishedProcessIdentityVerdict,
        addressedProcess,
        () => reportBoundedWait("waiting for the host service to stop"),
        () => undefined,
      );
      if (exit !== "gone") {
        if (
          process.platform === "linux" &&
          operation === "stop" &&
          !force &&
          exit === "live" &&
          before.kind === "read" &&
          before.metadata.pid === addressedProcess.pid
        ) {
          throw linuxPlainStopFailure(label, "stop", {
            kind: "running",
            pid: addressedProcess.pid,
          });
        }
        throw serviceTeardownIncomplete(label);
      }
    }
    await requireRecordedTeardownExit(
      retained.filter(
        (process) =>
          !addressed.some(
            (current) =>
              current.pid === process.pid &&
              current.startIdentity === process.startIdentity,
          ),
      ),
      getPublishedProcessIdentityVerdict,
      incompleteTeardownEvidence,
    );
    if (!(await serviceTeardownSettled(label, operation))) {
      throw serviceTeardownIncomplete(label);
    }
    const after = await readHostPidMetadataEvidence(label.environment);
    if (
      after.kind === "unreadable" ||
      (after.kind === "read" &&
        !(
          before.kind === "read" &&
          before.metadata.pid === leaveForegroundRun?.hostPid &&
          before.metadata.pid === after.metadata.pid &&
          before.metadata.processStartIdentity ===
            after.metadata.processStartIdentity
        ) &&
        (await observePublishedProcess(
          getPublishedProcessIdentityVerdict,
          {
            pid: after.metadata.pid,
            startIdentity: after.metadata.processStartIdentity,
          },
          () => undefined,
        )) !== "gone")
    ) {
      if (after.kind === "read") {
        await rememberTeardownSuccessor(
          label.environment,
          hostHome,
          {
            pid: after.metadata.pid,
            startIdentity: after.metadata.processStartIdentity,
          },
          verify,
        );
      }
      throw serviceTeardownIncomplete(label);
    }
    const verifyPublication = (): Promise<void> =>
      verifyTeardownPublication(
        label.environment,
        after,
        hostHome,
        verify,
        () => serviceTeardownIncomplete(label),
      );
    await completeParkFence.advance(verifyPublication);
    await clearHostTeardownProcesses(hostHome, retained, verify);
  } catch (cause) {
    if (cause instanceof HostTeardownProcessEvidenceError) {
      throw earlierTeardownEvidenceUnavailable();
    }
    throw cause;
  }
}

export async function serviceTeardownSettled(
  label: ServiceLabel,
  operation: "stop" | "disable",
): Promise<boolean> {
  if (process.platform === "win32") {
    // Stop and uninstall already require a converged caller-scoped sweep.
    // On uninstall also establish that the tolerated task deletion took effect.
    return operation === "stop" || (await readWindowsServiceTaskAbsent(label));
  }
  if (process.platform === "darwin") {
    return macosServiceTeardownSettled(label, operation, null);
  }
  return linuxServiceTeardownSettled(label, operation, null);
}

function serviceTeardownIncomplete(label: ServiceLabel): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: HOST_STOP_NOT_CONFIRMED_MESSAGE,
    details: { label: label.id },
    exitCode: 1,
  });
}

export async function restartHostServiceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  controller: Pick<ServiceController, "restart" | "hostStartAdoptionLabel">,
  label: ServiceLabel,
): Promise<void> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  await withServiceMutationAuthority(verify, async () => {
    await runWithHostStartAdoption(
      capability,
      contenderOptions,
      origin,
      controller,
      label,
      async () => {
        await requireCliUpdateMutationCapability(capability, contenderOptions);
        await controller.restart(label);
      },
      undefined,
      false,
    );
  });
}

/**
 * What a service start did.
 *
 * - `started` - a host-start adoption proof was published and the service
 *   manager was asked to start the service.
 * - `supervisor-relaunching` - the service's own supervisor is alive, so the
 *   host is down only between its relaunches: nothing was published and
 *   nothing started (`host/service-supervisor-relaunch.ts`). The caller waits
 *   for that relaunch OUTSIDE its lock, or reports it; it must not escalate.
 */
export type { ServiceStartOutcome } from "../service/start-confirmation";

/**
 * Final-actuator facade for a service start.
 *
 * The one place every service start passes through - `host ensure` (and the
 * desktop's ensure through it), `host service start`, and the post-swap start
 * of `cli finalize-upgrade` - so the one place that asks first whether the
 * service's supervisor is still alive. A start then could never be consumed:
 * the service manager starts nothing for a running service, and the pending
 * proof it left made the supervisor refuse its own relaunches
 * (the crash-relaunch race with `host ensure`). A start after an update or restart stop finds
 * no live supervisor - that stop ended it and it removed its records - and
 * takes the ordinary path.
 *
 * A start whose proof no supervisor acknowledged is retried ONCE, when a
 * positive read says nothing is running (`afterUnacknowledgedStart`).
 */
export async function startHostServiceWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  controller: Pick<
    ServiceController,
    "start" | "relaunchRegistration" | "hostStartAdoptionLabel"
  > &
    Partial<Pick<WindowsServiceController, "startForWindowsRecovery">> & {
      readonly canRunWindowsRecovery?: () => boolean;
    },
  label: ServiceLabel,
  onAcknowledged: ((supervisorPid: number) => void) | undefined,
): Promise<ServiceStartOutcome> {
  const supervisor = await findLiveServiceSupervisor(label.environment);
  if (supervisor !== null) {
    return {
      kind: "supervisor-relaunching",
      supervisorPid: supervisor.supervisorPid,
    };
  }
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  // Each call publishes a fresh proof: `runWithHostStartAdoption` mints a new
  // nonce at the spawn edge, and the lease cancels its own on the way out.
  const startOnce = (): Promise<void> =>
    withServiceMutationAuthority(verify, () =>
      runWithHostStartAdoption(
        capability,
        contenderOptions,
        origin,
        controller,
        label,
        async () => {
          await requireCliUpdateMutationCapability(
            capability,
            contenderOptions,
          );
          if (onAcknowledged === undefined) {
            await controller.start(label, traycerDataRoot());
          } else if (controller.startForWindowsRecovery !== undefined) {
            await controller.startForWindowsRecovery(
              label,
              controller.canRunWindowsRecovery,
            );
          } else {
            throw new Error(WINDOWS_RESTORE_UNCONFIRMED);
          }
        },
        onAcknowledged,
        false,
      ),
    );
  if (onAcknowledged === undefined) {
    return startRetryingUnacknowledged(
      capability,
      controller,
      label,
      startOnce,
      undefined,
    );
  }
  await startOnce();
  return { kind: "started" };
}

/**
 * `startOnce`, and once more when no supervisor acknowledged its proof and a
 * positive read says nothing is running (`afterUnacknowledgedStart`). Each
 * call of `startOnce` publishes its own proof.
 *
 * "No supervisor acknowledged" is `isUnacknowledgedSpawn`: the ack wait's own
 * timeout, or - Windows - the `/Run` whose spawn evidence never came, thrown
 * as the start's own failure after its lease waited the ack out in vain.
 *
 * Each start, the reads after a timed-out one, and each supervisor wait in
 * between is a bounded wait of its own, and reports as it begins: stacked,
 * they are the longest silence a restart had (bounded-wait-progress.ts).
 */
async function startRetryingUnacknowledged(
  capability: UpdateMutationCapability,
  controller: Pick<ServiceController, "relaunchRegistration">,
  label: ServiceLabel,
  startOnce: () => Promise<void>,
  shutdownMode: HostShutdownMode | undefined,
): Promise<ServiceStartOutcome> {
  try {
    reportBoundedWait("starting the host service");
    await startOnce();
  } catch (error) {
    if (!isUnacknowledgedSpawn(error)) throw error;
    reportBoundedWait("checking whether the host service started");
    const observation = await afterUnacknowledgedStart(
      capability,
      controller,
      label,
      shutdownMode,
    );
    if (
      error instanceof WindowsStartEvidenceTimeout &&
      observation.kind === "unknown"
    )
      error.retry = "withheld";
    return confirmStartOrRetry(
      observation,
      async () => {
        reportBoundedWait("starting the host service again");
        // Retried on a positive read that nothing runs, so a host published
        // after that read is not the first start's: a stop's confirmed host
        // holds this launch too (`service/stop-target.ts`).
        rearmStopTarget();
        try {
          await startOnce();
        } catch (retryError) {
          if (retryError instanceof WindowsStartEvidenceTimeout)
            retryError.retry = "retried";
          throw retryError;
        }
      },
      error,
    );
  }
  return { kind: "started" };
}

/**
 * What a start whose proof no supervisor acknowledged left behind, and so
 * whether to start once more.
 *
 * The race it exists for: a supervisor that parks under the lifecycle policy
 * consumes the proof one last time before it exits
 * (`admitSupervisorLifecycle`), and a start that published its proof AND
 * reached the service manager in the few milliseconds between that consume
 * and the exit was lost - the manager saw the service still running and
 * started nothing (`systemctl start` on an active unit, a plain `kickstart`,
 * `/Run` under IgnoreNew), and the parked supervisor exited without the
 * proof. Nothing is left running after that, so a second start - with a
 * fresh proof - is the one that brings the host up.
 *
 * Retried only on a POSITIVE read that nothing is running: the service is
 * registered, no host answers, no supervisor record names a live process, and
 * the host's pid record is absent or names a process that is provably gone.
 * That last read is the one every platform's `status` derives `running` from,
 * made here directly because a Desktop-owned macOS registration reports
 * `externally-managed` whether or not its host runs, and an unreadable record
 * is no evidence. Any read that fails keeps the timeout. A service another
 * start brought up meanwhile is not started again: a host answering its
 * recorded endpoint, or a live supervisor whose relaunch the caller waits for
 * exactly as it would before any start - when that relaunch is one the
 * standing record admits (`afterRefusedSupervisor` otherwise).
 */
async function afterUnacknowledgedStart(
  capability: UpdateMutationCapability,
  controller: Pick<ServiceController, "relaunchRegistration">,
  label: ServiceLabel,
  shutdownMode: HostShutdownMode | undefined,
): Promise<StartConfirmation> {
  try {
    if ((await controller.relaunchRegistration(label)).kind === "none") {
      return { kind: "unknown" };
    }
    if ((await findLiveIncumbentHost(label.environment)) !== null) {
      return { kind: "running" };
    }
    const supervisor = await findLiveServiceSupervisor(label.environment);
    if (supervisor !== null) {
      // The unacknowledged grant is gone. An update must release its attempt
      // lock before this supervisor can use ordinary admission. Carry the
      // start error out rather than waiting for readiness under that lock.
      if (shutdownMode === "require-cooperative") return { kind: "unknown" };
      const admitted = await supervisorRelaunchAdmitsStandingRecord(
        capability,
        () => readSupervisorRelaunchInstalledIdentity(label.environment),
      );
      if (!admitted) return await afterRefusedSupervisor(label);
      return {
        kind: "supervisor-relaunching",
        supervisorPid: supervisor.supervisorPid,
      };
    }
    return (await hostProcessProvablyGone(label))
      ? { kind: "stopped" }
      : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

/**
 * A live supervisor whose next relaunch the standing record refuses (a
 * restart admitted over `downloading`, say, under `recovery-maintenance`):
 * leaving the host to it leaves the host down, because that relaunch exits
 * with no host. Wait for it to leave instead, then read again.
 *
 * Waited out UNDER this caller's lock, unlike `waitForSupervisorRelaunch`'s
 * other callers, and deliberately: this supervisor is not going to bring the
 * host back, so there is nothing to hold off. Its relaunch contends for this
 * lock and gives up as `busy`, which a service launch reports with a
 * NON-zero exit (`host-start.ts`, `SERVICE_RELAUNCH_BUSY_EXIT_CODE`), within
 * its backoff plus `SUPERVISOR_ADMISSION_WAIT_MS` - where released it would
 * be refused and exit 0. Once it is gone the start this caller retries
 * publishes a fresh proof, which the next supervisor consumes before it
 * contends. Capped at `MAX_SUPERVISOR_RELAUNCH_WAITS` waits; one that never
 * leaves keeps the timeout.
 */
async function afterRefusedSupervisor(
  label: ServiceLabel,
): Promise<StartConfirmation> {
  for (let wait = 0; wait < MAX_SUPERVISOR_RELAUNCH_WAITS; wait += 1) {
    reportBoundedWait("waiting for the host service's supervisor to exit");
    const settled = await waitForSupervisorRelaunch(
      label.environment,
      defaultSupervisorRelaunchWaitDeps,
    );
    if (settled.kind === "host-ready") return { kind: "running" };
    if (settled.kind === "supervisor-gone") {
      return (await hostProcessProvablyGone(label))
        ? { kind: "stopped" }
        : { kind: "unknown" };
    }
  }
  return { kind: "unknown" };
}

async function hostProcessProvablyGone(label: ServiceLabel): Promise<boolean> {
  const evidence = await readHostPidMetadataEvidence(label.environment);
  switch (evidence.kind) {
    case "absent":
      return true;
    case "unreadable":
      return false;
    case "read":
      return publishedHostProcessGone(evidence.metadata);
  }
}

/**
 * Final-actuator facade for the first half of a controlled restart.
 *
 * `onAuthorityVerified` runs once the mutation-capability check has passed
 * and immediately before the actuator is asked to stop the host - the last
 * point at which THIS facade can still prove nothing was touched. A caller
 * that keys "have I begun to disturb the host?" on this facade (the `host
 * update` activation arm's progress-marker rule) marks the boundary here
 * rather than around the call: a capability check that fails has touched
 * nothing, and a failure reported from before the boundary must be treated
 * as one. `null` when the caller keeps no such boundary.
 *
 * The boundary is the facade's, not the actuator's. Past it the controller
 * still runs checks of its own before its first mutating command: the stop
 * intent is announced first (`HOST_STOP_INTENT_UNWRITABLE` on `--force` or
 * win32 when the host home cannot be written), and every platform controller
 * re-verifies the same authority in front of EACH command it issues. A
 * refusal from either lands after the boundary and is reported as a
 * disruption even though the host is untouched. Both are narrow - the first
 * needs the host home unwritable, the second needs the authority lost in the
 * gap between two consecutive checks - and the caller's rule accepts them.
 */
export async function stopHostForRestartWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  controller: Pick<ServiceController, "stopForRestart">,
  label: ServiceLabel,
  options: StopServiceOptions,
  onAuthorityVerified: (() => void | Promise<void>) | null,
): Promise<RestartStop> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  return withServiceMutationAuthority(verify, async () => {
    await assertTeamCustodyFloor(capability.hostHomeDir, "installed");
    const notified = onAuthorityVerified?.();
    if (notified !== undefined) await notified;
    reportBoundedWait("stopping the host service for a restart");
    return controller.stopForRestart(label, options);
  });
}

/**
 * Final-actuator facade for the relaunch half of a controlled restart.
 *
 * A relaunch whose proof no supervisor acknowledged is relaunched once more,
 * exactly as a start is (`startRetryingUnacknowledged`): a plain
 * `systemctl start` or `kickstart` issued while a parking supervisor is still
 * exiting starts nothing. A live supervisor or an answering host found
 * instead is the ordinary relaunch this leg asked for. A strict update holds
 * its lock through runtime verification, so it can accept a host that already
 * answers but cannot wait for a supervisor after the spawn grant was lost.
 */
export async function relaunchHostAfterRestartWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  controller: Pick<
    ServiceController,
    "relaunchAfterRestart" | "relaunchRegistration" | "hostStartAdoptionLabel"
  >,
  label: ServiceLabel,
  stopped: RestartStop,
): Promise<ServiceStartOutcome> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  const relaunchOnce = (): Promise<void> =>
    withServiceMutationAuthority(verify, () =>
      runWithHostStartAdoption(
        capability,
        contenderOptions,
        origin,
        controller,
        label,
        async () => {
          await requireCliUpdateMutationCapability(
            capability,
            contenderOptions,
          );
          await controller.relaunchAfterRestart(label, stopped);
        },
        undefined,
        false,
      ),
    );
  return startRetryingUnacknowledged(
    capability,
    controller,
    label,
    relaunchOnce,
    stopped.shutdownMode,
  );
}

// `origin` is the one field every start facade above threads through to the
// proof it publishes (`host/lifecycle-origin.ts`): a command's own
// `--lifecycle-origin` for a start it asks for, `maintenance` for the relaunch
// legs of `host update` and `host restart`. It never decides whether the
// supervisor runs - a grant always runs - only what `host status` reports.
async function runWithHostStartAdoption(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  origin: HostStartOrigin,
  controller: Pick<ServiceController, "hostStartAdoptionLabel">,
  label: ServiceLabel,
  start: () => Promise<void>,
  onAcknowledged: ((supervisorPid: number) => void) | undefined,
  /** The service may already be running: see {@link spawnedOrAlreadyRunning}. */
  joinsRunningService: boolean,
): Promise<void> {
  // Resolving the effective service label and publishing the one-shot
  // adoption proof can both take long enough for a released or forged
  // capability to surface. This check covers the label read; the spawn edge
  // revalidates before and after publishing, so the service manager never
  // launches bytes selected by a stale caller after its outer authority scope
  // was established.
  await verifyServiceMutationAuthority();
  const serviceLabel = await controller.hostStartAdoptionLabel(label);
  // Registration can unload an existing job before its supervisor starts.
  // Check on every attempt, including starts retried after a missing ack.
  await assertTeamCustodyFloor(capability.hostHomeDir, "installed");
  // Published at the controller's first spawn edge, not here: see
  // `runWithLeaseAtServiceSpawnEdge`. A call that never reaches an edge
  // publishes no grant and waits for no child.
  await runWithLeaseAtServiceSpawnEdge(async () => {
    const lease = await publishHostStartAdoption(
      capability,
      contenderOptions,
      serviceLabel,
      origin,
    );
    if (joinsRunningService) {
      return {
        cancel: lease.cancel,
        waitForSpawn: () => spawnedOrAlreadyRunning(lease, label.environment),
      };
    }
    if (onAcknowledged === undefined) return lease;
    return {
      get hostSpawned() {
        return lease.hostSpawned === true;
      },
      cancel: lease.cancel,
      waitForSpawn: async () => {
        const supervisorPid = await lease.waitForSpawn();
        if (typeof supervisorPid === "number") onAcknowledged(supervisorPid);
        return supervisorPid;
      },
    };
  }, start);
}

/**
 * The lease's acknowledgement, or a service supervisor that turns out to be
 * running without the grant. A supervisor records itself only once it has
 * spawned its host, so one that was a moment ahead is not visible until after
 * the grant is published, and it will never acknowledge it.
 *
 * Unless it takes the grant for a relaunch in that same moment. Ending then
 * would release the capability it spawns under, and it would kill the host it
 * just started, so a grant that is no longer there to withdraw is waited for.
 */
async function spawnedOrAlreadyRunning(
  lease: PublishedHostStartAdoptionLease,
  environment: Environment,
): Promise<void> {
  const acknowledged = lease.waitForSpawn();
  const watch = { over: false };
  const runningWithoutGrant = async (): Promise<number | void> => {
    while (!watch.over) {
      const run = await readLiveSupervisorRun(environment);
      if (
        run !== null &&
        run !== "in-motion" &&
        run.admission === "unattended"
      ) {
        return (await lease.withdraw()) ? undefined : acknowledged;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, RUNNING_SUPERVISOR_POLL_MS);
      });
    }
  };
  try {
    await Promise.race([acknowledged, runningWithoutGrant()]);
  } finally {
    watch.over = true;
  }
}

const RUNNING_SUPERVISOR_POLL_MS = 250;

export async function takeoverDesktopRegistrationWithAttempt(
  capability: UpdateMutationCapability,
  contenderOptions: WithCliUpdateContenderOptions,
  controller: Pick<ServiceController, "takeoverDesktopRegistration">,
  label: ServiceLabel,
): Promise<DesktopRegistrationTakeover> {
  const verify = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  return withServiceMutationAuthority(verify, async () => {
    await assertTeamCustodyFloor(capability.hostHomeDir, "installed");
    return controller.takeoverDesktopRegistration(label);
  });
}

// Legacy-core facades keep raw service calls physically inside this actuator
// module. They exist only for pre-cutover command cores and test seams: all
// production contender paths above consume a live attempt capability. Naming
// them as legacy (rather than "without attempt") makes an unguarded escape
// impossible to introduce by accidentally importing a tempting bypass API.
export async function uninstallHostServiceLegacy(
  controller: Pick<ServiceController, "uninstall">,
  options: UninstallServiceOptions,
): Promise<void> {
  await controller.uninstall(options);
}

export async function stopHostServiceLegacy(
  controller: Pick<ServiceController, "stop">,
  label: ServiceLabel,
  options: StopServiceOptions,
): Promise<void> {
  await controller.stop(label, options);
}

export async function stopHostForRestartLegacy(
  controller: Pick<ServiceController, "stopForRestart">,
  label: ServiceLabel,
  options: StopServiceOptions,
): Promise<RestartStop> {
  return controller.stopForRestart(label, options);
}

export async function relaunchHostAfterRestartLegacy(
  controller: Pick<ServiceController, "relaunchAfterRestart">,
  label: ServiceLabel,
  stopped: RestartStop,
): Promise<void> {
  await controller.relaunchAfterRestart(label, stopped);
}

export async function startHostServiceLegacy(
  controller: Pick<ServiceController, "start">,
  label: ServiceLabel,
): Promise<void> {
  await controller.start(label, traycerDataRoot());
}

const NATIVE_DEREGISTRATION_REASONS = new Set([
  "host-controller-deregister",
  "host-controller-uninstall",
  "host-controller-remove",
]);

/**
 * Final-actuator facade for the supervisor's own lifecycle teardown
 * (`host/lifecycle-teardown.ts`): the lock it runs under and the platform
 * stop machinery it drives. The actuator re-proves the hold through the
 * `verify` it is handed before each destructive step.
 */
export function createLifecycleTeardownPlatform(): LifecycleTeardownPlatform {
  return {
    platform: process.platform,
    withLock: (environment, run) => {
      // ONE options value for acquisition and revalidation, as `host stop`
      // does. Its own admission: refused inside any active attempt, so the
      // teardown never interleaves with a swap, but admitted over a park the
      // next supervisor start can resume - judged with that start's own
      // install reader (`withCliLifecycleTeardownSegment`).
      const options: WithCliUpdateContenderOptions = {
        environment,
        reason: LIFECYCLE_TEARDOWN_OPERATION,
        waitMs: LIFECYCLE_TEARDOWN_LOCK_WAIT_MS,
        pollIntervalMs: 100,
        admission: LIFECYCLE_TEARDOWN_ADMISSION,
      };
      return withCliLifecycleTeardownSegment(options, async (capability) => {
        const finish = await captureParkFence(capability, options, false);
        const verify = (): Promise<void> =>
          requireCliUpdateMutationCapability(capability, options);
        const hostHome = capability.hostHomeDir;
        return run(
          verify,
          async (
            child,
            endedAfterGuardedStop,
            onGuardedStop,
            stopAndFinish,
          ) => {
            if (finish === null) return stopAndFinish(async () => {});
            await readHostTeardownProcesses(hostHome);
            const before = await readHostPidMetadataEvidence(environment);
            if (
              !endedAfterGuardedStop &&
              (before.kind !== "read" ||
                before.metadata.processStartIdentity === null)
            ) {
              throw finish.refuseUnguardedStop();
            }
            if (before.kind === "unreadable") {
              throw new HostTeardownProcessEvidenceError(
                "Could not read the addressed host process",
                null,
              );
            }
            const addressed: HostTeardownProcess[] = [];
            if (before.kind === "read") {
              const exact = await exactTeardownProcess(
                {
                  pid: before.metadata.pid,
                  startIdentity: before.metadata.processStartIdentity,
                },
                getPublishedProcessIdentityVerdict,
                incompleteTeardownEvidence,
              );
              if (exact !== null) addressed.push(exact);
            }
            if (
              child !== null &&
              !child.ended() &&
              addressed.every((process) => process.pid !== child.pid)
            ) {
              const exact = await exactTeardownProcess(
                {
                  pid: child.pid,
                  startIdentity: readProcessStartIdentity(child.pid),
                },
                getPublishedProcessIdentityVerdict,
                incompleteTeardownEvidence,
              );
              if (exact !== null) addressed.push(exact);
            }
            let retained: readonly HostTeardownProcess[] = [];
            const capture = async (): Promise<void> => {
              retained = await rememberHostTeardownProcesses(
                hostHome,
                addressed,
                verify,
              );
            };
            const complete = async (
              unconfirmed: HostPidMetadata | null,
            ): Promise<void> => {
              if (unconfirmed !== null) {
                await rememberTeardownSuccessor(
                  environment,
                  hostHome,
                  {
                    pid: unconfirmed.pid,
                    startIdentity: unconfirmed.processStartIdentity,
                  },
                  verify,
                );
                throw incompleteTeardownEvidence();
              }
              await requireRecordedTeardownExit(
                retained,
                getPublishedProcessIdentityVerdict,
                incompleteTeardownEvidence,
              );
              const after = await readHostPidMetadataEvidence(environment);
              if (after.kind === "unreadable")
                throw incompleteTeardownEvidence();
              if (
                after.kind === "read" &&
                (await observePublishedProcess(
                  getPublishedProcessIdentityVerdict,
                  {
                    pid: after.metadata.pid,
                    startIdentity: after.metadata.processStartIdentity,
                  },
                  () => undefined,
                )) !== "gone"
              ) {
                await rememberTeardownSuccessor(
                  environment,
                  hostHome,
                  {
                    pid: after.metadata.pid,
                    startIdentity: after.metadata.processStartIdentity,
                  },
                  verify,
                );
                throw incompleteTeardownEvidence();
              }
              const verifyPublication = (): Promise<void> =>
                verifyTeardownPublication(
                  environment,
                  after,
                  hostHome,
                  verify,
                  incompleteTeardownEvidence,
                );
              await finish.advance(verifyPublication);
              await clearHostTeardownProcesses(hostHome, retained, verify);
            };
            if (!endedAfterGuardedStop && before.kind === "read") {
              return withGuardedHostStop(
                environment,
                before.metadata,
                finish.refuseUnguardedStop,
                async () => {
                  await capture();
                  onGuardedStop();
                },
                false,
                () => stopAndFinish(complete),
              );
            }
            await capture();
            return stopAndFinish(complete);
          },
        );
      });
    },
    enclosingStop: async (environment) => {
      const intent = await readStopIntent(environment);
      if (
        intent === null ||
        intent.requestedByPid === process.pid ||
        !isStopIntentFresh(intent, Date.now())
      ) {
        return false;
      }
      const [cli, attempt] = await Promise.all([
        probeCliScopedFileLock(cliLockPath(environment)),
        probeCliScopedFileLock(updateAttemptLockPath(hostHomeDir(environment))),
      ]);
      const requestedAt = Date.parse(intent.requestedAt);
      if (
        cli.kind !== "held" ||
        attempt.kind !== "held" ||
        cli.liveness !== "alive-same" ||
        attempt.liveness !== "alive-same" ||
        cli.holder.pid !== intent.requestedByPid ||
        attempt.holder.pid !== intent.requestedByPid ||
        cli.holder.processStartIdentity === null ||
        cli.holder.processStartIdentity !==
          attempt.holder.processStartIdentity ||
        !(Date.parse(cli.holder.startedAt) <= requestedAt) ||
        !(Date.parse(attempt.holder.startedAt) <= requestedAt)
      ) {
        return false;
      }
      if (
        cli.holder.reason.startsWith("host-controller-") ||
        attempt.holder.reason.startsWith("host-controller-")
      ) {
        // Older native removals used the same lock reasons but wrote no
        // uninstall intent at the bootout edge.
        return (
          intent.reason === "uninstall" &&
          cli.holder.reason === attempt.holder.reason &&
          NATIVE_DEREGISTRATION_REASONS.has(cli.holder.reason)
        );
      }
      return true;
    },
    readPidMetadata: (environment) => readHostPidMetadata(environment),
    requestCooperativeShutdown: (environment, operation, intent) =>
      requestCooperativeShutdown(environment, operation, intent),
    forceStopPublishedHost: (environment, operation) =>
      forceStopHostProcessReporting(environment, operation, null),
    killHostTree: (environment, rootPid, verify) =>
      killSupervisedHostTree(environment, rootPid, verify, null, {
        now: epochMicrosNow,
      }),
    verifyPublishedInstance: (pid, startIdentity) =>
      getPublishedProcessIdentityVerdict(pid, startIdentity),
    removePidMetadataIfUnchanged: (environment, instance) =>
      removeHostPidMetadataIfUnchanged(environment, instance),
  };
}
