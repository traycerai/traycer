import {
  uninstallHost,
  type UninstallHostOptions,
  type UninstallHostResult,
} from "../installer";
import type { ILogger } from "../logger";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import type { CommandFn, CommandResult } from "../runner/runner";
import type { Environment } from "../runner/environment";
import type { ProgressInfo } from "../runner/output";
import {
  createServiceController,
  serviceLabelFor,
  type ServiceLabel,
  type ServiceState,
  type ServiceStatus,
  type StopServiceOptions,
  type UninstallServiceOptions,
} from "../service";
import {
  requireCliUpdateMutationCapability,
  withCliUpdateContender,
  type WithCliUpdateContenderOptions,
} from "../host/update-contender";
import {
  forceStopRecordedTeardownProcesses,
  stopHostServiceWithAttempt,
  uninstallHostServiceWithAttempt,
  serviceTeardownSettled,
} from "../host/update-mutation";
import {
  discardAttemptRecordWithCapability,
  isParkedPhase,
  readUpdateAttemptRecord,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import {
  clearHostTeardownProcesses,
  HostTeardownProcessEvidenceError,
  readHostTeardownProcesses,
  rememberHostTeardownProcesses,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import { readHostPidMetadataEvidence } from "../host/pid-metadata";
import { readSupervisorRecordProvingAbsence } from "../host/lifecycle-files";
import { removeAbandonedSupervisorLock } from "../host/supervisor-lock";
import { hostHomeDir } from "../store/paths";
import { isWindowsHostStopWorker } from "../host/windows-host-stop-handoff";
import {
  earlierTeardownEvidenceUnavailable,
  exactTeardownProcess,
  incompleteTeardownEvidence,
  rememberTeardownSuccessor,
  requireRecordedTeardownExit,
  TeardownSuccessorEvidenceError,
} from "../host/teardown-process-evidence";
import {
  readServiceRegistrationOwnership,
  serviceTaskLeftInPlaceWarning,
  type ServiceRegistrationWarning,
} from "../service/registration-owner";
import { refuseDesktopDisruptionOfForegroundRun } from "../host/foreground-host-run";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import {
  getPublishedProcessIdentityVerdict,
  type PublishedProcessIdentityVerdict,
} from "../store/process-identity";
import {
  observePublishedProcess,
  waitForPublishedProcessExit,
  type LivenessObservation,
  type PublishedProcess,
} from "../host/published-process-exit";

// `traycer host uninstall [--all]`:
//   default → cooperatively stop a running host, then remove the installed +
//             staged host bytes and the install record. The OS service stays
//             registered (it has no install left to launch until the next
//             `host install`, which is how a remove-then-reinstall is
//             expressed). A host is never left running from removed bytes: a
//             host that refuses the stop keeps its install, as under `--all`.
//   --all   → deregister the OS service first, then cooperatively stop the
//             host, then remove the bytes. Runtime
//             state (pid metadata, log) is NEVER purged here: a `host start`
//             supervisor outlives its child and keeps writing, and nothing
//             available from this side proves it has stopped. Reported
//             liveness comes from process identity, and after `--all` only a
//             positive probe yields an answer at all.
// User data under ~/.traycer/ (chats, sqlite, downloaded models, credentials)
// is never removed - there is no destructive "purge" path.
export interface HostUninstallArgs {
  readonly all: boolean;
  /**
   * `--force`: stop the host with the forced stop, which escalates to SIGKILL,
   * and remove the install even if it is still running. Without it a stop
   * that did not take effect keeps the install.
   */
  readonly force: boolean;
}

/** The command's own arguments: who asked, beside what to remove. */
export interface HostUninstallCommandArgs extends HostUninstallArgs {
  /**
   * `--lifecycle-origin`. `desktop` refuses an uninstall over a host a person
   * started in a terminal (`refuseDesktopDisruptionOfForegroundRun`); a
   * terminal's uninstall stops that host as `--all` always has.
   */
  readonly lifecycleOrigin: HostStartOrigin;
}

export interface RuntimePurgeStopController {
  stop(label: ServiceLabel, options: StopServiceOptions): Promise<void>;
}

export interface HostUninstallServiceController extends RuntimePurgeStopController {
  uninstall(options: UninstallServiceOptions): Promise<void>;
  status(label: ServiceLabel): Promise<ServiceStatus>;
}

export interface RunHostUninstallDeps {
  createServiceController(): HostUninstallServiceController;
  uninstallHost(options: UninstallHostOptions): Promise<UninstallHostResult>;
  /**
   * The host process this environment last published, read BEFORE the
   * teardown - because the teardown destroys it. On Windows the uninstall
   * removes pid metadata once its confirming process scan finds the slot
   * empty, so a probe that runs afterwards has nothing left to look at.
   */
  readPublishedHost(environment: Environment): Promise<PublishedProcess | null>;
  /**
   * Did THAT process exit? Compares the OS process against the start identity
   * pid.json published, so a recycled pid reads as gone rather than alive.
   *
   * Deliberately NOT `findLiveIncumbentHost`. That helper answers a different
   * question - "may I spawn?" - and is documented as biased toward `null`: a
   * missing pid.json, an invalid URL, or an unreachable endpoint all return
   * `null` so the supervisor spawns rather than leaving a machine hostless.
   * Reading `null` as "the process exited" would license the purge for a host
   * that is merely wedged, or whose metadata the teardown just deleted - the
   * same unsound inference as trusting a resolved `stop()`, one layer down.
   */
  probeProcessExited(
    pid: number,
    startIdentity: string | null,
  ): Promise<PublishedProcessIdentityVerdict>;
}

export interface RunHostUninstallContext {
  readonly environment: Environment;
  readonly logger: ILogger;
  progress(info: ProgressInfo): void;
}

interface StopServiceBeforeRuntimePurgeArgs {
  readonly environment: Environment;
  readonly label: ServiceLabel;
  readonly logger: ILogger;
}

interface UninstallTeardownReceiptAuthority {
  readonly hostHome: string;
  readonly forceRecordedProcesses: (
    processes: readonly HostTeardownProcess[],
  ) => Promise<void>;
}

export interface HostUninstallActuators {
  uninstall(
    controller: HostUninstallServiceController,
    options: UninstallServiceOptions,
  ): Promise<void>;
  stop(
    controller: RuntimePurgeStopController,
    label: ServiceLabel,
    options: StopServiceOptions,
  ): Promise<void>;
  readonly verifyMutationCapability: () => Promise<void>;
  /**
   * Drops the canonical attempt record through the live handle. `null` on the
   * legacy path, which has no capability to authorise a canonical write and
   * therefore leaves the record alone.
   */
  readonly discardAttemptRecord: (() => Promise<void>) | null;
}

// Did the stop CALL resolve? Necessary for the runtime purge but not
// sufficient - the caller pairs this with process-identity, registration and
// successor checks, because on Linux and Windows every teardown call tolerates
// its own failure and resolving proves nothing about the process. Service deregistration and install removal
// remain best-effort either way.
export async function stopServiceBeforeRuntimePurge(
  args: StopServiceBeforeRuntimePurgeArgs,
  stop: () => Promise<void>,
): Promise<boolean> {
  try {
    await stop();
    return true;
  } catch (err) {
    args.logger.warn("Host uninstall service stop failed; preserving runtime", {
      environment: args.environment,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export function buildHostUninstallCommand(
  args: HostUninstallCommandArgs,
): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    ctx.runtime.logger.info("Host uninstall command started", {
      environment: ctx.runtime.environment,
      all: args.all,
    });
    return withCliUpdateContender(
      {
        environment: ctx.runtime.environment,
        reason: "host-uninstall",
        waitMs: 30_000,
        pollIntervalMs: 100,
        admission: "host-uninstall-maintenance",
      },
      async (capability) => {
        // First under the lock, before the deregister, the stop and its
        // intent, and the byte removal: the desktop's Remove Traycer leaves a
        // host a person started in a terminal running and changes nothing.
        // Both forms stop a running host, so both ask.
        await refuseDesktopDisruptionOfForegroundRun(
          "host uninstall",
          ctx.runtime.environment,
          args.lifecycleOrigin,
        );
        return runHostUninstallWithAttempt(
          args,
          {
            environment: ctx.runtime.environment,
            logger: ctx.runtime.logger,
            progress: ctx.progress,
          },
          {
            createServiceController,
            uninstallHost,
            readPublishedHost: async (environment) => {
              // An unreadable record is not "nothing published": it throws, so
              // the read reports that it did not answer.
              const evidence = await readHostPidMetadataEvidence(environment);
              if (evidence.kind === "absent") return null;
              if (evidence.kind === "unreadable") {
                throw new Error(
                  `host pid metadata is unreadable: ${evidence.cause}`,
                );
              }
              return {
                pid: evidence.metadata.pid,
                startIdentity: evidence.metadata.processStartIdentity,
              };
            },
            probeProcessExited: getPublishedProcessIdentityVerdict,
          },
          capability,
        );
      },
    );
  };
}

export async function runHostUninstall(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  deps: RunHostUninstallDeps,
  actuators: HostUninstallActuators,
): Promise<CommandResult> {
  return runHostUninstallWithActuators(args, ctx, deps, actuators, null);
}

export async function runHostUninstallWithAttempt(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  deps: RunHostUninstallDeps,
  capability: UpdateMutationCapability,
): Promise<CommandResult> {
  const contenderOptions: WithCliUpdateContenderOptions = {
    environment: ctx.environment,
    // The maintenance lease creates the capability for the sudo CALLER's
    // canonical home while this process runs elevated. Revalidation must name
    // the same home, or every in-attempt verify resolves the elevated
    // process's own home and refuses with wrong-host-home.
    hostHomeDir: capability.hostHomeDir,
    reason: "host-uninstall",
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission: "host-uninstall-maintenance",
  };
  const verifyMutationCapability = (): Promise<void> =>
    requireCliUpdateMutationCapability(capability, contenderOptions);
  try {
    return await runHostUninstallWithActuators(
      args,
      ctx,
      deps,
      {
        uninstall: (controller, options) =>
          uninstallHostServiceWithAttempt(
            capability,
            contenderOptions,
            controller,
            options,
          ),
        stop: (controller, label, options) =>
          stopHostServiceWithAttempt(
            capability,
            contenderOptions,
            controller,
            label,
            options,
            "unconditional",
          ),
        verifyMutationCapability,
        discardAttemptRecord: async () => {
          const outcome = await discardAttemptRecordWithCapability(
            capability,
            capability.hostHomeDir,
          );
          if (outcome.kind !== "discarded") {
            throw new Error(
              `update attempt record discard was refused (${outcome.reason})`,
            );
          }
        },
      },
      {
        hostHome: capability.hostHomeDir,
        forceRecordedProcesses: (processes) =>
          forceStopRecordedTeardownProcesses(
            capability,
            contenderOptions,
            processes,
          ),
      },
    );
  } catch (cause) {
    if (cause instanceof TeardownSuccessorEvidenceError) {
      throw earlierTeardownEvidenceUnavailable();
    }
    if (cause instanceof HostTeardownProcessEvidenceError) {
      throw incompleteTeardownEvidence();
    }
    throw cause;
  }
}

function hostUninstallDidNotStop(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  liveness: LivenessObservation,
  serviceUninstalled: boolean,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    message: `host uninstall: the host did not stop, so its install was kept. If it is not responding, run ${args.all ? "'traycer host uninstall --all --force'" : "'traycer host uninstall --force'"} to stop it and remove the install (running terminal sessions and in-flight agent work will be killed).`,
    details: {
      environment: ctx.environment,
      hostStillRunning: liveness === "live" ? true : null,
      removedInstallDir: false,
      serviceDeregistrationRequested: serviceUninstalled,
    },
    exitCode: 1,
  });
}

async function runHostUninstallWithActuators(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  deps: RunHostUninstallDeps,
  actuators: HostUninstallActuators,
  receiptAuthority: UninstallTeardownReceiptAuthority | null,
): Promise<CommandResult> {
  let serviceUninstalled = false;
  let purgeChannelRuntime = false;
  let retainedAfterAll: ServiceStatus | null = null;
  let registrationClear = false;
  let verifyRemovalPublication: (() => Promise<void>) | null = null;
  // Captured FIRST, before anything is torn down. The teardown destroys this
  // evidence: on Windows `uninstallService` removes pid metadata once its
  // confirming process scan finds the slot empty, so a probe that runs
  // afterwards is guaranteed to find nothing and would read a surviving host
  // as gone.
  // Its outcome is kept, not only its host: a read that did not answer is no
  // evidence that nothing was published, so it keeps the install below even
  // when the boundary read later finds nothing.
  const entryRead = await readPublishedHostReadOutcome(deps, ctx);
  const published = entryRead.host;
  const receiptHome = receiptAuthority?.hostHome ?? null;
  let overPark = false;
  const unconfirmedStop = (observed: LivenessObservation): Error =>
    args.force
      ? incompleteTeardownEvidence()
      : hostUninstallDidNotStop(args, ctx, observed, serviceUninstalled);
  let retirement: {
    readonly home: string;
    readonly processes: readonly HostTeardownProcess[];
  } | null = null;
  if (receiptHome !== null) {
    const attempt = await readUpdateAttemptRecord(receiptHome);
    overPark = attempt.kind === "valid" && isParkedPhase(attempt.value.phase);
    if (overPark) {
      const prior = await readHostTeardownProcesses(receiptHome).catch(
        (cause: unknown) => {
          if (cause instanceof HostTeardownProcessEvidenceError) return null;
          throw cause;
        },
      );
      if (prior !== null) {
        if (!entryRead.answered) throw unconfirmedStop("unknown");
        const supervisor =
          await readSupervisorRecordProvingAbsence(receiptHome);
        if (supervisor.kind === "invalid" || supervisor.kind === "unreadable") {
          throw unconfirmedStop("unknown");
        }
        const addressed: HostTeardownProcess[] = [];
        if (published !== null) {
          const exact = await exactTeardownProcess(
            published,
            deps.probeProcessExited,
            () => unconfirmedStop("unknown"),
          );
          if (exact !== null) addressed.push(exact);
        }
        if (supervisor.kind === "valid") {
          const exact = await exactTeardownProcess(
            supervisor.record,
            deps.probeProcessExited,
            () => unconfirmedStop("unknown"),
          );
          if (exact !== null) addressed.push(exact);
        }
        retirement = {
          home: receiptHome,
          processes: await rememberHostTeardownProcesses(
            receiptHome,
            addressed,
            actuators.verifyMutationCapability,
          ),
        };
      }
    }
  }
  let liveness: LivenessObservation = "unknown";
  // Observed BEFORE anything is removed, on the default path: it is the only
  // way this command can say what it is about to leave behind. `--all` reads
  // its registration AFTER acting instead (see below), since what matters
  // there is what the teardown actually left.
  const retainedService = args.all
    ? null
    : await readServiceStateBestEffort(deps, ctx);
  // The default path stops a host only when one may be running: the record
  // could not be read, or it names a process not proven gone. With nothing
  // running it removes the bytes and nothing else, as it always has, so a
  // stale record cannot fail the removal on a stop with nothing to stop.
  const stopsHost =
    args.all ||
    !entryRead.answered ||
    (published !== null &&
      (await observeLiveness(deps, ctx, published)) !== "gone");
  if (stopsHost) {
    ctx.logger.warn(
      args.all
        ? "Host uninstall command will deregister service and stop the host"
        : "Host uninstall command will stop the host",
      {
        environment: ctx.environment,
      },
    );
    ctx.progress({
      stage: "service-stop",
      message: `stopping service for ${ctx.environment} environment`,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    const controller = deps.createServiceController();
    const label = serviceLabelFor(ctx.environment);
    const transferred = isWindowsHostStopWorker();
    if (args.all) {
      // Deregister BEFORE waiting for the process to exit. On macOS the
      // running job stays under launchd's `KeepAlive` supervision until
      // its registration is torn down (`uninstall` -> `launchctl
      // bootout`); stopping first and deregistering after leaves a
      // window where a non-clean SIGTERM exit gets treated as a
      // failed/crashed exit and launchd respawns the host before we
      // ever reach `uninstall`. Deregistering first removes that
      // supervision so no exit outcome can trigger a respawn.
      // `--all` stops the host itself next, whoever started it.
      await actuators.uninstall(controller, {
        label,
        leaveForegroundRun: null,
        ...(transferred && args.force ? { force: true } : {}),
      });
      serviceUninstalled = true;
      ctx.logger.info("Host uninstall service deregistered", {
        environment: ctx.environment,
        label: label.id,
      });
    }
    // Install removal stays best-effort, but runtime files are preserved
    // unless the process is confirmed GONE. A host that is still serving is
    // still writing its pid metadata and rotating its log.
    const stopArgs = {
      environment: ctx.environment,
      label,
      logger: ctx.logger,
    };
    // Kept so a refused stop can say WHY below: a host that declined
    // because it has work in progress is not one that stopped responding.
    let stopError: unknown = null;
    const stopResolved = await stopServiceBeforeRuntimePurge(
      stopArgs,
      async () => {
        try {
          await actuators.stop(controller, label, {
            stagedUpdate: false,
            force: args.force,
          });
        } catch (err) {
          stopError = err;
          throw err;
        }
      },
    );
    if (
      transferred &&
      !args.force &&
      stopError instanceof CliError &&
      stopError.code === CLI_ERROR_CODES.HOST_BUSY
    )
      throw stopError;
    // The resolved `stop()` is necessary but NOT sufficient - see
    // `findLiveHost`. Both halves are required: a stop that threw means the
    // host was never asked/consented to die, and a probe that still finds one
    // means the kill did not land. Only "asked, and nothing answers" earns the
    // purge that deletes pid metadata and rotates the active log.
    // Every process this decision observes, by identity, with what is known
    // of its exit. The install may go only once EACH is proven gone: a
    // verdict about one process never stands in for another's, so a dead
    // successor read at the boundary cannot clear a captured host that was
    // still running, or whose exit could not be established. A later probe
    // of the SAME process (same pid and start identity) replaces its earlier
    // verdict, since it is newer evidence about that process.
    const observed = new Map<string, LivenessObservation>();
    if (published !== null) {
      observed.set(
        publishedProcessKey(published),
        // A refused stop (a busy host) left it alive on purpose: nothing to wait for.
        stopResolved
          ? await observeLivenessUntilExit(deps, ctx, published)
          : await observeLiveness(deps, ctx, published),
      );
    }
    // Registration is verified too, for the same reason: on Linux the unit
    // file is removed even when `disable --now` timed out, and on Windows
    // `/Delete` tolerates failure. Ask the controller what is actually
    // registered now rather than inferring it from a resolved call. The
    // default path deregistered nothing and keeps its pre-removal read.
    if (args.all) {
      retainedAfterAll = await readServiceStateBestEffort(deps, ctx);
    }
    // Re-read at the PURGE BOUNDARY, after every probe above has had its
    // chance to take time. `published` describes the child we captured; this
    // asks whether anything is publishing NOW - a supervisor relaunch loop can
    // produce a successor while these probes are running.
    // A null host means either "nothing published" or "the record was
    // unreadable or malformed"; `answered` tells them apart. The second is not
    // evidence of absence, so it must not leave the captured child's `gone`
    // standing.
    const successorRead = await readPublishedHostReadOutcome(deps, ctx);
    const successor = successorRead.host;
    if (successor !== null) {
      // Identity-probe B rather than inheriting A's verdict. A successor
      // record is not proof of life either - it can be stale - so it gets the
      // same treatment A got, and is added beside A's verdict, not over it.
      observed.set(
        publishedProcessKey(successor),
        await observeLiveness(deps, ctx, successor),
      );
    }
    liveness = successorRead.answered
      ? foldObservedLiveness(observed.values())
      : "unknown";
    const guardedRemove = args.all && overPark;
    if (
      (guardedRemove || retirement !== null) &&
      (!successorRead.answered ||
        (successor !== null &&
          observed.get(publishedProcessKey(successor)) !== "gone"))
    ) {
      if (successor !== null && receiptHome !== null) {
        await rememberTeardownSuccessor(
          ctx.environment,
          receiptHome,
          successor,
          actuators.verifyMutationCapability,
        );
      }
      throw unconfirmedStop(liveness);
    }
    if (guardedRemove) {
      if (!(await serviceTeardownSettled(label, "disable"))) {
        throw incompleteTeardownEvidence();
      }
      const provedPublication =
        successor !== null && successor.startIdentity !== null
          ? publishedProcessKey(successor)
          : null;
      verifyRemovalPublication = async () => {
        const current = await readPublishedHostReadOutcome(deps, ctx);
        if (
          !current.answered ||
          (current.host !== null &&
            publishedProcessKey(current.host) !== provedPublication)
        ) {
          if (current.host !== null && receiptHome !== null) {
            await rememberTeardownSuccessor(
              ctx.environment,
              receiptHome,
              current.host,
              actuators.verifyMutationCapability,
            );
          }
          throw unconfirmedStop("unknown");
        }
      };
      registrationClear = true;
    } else {
      registrationClear = retainedAfterAll?.state === "not-installed";
    }
    // THE RUNTIME PURGE IS WITHHELD UNCONDITIONALLY, and that is a deliberate
    // retreat from what this command used to do.
    //
    // The purge deletes pid metadata and rotates the ACTIVE log, so it is only
    // safe when nothing can still be writing them. Proving the captured child
    // is dead does not prove that: `host start`'s supervisor deliberately
    // outlives its child - it finalises the exit, writes terminal and crash
    // markers into host.log, and only then consumes the stop intent and exits.
    // On Windows `schtasks /End` does not even signal it (host-start.ts
    // documents that it survives as an orphan), and every readback available
    // here is too weak to close the gap: Linux `not-installed` only means the
    // manifest this command just deleted is absent, and Windows maps EVERY
    // `/Query` failure - timeout and access denial included - to
    // `not-installed`.
    //
    // The honest instrument would be a backend-owned completion contract
    // ("unit/task/job stopped, no restart pending"), which is a
    // `ServiceController` change across three platforms and is tracked
    // separately. Until it exists, keeping the runtime costs a stale pid.json
    // for a dead process and an unrotated log - both harmless, and both
    // already the outcome of every unconfirmed stop today. Purging under a
    // live writer costs diagnostics for the failure the operator is most
    // likely to be investigating.
    purgeChannelRuntime = false;
    ctx.logger.info("Host uninstall preserved runtime state", {
      environment: ctx.environment,
      stopResolved,
      liveness,
      registrationClear,
      successorPublished: successor !== null,
      reason: "supervisor-quiescence-unproven",
    });
    // A stop that did not take effect keeps the install. A wedged host
    // ignores the stop request, and removing its install directory left it
    // running from deleted bytes, still holding the lifecycle lock and the
    // pid record, so every reinstall deferred to it and nothing could replace
    // it. The deregistration above stands; the bytes go once the host is
    // stopped, or now with `--force`.
    // An unreadable record at entry or at the boundary is no evidence the host
    // is gone (it may be mid-write by a live one), so it keeps the install as
    // well, and so does any published process whose exit could not be
    // established:
    // a probe that threw or could not tell is not a dead host. Only every
    // published process seen proven gone, or nothing published at all, lets
    // a stopped host uninstall.
    if (
      !args.force &&
      (!stopResolved ||
        liveness === "live" ||
        !entryRead.answered ||
        !successorRead.answered ||
        (observed.size > 0 && liveness !== "gone"))
    ) {
      ctx.logger.warn(
        "Host uninstall kept the install because the host did not stop",
        {
          environment: ctx.environment,
          stopResolved,
          liveness,
          publishedRecordReadable: entryRead.answered && successorRead.answered,
        },
      );
      // The host answered and declined: it is busy, not wedged. Its own
      // refusal names the work and the `--force` that would end it.
      if (
        stopError instanceof CliError &&
        stopError.code === CLI_ERROR_CODES.HOST_BUSY
      ) {
        throw stopError;
      }
      throw hostUninstallDidNotStop(args, ctx, liveness, serviceUninstalled);
    }
  }
  // The boundary re-read, on BOTH paths now: `published` describes the child
  // captured at entry; this asks what is publishing at the moment the bytes go.
  ctx.progress({
    stage: "uninstall",
    message: "removing installed host",
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  if (retirement !== null) {
    if (args.all && args.force && receiptAuthority !== null) {
      await receiptAuthority.forceRecordedProcesses(retirement.processes);
    }
    await requireRecordedTeardownExit(
      retirement.processes,
      deps.probeProcessExited,
      () => unconfirmedStop("unknown"),
    );
  }
  const verifyRemoval = async (): Promise<void> => {
    await actuators.verifyMutationCapability();
    // A publisher may have appeared during deregistration or the kernel
    // exit probes. Re-read last, at each destructive installer edge.
    if (verifyRemovalPublication !== null) await verifyRemovalPublication();
  };
  await verifyRemoval();
  const result = await deps.uninstallHost({
    environment: ctx.environment,
    purgeChannelRuntime,
    verifyMutationCapability: verifyRemoval,
    discardAttemptRecord: actuators.discardAttemptRecord,
  });
  if (retirement !== null) {
    await clearHostTeardownProcesses(
      retirement.home,
      retirement.processes,
      verifyRemoval,
    );
  }
  // The service is gone, so no later start would clear a killed supervisor's
  // lock. A supervisor still on its way out keeps its own and releases it.
  if (args.all) {
    await removeAbandonedSupervisorLock(hostHomeDir(ctx.environment));
  }
  if (!args.all) {
    // AFTER the removal, deliberately. The default path keeps the service
    // registered, so it or a foreground supervisor can publish a successor
    // while the install and staged directories are being deleted - and a read
    // taken before that would report the machine clean while the successor
    // serves the install just removed.
    const boundary = await readPublishedHostReadOutcome(deps, ctx);
    liveness = boundary.answered
      ? await observeLiveness(deps, ctx, boundary.host)
      : "unknown";
  }
  ctx.logger.info("Host uninstall command completed", {
    environment: ctx.environment,
    serviceUninstalled,
    removedInstallDir: result.removedInstallDir,
    removedStagedDir: result.removedStagedDir,
    purgedRuntime: result.purgedRuntime,
    hadInstallRecord: result.removedRecord !== null,
    retainedServiceState:
      (args.all ? retainedAfterAll : retainedService)?.state ?? null,
  });
  // Both fields report only what was OBSERVED. Neither is derived from a
  // backend call having resolved: on Linux and Windows every teardown call
  // tolerates failure, so a resolved `uninstall()`/`stop()` is not evidence
  // that the unit is gone or the process exited (see `findLiveHost`).
  //
  // `--all` reads both back from the platform after acting; the default path
  // reports its single pre-removal probe. Either probe failing yields null,
  // never a negative fact about something this command did not observe.
  const observedService = args.all ? retainedAfterAll : retainedService;
  // TRI-STATE, and the asymmetry is the point. A positive registration is a
  // real observation - `launchctl print` naming a loaded label, a systemd unit
  // reported active. A NEGATIVE one is not: Windows maps every
  // `schtasks /Query` failure to `not-installed`, Linux re-reads the manifest
  // this command just deleted, and macOS's `launchctl print` probe tolerates
  // non-zero while an unloaded SMAppService record is invisible to it. So
  // `not-installed` earns `null` (unverified), never `false`.
  const registrationRetained: boolean | null =
    observedService === null
      ? null
      : observedService.state === "not-installed"
        ? null
        : true;
  // NO platform can verify this today. macOS looked like the exception, but
  // `inspectLaunchdOwnership` tolerates non-zero too (a timeout collapses to
  // "not-loaded") and an unloaded SMAppService record is invisible to it -
  // which is exactly the record `uninstallService` warns may respawn at next
  // login on macOS <= 25. Linux re-reads the manifest this command deleted;
  // Windows maps every `/Query` failure to `not-installed`.
  //
  // So the legacy field keeps its REQUEST semantics - the deregistration was
  // performed and returned - documented rather than silently reinterpreted.
  // Narrowing it to a verified fact would have made Desktop's
  // `deregisteredService` projection permanently false, trading an overclaim
  // for a different wrong answer. The observed truth is the additive
  // `serviceRegistrationRetained` beside it, and the human copy is keyed on
  // THAT, so the prose never claims what the readback contradicts.
  const serviceRegistrationRetained = registrationRetained;
  // Liveness comes from PROCESS IDENTITY on both paths, never from
  // `ServiceStatus.state`. That field is about REGISTRATION: `busy-check.ts`
  // keys liveness off pid metadata instead, and `externally-managed` (the
  // Desktop-owned macOS label) deliberately folds in no run state at all and
  // reports no pid. Reading `state === "running"` therefore answered "false"
  // for a Desktop-managed host that was still serving - after this command had
  // just removed its bytes.
  // After `--all`, only a POSITIVE identity-current probe supports an answer.
  // `gone` there rests on a boundary metadata read that returns null for four
  // different reasons - a pre-publication successor, Windows having deleted
  // the metadata during its own teardown, an EACCES, or malformed JSON - none
  // of which is death. On the default path nothing was torn down, so `gone`
  // still means what it says.
  const hostStillRunning = args.all
    ? liveness === "live"
      ? true
      : null
    : liveness === "unknown"
      ? null
      : liveness === "live";
  // The service registration under this name is another user's: `--all`
  // never ended, deleted or emptied it (the ownership gate skipped all three)
  // and finished everything of this account's; the bare form never touches a
  // registration at all. Either way the removal SUCCEEDED, and this says what
  // it left in place and why.
  const serviceWarning = await readServiceTaskLeftInPlaceWarning(ctx);
  return {
    data: {
      removedRecord: result.removedRecord,
      removedInstallDir: result.removedInstallDir,
      removedStagedDir: result.removedStagedDir,
      // Request semantics, VETOED by a positive readback. Desktop's
      // `parseUninstallResult` projects this straight to
      // `deregisteredService`, whose contract is "actually accomplished", so a
      // readback that positively found the registration still there must not
      // be published as success. Unknown (`null`) keeps the request answer:
      // no platform can verify absence, and reporting failure for every
      // uninstall would be a different wrong answer. See the tri-state note on
      // `registrationRetained`. Vetoed too when the registration under this
      // name is another user's: the uninstall left it in place on purpose,
      // which is KNOWN non-removal, whatever the status probe reads.
      serviceUninstalled:
        serviceUninstalled &&
        registrationRetained !== true &&
        serviceWarning === null,
      deregisterRequested: serviceUninstalled,
      purgedRuntime: result.purgedRuntime,
      // What the machine is left holding, so an automated caller does not
      // have to infer the default path's end state from the absence of
      // `serviceUninstalled`. Both are `null` when the platform probe could
      // not answer - see the tri-state note above.
      serviceRegistrationRetained,
      retainedServiceState: observedService?.state ?? null,
      hostStillRunning,
      // Additive: a reader built before it sees the same success.
      serviceWarning,
    },
    human:
      serviceWarning === null
        ? humanSummary({
            removedVersion: result.removedRecord?.version ?? null,
            // The READBACK, not the request. Saying "deregistered OS service"
            // while the same result reports `serviceRegistrationRetained:
            // true` had the prose and the payload contradicting each other in
            // one breath, and an unanswerable probe must not count as
            // agreement either.
            deregisterRequested: serviceUninstalled,
            serviceRegistrationRetained,
            hostStillRunning,
          })
        : `${humanSummary({
            removedVersion: result.removedRecord?.version ?? null,
            // No deregistration of this account's happened to report.
            deregisterRequested: false,
            serviceRegistrationRetained,
            hostStillRunning,
          })}; ${serviceWarning.message}`,
    exitCode: 0,
  };
}

// Never fails the uninstall, like the other descriptive reads here: an
// ownership read that cannot answer drops the notice rather than turning a
// removal that happened into an error.
async function readServiceTaskLeftInPlaceWarning(
  ctx: RunHostUninstallContext,
): Promise<ServiceRegistrationWarning | null> {
  try {
    const ownership = await readServiceRegistrationOwnership(
      serviceLabelFor(ctx.environment),
      process.platform,
    );
    return ownership.kind === "not-owned"
      ? serviceTaskLeftInPlaceWarning(ownership.reason)
      : null;
  } catch (err) {
    ctx.logger.warn("Host uninstall could not read whose service task it is", {
      environment: ctx.environment,
      errorName: err instanceof Error ? err.name : "Error",
    });
    return null;
  }
}

/**
 * Distinguishes "nothing is published" from "the read did not answer" -
 * `readHostPidMetadata` collapses both to null, and only the first is evidence.
 */
async function readPublishedHostReadOutcome(
  deps: RunHostUninstallDeps,
  ctx: RunHostUninstallContext,
): Promise<{
  readonly answered: boolean;
  readonly host: PublishedProcess | null;
}> {
  try {
    return {
      answered: true,
      host: await deps.readPublishedHost(ctx.environment),
    };
  } catch (err) {
    ctx.logger.warn("Host uninstall could not read published host metadata", {
      environment: ctx.environment,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { answered: false, host: null };
  }
}

/** One published process: its pid and the start identity it was published with. */
function publishedProcessKey(host: PublishedProcess): string {
  return `${String(host.pid)} ${host.startIdentity ?? ""}`;
}

/**
 * The verdict for a set of processes: `live` if any still runs, `gone` only
 * when every one is proven gone, `unknown` otherwise - and `unknown` for an
 * empty set, since observing nothing is not evidence of an exit.
 */
function foldObservedLiveness(
  verdicts: Iterable<LivenessObservation>,
): LivenessObservation {
  let sawAny = false;
  let allGone = true;
  for (const verdict of verdicts) {
    if (verdict === "live") return "live";
    sawAny = true;
    if (verdict !== "gone") allGone = false;
  }
  return sawAny && allGone ? "gone" : "unknown";
}

/**
 * Is the process this environment published still alive? `"gone"` is the only
 * answer that licenses deleting another process's runtime files; the rules
 * that keep every other arm `"unknown"` live in `observePublishedProcess`.
 */
function observeLiveness(
  deps: RunHostUninstallDeps,
  ctx: RunHostUninstallContext,
  published: PublishedProcess | null,
): Promise<LivenessObservation> {
  return observePublishedProcess(
    deps.probeProcessExited,
    published,
    probeErrorLogger(ctx, published),
  );
}

/**
 * `observeLiveness` that waits for the captured host to finish exiting. The
 * stop cannot be trusted to have waited: on a job still on launchd's 5 s
 * `ExitTimeOut` the host outlives its SIGKILLed supervisor and has already
 * deleted `pid.json`, so this is the one place that still holds the pid
 * captured before the teardown. A persistent `unknown` keeps the install.
 */
function observeLivenessUntilExit(
  deps: RunHostUninstallDeps,
  ctx: RunHostUninstallContext,
  published: PublishedProcess,
): Promise<LivenessObservation> {
  return waitForPublishedProcessExit(
    deps.probeProcessExited,
    published,
    () => {
      ctx.progress({
        stage: "service-stop",
        message: `waiting for the ${ctx.environment} host to finish shutting down`,
        percent: null,
        bytes: null,
        totalBytes: null,
        workUnits: null,
      });
    },
    probeErrorLogger(ctx, published),
  );
}

function probeErrorLogger(
  ctx: RunHostUninstallContext,
  published: PublishedProcess | null,
): (err: unknown) => void {
  return (err) => {
    ctx.logger.warn("Host uninstall could not probe the published process", {
      environment: ctx.environment,
      pid: published === null ? null : published.pid,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  };
}

// Never fails the uninstall: this read exists to DESCRIBE the end state, and
// a platform probe that cannot answer (launchctl missing, a systemd user
// manager that was never started) must not turn a working removal into an
// error. An unanswerable probe simply drops the extra disclosure.
async function readServiceStateBestEffort(
  deps: RunHostUninstallDeps,
  ctx: RunHostUninstallContext,
): Promise<ServiceStatus | null> {
  try {
    return await deps
      .createServiceController()
      .status(serviceLabelFor(ctx.environment));
  } catch (err) {
    ctx.logger.warn("Host uninstall could not read the OS service state", {
      environment: ctx.environment,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function humanSummary(args: {
  readonly removedVersion: string | null;
  /** The deregistration was requested at all (i.e. this was `--all`). */
  readonly deregisterRequested: boolean;
  readonly serviceRegistrationRetained: boolean | null;
  readonly hostStillRunning: boolean | null;
}): string {
  const parts: string[] = [];
  if (args.removedVersion === null) {
    parts.push("host was not installed");
  } else {
    parts.push(`removed host ${args.removedVersion}`);
  }
  if (args.deregisterRequested) {
    parts.push(
      args.serviceRegistrationRetained === true
        ? "requested OS service deregistration, but it is still registered"
        : "requested OS service deregistration (no platform can verify removal - run 'traycer host service status' to check)",
    );
  }
  // Keyed on the liveness evidence, not on the purge - the purge is now always
  // withheld, so using it would warn on every clean teardown. What an operator
  // needs to know is whether anything is still serving.
  if (args.deregisterRequested) {
    if (args.hostStillRunning === true) {
      parts.push("the host is STILL RUNNING - run 'traycer host stop --force'");
    } else if (args.hostStillRunning === null) {
      parts.push(
        "could not confirm the host stopped - run 'traycer host status', then 'traycer host stop --force' if it is still up",
      );
    } else {
      parts.push("the host stopped");
    }
    // Deliberately says what THIS command did, not what the machine now
    // holds. Windows' own teardown removes pid metadata unconditionally after
    // kills that tolerate their own failure (`platforms/windows.ts`), so a
    // blanket "runtime was kept" is false there - and correcting that belongs
    // to the backend quiescence work, not to this summary.
    parts.push(
      "this command did not remove pid/log runtime (that is only safe once the supervisor is confirmed stopped)",
    );
  }
  // Keyed on the READBACK, so a deregistration whose backend call merely
  // resolved cannot print "deregistered" and "still registered" in one line.
  if (args.serviceRegistrationRetained === true) {
    parts.push(
      args.hostStillRunning === true
        ? "the OS service is still registered and the running host keeps serving until it exits, after which it cannot be started again - run 'traycer host uninstall --all' to stop and deregister it, or 'traycer host install' to reinstall"
        : "the OS service is still registered and has no install left to launch - run 'traycer host service uninstall' to deregister it, or 'traycer host install' to reinstall",
    );
  } else if (args.hostStillRunning === true && !args.deregisterRequested) {
    // Only on the default path: the `--all` arm above already said this, and
    // saying it twice read as two separate problems.
    parts.push(
      "a host is still running and keeps serving until it exits - run 'traycer host stop --force' to end it",
    );
  }
  return parts.join("; ");
}
