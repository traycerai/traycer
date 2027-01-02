import { isStoreFormatFloorRefusal } from "../host/team-custody-floor";
import {
  credentialProvisionForResult,
  formatCredentialProvisionNote,
  maybeProvisionCredential,
} from "../host/install-auth";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import {
  createServiceController,
  serviceJobIdFor,
  serviceLabelFor,
  type ServiceLabel,
  type ServiceStatus,
} from "../service";
import {
  withCliAttemptMutation,
  withCliSupervisorRelaunchSegment,
} from "../host/update-contender";
import type { WithCliUpdateContenderOptions } from "../host/update-contender";
import {
  startHostServiceWithAttempt,
  type ServiceStartOutcome,
} from "../host/update-mutation";
import type { Environment } from "../runner/environment";
import { discardSupersededFinalizeStartFailures } from "../upgrade/finalize-helper";
import type { ILogger } from "../logger";
import { findLiveIncumbentHost } from "../host/incumbent-check";
import { refuseForegroundHostRun } from "../host/foreground-host-run";
import type { HostStartOrigin } from "../host/lifecycle-origin";

// `traycer host service start` - ask the OS service manager to start the
// already-registered host in the BACKGROUND and return.
//
// This is the public counterpart to `host stop`, and the answer to the verb
// `host start` does not provide: that command is the long-running foreground
// supervisor every registered service definition executes, so it blocks for
// the life of the host and cannot also mean "start it in the background".
// Renaming it is not available - launchd plists, systemd units and Windows
// Scheduled Tasks already on machines invoke a CLI slot that is replaced
// independently of the definition, so a definition written a year ago must
// keep working against today's binary (see `service/platforms/*`, and
// `host-lifecycle/identity.ts`, which ATTESTS a registration by its
// `host start` tail). Adding the missing action beside `service
// install/status/uninstall` is the change that costs no compatibility.
//
// Registration is a prerequisite, not something this command creates: a
// machine with no service registered is told to run `host service install`
// (which registers AND starts) rather than having one silently registered by
// a command that only promised to start it. That guidance is attached to a
// FAILED start rather than gating the attempt - see the status read below.
//
// The update-contender bridge for the same reason `host stop` rides it: a
// start must not land inside another actor's install/apply critical section
// and race the process that section is about to swap out, and the contender
// (which wraps cli-lock with attempt awareness) is the one arbitration layer
// every host-service mutator goes through - see
// clients/shared/__tests__/host-update-contender-architecture.test.ts.
/**
 * Is a host POSITIVELY serving right now?
 *
 * `findLiveIncumbentHost` is exactly the right instrument for this direction,
 * and using it here is not in tension with `host uninstall` refusing it: there
 * the question was "did the process DIE?", which its documented bias toward
 * `null` cannot answer. Here the question is "is one alive?", which is what it
 * positively establishes - something answers the recorded loopback endpoint,
 * and identity has not refuted it as a recycled-pid impostor.
 *
 * A bare identity verdict is NOT enough. `processStartIdentity` is nullable,
 * so an older live host's metadata yields `indeterminate` - and rejecting the
 * shortcut on that made `host service start` fail against a perfectly healthy
 * legacy host on Windows, where `MultipleInstancesPolicy=IgnoreNew` suppresses
 * the redundant `/Run` and `runTaskAndVerifyStart` then waits out its whole
 * verification timeout looking for spawn evidence that can never arrive.
 */
async function isHostPositivelyServing(
  environment: Environment,
): Promise<boolean> {
  try {
    return (await findLiveIncumbentHost(environment)) !== null;
  } catch {
    return false;
  }
}

/**
 * Never lets a descriptive probe decide the command's outcome - but does not
 * swallow it silently either: a status read that fails changes what this
 * command can SAY, and an operator debugging a confusing message needs to know
 * the probe is why.
 */
async function statusBestEffort(
  controller: { status(label: ServiceLabel): Promise<ServiceStatus> },
  label: ServiceLabel,
  logger: ILogger,
  phase: "pre-start" | "post-start",
): Promise<ServiceStatus | null> {
  try {
    return await controller.status(label);
  } catch (err) {
    logger.warn("Service start could not read the service status", {
      environment: label.environment,
      label: label.id,
      phase,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export interface ServiceStartArgs {
  /**
   * `--lifecycle-origin`, recorded in the adoption proof this start publishes
   * (`host/lifecycle-origin.ts`). It never decides whether the supervisor
   * runs; it shapes only the wording of the foreground-run refusal.
   */
  readonly lifecycleOrigin: HostStartOrigin;
}

export function buildServiceStartCommand(args: ServiceStartArgs): CommandFn {
  return (ctx) => runServiceStart(ctx, args);
}

async function runServiceStart(
  ctx: CommandContext,
  args: ServiceStartArgs,
): Promise<CommandResult> {
  ctx.runtime.logger.info("Service start command started", {
    environment: ctx.runtime.environment,
  });
  const environment = ctx.runtime.environment;
  const label = serviceLabelFor(environment);
  const controller = createServiceController();
  const contenderOptions: WithCliUpdateContenderOptions = {
    environment: ctx.runtime.environment,
    reason: "service-start",
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission: "supervisor-relaunch-maintenance",
  };
  // Admitted as the service's own supervisor relaunch is: this command's one
  // mutation IS that start. A standing update attempt parked for work, parked
  // on an activation of the installed generation, or interrupted in a phase
  // whose own next act is starting the host admits it, and every other
  // nonterminal record needs a separate recovery decision. Starting a
  // placed target requires a version match. Interrupted attempts can also
  // allow a start before placement or after a reboot during apply.
  let started = false;
  const result = await withCliSupervisorRelaunchSegment(
    contenderOptions,
    (capability, context) =>
      withCliAttemptMutation(capability, contenderOptions, async () => {
        // A host a person started in a terminal holds the slot: whatever the
        // service manager launched would find it as the incumbent and decline,
        // so nothing can start. Say that, first and for either origin, instead
        // of the misleading answers the status read and the start give over it
        // (on Windows, a start that waits out its verify timeout for spawn
        // evidence and fails). Admission has already run: an update attempt
        // this start's admission refuses never reaches this check, and one it
        // admits does.
        await refuseForegroundHostRun(
          "host service start",
          environment,
          args.lifecycleOrigin,
        );
        // Read INSIDE the lock: a registration observed before acquiring it
        // can be gone by the time the start runs.
        //
        // ADVISORY and BEST-EFFORT, not a gate. On Windows `statusService`
        // throws on any `schtasks /Query` failure that does not name a missing
        // task - a timeout, a transient access denial - and a Linux manifest
        // stat or a macOS `launchctl print` can simply fail. Neither may stop
        // the authoritative start attempt: that would leave a registered,
        // stopped host down because an INSPECTION failed. This read only
        // decides what to SAY.
        const before = await statusBestEffort(
          controller,
          label,
          ctx.runtime.logger,
          "pre-start",
        );
        // Already running: report it and touch NOTHING. The platform start is
        // skipped deliberately rather than relied on to no-op, because on
        // Windows it does not. The Scheduled Task is registered
        // `MultipleInstancesPolicy=IgnoreNew`, so `schtasks /Run` against a
        // live task is suppressed - and `runTaskAndVerifyStart` requires
        // POST-BASELINE spawn evidence before it will call the start a success.
        // Suppressed run plus no new evidence means it polls for the whole
        // verify timeout and then throws `E_SERVICE_CONTROL_FAILED`, so
        // "start an already-running host" would have been a slow hard failure
        // on Windows instead of the idempotent no-op this command advertises.
        // launchctl kickstart and `systemctl --user start` genuinely do no-op,
        // so returning early costs those platforms nothing and gives all three
        // one answer.
        //
        // `running` alone is not enough, twice over. It is derived from
        // `isProcessAlive(pid)` over pid metadata, so stale metadata naming a
        // RECYCLED pid reports a host that is not there - hence the positive
        // liveness confirmation. And even confirmed, it cannot attribute the
        // process to the service manager; the summary says so rather than
        // claiming the service was already running.
        const runningConfirmed =
          before?.state === "running" &&
          (await isHostPositivelyServing(environment));
        if (runningConfirmed) {
          ctx.runtime.logger.info(
            "Service start command found a running host",
            {
              environment: ctx.runtime.environment,
              label: label.id,
            },
          );
          return {
            data: startData(label, "running", before, true),
            human: humanHostAlreadyServing(before),
            exitCode: 0,
          };
        }

        if (context.activeAttempt !== null) {
          ctx.runtime.logger.info(
            "Service start command is starting the service beside a standing update attempt",
            {
              environment: ctx.runtime.environment,
              label: label.id,
              attemptId: context.activeAttempt.attemptId,
              phase: context.activeAttempt.phase,
            },
          );
        }
        ctx.progress({
          stage: "start",
          message: `starting service '${label.id}'`,
          percent: null,
          bytes: null,
          totalBytes: null,
          workUnits: null,
        });
        // `externally-managed` (macOS, Desktop's SMAppService registration owns
        // the label) is deliberately NOT refused: a registration exists, the
        // user asked for the host to be running, and the macOS backend already
        // redirects the start to the agent label that launchd can actually
        // start. Refusing here would leave the one platform where Desktop is
        // the common setup without a background start.
        const startedAt = Date.now();
        let outcome: ServiceStartOutcome;
        try {
          outcome = await startHostServiceWithAttempt(
            capability,
            contenderOptions,
            args.lifecycleOrigin,
            controller,
            label,
            undefined,
          );
        } catch (cause) {
          if (isStoreFormatFloorRefusal(cause)) throw cause;
          // The start failed AND the earlier read said nothing was registered:
          // that combination is what "you have no service" actually looks like,
          // so attach the actionable guidance here rather than refusing up
          // front on a read that cannot be trusted to mean it.
          if (before?.state === "not-installed") {
            throw cliError({
              code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
              message: `host service start: could not start the service, and no OS service appears to be registered for environment=${ctx.runtime.environment}; run 'traycer host service install' to register and start it, or 'traycer host ensure' to install the host as well (start failed: ${cause instanceof Error ? cause.message : String(cause)})`,
              details: {
                environment: ctx.runtime.environment,
                label: label.id,
              },
              exitCode: 1,
            });
          }
          throw cause;
        }
        // The service IS running - its supervisor is, between two relaunches
        // of a host that died - so the service manager would start nothing,
        // and a start published over it used to stall that relaunch. The
        // request is already satisfied by the supervisor; this command
        // promises an accepted request, not readiness, so it says what it
        // found and returns.
        if (outcome.kind === "supervisor-relaunching") {
          ctx.runtime.logger.info(
            "Service start command found the service's supervisor relaunching the host",
            {
              environment: ctx.runtime.environment,
              label: label.id,
              supervisorPid: outcome.supervisorPid,
            },
          );
          const jobId = await serviceJobIdFor(controller, label);
          return {
            data: {
              ...startData(label, before?.state ?? null, before, false),
              supervisorRelaunchingPid: outcome.supervisorPid,
            },
            human: `service '${jobId}' is already running: its supervisor (pid ${String(outcome.supervisorPid)}) is relaunching the host, so no start was requested; run 'traycer host status' to confirm the host came back`,
            exitCode: 0,
          };
        }
        started = true;
        if (process.platform === "win32")
          await discardSupersededFinalizeStartFailures(environment, startedAt);
        // Also best-effort: the start was ACCEPTED, and a descriptive readback
        // that fails afterwards must not turn that into a nonzero result. This
        // command promises an accepted request, not readiness.
        const after = await statusBestEffort(
          controller,
          label,
          ctx.runtime.logger,
          "post-start",
        );
        ctx.runtime.logger.info("Service start command completed", {
          environment: ctx.runtime.environment,
          label: label.id,
          priorState: before?.state ?? null,
          state: after?.state ?? null,
        });
        return {
          data: startData(label, before?.state ?? null, after, false),
          human: humanStartRequested(
            await serviceJobIdFor(controller, label),
            after,
          ),
          exitCode: 0,
        };
      }),
  );
  const credentialProvision = started
    ? await maybeProvisionCredential(ctx, "start", null)
    : null;
  const note = formatCredentialProvisionNote(credentialProvision);
  return {
    ...result,
    data: {
      ...result.data,
      credentialProvision: credentialProvisionForResult(credentialProvision),
    },
    human: note === null ? result.human : `${result.human}; ${note}`,
  };
}

function startData(
  label: ServiceLabel,
  priorState: ServiceStatus["state"] | null,
  observed: ServiceStatus | null,
  alreadyRunning: boolean,
): Record<string, unknown> {
  return {
    label: label.id,
    environment: label.environment,
    priorState,
    state: observed?.state ?? null,
    pid: observed?.pid ?? null,
    listenUrl: observed?.listenUrl ?? null,
    version: observed?.version ?? null,
    alreadyRunning,
  };
}

function humanHostAlreadyServing(observed: ServiceStatus | null): string {
  const pid = observed?.pid ?? null;
  // Deliberately says "a host", not "the service". Nothing here can attribute
  // the running process to the SERVICE MANAGER: Linux and Windows both derive
  // `running` from the environment's shared pid metadata plus
  // `isProcessAlive`, so a foreground `traycer host start` in another
  // terminal satisfies it while the registration sits inactive. Claiming the
  // service was already running there would report success for a background
  // start that never happened, and the host would disappear when that
  // terminal closed.
  return `a host is already serving this environment${pid === null ? "" : ` (pid ${pid})`}, so no start was requested. If you started it with 'traycer host start' in a terminal, the background service is NOT running - stop it, then run this again`;
}

function humanStartRequested(
  jobId: string,
  after: ServiceStatus | null,
): string {
  const pid = after?.pid ?? null;
  // "requested", not "started": every backend returns once the service
  // manager has ACCEPTED the launch, and a job that is registered but
  // unspawnable still reports success there. `host status` is the honest
  // readiness check, so point at it rather than overclaiming here.
  // "requested ... and a host is now serving", never "started the service".
  // The post-start readback has the same blind spot as the shortcut above:
  // Linux and Windows derive `running` from shared pid metadata, so it can be
  // observing a FOREGROUND host while this service's supervisor exited after
  // finding that incumbent. What is genuinely known is that the start was
  // accepted and that something is answering.
  return after?.state === "running"
    ? `requested start for service '${jobId}'; a host is now serving${pid === null ? "" : ` (pid ${pid})`}`
    : `requested start for service '${jobId}'; run 'traycer host status' to confirm the host came up`;
}
