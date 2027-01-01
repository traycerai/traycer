import {
  removalRetry,
  macServiceChoice,
  serviceRecovery,
  isRemovalAdvice,
} from "@traycer-clients/shared/host-lifecycle/removal-messages";
import { readCrashRun, requestCrashExit } from "../host/crash-removal";
import { crashServiceRecovery } from "../service/removal-recovery";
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
  announceRemoval,
  canRequestCrashExit,
  removalSlotEmpty,
  createServiceController,
  serviceLabelFor,
  type ServiceLabel,
  type ServiceStatus,
  type UninstallServiceOptions,
} from "../service";
import {
  requireCliUpdateMutationCapability,
  withCliUpdateContender,
  type WithCliUpdateContenderOptions,
} from "../host/update-contender";
import {
  forceStopRemovalTarget,
  stopHostForRemoval,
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
import {
  readSupervisorRecordProvingAbsence,
  readSupervisorRunStateProvingAbsence,
} from "../host/lifecycle-files";
import { removeAbandonedSupervisorLock } from "../host/supervisor-lock";
import { hostHomeDir } from "../store/paths";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import { assertNotInsideHostUnit } from "../host/cgroup-relocation";
import { removalRecordsClear } from "../host/windows-restart-incumbent";
import { withStopTargetGuard } from "../service/stop-target";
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
import {
  findForegroundHostRun,
  hostRunUnconfirmedRefusal,
  refuseDesktopDisruptionOfForegroundRun,
} from "../host/foreground-host-run";
import { readLiveSupervisorRun } from "../host/live-supervisor-run";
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
//   --all   → after the cooperative stop, deregister the OS service and
//             remove the bytes. Runtime
//             state (pid metadata, log) is NEVER purged here: a `host start`
//             supervisor outlives its child and keeps writing, and nothing
//             available from this side proves it has stopped. Reported
//             liveness comes from process identity, and after `--all` only a
//             positive probe yields an answer at all.
// User data under ~/.traycer/ (chats, sqlite, downloaded models, credentials)
// is never removed - there is no destructive "purge" path.
export interface HostUninstallArgs {
  /** Desktop records removal only after the host accepts this stop. */
  readonly prepareRemoval?: boolean;
  /** An earlier stop must never authorize stopping a successor. */
  readonly requireStopped?: boolean;
  readonly all: boolean;
  /**
   * `--force`: end work in progress and stop the host with the forced stop,
   * which escalates to SIGKILL. The install still goes only once the host is
   * proven stopped.
   */
  readonly force: boolean;
}

/** The command's own arguments: who asked, beside what to remove. */
export interface HostUninstallCommandArgs extends HostUninstallArgs {
  readonly lifecycleOrigin: HostStartOrigin;
}

export interface HostUninstallServiceController {
  uninstall(options: UninstallServiceOptions): Promise<void>;
  status(label: ServiceLabel): Promise<ServiceStatus>;
}

export interface RunHostUninstallDeps {
  createServiceController(): HostUninstallServiceController;
  uninstallHost(options: UninstallHostOptions): Promise<UninstallHostResult>;
  /** The published process, or null only for a confirmed absence. */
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

export interface HostUninstallActuators {
  uninstall(
    controller: HostUninstallServiceController,
    options: UninstallServiceOptions,
  ): Promise<void>;
  readonly verifyMutationCapability: () => Promise<void>;
  /**
   * Drops the canonical attempt record through the live handle. `null` on the
   * legacy path, which has no capability to authorise a canonical write and
   * therefore leaves the record alone.
   */
  readonly discardAttemptRecord: (() => Promise<void>) | null;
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
        // A service command cannot stop a supervisor started in a terminal,
        // even when its child has not published a PID yet.
        if (
          process.platform === "linux" &&
          args.lifecycleOrigin === "terminal"
        ) {
          const run = await findForegroundHostRun(ctx.runtime.environment);
          if (run === "in-motion")
            throw hostRunUnconfirmedRefusal("host uninstall");
          if (run !== null)
            throw cliError({
              code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
              message:
                "The host was started in a terminal. Please stop it there with Ctrl-C, then try again.",
              details: {
                supervisorPid: run.supervisorPid,
                hostPid: run.hostPid,
              },
              exitCode: 1,
            });
        } else {
          await refuseDesktopDisruptionOfForegroundRun(
            "host uninstall",
            ctx.runtime.environment,
            args.lifecycleOrigin,
          );
        }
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
      capability.hostHomeDir,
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

function removalBlocked(message: string, recovery: boolean): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    message,
    details: recovery ? { removalAdvice: message } : null,
    exitCode: 1,
  });
}

function hostUninstallDidNotStop(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  liveness: LivenessObservation,
  serviceUninstalled: boolean,
  identifiedTarget: boolean,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    message: `host uninstall: the host did not stop, so its install was kept. ${
      process.platform === "linux" && !identifiedTarget
        ? "Try again from a terminal on this computer."
        : args.force
          ? "Retry the command."
          : `If it is not responding, run ${args.all ? "'traycer host uninstall --all --force'" : "'traycer host uninstall --force'"} to stop it and remove the install (running terminal sessions and in-flight agent work will be killed).`
    }`,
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
  receiptHome: string | null,
): Promise<CommandResult> {
  let started = false;
  try {
    return await removeCheckedHost(
      args,
      ctx,
      deps,
      actuators,
      receiptHome,
      () => {
        if (started) return;
        started = true;
        // A killed child has no final error envelope. Tell Desktop when a
        // refusal can no longer mean the installation was left alone.
        ctx.progress({
          stage: "removal-started",
          message: "Removing Traycer",
          percent: null,
          bytes: null,
          totalBytes: null,
          workUnits: null,
        });
      },
    );
  } catch (error) {
    if (!started) throw error;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      message: "Traycer removal incomplete. Try again.",
      details: {
        ...(error instanceof CliError ? error.details : null),
        environment: ctx.environment,
        serviceDeregistrationRequested: args.all,
        removalStarted: true,
      },
      exitCode: 1,
    });
  }
}

async function removeCheckedHost(
  args: HostUninstallArgs,
  ctx: RunHostUninstallContext,
  deps: RunHostUninstallDeps,
  actuators: HostUninstallActuators,
  receiptHome: string | null,
  onRemovalStarted: () => void,
): Promise<CommandResult> {
  let serviceUninstalled = false;
  let purgeChannelRuntime = false;
  let retainedAfterAll: ServiceStatus | null = null;
  let registrationClear = false;
  let verifyRemovalPublication: (() => Promise<void>) | null = null;
  // The host may delete its own publication during shutdown. A later
  // empty slot cannot establish which process was running at entry.
  const entryRead = await readPublishedHostReadOutcome(deps, ctx);
  const published = entryRead.host;
  let overPark = false;
  let identifiedTarget = false;
  const unconfirmedStop = (observed: LivenessObservation): Error => {
    if (args.force && observed === "unknown" && !serviceUninstalled) {
      return incompleteTeardownEvidence();
    }
    return hostUninstallDidNotStop(
      args,
      ctx,
      observed,
      serviceUninstalled,
      identifiedTarget,
    );
  };
  const ensureStopped = async (): Promise<void> => {
    const current = await readPublishedHostReadOutcome(deps, ctx);
    if (
      !current.answered ||
      (current.host !== null &&
        (await observeLiveness(deps, ctx, current.host)) !== "gone") ||
      !removalRecordsClear(ctx.environment)
    )
      throw unconfirmedStop("unknown");
  };
  if (args.requireStopped) await ensureStopped();
  if ((args.prepareRemoval || args.requireStopped) && args.force)
    throw unconfirmedStop("unknown");
  if (!entryRead.answered) throw unconfirmedStop("unknown");
  const state =
    published === null ? "gone" : await observeLiveness(deps, ctx, published);
  const crash =
    !args.requireStopped && state === "gone"
      ? await readCrashRun(ctx.environment)
      : null;
  if (crash !== null) {
    const recovery = async () =>
      removalBlocked(
        await crashServiceRecovery(
          ctx.environment,
          crash,
          args.all || !!args.prepareRemoval,
          !!args.prepareRemoval,
        ),
        true,
      );
    if (!crash.supported) throw await recovery();
    await assertNotInsideHostUnit();
    if (!(await canRequestCrashExit(ctx.environment, crash.pid)))
      throw unconfirmedStop("unknown");
    const outcome = await requestCrashExit(
      ctx.environment,
      crash,
      actuators.verifyMutationCapability,
      async () => {
        const current = await readPublishedHostReadOutcome(deps, ctx);
        return (
          current.answered &&
          (current.host === null ||
            (await observeLiveness(deps, ctx, current.host)) === "gone")
        );
      },
    );
    if (outcome === "stalled") throw await recovery();
    if (outcome !== "stopped") throw removalBlocked(removalRetry, true);
    await actuators.verifyMutationCapability();
  } else if (
    process.platform === "linux" &&
    state === "gone" &&
    !args.requireStopped &&
    !args.prepareRemoval
  ) {
    const run = await readLiveSupervisorRun(ctx.environment);
    if (run !== null && run !== "in-motion" && run.admission !== "foreground") {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message: args.all
          ? "The service is still running. Save work and warn everyone first. 'traycer host service uninstall' can end running work. Run it outside Traycer, then run 'traycer host uninstall --all'."
          : "The service is still running. Save work and warn everyone first. 'traycer host stop' can end running work. Run it outside Traycer, then run 'traycer host uninstall'.",
        details: null,
        exitCode: 1,
      });
    }
  }
  if (published !== null) {
    if (
      state === "unknown" ||
      (state === "live" &&
        (args.requireStopped ||
          !isProcessStartIdentity(published.startIdentity)))
    )
      throw unconfirmedStop("unknown");
    if (state === "live" && isProcessStartIdentity(published.startIdentity)) {
      const supervisor = await readSupervisorRecordProvingAbsence(
        receiptHome ?? hostHomeDir(ctx.environment),
      );
      if (supervisor.kind === "invalid" || supervisor.kind === "unreadable")
        throw unconfirmedStop("unknown");
      const run = await readSupervisorRunStateProvingAbsence(ctx.environment);
      if (run.kind === "invalid" || run.kind === "unreadable")
        throw unconfirmedStop("unknown");
      if (
        run.kind === "valid" &&
        supervisor.kind === "valid" &&
        (supervisor.record.pid !== run.record.supervisorPid ||
          supervisor.record.startIdentity !==
            run.record.supervisorStartIdentity)
      )
        throw unconfirmedStop("unknown");
      const target = {
        pid: published.pid,
        startIdentity: published.startIdentity,
      };
      identifiedTarget = true;
      await assertNotInsideHostUnit();
      if (args.force) {
        await actuators.verifyMutationCapability();
        const undo = await announceRemoval(ctx.environment);
        try {
          const current = await readPublishedHostReadOutcome(deps, ctx);
          if (
            !current.answered ||
            current.host === null ||
            publishedProcessKey(current.host) !== publishedProcessKey(published)
          )
            throw unconfirmedStop("unknown");
          await forceStopRemovalTarget(
            serviceLabelFor(ctx.environment),
            target,
            actuators.verifyMutationCapability,
          );
          if ((await observeLivenessUntilExit(deps, ctx, published)) !== "gone")
            throw unconfirmedStop("unknown");
        } catch (cause) {
          if ((await observeLiveness(deps, ctx, published)) === "live")
            await undo?.();
          throw cause;
        }
      } else {
        const outcome = await stopHostForRemoval(
          actuators.verifyMutationCapability,
          ctx.environment,
          target,
          () => announceRemoval(ctx.environment),
        );
        if (outcome.kind === "busy") {
          throw cliError({
            code: CLI_ERROR_CODES.HOST_BUSY,
            message: "Finish work and close terminals first.",
            details: null,
            exitCode: 1,
          });
        }
        if (
          outcome.kind !== "stopped" ||
          (await observeLiveness(deps, ctx, published)) !== "gone"
        )
          throw unconfirmedStop("unknown");
      }
      if (
        supervisor.kind === "valid" &&
        (await observeLivenessUntilExit(deps, ctx, supervisor.record)) !==
          "gone"
      )
        throw unconfirmedStop("unknown");
    }
  }
  // Force is consent to stop the identified process only. If it disappeared,
  // no manager call may transfer this consent to a different publisher.
  await ensureStopped();
  let recovery: string | null = null;
  if (
    !(await removalSlotEmpty(ctx.environment, {
      macScheduled: args.prepareRemoval
        ? serviceRecovery.settings.older
        : args.all
          ? serviceRecovery.full.older
          : macServiceChoice,
      explain: (message) => {
        recovery = message;
      },
    }))
  ) {
    if (recovery !== null)
      throw removalBlocked(recovery, isRemovalAdvice(recovery));
    throw unconfirmedStop("unknown");
  }
  if (args.prepareRemoval)
    return { data: { stopped: true }, human: null, exitCode: 0 };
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
    if (args.all) {
      const uninstall = () =>
        actuators.uninstall(controller, {
          label,
          leaveForegroundRun: null,
          onRemovalStarted,
          removalStopped: true,
          ...(args.force ? { force: true as const } : {}),
        });
      await ensureStopped();
      await withStopTargetGuard(ensureStopped, uninstall);
      serviceUninstalled = true;
      ctx.logger.info("Host uninstall service deregistered", {
        environment: ctx.environment,
        label: label.id,
      });
    }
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
        await observeLivenessUntilExit(deps, ctx, published),
      );
    }
    // A manager call can finish without removing the registration, for
    // example when another Windows account owns the scheduled task.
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
    // The purge deletes pid metadata and rotates the ACTIVE log, so it is only
    // safe when nothing can still be writing them. Proving the captured child
    // is dead does not prove that: `host start`'s supervisor deliberately
    // outlives its child - it finalises the exit, writes terminal and crash
    // markers into host.log, and only then consumes the stop intent and exits.
    // Neither a missing Linux manifest nor a Windows task query failure
    // establishes that the supervisor has finished writing.
    // Keep stale metadata and logs to avoid losing live diagnostics.
    purgeChannelRuntime = false;
    ctx.logger.info("Host uninstall preserved runtime state", {
      environment: ctx.environment,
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
    // stopped, including after an explicit forced stop.
    // An unreadable record at entry or at the boundary is no evidence the host
    // is gone (it may be mid-write by a live one), so it keeps the install as
    // well, and so does any published process whose exit could not be
    // established:
    // a probe that threw or could not tell is not a dead host. Only every
    // published process seen proven gone, or nothing published at all, lets
    // a stopped host uninstall.
    if (
      liveness === "live" ||
      !entryRead.answered ||
      !successorRead.answered ||
      (observed.size > 0 && liveness !== "gone")
    ) {
      ctx.logger.warn(
        "Host uninstall kept the install because the host did not stop",
        {
          environment: ctx.environment,
          liveness,
          publishedRecordReadable: entryRead.answered && successorRead.answered,
        },
      );
      throw unconfirmedStop(liveness);
    }
  }
  ctx.progress({
    stage: "uninstall",
    message: "removing installed host",
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  if (retirement !== null) {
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
    await ensureStopped();
    if (!(await removalSlotEmpty(ctx.environment, null)))
      throw unconfirmedStop("unknown");
  };
  await verifyRemoval();
  onRemovalStarted();
  const result = await deps.uninstallHost({
    environment: ctx.environment,
    purgeChannelRuntime,
    verifyMutationCapability: verifyRemoval,
    discardAttemptRecord: actuators.discardAttemptRecord,
  });
  if (!result.removedInstallDir || !result.removedStagedDir)
    throw unconfirmedStop("unknown");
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
  // Check registration after deregistration for `--all` and before removal
  // by default. A resolved teardown call cannot prove absence.
  const observedService = args.all ? retainedAfterAll : retainedService;
  // TRI-STATE. A status that names a registration is a real observation.
  // `not-installed` alone is not: it also stands for another account's task,
  // and on macOS and Linux for a manifest this command just deleted. Only the
  // service manager's own answer that the job is gone turns it into `false`.
  const serviceManagerClear =
    args.all &&
    observedService?.state === "not-installed" &&
    (await readServiceManagerClearBestEffort(ctx));
  // launchd cannot see a login item that is registered but not loaded, so on
  // macOS its answer alone stays `null`. The app, which removes that item
  // itself, reads `serviceManagerClear` beside its own proof.
  const serviceRegistrationRetained: boolean | null =
    observedService !== null && observedService.state !== "not-installed"
      ? true
      : serviceManagerClear && process.platform !== "darwin"
        ? false
        : null;
  // Liveness comes from PROCESS IDENTITY on both paths, never from
  // `ServiceStatus.state`. That field is about REGISTRATION: `busy-check.ts`
  // keys liveness off pid metadata instead, and `externally-managed` (the
  // Desktop-owned macOS label) deliberately folds in no run state at all and
  // reports no pid. Reading `state === "running"` therefore answered "false"
  // for a Desktop-managed host that was still serving - after this command had
  // just removed its bytes.
  // After `--all`, teardown may remove metadata or a successor may still
  // be starting. Report only confirmed liveness. The default path checks
  // again after removal and distinguishes unknown from gone.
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
  // A task just proven gone is nobody's: a second read could only fail and
  // warn about a task that is not there.
  const serviceWarning = serviceManagerClear
    ? null
    : await readServiceTaskLeftInPlaceWarning(ctx);
  return {
    data: {
      removedRecord: result.removedRecord,
      removedInstallDir: result.removedInstallDir,
      removedStagedDir: result.removedStagedDir,
      // Request semantics, VETOED by a positive readback. Desktop's
      // `parseUninstallResult` projects this straight to
      // `deregisteredService`, so a readback that positively found the
      // registration still there must not be published as success. Unknown
      // (`null`) keeps the request answer. Vetoed too when the registration
      // under this name is another user's: the uninstall left it in place on
      // purpose, which is KNOWN non-removal, whatever the status probe reads.
      serviceUninstalled:
        serviceUninstalled &&
        serviceRegistrationRetained !== true &&
        serviceWarning === null,
      deregisterRequested: serviceUninstalled,
      purgedRuntime: result.purgedRuntime,
      // What the machine is left holding, so an automated caller does not
      // have to infer the default path's end state from the absence of
      // `serviceUninstalled`. Both are `null` when the platform probe could
      // not answer - see the tri-state note above.
      serviceRegistrationRetained,
      serviceManagerClear,
      retainedServiceState: observedService?.state ?? null,
      hostStillRunning,
      // Additive: a reader built before it sees the same success.
      serviceWarning,
    },
    human:
      serviceWarning === null
        ? humanSummary({
            removedVersion: result.removedRecord?.version ?? null,
            // The READBACK, not the request. Saying "removed the OS service"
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

// Describes the end state like the read above, so a manager that cannot
// answer leaves the result unconfirmed and never fails the removal.
async function readServiceManagerClearBestEffort(
  ctx: RunHostUninstallContext,
): Promise<boolean> {
  try {
    return await serviceTeardownSettled(
      serviceLabelFor(ctx.environment),
      "disable",
    );
  } catch (err) {
    ctx.logger.warn("Host uninstall could not confirm the service is gone", {
      environment: ctx.environment,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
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
        : args.serviceRegistrationRetained === false
          ? "removed the OS service"
          : "requested OS service deregistration (could not confirm it is gone - run 'traycer host service status' to check)",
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
    // A host can remove its own pid record as it exits.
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
