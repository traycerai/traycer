import {
  requireCooperativeShutdown,
  updateShutdownDeferred,
} from "./required-cooperative-stop";
import { WINDOWS_EXACT_RUNNING_TASK_INSTANCES } from "./windows-task-instances";
import { withDataRootPaths } from "@traycer/protocol/config/data-root";
import { probeProcessLivenessAsync } from "@traycer/protocol/config/process-liveness";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { windowsSystemPath } from "../windows-system-path";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  isServiceMutationAuthorityError,
  verifyServiceMutationAuthority,
  withServiceMutationAuthority,
} from "../mutation-authority";
import { noteStopTargetProgress, runAtStopTargetEdge } from "../stop-target";
import { guardedHostStop } from "../guarded-host-stop";
import {
  CLI_INVOCATION_TXN_POLL_MS,
  CLI_INVOCATION_TXN_WAIT_MS,
  markRegistrationCommitted,
  runServiceRegistrationWithInvocationRecord,
} from "../cli-invocation-record";
import {
  atServiceInstallEdge,
  atServiceSpawnEdge,
  atServiceSpawnEdgeReporting,
  publishWindowsSuccessorSpawnGrant,
  refusedSpawnEdgeError,
  type RefusedSpawnEdgeReport,
  withdrawServiceSpawnEdge,
} from "../spawn-edge";
import {
  WINDOWS_ACCOUNT_SID_LOOKUP_TIMEOUT_MS,
  WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS,
} from "../spawn-edge-bounds";
import { createCliLogger, type ILogger, type LogValue } from "../../logger";
import { readCliManifest } from "../../manifest/cli-manifest";
import {
  isShutdownClaimAddressedProcessError,
  requestCooperativeShutdown,
  requestCooperativeShutdownReporting,
  requestCooperativeShutdownReportingWithCause,
  requestShutdownClaimReporting,
  requestShutdownClaimReportingWithCause,
  type ShutdownClaimOutcome,
} from "./desktop-agent-shutdown";
import {
  SHUTDOWN_CLAIM_MAX_TTL_MS,
  type ShutdownClaimIntent,
} from "@traycer/protocol/host/lifecycle/schemas";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import {
  HOST_CAPABILITY_HOST_START_ADOPTION_V2,
  HOST_CAPABILITY_SERVICE_LABEL,
} from "../../host/capabilities";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
  readHostPidMetadataEvidenceAt,
  removeHostPidMetadata,
} from "../../host/pid-metadata";
import {
  isWindowsHostStopWorker,
  type WindowsHostAncestry,
} from "../../host/windows-host-stop-handoff";
import {
  getPublishedProcessIdentityVerdict,
  type PublishedProcessIdentityVerdict,
} from "../../store/process-identity";
import {
  captureSpawnEvidenceBaseline,
  createSpawnEvidenceReader,
  sleep,
  type SpawnEvidenceBaseline,
  type SpawnEvidenceReader,
} from "../../host/spawn-evidence";
import {
  WINDOWS_KILL_CONVERGENCE_ROUNDS,
  WINDOWS_PROCESS_KILL_TIMEOUT_MS,
  WINDOWS_PROCESS_SCAN_TIMEOUT_MS,
  WINDOWS_SCHTASKS_END_TIMEOUT_MS,
  WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
  WINDOWS_SCHTASKS_RUN_TIMEOUT_MS,
  WINDOWS_START_SPAWN_POLL_MS,
  WINDOWS_START_SPAWN_VERIFY_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../../runner/errors";
import {
  predictServiceCliInvocation,
  resolveServiceCliInvocation,
  type CliInvocation,
} from "../cli-binary";
import { escapeXml, unescapeXml } from "../escape-xml";
import { serviceLabelFor, windowsTaskName, type ServiceLabel } from "../label";
import {
  PROCESS_TIMEOUT_KILL_GRACE_MS,
  ProcessRunError,
  runCommand,
  runCommandForBytes,
  type RunBytesResult,
  type RunResult,
} from "../process-runner";
import {
  isExplicitRegistrationRepair,
  reportServiceInstallKeptDisabled,
} from "../registration-repair";
import {
  gateWindowsTaskRun,
  gateWindowsTaskVerb,
  isServiceRegistrationKeptChangingError,
  isServiceTaskNotOwnedError,
  isSidShaped,
  readWindowsTaskOwnership,
  refuseNotOwned,
  serviceTaskNotOwnedError,
  taskUsesInteractiveLogon,
  taskUsesUnattendedRegistration,
  windowsAuxiliaryTaskPrincipal,
  windowsHandoffTaskName,
  type PermittedWindowsTask,
  type ScheduledTaskXmlQuery,
  type WindowsTaskRunExecutor,
  type StartedWindowsTask,
  type WindowsTaskCreateStager,
  type WindowsTaskOwnership,
  type WindowsTaskOwnershipDeps,
  type WindowsTaskVerbGate,
} from "./windows-task-gate";
import { taskDefinitionWithoutComments } from "./windows-task-definition";
import { WINDOWS_RESTORE_UNCONFIRMED } from "../windows-task-restoration";
import {
  replaceDefinitionFile,
  SERVICE_REFRESH_COMMAND,
  SERVICE_REINSTALL_COMMAND,
  serviceDefinitionRefreshFailed,
  type ServiceDefinitionAppliesAt,
  type ServiceDefinitionForm,
  type ServiceDefinitionRefresh,
  type ServiceDefinitionState,
} from "../service-definition";
import { cliInstallHomeDir, hostHomeDir } from "../../store/paths";
import type {
  InstallServiceOptions,
  RelaunchRegistration,
  RestartStop,
  ServiceController,
  ServiceStatus,
  UninstallServiceOptions,
} from "../index";

// Windows service controller - per-user Scheduled Task. Per the Tech
// Plan we never elevate; if a future change ever needed admin we'd
// fall back to user-only and surface a doctor message rather than
// prompting for UAC.

// Pluggable runner shape kept consistent with macOS so tests can exercise the
// controller without touching schtasks or the PowerShell scan and kill.
export type ProcessRunner = typeof runCommand;

type WindowsRunnerFactory = (
  verifyTarget: (() => Promise<void>) | null,
  beforeRun: ((timeoutMs: number) => void) | null,
) => ProcessRunner;

/**
 * The clock the kill loop bounds its carry-over with, in epoch MICROSECONDS -
 * the same unit and epoch the scan projects `CreationDate` into, which is the
 * only reason the two can be compared at all.
 *
 * `Date.now()` is milliseconds, so this is coarser than its unit suggests: it
 * names an instant up to 999us EARLIER than the true one. That direction is the
 * safe one. The value is only ever used as an upper bound on "the victim still
 * held this pid", so being early can only refuse a row that might have been
 * attributable - never admit one that is not.
 */
export function epochMicrosNow(): number {
  return Date.now() * 1000;
}

/** Seams the kill loop needs from the outside world. */
export interface WindowsControllerDeps {
  /**
   * The current time in MICROSECONDS since the Unix epoch - the unit
   * `WindowsProcessTableRow.created` is projected in, because the kill loop
   * compares the two directly to bound each victim's lifetime. Production
   * passes `epochMicrosNow`. A caller that passed `Date.now()` (milliseconds)
   * would place every bound a thousand times too early and classify every
   * carry-over row as unattributed, failing every stop that needed one.
   */
  readonly now: () => number;
}

export interface WindowsServiceController extends ServiceController {
  startForWindowsRecovery(
    label: ServiceLabel,
    canRun: (() => boolean) | undefined,
  ): Promise<void>;
  readonly prepareUnattendedHostSwap: (
    label: ServiceLabel,
  ) => Promise<(() => Promise<void>) | null>;
}

export function createWindowsController(
  runner: ProcessRunner | null,
  deps: WindowsControllerDeps,
): WindowsServiceController {
  const unverifiedRun: ProcessRunner = runner ?? runCommand;
  const createRunner: WindowsRunnerFactory =
    (verifyTarget, beforeRun) => async (command, args, options) => {
      await verifyServiceMutationAuthority();
      if (verifyTarget !== null) await verifyTarget();
      return runAtStopTargetEdge(() => {
        beforeRun?.(options.timeoutMs);
        return unverifiedRun(command, args, options);
      });
    };
  const run = createRunner(null, null);
  return {
    prepareUnattendedHostSwap: (label) => prepareUnattendedHostSwap(label, run),
    install: (options) => installService(options, run),
    uninstall: (options) => uninstallService(options, run, deps),
    status: (label) => statusService(label),
    stop: async (label, options) => {
      if (!options.force && options.shutdownMode === "require-cooperative") {
        await requireCooperativeShutdown(
          label.environment,
          "shutdown",
          options,
        );
        return;
      }
      return stopService(label, run, deps, createRunner, {
        force: options.force,
        standDown: {
          purpose: options.stagedUpdate ? "update" : "shutdown",
          operation: "stop",
        },
        onHostAddressed: options.onHostAddressed ?? null,
      });
    },
    start: (label, dataRoot) =>
      withDataRootPaths(dataRoot, () => startService(label, run, null)),
    startForWindowsRecovery: (label, canRun) =>
      startService(
        label,
        run,
        createRunner(null, () => {
          if (canRun !== undefined && !canRun()) {
            throw new WindowsRecoveryActuatorRefused(
              WINDOWS_RESTORE_UNCONFIRMED,
            );
          }
        }),
      ),
    restart: (label) => restartService(label, run, deps, createRunner),
    hostStartAdoptionLabel: (label) => Promise.resolve(label.id),
    // No Desktop/SMAppService split on Windows, so the restart halves are the
    // stop and start `host restart` already performed - the named seam exists
    // so the command has one shape on every platform. `forcedRecycle` is
    // never set: `stopService` ends with the sweep, which kills the tree and
    // waits, so nothing survives to need a recycle.
    stopForRestart: async (label, options) => {
      if (!options.force && options.shutdownMode === "require-cooperative") {
        const definition = requireWindowsStartOnlyPolicy(
          await readWindowsServiceTaskOwnership(label),
        );
        const state = await readRegisteredTaskStartState(
          windowsTaskName(label),
          definition,
          run,
          WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
          false,
        );
        if (
          state === "disabled" ||
          state === "demand-disabled" ||
          state === "changed" ||
          state === "unknown"
        ) {
          throw updateShutdownDeferred();
        }
        let predecessors: readonly string[] | undefined;
        let restartBaseline: SpawnEvidenceBaseline | undefined;
        const stopped = await requireCooperativeShutdown(
          label.environment,
          "restart",
          {
            ...options,
            onBeforeCooperativeCommit: async () => {
              // A successor may already have published by the time relaunch
              // begins. Compare its evidence with the still-addressed host.
              restartBaseline = await startEvidenceDeps.captureBaseline(
                label.environment,
              );
              const snapshot = await readWindowsTaskPredecessors(
                windowsTaskName(label),
                definition,
                run,
              );
              if (snapshot === "changed") throw updateShutdownDeferred();
              predecessors = snapshot;
              return options.onBeforeCooperativeCommit?.();
            },
          },
        );
        return {
          forcedRecycle: false,
          shutdownMode: options.shutdownMode,
          ...(stopped === "stopped" ? { cooperativeExit: true } : {}),
          ...(predecessors === undefined
            ? {}
            : { windowsPredecessorTaskInstances: predecessors }),
          ...(restartBaseline === undefined
            ? {}
            : { windowsRestartBaseline: restartBaseline }),
        };
      }
      // The relaunch asks this before it acts; asked here, before anything is
      // stopped, a host nothing would start again is never taken down. The
      // strict branch above already refuses any task but the caller's.
      await refuseWhenNoTaskToRun(label, run);
      await stopService(label, run, deps, createRunner, {
        force: options.force,
        standDown: { purpose: "restart", operation: "restart" },
        onHostAddressed: null,
      });
      return { forcedRecycle: false };
    },
    relaunchAfterRestart: async (label, stopped) => {
      // The strict relaunch reads the task's start state itself and refuses
      // a disabled one, as the strict stop did before it stopped anything.
      if (stopped.shutdownMode !== "require-cooperative") {
        await refuseWhenNoTaskToRun(label, run);
      }
      return runTaskAndVerifyStart(
        label,
        run,
        relaunchRefusedReport(label),
        taskOwnershipDeps(label),
        null,
        null,
        stopped,
        "after-stop",
      );
    },
    relaunchRegistration: async (label) =>
      (await readRelaunchRegistration(label, run)).registration,
    // SMAppService is macOS-only, so there is no second registration path
    // that could compete with the Scheduled Task here.
    retireCompetingRegistration: () =>
      Promise.resolve({ kind: "not-applicable" }),
    takeoverDesktopRegistration: () =>
      Promise.resolve({ kind: "not-applicable" }),
  };
}

// Injectable evidence seams so unit tests can drive the post-`/Run`
// verification ladder without a real filesystem or host process.
export interface WindowsStartEvidenceDeps {
  readonly captureBaseline: (
    environment: ServiceLabel["environment"],
  ) => Promise<SpawnEvidenceBaseline>;
  readonly createEvidenceReader: (
    baseline: SpawnEvidenceBaseline,
  ) => SpawnEvidenceReader;
  readonly sleep: (ms: number) => Promise<void>;
  readonly verifyTimeoutMs: number;
  readonly verifyPollMs: number;
}

const defaultStartEvidenceDeps: WindowsStartEvidenceDeps = {
  captureBaseline: (environment) => captureSpawnEvidenceBaseline(environment),
  createEvidenceReader: (baseline) => createSpawnEvidenceReader(baseline),
  sleep,
  verifyTimeoutMs: WINDOWS_START_SPAWN_VERIFY_MS,
  verifyPollMs: WINDOWS_START_SPAWN_POLL_MS,
};

let startEvidenceDeps: WindowsStartEvidenceDeps = defaultStartEvidenceDeps;

/** Test-only override for the start-verification evidence seams. */
export function setWindowsStartEvidenceDepsForTests(
  deps: WindowsStartEvidenceDeps | null,
): void {
  startEvidenceDeps = deps ?? defaultStartEvidenceDeps;
}

interface StagedWindowsTaskDefinition {
  readonly tmpDir: string;
  readonly xmlPath: string;
}

export interface WindowsTaskInstallDeps {
  /**
   * `userId` is the Task XML `<UserId>`, resolved in front of the install
   * edge. `settingsEnabled` is the task-level `<Settings><Enabled>`: `false`
   * only when the install carries over a task its owner disabled.
   */
  stageTaskDefinition(
    options: InstallServiceOptions,
    userId: string,
    settingsEnabled: boolean,
  ): Promise<StagedWindowsTaskDefinition>;
  removeStagedTaskDefinition(tmpDir: string): Promise<void>;
}

const defaultTaskInstallDeps: WindowsTaskInstallDeps = {
  stageTaskDefinition: async (options, userId, settingsEnabled) => {
    await verifyServiceMutationAuthority();
    const tmpDir = await mkdtemp(join(tmpdir(), "traycer-task-"));
    const xmlPath = join(tmpDir, "task.xml");
    await writeHiddenHostLauncher(options);
    const xmlBody = buildTaskXmlForUser(options, userId, settingsEnabled);
    await verifyServiceMutationAuthority();
    await writeFile(xmlPath, Buffer.from(`﻿${xmlBody}`, "utf16le"));
    return { tmpDir, xmlPath };
  },
  removeStagedTaskDefinition: async (tmpDir) => {
    await verifyServiceMutationAuthority();
    await rm(tmpDir, { recursive: true, force: true });
  },
};

let taskInstallDeps: WindowsTaskInstallDeps = defaultTaskInstallDeps;

/** Test-only replacement for task-definition filesystem staging. */
export function setWindowsTaskInstallDepsForTests(
  deps: WindowsTaskInstallDeps | null,
): void {
  taskInstallDeps = deps ?? defaultTaskInstallDeps;
}

async function installService(
  options: InstallServiceOptions,
  run: ProcessRunner,
): Promise<void> {
  const taskName = windowsTaskName(options.label);
  // The ownership gate, first and in front of the edge: a task another user
  // owns refuses the install before anything - the grant, the launcher, the
  // task - is touched, and the read runs on no grant's clock. The same read
  // answers the carry-over below, so ownership and `<Enabled>` come from one
  // definition read. It is not the read the write is decided by: the gate's
  // `/Create` reads again once the definition is staged, immediately before
  // the verb (`createGatedTask`), and the definition follows that read.
  //
  // The caller's SID is read ONCE, here, in front of everything, and every
  // ownership read this install makes uses that answer: the gate's, the
  // confirm-reads after the install edge, and the `/Run` gate's. So no read
  // after the edge spends the grant's clock on a `whoami`
  // (`WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS` counts none). A read that failed
  // stays failed for this install, and a task that is present then refuses as
  // unconfirmed.
  const callerSid = taskUserSidReader(WINDOWS_CALLER_SID_TIMEOUT_MS);
  if (options.windowsBootRunLevel !== null && callerSid === null) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message:
        "Windows could not identify this account. Run the command from an administrator terminal under the account that should run the host.",
      details: {},
      exitCode: 1,
    });
  }
  const ownershipDeps = taskOwnershipDepsWithCallerSid(
    options.label,
    callerSid,
  );
  const create = await gateWindowsTaskVerb(
    options.label,
    "create",
    ownershipDeps,
  );
  if (create.kind === "not-owned") {
    // The install's two decisions, split: only the one that WRITES fails
    // closed. Another account's task refuses the whole install - its
    // definition is theirs, and starting their host under their account is
    // not this account's to ask for either.
    //
    // A task whose owner could not be CONFIRMED refuses the definition
    // refresh just the same - nothing staged, no `/Create`, no install edge -
    // and then starts the host anyway, because the bytes a swap just put in
    // place still have to come up and `/Run` changes no definition
    // (`gateWindowsTaskRun`, which reads again for itself). Refusing both is
    // what left a machine whose definition read timed out mid-update with the
    // registration reported as applied, no `/Run` issued, and the update's
    // verify leg failing for a start nobody had requested.
    //
    // The exception is the explicit repair (`traycer host service install`),
    // whose whole deliverable IS the definition write: it must not report
    // success for a registration it did not rewrite, so it keeps failing
    // closed. The repair the refusal names therefore still refuses, and
    // `traycer host service start` - a `/Run` and nothing else - still starts
    // the host, each saying what it did.
    //
    // `absent` is the gate's only "there is no registration" answer, so an
    // unconfirmed verdict means this read did not establish absence - the
    // fail-closed reading this module already takes of it. On a machine whose
    // definition read is broken AND that has no task, the start below fails
    // with the scheduler's own "cannot find the task", which names the real
    // problem where the refusal it replaces named only the read.
    if (
      create.reason === "other-owner" ||
      isExplicitRegistrationRepair() ||
      options.windowsBootRunLevel !== null
    ) {
      throw create.error;
    }
    // No grant was published above and nothing was stopped in here, so this is
    // the install's first and only edge and a refusal at it propagates as
    // itself - exactly as a plain `traycer host service start` does.
    await runTaskAndVerifyStart(
      options.label,
      run,
      null,
      ownershipDeps,
      null,
      null,
      undefined,
      options.windowsStartAfterStop === true ? "after-stop" : "immediate",
    );
    return;
  }
  if (
    options.windowsBootRunLevel === null &&
    create.task.kind === "caller" &&
    taskUsesUnattendedRegistration(create.task.xml)
  ) {
    await refreshWindowsUnattendedLauncher(options, run, ownershipDeps);
    return;
  }
  // A task its owner disabled in Task Scheduler stays disabled: the setting is
  // theirs, and only the explicit repair (`traycer host service install`)
  // writes it back on. Carried, the task is redefined and NOT started - a
  // disabled task refuses `/Run` - so the install reaches no spawn edge,
  // publishes no grant and leaves no lease waiting for a child. A task whose
  // `<Enabled>` cannot be read is not one the user is known to have disabled:
  // ownership already passed on this same read, so it registers enabled.
  // Asked of whichever read a definition is staged from - the gate's, then
  // the confirm-read's when the task changed in between.
  const keepsDisabled = (task: PermittedWindowsTask): boolean =>
    task.kind === "caller" &&
    taskXmlEnabledState(task.xml).kind === "disabled" &&
    !isExplicitRegistrationRepair();
  // The Task XML `<UserId>`, resolved BEFORE the install edge from the SID
  // read above: that read is a synchronous `whoami` with a 10s timeout, and
  // after the edge it ran on the grant's clock, ending the install's lease 10s
  // past the documented bound (`spawn-edge-bounds.ts`) - the Linux install's
  // `enable-linger` moved in front of its edge for the same reason. An account
  // nothing can name now refuses before anything is published or written.
  const userId = resolveTaskUserIdFrom(callerSid);
  // The install edge: the grant is published here, in front of the first
  // write - staging writes the persistent VBS launcher an existing task runs -
  // so a publication that cannot be made leaves the launcher, the task and a
  // running host exactly as they were. The `/Run` edge below returns this same
  // publication.
  const publishedAtInstallEdge = !keepsDisabled(create.task);
  if (publishedAtInstallEdge) await atServiceInstallEdge();
  // What the launcher held before staging overwrites it, or `null` when there
  // was none. A re-register overwrites the launcher an EXISTING task runs, and
  // an install that fails before `/Create` succeeds leaves that task
  // registered, so the failure puts these exact bytes back instead of
  // deleting - or leaving half-written - the script the surviving task still
  // points at.
  const launcherPath = hiddenHostLauncherPath(options.label);
  const previousLauncher = await readPreviousLauncher(launcherPath, taskName);
  // schtasks /Create /XML reads a UTF-16LE task definition from a private,
  // per-invocation staging directory. Keep staging separate from the runner so
  // the controller's install → verified `/Run` composition can be unit-tested
  // without touching a real user service surface. The gate's `/Create` calls
  // this once, and again for each confirm-read that found the task changed;
  // every directory it made is removed below.
  const stagedDirs: string[] = [];
  // A staging failure this install already reported (launcher put back, cause
  // named), so the `/Create` failure path below rethrows it as itself.
  let stagingFailure: unknown = null;
  const stage: WindowsTaskCreateStager = async (task) => {
    try {
      if (
        options.windowsBootRunLevel === null &&
        task.kind === "caller" &&
        taskUsesUnattendedRegistration(task.xml)
      ) {
        throw serviceDefinitionRefreshFailed({
          subject: `Scheduled Task '${taskName}'`,
          reason:
            "the task changed to run with no one logged on to Windows during registration",
          remedy: SERVICE_REINSTALL_COMMAND,
        });
      }
      const staged = await taskInstallDeps.stageTaskDefinition(
        options,
        userId,
        !keepsDisabled(task),
      );
      stagedDirs.push(staged.tmpDir);
      return staged.xmlPath;
    } catch (cause) {
      stagingFailure = await stagingFailedAfterLauncherRestore(
        cause,
        taskName,
        launcherPath,
        previousLauncher,
      );
      throw stagingFailure;
    }
  };
  // Set the moment `/Create` returns: from here the task exists with its
  // logon trigger, and any throw - the staging cleanup below included, whose
  // default verifies mutation authority first - is post-registration and must
  // reach a lease-holding caller as such (`didServiceRegistrationCommit`).
  let created = false;
  let createFailure: unknown = null;
  // The task as the confirm-read found it immediately before the write: what
  // the definition was staged from, so what was written.
  let written: PermittedWindowsTask = create.task;
  try {
    written = await create.exec(run, stage, {
      env: undefined,
      cwd: undefined,
      timeoutMs: WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
    created = true;
  } catch (cause) {
    createFailure = cause;
  }
  // A disabled registration launches nothing: its `/Run` is refused and its
  // logon trigger does not fire. So a grant published at the install edge is
  // withdrawn the moment that task is written, before the cleanup below can
  // throw. A throw from there is marked registration-committed, and the lease
  // honours the withdrawal ahead of that mark rather than waiting out its
  // acknowledgement window for a child that is not coming.
  if (created && publishedAtInstallEdge && keepsDisabled(written)) {
    withdrawServiceSpawnEdge();
  }
  // Staging cleanup runs whether `/Create` succeeded or not, and it runs
  // BEFORE the `/Create` failure is classified, because the two outcomes are
  // ranked: an authority loss observed here outranks a `/Create` failure.
  //
  // Removing the staging directory is best effort - a leftover temp dir
  // changes nothing about the task - so an ordinary filesystem failure is
  // logged and swallowed. That is what lets a `/Create` failure stay the
  // error the operator sees, and after a successful `/Create` it is what lets
  // a committed registration go on to its `/Run` verification.
  //
  // An authority loss is different: it is NOT about this directory. The
  // default cleanup verifies mutation authority before touching anything, and
  // a revoked lease must reach the lease-holding caller whatever step observed
  // it - deliberately even when `/Create` also failed, since "may not mutate
  // at all" is the more fundamental fact of the two. After `/Create` succeeded
  // it is post-registration, and every post-registration throw is marked
  // (`didServiceRegistrationCommit`), by reference so the error keeps its
  // identity. Thrown from here rather than from a `finally` so the ranking is
  // explicit in the control flow instead of relying on a `finally` throw
  // replacing an in-flight one.
  let cleanupAuthorityLoss: unknown = null;
  for (const tmpDir of stagedDirs) {
    const loss = await removeStagedTaskDefinition(
      tmpDir,
      taskName,
      options.label.environment,
    );
    if (cleanupAuthorityLoss === null) cleanupAuthorityLoss = loss;
  }
  if (cleanupAuthorityLoss !== null) {
    throw created
      ? markRegistrationCommitted(cleanupAuthorityLoss)
      : cleanupAuthorityLoss;
  }
  if (createFailure !== null) {
    // Already reported by the stager, with the launcher put back.
    if (createFailure === stagingFailure) throw createFailure;
    if (isServiceMutationAuthorityError(createFailure)) throw createFailure;
    // Put the launcher back as it was: `stageTaskDefinition` wrote the
    // persistent VBS before `/Create` ran. On a fresh install there was none,
    // and a launcher without a task is an orphan, so it is removed. On a
    // re-register the failed `/Create /F` left the EXISTING task registered,
    // still running this very path, so its previous bytes are restored -
    // removing them (as this rollback once did unconditionally) broke that
    // task's next logon start, `/Run` and restart-on-failure alike.
    const restoreFailure = await restorePreviousLauncher(
      launcherPath,
      previousLauncher,
    );
    // The confirm-read (or the create-if-absent's re-read) found the task
    // another account's: nothing was written to it, and the refusal reaches
    // the caller as itself. The launcher is this account's own file; one the
    // restore could not put back runs no task of anyone's now.
    if (isServiceTaskNotOwnedError(createFailure)) throw createFailure;
    // The create failed closed - the task kept changing, or its reads ran past
    // the create's budget - and says so in its own words, which name no
    // account. A launcher that could not be put back still needs naming, so
    // that case keeps the full message below.
    if (
      restoreFailure === null &&
      isServiceRegistrationKeptChangingError(createFailure)
    ) {
      throw createFailure;
    }
    throw taskRegistrationFailed(
      taskName,
      createFailure,
      restoreFailure !== null,
    );
  }
  // Whether the host starts follows the task as it was written, not as the
  // gate first read it. A disable that landed during staging came after the
  // install edge published a grant, and nothing is coming for it: withdrawn
  // above, so the lease is cancelled instead of waited out, and the install
  // ends as a carried-over disable does. An enable that landed instead
  // registers the task enabled and starts it; its `/Run` edge is the first
  // this call reaches, so that is where the grant publishes.
  if (keepsDisabled(written)) {
    createCliLogger(options.label.environment).info(
      "Registered the host's Scheduled Task and kept it disabled, as its owner left it; not starting it",
      { task: taskName },
    );
    reportServiceInstallKeptDisabled();
    return;
  }
  // Registration is also the recovery launch. Verify this exact `/Run` so
  // callers never baseline after it and mistake IgnoreNew's suppressed second
  // run for a failed repair. Its edge was published at the install edge, so
  // it cannot refuse here unless the gate's first read found the task
  // disabled and the write found it enabled. Its gate read uses this
  // install's SID, like every other read after the edge.
  await runTaskAndVerifyStart(
    options.label,
    run,
    null,
    ownershipDeps,
    null,
    null,
    undefined,
    options.windowsStartAfterStop === true ? "after-stop" : "immediate",
  );
}

async function prepareUnattendedHostSwap(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<(() => Promise<void>) | null> {
  const mode = await retryWindowsRegistrationMode(label);
  if (mode === "absent" || mode === "logon") return null;
  if (mode === "unavailable") {
    throw serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${windowsTaskName(label)}'`,
      reason: "Windows did not confirm how the task starts",
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }

  // Repair a recognized action while the old host can still serve. Refresh
  // keeps the scheduler settings and runs no task. A failed write aborts the
  // install before it asks the host to stop.
  const refreshed = await refreshWindowsServiceDefinition(label, run);
  if (refreshed.kind === "not-registered") {
    throw serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${windowsTaskName(label)}'`,
      reason:
        "the unattended task disappeared before the host could be stopped",
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }

  return () =>
    runTaskAndVerifyStart(
      label,
      run,
      null,
      taskOwnershipDeps(label),
      null,
      "unattended-update",
      undefined,
      "after-stop",
    );
}

type WindowsRegistrationMode =
  | "absent"
  | "logon"
  | "unattended"
  | "unavailable";

async function readWindowsRegistrationMode(
  label: ServiceLabel,
): Promise<WindowsRegistrationMode> {
  const taskName = windowsTaskName(label);
  const task = await readWindowsTaskOwnership(
    taskName,
    taskOwnershipDeps(null),
  );
  if (task.kind === "absent") {
    return (await windowsTaskFileAbsent(taskName)) ? "absent" : "unavailable";
  }
  if (task.xml === null) return "unavailable";
  if (task.kind === "not-owned" && task.reason === "other-owner") {
    return "absent";
  }
  if (taskUsesUnattendedRegistration(task.xml)) return "unattended";
  return taskUsesInteractiveLogon(task.xml) ? "logon" : "unavailable";
}

export async function retryWindowsRegistrationMode(
  label: ServiceLabel,
): Promise<WindowsRegistrationMode> {
  const mode = await readWindowsRegistrationMode(label);
  return mode === "unavailable" ? readWindowsRegistrationMode(label) : mode;
}

function taskRegistrationFailed(
  taskName: string,
  cause: unknown,
  launcherRestoreFailed: boolean,
): Error {
  const accessDenied = windowsFailureClass(cause) === "access-denied";
  const message = accessDenied
    ? "Windows denied registration of the host task. Retry from an administrator terminal."
    : "Windows could not register the host task.";
  const error = cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: launcherRestoreFailed
      ? `${message} The previous launcher could not be restored.`
      : message,
    details: {
      task: taskName,
      schedulerFailure: accessDenied ? "access-denied" : "registration-refused",
      exitCode: cause instanceof ProcessRunError ? cause.exitCode : null,
      launcherRestoreFailed,
    },
    exitCode: 1,
  });
  error.cause = cause;
  return error;
}

async function refreshWindowsUnattendedLauncher(
  options: InstallServiceOptions,
  run: ProcessRunner,
  ownershipDeps: WindowsTaskOwnershipDeps,
): Promise<void> {
  const taskName = windowsTaskName(options.label);
  const create = await gateWindowsTaskVerb(
    options.label,
    "create",
    ownershipDeps,
  );
  if (create.kind === "not-owned") throw create.error;
  const current = create.task;
  const action =
    current.kind === "caller"
      ? await recognizeWindowsTaskAction(options.label, current.xml)
      : null;
  if (
    current.kind !== "caller" ||
    !taskUsesUnattendedRegistration(current.xml) ||
    action === null
  ) {
    throw serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${taskName}'`,
      reason: "the unattended task changed while preparing the host launcher",
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }
  const repair = isExplicitRegistrationRepair();
  const rewriteDefinition = action.kind !== "current" || repair;
  const wasDisabled = taskXmlEnabledState(current.xml).kind === "disabled";
  if (!wasDisabled || repair) await atServiceInstallEdge();
  const launcherPath = hiddenHostLauncherPath(options.label);
  const previousLauncher = rewriteDefinition
    ? await readPreviousLauncher(launcherPath, taskName)
    : null;
  await verifyServiceMutationAuthority();
  await mkdir(dirname(launcherPath), { recursive: true });
  await replaceDefinitionFile(
    launcherPath,
    Buffer.from(
      `\uFEFF${buildHiddenHostLauncher(options.cli, options.label)}`,
      "utf16le",
    ),
    null,
  );
  if (rewriteDefinition) {
    try {
      await rewriteWindowsTaskAction(options.label, run, create, repair);
    } catch (cause) {
      throw await stagingFailedAfterLauncherRestore(
        cause,
        taskName,
        launcherPath,
        previousLauncher,
      );
    }
  }
  try {
    await runTaskAndVerifyStart(
      options.label,
      run,
      null,
      ownershipDeps,
      null,
      "launcher-refresh",
      undefined,
      options.windowsStartAfterStop === true ? "after-stop" : "immediate",
    );
  } catch (cause) {
    throw rewriteDefinition ? markRegistrationCommitted(cause) : cause;
  }
}

/**
 * What a failed `stageTaskDefinition` throws: an authority loss as itself;
 * otherwise the cause, once the launcher it may have half-written is put
 * back, or - when that restore fails too - both, named.
 */
async function stagingFailedAfterLauncherRestore(
  cause: unknown,
  taskName: string,
  launcherPath: string,
  previousLauncher: Buffer | null,
): Promise<unknown> {
  if (isServiceMutationAuthorityError(cause)) return cause;
  const restoreFailure = await restorePreviousLauncher(
    launcherPath,
    previousLauncher,
  );
  if (restoreFailure === null) return cause;
  const error = cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `staging the task definition for ${taskName} failed: ${describeCause(cause)}. ${launcherRestoreFailed(taskName, previousLauncher, restoreFailure)}`,
    details: {
      task: taskName,
      cause: describeCause(cause),
      launcherRestoreFailure: restoreFailure,
    },
    exitCode: 1,
  });
  error.cause = cause;
  return error;
}

// The launcher's bytes before this install touches it, or `null` when there is
// none. A launcher that exists but cannot be read stops the install here,
// before anything is written: its bytes could not be put back.
async function readPreviousLauncher(
  launcherPath: string,
  taskName: string,
): Promise<Buffer | null> {
  try {
    return await readFile(launcherPath);
  } catch (cause) {
    if (isErrnoException(cause) && cause.code === "ENOENT") return null;
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install for ${taskName}: the existing host launcher could not be read, so it was left untouched and nothing was installed.`,
      details: { task: taskName, failure: windowsFailureClass(cause) },
      exitCode: 1,
    });
  }
}

// Undo the launcher write of an install that failed before `/Create`
// succeeded: restore its previous bytes, or remove it when there were none.
// Returns why that failed, or `null`. Never swallowed - the caller's error
// names it - and an authority loss is thrown as itself.
async function restorePreviousLauncher(
  launcherPath: string,
  previousLauncher: Buffer | null,
): Promise<string | null> {
  try {
    await verifyServiceMutationAuthority();
    if (previousLauncher === null) {
      await rm(launcherPath, { force: true });
    } else {
      await writeFile(launcherPath, previousLauncher);
    }
    return null;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return describeCause(cause);
  }
}

function launcherRestoreFailed(
  taskName: string,
  previousLauncher: Buffer | null,
  restoreFailure: string,
): string {
  return previousLauncher === null
    ? `Removing the launcher it wrote failed too (${restoreFailure}); no task runs it.`
    : `Restoring the launcher it overwrote failed too (${restoreFailure}), so the task still registered as ${taskName} now points at a launcher it may not be able to use. Run 'traycer host service install' again.`;
}

// The report for a start that follows this controller's own stop - `restart`
// ends its `/End` + kill ladder here, and `relaunchAfterRestart` is only ever
// called after that same ladder ran (`stopForRestart`, or the install
// lifecycle's pre-swap `stop` on the aborted-swap path). The ladder kills the
// host, and the stop intent announced before it keeps the supervisor the kill
// leaves behind from relaunching one (`withStopIntent`), so a refusal here
// leaves the host stopped by this command's own hand - where, before the
// grant moved to the edge, a refused publication came first and left it
// running.
//
// It says what THIS command did, not that the host stays down: the task
// carries `RestartOnFailure`, and whether Task Scheduler counts a killed
// launcher tree as a failure is an OS semantic nothing here can pin down (see
// the launcher's own note on exit 75), so the scheduler may bring the host
// back within a minute through ordinary admission.
/**
 * What `/Run` can start, read as the relaunch and the strict stop read it: a
 * task the run gate permits, that is there, and that a known `disabled` or
 * `demand-disabled` state does not refuse. A state that cannot be read is
 * `registered`, as the relaunch proceeds on it.
 */
async function readRelaunchRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<{
  readonly registration: RelaunchRegistration;
  /** The gate's own refusal, for a task that is not the caller's. */
  readonly notOwned: CliError | null;
}> {
  const gate = await gateWindowsTaskRun(label, taskOwnershipDeps(label));
  if (gate.kind === "not-owned") {
    return { registration: { kind: "none" }, notOwned: gate.error };
  }
  if (gate.task.kind === "absent") {
    return { registration: { kind: "none" }, notOwned: null };
  }
  const xml = gate.task.xml;
  if (xml === null) {
    return { registration: { kind: "registered" }, notOwned: null };
  }
  if (taskXmlEnabledState(xml).kind === "disabled") {
    return { registration: { kind: "none" }, notOwned: null };
  }
  const state = await readRegisteredTaskStartState(
    windowsTaskName(label),
    createHash("sha256").update(xml, "utf8").digest("hex"),
    run,
    WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
    false,
  );
  return {
    registration:
      state === "disabled" || state === "demand-disabled"
        ? { kind: "none" }
        : { kind: "registered" },
    notOwned: null,
  };
}

async function refuseWhenNoTaskToRun(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  const { registration, notOwned } = await readRelaunchRegistration(label, run);
  if (registration.kind === "registered") return;
  if (notOwned !== null) throw notOwned;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `Cannot restart the host: the Scheduled Task '${windowsTaskName(label)}' is missing or cannot be started, so nothing would start the host again. Run 'traycer host service install' to register it again.`,
    details: { task: windowsTaskName(label) },
    exitCode: 1,
  });
}

function relaunchRefusedReport(label: ServiceLabel): RefusedSpawnEdgeReport {
  const taskName = windowsTaskName(label);
  return {
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    operation: `start of ${taskName} after its stop`,
    leaves:
      "The host was stopped before this start, and this command did not start it again.",
    recovery: `Run 'traycer host service start' to start it.`,
  };
}

/**
 * Remove the staging directory, returning the ONE failure that outranks
 * whatever the caller is in the middle of: a mutation-authority loss.
 * Every other failure is best effort and swallowed here - see the caller.
 */
async function removeStagedTaskDefinition(
  tmpDir: string,
  taskName: string,
  environment: ServiceLabel["environment"],
): Promise<unknown | null> {
  try {
    await taskInstallDeps.removeStagedTaskDefinition(tmpDir);
    return null;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) return cause;
    createCliLogger(environment).debug(
      "Failed to remove the staged task definition; leaving it behind",
      { task: taskName, cause: describeCause(cause) },
    );
    return null;
  }
}

async function uninstallService(
  options: UninstallServiceOptions,
  run: ProcessRunner,
  deps: WindowsControllerDeps,
): Promise<void> {
  // A task another user owns is never ended, deleted or emptied out of its
  // folder here: each of those three verbs asks the ownership gate on its own
  // read and is skipped when it is not this account's task. Everything else
  // this uninstall does is the caller's own and still runs - the stand-down
  // ask and the sweep reach only this account's host (`callerOnlyKillScope`),
  // and the launcher and `pid.json` live under this account's profile. A
  // command whose only effect would be the write (`host service uninstall`)
  // refuses before it gets here (`readServiceRegistrationOwnership`).
  //
  // Asked first, as a stop is (`askHostToStandDown`), and never beside a host
  // started in a terminal: that host is not the service's to stop.
  if (
    options.leaveForegroundRun === null &&
    !(options.force === true && isWindowsHostStopWorker())
  ) {
    await askHostToStandDown(
      options.label,
      run,
      { purpose: "shutdown", operation: "uninstall" },
      null,
    );
  }
  // Ends only the task's own instance, which a supervisor started in a
  // terminal never is.
  await endOwnedTask(options.label, run, 30_000);
  // Reap the orphaned host tree so the host doesn't keep running (and serving
  // its port) after the task is deleted. Not beside a host started in a
  // terminal: the slot match finds it by its install path and would end it,
  // and the service has no host of its own there to reap
  // (`UninstallServiceOptions.leaveForegroundRun`). macOS and Linux reach no
  // host process on this path either way.
  if (options.leaveForegroundRun === null) {
    await killVerifiedProcessTree(
      options.label,
      run,
      deps,
      callerOnlyKillScope(),
      null,
    );
  }
  const remove = await gateWindowsTaskVerb(
    options.label,
    "delete",
    taskOwnershipDeps(options.label),
  );
  if (remove.kind === "permitted") {
    const result = await remove.exec(run, {
      env: undefined,
      cwd: undefined,
      timeoutMs: 30_000,
      tolerateNonZeroExit: true,
    });
    if (
      result.exitCode !== 0 &&
      remove.task.kind === "caller" &&
      taskUsesUnattendedRegistration(remove.task.xml) &&
      !(await readWindowsServiceTaskAbsent(options.label))
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_UNINSTALL_FAILED,
        message:
          "Windows could not remove the host task. Retry from an administrator terminal.",
        details: {
          task: windowsTaskName(options.label),
          exitCode: result.exitCode,
        },
        exitCode: 1,
      });
    }
  } else if (remove.probe === "unrecognized-action") {
    throw remove.error;
  }
  await verifyServiceMutationAuthority();
  await rm(hiddenHostLauncherPath(options.label), { force: true });
  // The emptied `\Traycer` folder goes too (the verb's own note, in the gate),
  // and only when this uninstall's task is gone or this account's: a folder
  // still holding another user's task is theirs to keep, and the verb's own
  // emptiness check would leave it anyway. Best-effort: a missing folder or
  // denied delete changes nothing about the uninstall's outcome.
  const folder = await gateWindowsTaskVerb(
    options.label,
    "delete-empty-folder",
    taskOwnershipDeps(options.label),
  );
  if (folder.kind === "permitted") {
    await folder
      .exec(run, {
        env: undefined,
        cwd: undefined,
        timeoutMs: 30_000,
        tolerateNonZeroExit: true,
      })
      .catch((cause: unknown) => {
        if (isServiceMutationAuthorityError(cause)) throw cause;
      });
  }
  // Same rationale as stopService: a host the sweep killed skips its
  // graceful pid.json cleanup, and metadata surviving an uninstall reads as
  // a crashed (rather than removed) host to anything that finds it later.
  // Beside a host started in a terminal nothing was killed, and `pid.json`
  // is that live host's.
  if (options.leaveForegroundRun === null) {
    await verifyServiceMutationAuthority();
    await removeHostPidMetadata(options.label.environment);
  }
}

// DEBUG: a status read runs on every poll, and saying this at INFO each time
// would grow the log with the reads. The refused WRITES say it.
function logOtherOwnersTask(label: ServiceLabel): void {
  createCliLogger(label.environment).debug(
    "The host's Scheduled Task is owned by another user; this account has no service registration",
    { task: windowsTaskName(label) },
  );
}

async function statusService(label: ServiceLabel): Promise<ServiceStatus> {
  const taskName = windowsTaskName(label);
  let registered: boolean;
  try {
    await runCommand("schtasks", ["/Query", "/TN", taskName], {
      env: undefined,
      cwd: undefined,
      timeoutMs: WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
    registered = true;
  } catch (err) {
    // Unregistered only when schtasks SAYS the task is missing - or that its
    // stored image is corrupt, which only a re-registration repairs. Any
    // other failure (access denied, this query's timeout, a Task Scheduler
    // that is not running, schtasks not launching) says nothing about the
    // task, and reading it as "not installed" sent `host ensure` down the
    // register path, whose `/Create /F` replaced a task that exists and every
    // setting on it - re-enabling one the user had disabled.
    //
    // schtasks words "no such task" in the system's language, so on a
    // non-English Windows the text checks cannot recognise one. Task
    // Scheduler's own answer is a code (see `scheduledTaskProvedAbsent`), asked
    // only for a failure the text did not name so an English query pays
    // nothing for it. Without it the install's pre-swap status read threw on a
    // machine with no registration yet, and `host ensure` failed there.
    //
    // Another account's task, hidden from this one, fails the query too ("The
    // system cannot find the path specified."), and neither the text nor Task
    // Scheduler's code says absent; it is no registration of this account's,
    // like the other-owner task below. Without this a non-admin's install
    // beside another user's task failed its pre-swap status read.
    if (!(err instanceof ProcessRunError)) throw err;
    if (await taskHiddenProbe(taskName)) {
      logOtherOwnersTask(label);
      return statusNotInstalled();
    }
    if (
      schtasksNamesMissingTask(err.stderr) ||
      schtasksNamesCorruptTask(err.stderr) ||
      (await scheduledTaskProvedAbsent(taskName))
    ) {
      registered = false;
    } else {
      throw err;
    }
  }
  if (!registered) {
    return statusNotInstalled();
  }
  // The task name is machine-global, so a task that exists may be another
  // user's. One whose principal names another account is no registration of
  // THIS account's: reported `not-installed`, so nothing reads that user's
  // task as this account's stopped service (`host ensure` once `/Run` it, then
  // re-registered it under this account's SID). What a write does with it is
  // the gate's decision, not this read's. A principal that could not be
  // confirmed either way keeps the answer this probe always gave - a read
  // does not fail closed; every write still does.
  const ownership = await readWindowsServiceTaskOwnership(label);
  if (ownership.kind === "not-owned" && ownership.reason === "other-owner") {
    logOtherOwnersTask(label);
    return statusNotInstalled();
  }
  const pidMetadata = await readHostPidMetadata(label.environment);
  if (pidMetadata !== null && !publishedHostProcessGone(pidMetadata)) {
    return {
      state: "running",
      version: pidMetadata.version,
      listenUrl: pidMetadata.websocketUrl,
      pid: pidMetadata.pid,
    };
  }
  return { state: "stopped", version: null, listenUrl: null, pid: null };
}

/**
 * What a Windows stop that is not forced asks the running host first.
 *
 * `purpose` is what the host is told happens after it exits: `restart`
 * publishes the restart tombstone to every attached client, so the bounce does
 * not read as a death (`requestCooperativeShutdown`). `update` is a restart
 * that also carries the update cause.
 *
 * `operation` is a diagnostic label only, carried in the claim's
 * `transitionId`.
 */
type WindowsStandDownRequest =
  | { readonly operation: "uninstall"; readonly purpose: ShutdownClaimIntent }
  | {
      readonly operation: "stop" | "restart";
      readonly purpose: ShutdownClaimIntent | "update";
    };

interface WindowsHostStop {
  /** `--force`: no ask and no scan for one, only the sweep. */
  readonly force: boolean;
  readonly standDown: WindowsStandDownRequest;
  /**
   * See `StopServiceOptions.onHostAddressed`: reported at most once, from the
   * first of this route's own reads that finds the live host - the ask's, or
   * the one in front of the sweep.
   */
  readonly onHostAddressed: (() => void) | null;
}

async function stopService(
  label: ServiceLabel,
  run: ProcessRunner,
  deps: WindowsControllerDeps,
  createRunner: WindowsRunnerFactory,
  stop: WindowsHostStop,
): Promise<void> {
  await stopTask(label, run, deps, createRunner, stop);
  // The sweep proved the slot empty, so a record still here is one the host
  // did not remove itself. A killed host never honors its "remove pid.json on
  // graceful shutdown" contract, and metadata left behind makes this
  // deliberate stop indistinguishable from a crash - the desktop's health
  // watchdog would resurrect the host the user just stopped. After a host
  // that stood down, the record is already gone and this removes nothing.
  await verifyServiceMutationAuthority();
  await removeHostPidMetadata(label.environment);
}

type WindowsShutdownGrant = Extract<ShutdownClaimOutcome, { kind: "granted" }>;

/**
 * A claim fences new work. Committing also starts graceful close, which can
 * kill the managed shell that issued this command before it can finish its
 * restart. When the process table puts us under a slot process, or we cannot
 * read the table, keep the claim for the sweep that spares the caller.
 */
async function askHostToStandDown(
  label: ServiceLabel,
  run: ProcessRunner,
  request: WindowsStandDownRequest,
  onHostAddressed: (() => void) | null,
): Promise<WindowsShutdownGrant | null> {
  const logger = createCliLogger(label.environment);
  const table = await scanSlotProcessTable(label, run, null);
  const holdForSweep =
    table === null || slotProcessIsAncestorOf(table, process.pid);
  const transferredUninstall =
    request.operation === "uninstall" && isWindowsHostStopWorker();
  if (holdForSweep && request.operation === "uninstall") {
    if (transferredUninstall)
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "Windows could not confirm the command runs outside the host.",
        details: { label: label.id },
        exitCode: 1,
      });
    logger.info(
      table === null
        ? "Not asking the host to stand down: the process table could not be read; ending its task instead"
        : "Not asking the host to stand down: this command runs inside the host's own process tree, which its close would end; ending its task instead",
      { operation: request.operation },
    );
    return null;
  }
  const outcome = holdForSweep
    ? request.purpose !== "update"
      ? await requestShutdownClaimReporting(
          label.environment,
          request.operation,
          request.purpose,
          onHostAddressed,
          SHUTDOWN_CLAIM_MAX_TTL_MS,
        )
      : await requestShutdownClaimReportingWithCause(
          label.environment,
          request.operation,
          "update",
          onHostAddressed,
          SHUTDOWN_CLAIM_MAX_TTL_MS,
        )
    : request.operation === "uninstall" && !transferredUninstall
      ? await requestCooperativeShutdown(
          label.environment,
          request.operation,
          request.purpose,
        )
      : request.purpose !== "update"
        ? await requestCooperativeShutdownReporting(
            label.environment,
            request.operation,
            request.purpose,
            onHostAddressed,
          )
        : await requestCooperativeShutdownReportingWithCause(
            label.environment,
            request.operation,
            "update",
            onHostAddressed,
          );
  logger.info(
    holdForSweep
      ? "Asked for a shutdown claim before ending the host task"
      : "Asked the host to stand down before ending its task",
    {
      operation: request.operation,
      intent: request.purpose === "update" ? "restart" : request.purpose,
      outcome: outcome.kind,
    },
  );
  if (
    outcome.kind === "busy" &&
    (request.operation !== "uninstall" || transferredUninstall)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message:
        request.operation === "uninstall"
          ? "The host has work in progress. Retry once it finishes."
          : "The host has work in progress. Retry once it finishes, or use --force to stop it anyway.",
      details: { label: label.id },
      exitCode: 1,
    });
  }
  return outcome.kind === "granted" ? outcome : null;
}

async function stopTask(
  label: ServiceLabel,
  run: ProcessRunner,
  deps: WindowsControllerDeps,
  createRunner: WindowsRunnerFactory,
  stop: WindowsHostStop,
): Promise<void> {
  const reportAddressed = onceOnly(stop.onHostAddressed);
  const grant = stop.force
    ? null
    : await askHostToStandDown(label, run, stop.standDown, reportAddressed);
  let actuatorDispatched = false;
  const guarded = guardedHostStop() !== undefined;
  const runActuator =
    grant === null && !guarded
      ? run
      : createRunner(
          grant === null
            ? null
            : () => grant.verifyAddressedProcess(actuatorDispatched),
          (timeoutMs) => {
            // Ownership and target reads can consume the TTL. Check at
            // dispatch and reserve the child's timeout and exit grace so a
            // subsequent kill cannot start under an expired claim.
            if (
              grant !== null &&
              performance.now() + timeoutMs + PROCESS_TIMEOUT_KILL_GRACE_MS >=
                grant.expiresNoEarlierThan
            ) {
              throw new WindowsShutdownClaimExpiring(label);
            }
            // Only after our first actuator can missing metadata be a
            // consequence of this stop.
            actuatorDispatched = true;
            if (guarded) noteStopTargetProgress("stop-ran");
          },
        );
  try {
    if (reportAddressed !== null) {
      const before = await readHostPidMetadataEvidence(label.environment);
      if (
        before.kind === "read" &&
        !publishedHostProcessGone(before.metadata)
      ) {
        reportAddressed();
      }
    }
    await endOwnedTask(label, runActuator, WINDOWS_SCHTASKS_END_TIMEOUT_MS);
    await killVerifiedProcessTree(
      label,
      run,
      deps,
      callerOnlyKillScope(),
      runActuator,
    );
  } catch (error) {
    await grant?.release();
    throw error;
  }
}

class WindowsShutdownClaimExpiring extends CliError {
  constructor(label: ServiceLabel) {
    super({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message:
        "The host's shutdown claim is about to expire. Retry the command to finish stopping the host.",
      details: { label: label.id },
      exitCode: 1,
    });
  }
}

/**
 * `/End` the task's running instance, through the ownership gate. A task that
 * is not this account's is not ended - a stop then means only "nothing of
 * this account's is left running", which the caller-scoped sweep after it
 * still makes true - and that is not an error.
 */
async function endOwnedTask(
  label: ServiceLabel,
  run: ProcessRunner,
  timeoutMs: number,
): Promise<void> {
  const end = await gateWindowsTaskVerb(label, "end", taskOwnershipDeps(label));
  if (end.kind === "not-owned") return;
  await end.exec(run, {
    env: undefined,
    cwd: undefined,
    timeoutMs,
    tolerateNonZeroExit: true,
  });
}

/**
 * Whether any slot process - the host, or anything else the slot match
 * names - sits above `pid`, over the scan's validated parent edges only
 * (`ancestorsOf` stops at an edge the scan could not vouch for).
 */
function slotProcessIsAncestorOf(
  table: readonly WindowsProcessTableRow[],
  pid: number,
): boolean {
  const parents = new Map<number, number>();
  const slot = new Set<number>();
  for (const row of table) {
    parents.set(row.processId, row.parentProcessId);
    if (row.slot) slot.add(row.processId);
  }
  return ancestorsOf(pid, parents).some((ancestor) => slot.has(ancestor));
}

/** Most links of the caller's claimed parent chain one classification line names. */
const CLASSIFICATION_LOG_LINKS = 8;

/**
 * Logs one debug line (`diagnostics`, null where no CLI log may be written)
 * with every fact the verdict rests on, whichever way it returns.
 */
export async function windowsHostStopTarget(
  label: ServiceLabel,
  pid: number,
  run: ProcessRunner,
  diagnostics: ILogger | null,
): Promise<{
  readonly ancestry: WindowsHostAncestry;
  readonly callerStartIdentity: string | null;
  readonly slotObserved: boolean;
} | null> {
  const metadata = await readHostPidMetadata(label.environment);
  const read = await readSlotProcessTable(
    hostHomeDir(label.environment),
    run,
    pid,
  );
  const table = read.rows;
  let facts: { readonly [key: string]: LogValue } = {
    tableRows: null,
    tableMiss: read.miss,
  };
  try {
    if (table === null)
      return {
        ancestry: "unknown",
        callerStartIdentity: null,
        slotObserved: metadata !== null && !publishedHostProcessGone(metadata),
      };
    const rows = new Map(table.map((row) => [row.processId, row]));
    const parents = new Map(
      table.map((row) => [
        row.processId,
        olderScannedParent(row, rows)?.processId ?? 0,
      ]),
    );
    const ancestors = ancestorsOf(pid, parents);
    const parent =
      ancestors[0] === undefined ? undefined : rows.get(ancestors[0]);
    const caller = rows.get(pid);
    const callerStartIdentity = caller?.callerStartIdentity ?? null;
    const hostIndex = metadata === null ? -1 : ancestors.indexOf(metadata.pid);
    // An interpreter can match the slot by mentioning a path. Only the
    // published process incarnation can identify the host through that match.
    const identity: PublishedProcessIdentityVerdict | null =
      metadata !== null && (hostIndex !== -1 || parent?.slot === true)
        ? await getPublishedProcessIdentityVerdict(
            metadata.pid,
            metadata.processStartIdentity,
          )
        : null;
    const hostConfirmed = identity === "current";
    const direct =
      hostIndex === 0 &&
      (hostConfirmed ||
        (parent?.slot === true && identity === "indeterminate"));
    facts = {
      tableRows: table.length,
      tableMiss: null,
      callerRow: caller !== undefined,
      links: classificationLinks(pid, rows, metadata?.pid ?? null),
      hostIndex,
      parentSlot: parent?.slot ?? null,
      identity,
      identityRecorded:
        metadata === null ? null : metadata.processStartIdentity !== null,
      // The verdict folds a liveness read it could not settle into
      // "indeterminate"; read again only then, to tell that apart from a
      // start-time comparison that could not be made.
      liveness:
        diagnostics !== null &&
        identity === "indeterminate" &&
        metadata !== null
          ? await probeProcessLivenessAsync(metadata.pid)
          : null,
    };
    if (direct || (hostConfirmed && hostIndex !== -1)) {
      return {
        ancestry: direct ? "direct" : "indirect",
        callerStartIdentity,
        slotObserved: true,
      };
    }
    // The scan itself has the slot paths in its command line. It is part of
    // this caller's spared branch, not evidence of a live host to stop.
    const slot = table.filter(
      (row) =>
        row.slot &&
        row.processId !== pid &&
        !ancestorsOf(row.processId, parents).includes(pid),
    );
    if (slot.length === 0) {
      return metadata === null || publishedHostProcessGone(metadata)
        ? null
        : { ancestry: "unknown", callerStartIdentity, slotObserved: true };
    }
    if (!hostConfirmed && parent?.slot === true)
      return {
        ancestry: "slot-parent",
        callerStartIdentity,
        slotObserved: true,
      };

    const oldestPublished =
      metadata === null ? Infinity : (rows.get(metadata.pid)?.created ?? 0);
    const oldestSlot = slot.reduce(
      (oldest, row) => Math.min(oldest, row.created),
      oldestPublished,
    );
    const outside =
      hostIndex === -1 &&
      caller !== undefined &&
      hasNoWindowsSlotAncestor(caller, rows, oldestSlot);
    return {
      ancestry: outside ? "none" : "unknown",
      callerStartIdentity,
      slotObserved: true,
    };
  } finally {
    diagnostics?.debug("Windows hand-off classification", facts);
  }
}

/**
 * The caller's claimed parent chain as the scan saw it, link by link, up to
 * the published host: followed past an edge the classification rejects, so
 * the line shows which link failed and why.
 */
function classificationLinks(
  pid: number,
  rows: ReadonlyMap<number, WindowsProcessTableRow>,
  publishedPid: number | null,
): LogValue[] {
  const links: LogValue[] = [];
  const seen = new Set<number>([pid]);
  let child = rows.get(pid);
  while (child !== undefined && links.length < CLASSIFICATION_LOG_LINKS) {
    const claimed = child.claimedParentProcessId;
    if (claimed === 0 || seen.has(claimed)) break;
    seen.add(claimed);
    const parent = rows.get(claimed);
    links.push({
      pid: child.processId,
      parentPid: claimed,
      parentPresent: parent !== undefined,
      parentValidated: child.parentProcessId === claimed,
      parentAge: parentAgeOf(child, parent),
      parentSlot: parent?.slot ?? null,
      parentPublishedHost: claimed === publishedPid,
    });
    if (claimed === publishedPid) break;
    child = parent;
  }
  return links;
}

function parentAgeOf(
  child: WindowsProcessTableRow,
  parent: WindowsProcessTableRow | undefined,
): "older" | "equal" | "younger" | "unknown" {
  if (parent === undefined || parent.created <= 0 || child.created <= 0)
    return "unknown";
  if (parent.created === child.created) return "equal";
  return parent.created < child.created ? "older" : "younger";
}

function olderScannedParent(
  child: WindowsProcessTableRow,
  rows: ReadonlyMap<number, WindowsProcessTableRow>,
): WindowsProcessTableRow | undefined {
  if (
    child.parentProcessId === 0 ||
    child.parentProcessId !== child.claimedParentProcessId
  )
    return undefined;
  const parent = rows.get(child.parentProcessId);
  return parent !== undefined &&
    parent.created > 0 &&
    parent.created < child.created
    ? parent
    : undefined;
}

/** A move can stop processes from every host home in its source. */
export async function windowsDataMoveStopTarget(
  hostHomes: readonly string[],
  pid: number,
  run: ProcessRunner,
): Promise<{
  readonly ancestry: WindowsHostAncestry;
  readonly callerStartIdentity: string | null;
  readonly slotObserved: boolean;
}> {
  const { rows } = await readSlotProcessTable(hostHomes, run, pid);
  const published = new Set<number>();
  let unknown = false;
  if (rows !== null) {
    const pids = new Set(rows.map((row) => row.processId));
    const evidence = await Promise.all(
      hostHomes.map(async (home) => {
        const record = await readHostPidMetadataEvidenceAt(
          join(home, "pid.json"),
          null,
        );
        if (record.kind === "absent") return;
        if (record.kind === "unreadable") return "unknown";
        const { pid, processStartIdentity } = record.metadata;
        const verdict = await getPublishedProcessIdentityVerdict(
          pid,
          processStartIdentity,
        );
        if (verdict === "dead" || verdict === "mismatch") return;
        return verdict === "current" && pids.has(pid) ? pid : "unknown";
      }),
    );
    for (const host of evidence) {
      if (host === "unknown") unknown = true;
      else if (host !== undefined) published.add(host);
    }
  }
  const scope = handoffSlotAncestry(
    rows?.map((row) =>
      published.has(row.processId) ? { ...row, slot: true } : row,
    ) ?? null,
    pid,
  );
  return {
    // Even a direct host child cannot coordinate quiescence from that tree.
    ancestry:
      scope === "inside-slot"
        ? "indirect"
        : scope === null || unknown
          ? "unknown"
          : "none",
    callerStartIdentity:
      rows?.find((row) => row.processId === pid)?.callerStartIdentity ?? null,
    slotObserved: scope !== "no-live-slot" || unknown,
  };
}

export async function proveWindowsHandoffWorkerAncestry(
  hostHome: string,
  pid: number,
  run: ProcessRunner,
): Promise<"outside-slot" | "no-live-slot" | null> {
  const { rows } = await readSlotProcessTable(hostHome, run, null);
  const scope = handoffSlotAncestry(rows, pid);
  return scope === "inside-slot" ? null : scope;
}

function handoffSlotAncestry(
  table: readonly WindowsProcessTableRow[] | null,
  pid: number,
): "inside-slot" | "outside-slot" | "no-live-slot" | null {
  if (table === null) return null;
  const rows = new Map(table.map((row) => [row.processId, row]));
  const caller = rows.get(pid);
  if (caller === undefined || caller.slot) return null;
  const parents = new Map(
    table.map((row) => [row.processId, row.parentProcessId]),
  );
  // The scan subprocess mentions slot paths but is under the caller.
  const slot = table.filter(
    (row) => row.slot && !ancestorsOf(row.processId, parents).includes(pid),
  );
  if (slot.length === 0) return "no-live-slot";
  if (ancestorsOf(pid, parents).some((ancestor) => rows.get(ancestor)?.slot))
    return "inside-slot";
  const oldestSlot = slot.reduce(
    (oldest, row) => Math.min(oldest, row.created),
    Infinity,
  );
  return hasNoWindowsSlotAncestor(caller, rows, oldestSlot)
    ? "outside-slot"
    : null;
}

function hasNoWindowsSlotAncestor(
  start: WindowsProcessTableRow,
  rows: ReadonlyMap<number, WindowsProcessTableRow>,
  oldestSlot: number,
): boolean {
  let child = start;
  while (child.claimedParentProcessId !== 0) {
    const parent = olderScannedParent(child, rows);
    if (parent === undefined || parent.slot) return false;
    // An ancestor older than every slot process cannot descend from any of them.
    if (parent.created < oldestSlot) return true;
    child = parent;
  }
  return child.parentProcessId === 0;
}

function onceOnly(callback: (() => void) | null): (() => void) | null {
  if (callback === null) return null;
  let fired = false;
  return () => {
    if (fired) return;
    fired = true;
    callback();
  };
}

// `schtasks /End` can leave the host's child `node` process orphaned. A wrapper
// ending does not prove its children ended. A stale host keeps serving its port, and
// (worse) its CWD stays open inside the install dir, so the next install-swap
// rename fails with EBUSY. Kill the processes a slot-scoped scan verifies by
// exe path/command line - that covers the recorded pid.json host too, when it
// is genuinely still the host.
//
// There is no unverified fallback. An unreadable scan used to degrade to
// `taskkill` on the pid.json pid, which is both weaker than it looks (Windows
// may have recycled that pid for an unrelated process) and, worse, silent: the
// caller went on to delete the pid metadata and report the host stopped while
// descendants the fallback never enumerated kept running and kept the install
// dir open. Every exit below therefore either PROVES the slot is empty with a
// scan or throws. Refusing before anything is killed is the safer half of that
// trade: a stop that cannot be verified leaves the tree whole for the next
// attempt instead of half torn down.
//
// NEVER a tree kill (`taskkill /T`). This CLI is routinely a CHILD of the host
// it is stopping - a maintenance RPC, the reconciler, or a person's command in
// a Traycer-hosted terminal - and a tree kill walks down from the host and
// kills it mid-update: the host is gone, the updater is gone, and nothing
// finishes the swap. The scan computes which pids to kill
// (`computeWindowsHostKillSet`) and each one is killed individually, deepest
// first (`orderWindowsKillsDescendantsFirst`) so a child is issued its kill
// before the parent whose death would orphan it. That ordering is a courtesy,
// not a mechanism - a process spawned after the snapshot is in no ordering of
// this list, and what actually catches it is the victim carry-over below.
// `TerminateProcess` on a parent leaves its children running, the VBS launcher
// re-runs the host only on exit 75 (the refreshed-slot signal) and never after a
// kill, and the CLI-side supervisor is already silenced by the stop intent
// written before any of this.
//
// Killed by IDENTITY, not by pid. The scan proves a row is the host's by its
// pid AND its creation time, but a pid is only a name: a victim can exit on its
// own between the snapshot and the kill - an agent does the moment the pipe to
// its just-killed host closes - and Windows hands pids out again eagerly.
// `taskkill /F /PID` re-resolves the integer at kill time,
// so in that window it terminates whatever now wears the number: a process the
// scan never saw, which the carry-over cannot protect because it only reasons
// about rows that were in a snapshot. `killProcessIdentities` therefore hands
// each round's victims to ONE PowerShell script that opens a handle to the pid,
// checks the creation time through that handle against the one the scan
// recorded, and terminates through the same handle. An open handle keeps the
// process object - and with it the pid - alive, so the process the check
// passed is the process the kill reaches. A mismatch is a reused pid and is
// skipped; the next scan lists whatever is really there. A victim whose
// creation time the scan could not read (0) is skipped for the same reason -
// there is no identity to check - and surfaces as a survivor if it persists;
// no live slot process is known to lack one (pid 0 and System have none, and
// neither is ever in a kill set).
//
// Not a tree kill also means nothing sweeps up what is spawned DURING the
// kill. The scan is a snapshot, so a child the host or one of its agents
// starts after `Get-CimInstance` materializes the table is in no round's kill
// set; killing its parent orphans it, and the caller goes on to delete the pid
// metadata while it still holds the install dir open. So this rescans and
// kills again until a scan comes back empty. Each round kills exactly what
// THAT round's scan returned - the scan verifies by exe path/command line, so
// a pid Windows recycled between rounds is simply not in it.
//
// `WINDOWS_KILL_CONVERGENCE_ROUNDS` counts KILL passes, so the loop scans one
// more time than it kills: the last scan is always a confirming one, and an
// empty scan is the ONLY way out that reports success.
//
// Known and deliberately not mechanised: `TerminateProcess` is asynchronous -
// the confirming scan can briefly still list a pid the previous round killed.
// The bound absorbs one such round (that pid is gone by the next scan and the
// loop converges normally). If the live Windows run shows this flaking, the
// lever is a short settle before the re-scan, NOT a wider bound: more rounds
// would only spend more time re-killing the same pids.
//
// ONE implementation for every caller, told apart only by `scope`
// (`WindowsTreeKillScope`): `stopService` and the install swap's escalation
// pass no root, exclude this CLI and seed every slot-matched process; the
// supervisor's lifecycle teardown (`killSupervisedHostTree`) passes its own
// host child as the root, excludes itself and seeds NOTHING else, so the tree
// under it dies while the supervisor - which is that tree's parent, and would
// otherwise spare all of it as "the CLI's own branch" - survives to exit on
// its own terms, and so does every process the slot match would name that the
// supervisor did not spawn.
async function killVerifiedProcessTree(
  label: ServiceLabel,
  run: ProcessRunner,
  deps: WindowsControllerDeps,
  scope: WindowsTreeKillScope,
  runKill: ProcessRunner | null,
): Promise<void> {
  // The root's identity, fixed at its first sighting: the creation time the
  // first scan that placed it recorded. A pid is only a name, and a root that
  // exits mid-loop can hand its number on; later rounds seed the root only
  // while the row still carries this birth. Unplaced (`null`) until a scan
  // shows the root as a VALIDATED child of an excluded process - the edge the
  // scan itself vouches for (`PARENT_EDGE_VALIDATION_SCRIPT_LINES`) is what
  // proves the row is the process the caller spawned.
  let rootCreated: number | null = null;
  // What earlier rounds placed in the host's tree - killed, or spared as one of
  // this CLI's own ancestors - with the age each had when it was seen. The
  // loop's memory: once a parent is dead the table can no longer prove its
  // children belong to the slot, and this is the only thing that still can.
  //
  // Per INCARNATION, appended and never replaced. A pid can be killed twice as
  // two different processes (the first lingers in an asynchronous
  // `TerminateProcess`, or is reused and the newcomer is slot-matched too), and
  // each kill is evidence about the rows born during THAT holder's lifetime. A
  // map that kept only the latest would let a newer holder of a pid erase what
  // the loop learned about the previous holder's children, and a row born inside
  // the older window would read as "older than the victim" - decided, and
  // wrongly, as somebody else's.
  const priorVictims = new Map<number, WindowsKillVictim[]>();
  // The other half of that memory: pids an earlier round could place neither in
  // the slot nor out of it, against the age the row wearing each one had then.
  // Uncertainty has to cross a round boundary for the same reason a kill does.
  // The row that made a pid undecided is under no obligation to still be there
  // next round - it can exit, or spawn a child and then exit - and without this
  // the child arrives as an ordinary orphan claiming a pid nothing remembers,
  // which reads as convergence. Only the age is kept: `classifyAgainstSuspect`
  // shows a suspect's upper bound cannot change any verdict. Per incarnation,
  // for the same reason as the victims: a later, unrelated holder of the pid
  // that also cannot be placed must not narrow what an earlier holder's child
  // can be suspected of.
  const priorSuspects = new Map<number, number[]>();
  // The third: this CLI's own ancestors, by IDENTITY (pid and creation time),
  // for every incarnation a round saw them as ancestors. Their windows go into
  // `priorVictims` like a kill's, which is what places their other children;
  // this is what keeps THEM protected. The live ancestor walk proves ancestry
  // only through live edges, and a wrapper between the shell and the CLI can
  // exit between rounds - the shell then sits in the table as an orphan
  // claiming a remembered pid, inside a remembered window, and would be seeded
  // and killed as an ordinary host descendant. The identity says it is the
  // same process the loop already decided never to kill; a reused pid with a
  // different birth matches nothing.
  const priorProtected = new Map<number, number[]>();
  // The triple, by reference: the maps below are mutated in place at the end
  // of every round, so this is built once and always reflects the latest round.
  const memory: WindowsKillMemory = {
    victims: priorVictims,
    suspects: priorSuspects,
    protectedAncestors: priorProtected,
  };
  // The previous round's kills that threw, for a handle-bound probe to confirm
  // or clear once that round is over (`reportFailedKillsStillRunning`). Every
  // kill round is followed by a scan - the loop scans once more than it kills -
  // and the probe runs beside it, so none goes unchecked.
  let failedKills: readonly WindowsFailedKill[] = [];
  for (let round = 0; round <= WINDOWS_KILL_CONVERGENCE_ROUNDS; round += 1) {
    // BEFORE the scan, and that ordering is the soundness argument for the
    // whole carry-over: every victim this round selects is one the scan below
    // observed alive, so each was still holding its pid at this instant. Read
    // after the scan - or worse, just before the kills - the bound would cover
    // time in which the victim may already have exited and its pid been reused.
    //
    // Strictly, "existed at this instant" holds for every victim the scan could
    // have observed: one BORN during the enumeration did not exist here, and
    // gets `created > seenAliveAt` - an empty window that attributes nothing to
    // it. That is the safe direction: an empty window refuses every claim on
    // that pid rather than admitting one it cannot support.
    const seenAliveAt = deps.now();
    const table = await scanSlotProcessTable(label, run, null);
    await reportFailedKillsStillRunning(failedKills, label, run);
    failedKills = [];
    if (table === null) {
      // Before the first kill this refuses to start; after one it refuses to
      // claim the tree came down. Both are the same statement - we cannot see
      // the slot, so we cannot say what is in it - and neither may be softened
      // into a success the caller would act on by purging pid.json.
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          `could not enumerate the ${label.id} host process tree: the PowerShell process scan failed or timed out. ` +
          "Refusing to report the host stopped. Retry, or end the Traycer host processes from Task Manager.",
        details: { label: label.id, killRoundsCompleted: round },
        exitCode: 1,
      });
    }
    // The kill boundary, and the only place a pid has to be POSITIVE: the scan
    // and its algebra work over an unfiltered table that includes pid 0, and
    // `isKillableProcessId` is what keeps 0 - and our own pid - out of an argv.
    const placedRoot = placeKillRoot(table, scope, rootCreated);
    if (placedRoot !== null) rootCreated = placedRoot.created;
    const killSet = computeWindowsTreeKillSet(
      table,
      {
        placedRoot: placedRoot === null ? null : placedRoot.processId,
        excludedPids: scope.excludedPids,
        seedSlotMatches: scope.seedSlotMatches,
      },
      memory,
    );
    const listed = uniqueProcessIds(killSet.kill);
    // At the round bound a listing is about to fail the stop, and a listing is
    // no proof: an exited process can stay in the table while another process
    // still holds a handle to it. So there, and
    // only there, each listed process is asked through its own handle first
    // (`killSetStillRunning`); what has exited drops out, and a kill set that
    // empties converges below exactly as an empty scan does.
    const pids =
      round === WINDOWS_KILL_CONVERGENCE_ROUNDS && listed.length > 0
        ? await killSetStillRunning(listed, table, run)
        : listed;
    const unattributed = uniqueProcessIds(killSet.unattributed);
    const undecided = uniqueProcessIds(killSet.undecided);
    const protectedAncestors = uniqueProcessIds(killSet.protectedAncestors);
    if (pids.length === 0) {
      // Nothing left to kill - but that is only convergence if nothing is
      // UNDECIDED. A row claiming a killed host process as its parent, born
      // after that parent was last seen alive, may be a stranger wearing a
      // recycled pid or may be a host child spawned in its parent's last
      // moments. Killing it risks a stranger; ignoring it reports a stop while
      // a host process runs on and the caller goes off to delete the pid
      // metadata. Neither is ours to choose silently, so the stop fails and
      // names them - them and everything under them, since a subtree hanging
      // off an undecided process is exactly as undecided as its root.
      if (unattributed.length > 0) {
        // "Run the command again" was the wrong advice and is deliberately
        // gone, for the opposite of the obvious reason: a rerun would very
        // likely SUCCEED, and that success would prove nothing. This memory
        // is invocation-local; a fresh stop starts with no victims and no
        // suspects, so the same orphan arrives as an ordinary process with a
        // parent nobody remembers, and with no slot match left the loop
        // converges around it. The rerun cannot certify the orphan as
        // unrelated, it can only forget the question. Ending the named
        // processes is what actually changes the answer, and it is the one
        // instruction that also works when they turn out to be strangers
        // wearing recycled pids.
        throw cliError({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message:
            `refusing to report the ${label.id} host stopped: ${unattributed.length} process(es) could be neither tied to this slot nor ruled out of it ` +
            "(each claims a process this stop killed, spared as its own ancestor, or could not place, as its parent, or descends from one, " +
            "and was created after that parent was last seen alive or carries an unreadable creation time): " +
            `pids ${unattributed.join(", ")}. End them from Task Manager, then retry.`,
          details: { label: label.id, unattributedPids: unattributed },
          exitCode: 1,
        });
      }
      // Converged, and the only success: a scan taken AFTER the previous
      // round's kills found nothing left in this slot and nothing undecided.
      // Round 0 reaches here whenever there was never anything to kill, which
      // is the ordinary stop of a host that already exited - one scan, no
      // kills.
      return;
    }
    // Out of kill passes with the slot still occupied. Falling through here
    // would report exactly what a converged scan reports, which is the one
    // thing this function must never do: name the survivors instead, so the
    // caller's error says which processes to deal with.
    if (round === WINDOWS_KILL_CONVERGENCE_ROUNDS) {
      // The undecided rows travel with the survivors. This exit is the one the
      // user acts on, and a list that names only what we could prove sends
      // them to Task Manager with half the slot: the pids we could not place
      // are as likely to be what is holding the install dir open, and they are
      // the ones nobody else is going to point at.
      const undecided =
        unattributed.length > 0
          ? ` ${unattributed.length} further process(es) could not be placed either way: pids ${unattributed.join(", ")}.`
          : "";
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          `${label.id} host processes are still running after ${WINDOWS_KILL_CONVERGENCE_ROUNDS} kill rounds (pids ${pids.join(", ")}).${undecided} ` +
          "End them from Task Manager, then retry.",
        details: {
          label: label.id,
          survivingPids: pids,
          unattributedPids: unattributed,
          killRounds: WINDOWS_KILL_CONVERGENCE_ROUNDS,
        },
        exitCode: 1,
      });
    }
    // The ages from the snapshot the kill set was computed from. They serve
    // twice: as the identity each kill is checked against, and as what the
    // memory below records. A row is always in the table it was selected
    // from, so the fallback age is unreachable; 0 is the value the kill
    // refuses to act on and the next round refuses to link anything to, which
    // is the right way for it to be wrong.
    const created = new Map(table.map((row) => [row.processId, row.created]));
    failedKills = await killProcessIdentities(
      orderWindowsKillsDescendantsFirst(pids, table).map((pid) => ({
        processId: pid,
        created: created.get(pid) ?? 0,
      })),
      label,
      runKill ?? run,
    );
    // Remembered AFTER the kill, from the snapshot the kill was computed from,
    // so each victim's age is the one it had while it was alive. Remembered
    // whether or not the kill reached it: a victim that exited on its own
    // before its kill, or whose pid a stranger had already taken, was still
    // placed in the host's tree by the scan that saw it alive at
    // `seenAliveAt`, and the children born inside that window are the host's.
    //
    // A pid killed again in a later round gets a second entry with that
    // round's `seenAliveAt`, and the wider window is the honest bound: its
    // scan saw the pid alive too, so the interval in which the pid was
    // demonstrably still the victim's genuinely extends to there. The earlier
    // entry stays; nothing it proved has become false.
    for (const pid of pids) {
      rememberIncarnation(priorVictims, pid, {
        created: created.get(pid) ?? 0,
        seenAliveAt,
      });
    }
    // The CLI's own placed ancestors go into the same map, with the same
    // window, though nothing was done to them: the shell the host spawned to
    // run this CLI is a host descendant, its other children are the host's, and
    // it can exit between rounds like anything else. A child it spawns after
    // this scan then claims its pid as an orphan, and the window is what says
    // whether that child was born while the shell was demonstrably the host's
    // (seed) or after the last time this loop saw it (undecided). Without the
    // entry the claim matches nothing and the child reads as convergence.
    for (const pid of protectedAncestors) {
      rememberIncarnation(priorVictims, pid, {
        created: created.get(pid) ?? 0,
        seenAliveAt,
      });
      // And by identity, so the next round still spares it when the edges
      // that proved its ancestry are gone. An unreadable age is no identity:
      // nothing can match it, so nothing is recorded.
      const age = created.get(pid) ?? 0;
      if (age !== 0) rememberIncarnation(priorProtected, pid, age);
    }
    // Recorded from the same snapshot, and only ever added to. What is kept is
    // evidence about CLAIMS: a later row that names this pid as its parent, born
    // after the incarnation seen here, is undecided - even if the next scan does
    // not list the pid at all, which is precisely the case the memory exists
    // for. It is not a verdict on the pid's own row: a row this round could not
    // place is re-classified from scratch next round, and a live parent whose
    // edge validates then clears it (`classifyCarryOverClaim`). A later round
    // that reaches the same pid again adds the incarnation it saw beside the
    // earlier one.
    //
    // From `undecided`, not from the reported subset: the CLI's uncertain
    // ancestors are withheld from the report and the kill, but the shell above
    // the CLI is under no obligation to still be there next round, and its
    // other children then claim a pid that only this entry remembers. The
    // CLI's own descendants are in neither list - they are never the host's.
    for (const pid of undecided) {
      rememberIncarnation(priorSuspects, pid, created.get(pid) ?? 0);
    }
  }
}

/**
 * Who a verified tree kill is FOR, as opposed to what the slot scan finds.
 *
 * - `excludedPids` - the processes issuing the kill. Never killed; their own
 *   descendant branches (the scan and kill PowerShell subprocesses) and their
 *   non-slot ancestors are spared, exactly as `computeWindowsHostKillSet`
 *   has always spared the CLI.
 * - `rootPid` - a process the caller SPAWNED and wants gone with everything
 *   under it, or `null` when the slot scan alone decides. It hangs below an
 *   excluded process by construction, so without it the whole tree would be
 *   spared as that process's own branch. Seeded only once a scan shows it as
 *   a validated child of an excluded process, and afterwards only while it
 *   keeps the birth that scan recorded (`placeKillRoot`).
 * - `seedSlotMatches` - whether every slot-matched process is a victim too.
 *   `true` for a stop of the service's host, which is not the caller's child:
 *   the slot match (an executable under the slot's install paths, or a command
 *   line naming its `host.log` / `pid.json`) is the only way to find it.
 *   `false` for a caller that spawned the host and names it as `rootPid`: the
 *   match is a path test and also names processes nobody spawned for the host
 *   (an editor or a `Get-Content -Wait` on `host.log`), so an UNATTENDED
 *   teardown ends its own root's tree and nothing else.
 */
export interface WindowsTreeKillScope {
  readonly rootPid: number | null;
  readonly excludedPids: ReadonlySet<number>;
  readonly seedSlotMatches: boolean;
}

// `stopService` and the install swap's escalation: no root, only this CLI
// excluded, and the slot match decides. Built per call so it reads
// `process.pid` when the kill runs.
function callerOnlyKillScope(): WindowsTreeKillScope {
  return {
    rootPid: null,
    excludedPids: new Set([process.pid]),
    seedSlotMatches: true,
  };
}

// The root's row in this round's table, when it may be seeded: at its first
// sighting only as a validated child of an excluded process with a readable
// birth, and afterwards only under that same birth. `null` otherwise - the
// root has exited (its children are the carry-over memory's to find), or the
// row wearing its number is a different process.
function placeKillRoot(
  table: readonly WindowsProcessTableRow[],
  scope: WindowsTreeKillScope,
  rootCreated: number | null,
): WindowsProcessTableRow | null {
  if (scope.rootPid === null) return null;
  const row = table.find((candidate) => candidate.processId === scope.rootPid);
  if (row === undefined || row.created === 0) return null;
  if (rootCreated !== null) return row.created === rootCreated ? row : null;
  return scope.excludedPids.has(row.parentProcessId) ? row : null;
}

function rememberIncarnation<T>(
  memory: Map<number, T[]>,
  pid: number,
  incarnation: T,
): void {
  const incarnations = memory.get(pid);
  if (incarnations === undefined) {
    memory.set(pid, [incarnation]);
  } else {
    incarnations.push(incarnation);
  }
}

// One process the round decided to kill: the pid the scan listed and the
// creation time it listed beside it, in the scan's epoch microseconds. The pair
// is the identity; the pid alone is not (see the header of
// `killVerifiedProcessTree`).
export interface WindowsKillTarget {
  readonly processId: number;
  readonly created: number;
}

// The kill script's report on one target. Diagnostic only: the loop never acts
// on it, because the next scan is what it selects victims from - and a
// `failed` report waits for a handle-bound probe after that scan before it is
// logged as a survivor (`WindowsFailedKill`). `reused` is the case this mechanism exists for - the
// pid the scan selected now belongs to a process born at a different time -
// and `unverifiable` is a target whose creation time the scan could not read,
// which is never killed.
export interface WindowsKillOutcome {
  readonly processId: number;
  readonly outcome: string;
}

// How many targets one kill script carries. The script travels on
// `powershell.exe`'s command line, which `CreateProcessW` caps at 32,767
// characters, and the previous per-pid `taskkill` had no aggregate limit to
// inherit. Measured on the script text: a target costs 59 characters with
// its separator at a ten-digit pid and a sixteen-digit age, the fixed body
// is 1,126, so 250 targets are 15,874 - under half the cap, with the
// `powershell.exe -NoProfile -NonInteractive -Command` prefix and Node's
// quoting adding some 50 more. Every realistic round is one script; a slot
// with more processes than this issues several, in order, under the round's
// single deadline (`killProcessIdentities`). Codex P2 on #1762.
export const WINDOWS_KILL_TARGETS_PER_SCRIPT = 250;

// The whole round's kill, in the caller's order: one PowerShell script per
// `WINDOWS_KILL_TARGETS_PER_SCRIPT` targets, all under ONE deadline of
// `WINDOWS_PROCESS_KILL_TIMEOUT_MS`. The restart budget models a round as one
// kill bound, and chunking must not widen it, so a script that no longer fits
// the remaining time is not started: its targets are simply next round's,
// where a fresh scan re-selects whatever is still there, and the round bound
// turns what never converges into the refusal that names it. The deadline is
// measured on the monotonic clock, not `Date.now()`: a wall-clock step during
// the round would either stretch the budget or starve the later scripts.
//
// The script is what turns a pid into an identity: it never terminates a
// process whose creation time it did not just read through the very handle it
// then terminates through. Failures are swallowed for the same reason the
// outcomes are diagnostic - a kill that did not land shows up in the
// confirming scan as a survivor, and the round bound turns that into a
// refusal that names it. The authority error is the one exception, as
// everywhere in this module.
async function killProcessIdentities(
  targets: readonly WindowsKillTarget[],
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<WindowsFailedKill[]> {
  const startedAt = performance.now();
  const failed: WindowsFailedKill[] = [];
  for (
    let start = 0;
    start < targets.length;
    start += WINDOWS_KILL_TARGETS_PER_SCRIPT
  ) {
    const remainingMs = Math.floor(
      WINDOWS_PROCESS_KILL_TIMEOUT_MS - (performance.now() - startedAt),
    );
    if (remainingMs <= 0) {
      createCliLogger(label.environment).warn(
        "Windows host kill round ran out of time; the targets not yet sent wait for the next scan",
        { targets: targets.length, unsent: targets.length - start },
      );
      return failed;
    }
    failed.push(
      ...(await runHandleBoundKillScript(
        targets.slice(start, start + WINDOWS_KILL_TARGETS_PER_SCRIPT),
        remainingMs,
        label,
        run,
      )),
    );
  }
  return failed;
}

// A target whose kill threw, with the identity it was targeted by. Not a
// survivor on the script's word: `Kill()` on a process that is already
// terminating throws a `Win32Exception` (TerminateProcess answers
// STATUS_PROCESS_IS_TERMINATING as access denied), and killing a client hands
// its console host exactly that state - it starts to exit on its own once its
// last client is gone, while the script is still on its way to it. Seen on
// Windows Server 2022: a `host restart` whose round reported
// `failed: Win32Exception` for one of five targets completed with no survivor
// refusal, so no later round selected that pid, and nothing held it later.
// The host's own tree kill gates its WARN the same way
// (`windowsFailedStillRunning` in traycer-host).
interface WindowsFailedKill {
  readonly processId: number;
  readonly created: number;
  readonly outcome: string;
}

// What the handle-bound script does to each target it pins and matches.
type WindowsHandleBoundAction = "kill" | "probe";

// The kill set's processes still running, asked through their own handles
// (`buildHandleBoundKillScript`'s "probe"): `gone` (exited, or no process wears
// the pid) and `reused` (a later process does) drop out. A probe that did not
// run or did not report keeps every one, so the stop refuses as it did.
// Measured on Windows Server 2022: an exited process whose launcher held its
// handle stayed listed until the launcher saw the exit, seconds later.
async function killSetStillRunning(
  pids: readonly number[],
  table: readonly WindowsProcessTableRow[],
  run: ProcessRunner,
): Promise<number[]> {
  const created = new Map(table.map((row) => [row.processId, row.created]));
  const gone = await probeProcessesGone(
    pids.map((pid) => ({ processId: pid, created: created.get(pid) ?? 0 })),
    run,
  );
  return pids.filter((pid) => !gone.has(pid));
}

// The previous round's failed kills, asked again through their own handles
// once that round is over: WARN only the targets still running under the
// identity they were targeted by. Not the scan: an exited process can stay
// listed while another process holds a handle to it
// (`buildHandleBoundKillScript`), so a row is no proof it runs. A probe that reports `gone` (exited, or no
// process wears the pid) or `reused` (a later process does) clears its target,
// which exited on its own - what the kill was for. A probe that did not run or
// did not report keeps every target, since none is then proven gone.
async function reportFailedKillsStillRunning(
  failed: readonly WindowsFailedKill[],
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  if (failed.length === 0) return;
  const cleared = await probeProcessesGone(
    failed.map(({ processId, created }) => ({ processId, created })),
    run,
  );
  const running = failed.filter((kill) => !cleared.has(kill.processId));
  if (running.length === 0) return;
  createCliLogger(label.environment).warn(
    "Windows host kill round left targets running after a failed kill",
    {
      targets: running.length,
      outcomes: running.map((kill) => `${kill.processId}=${kill.outcome}`),
    },
  );
}

// The targets a handle-bound probe proves gone, by pid. The probe is chunked
// like the kill (`WINDOWS_KILL_TARGETS_PER_SCRIPT` targets per script, under
// the same command-line cap), but its chunks run side by side, so the whole
// probe still costs one `WINDOWS_PROCESS_KILL_TIMEOUT_MS`.
async function probeProcessesGone(
  targets: readonly WindowsKillTarget[],
  run: ProcessRunner,
): Promise<ReadonlySet<number>> {
  const chunks: WindowsKillTarget[][] = [];
  for (
    let start = 0;
    start < targets.length;
    start += WINDOWS_KILL_TARGETS_PER_SCRIPT
  ) {
    chunks.push(targets.slice(start, start + WINDOWS_KILL_TARGETS_PER_SCRIPT));
  }
  const gone = await Promise.all(
    chunks.map((chunk) => probeChunkGone(chunk, run)),
  );
  return new Set(gone.flat());
}

// One probe script's `gone` and `reused` pids. Empty when it did not run or
// did not report, which keeps exactly this chunk's targets; the authority
// error is the one exception, as everywhere in this module.
async function probeChunkGone(
  targets: readonly WindowsKillTarget[],
  run: ProcessRunner,
): Promise<number[]> {
  try {
    const result = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        buildHandleBoundKillScript(targets, "probe"),
      ],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_PROCESS_KILL_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    const outcomes = parseKillOutcomeJson(result.stdout);
    if (outcomes === null) return [];
    return outcomes
      .filter((entry) => entry.outcome === "gone" || entry.outcome === "reused")
      .map((entry) => entry.processId);
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return [];
  }
}

async function runHandleBoundKillScript(
  targets: readonly WindowsKillTarget[],
  timeoutMs: number,
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<WindowsFailedKill[]> {
  try {
    const result = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        buildHandleBoundKillScript(targets, "kill"),
      ],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs,
        tolerateNonZeroExit: true,
      },
    );
    const outcomes = parseKillOutcomeJson(result.stdout);
    const logger = createCliLogger(label.environment);
    if (outcomes === null) {
      // The script did not report, so nothing is known about what it did.
      // The confirming scan still decides, but the exit code and stderr
      // belong in a support report, which DEBUG does not reach: our own
      // script's stderr is PowerShell's wording plus pids, no user data. (A
      // timeout, a missing `powershell.exe` and a signal all resolve as
      // exit -1 with empty stderr under `tolerateNonZeroExit`, the runner's
      // contract; the scan shares that blind spot.)
      logger.warn("Windows host kill round produced no readable report", {
        targets: targets.length,
        exitCode: result.exitCode,
        stderr: result.stderr.trim().slice(0, 500),
      });
      return [];
    }
    const rendered = outcomes.map(
      (outcome) => `${outcome.processId}=${outcome.outcome}`,
    );
    const outcomeOf = new Map(
      outcomes.map((outcome) => [outcome.processId, outcome.outcome]),
    );
    const failed: WindowsFailedKill[] = [];
    for (const target of targets) {
      const outcome = outcomeOf.get(target.processId);
      if (outcome !== undefined && outcome.startsWith("failed")) {
        failed.push({ ...target, outcome });
      }
    }
    const unreached = outcomes.filter(
      (outcome) =>
        outcome.outcome !== "killed" &&
        outcome.outcome !== "gone" &&
        !outcome.outcome.startsWith("failed"),
    );
    if (unreached.length > 0) {
      // A target the kill did not reach and that may still be alive: a
      // reused pid (the case this exists for, and rare), or no identity to
      // check. EVERY target `reused` is the signature of the two
      // creation-time sources disagreeing, which the live Windows run exists
      // to rule out - and the one thing the survivor refusal the user sees
      // cannot tell them. A refused kill (`failed: <type>`) is not named
      // here: the probe after the next scan says whether it survived
      // (`WindowsFailedKill`).
      logger.warn("Windows host kill round left targets unreached", {
        targets: targets.length,
        outcomes: rendered,
      });
    } else {
      logger.debug("Windows host kill round completed", {
        targets: targets.length,
        outcomes: rendered,
      });
    }
    return failed;
  } catch (cause) {
    if (
      isServiceMutationAuthorityError(cause) ||
      isShutdownClaimAddressedProcessError(cause) ||
      cause instanceof WindowsShutdownClaimExpiring
    ) {
      throw cause;
    }
    createCliLogger(label.environment).debug(
      "Windows host kill round did not complete; the next scan decides",
      { targets: targets.length, cause: describeCause(cause) },
    );
    return [];
  }
}

/**
 * The handle-bound kill, as a Windows PowerShell 5.1 script over `targets`.
 *
 * Per target, in order: `GetProcessById` (throws when nothing wears the pid),
 * then `.Handle`, which opens a process handle and caches it on the object.
 * From that line on the kernel keeps the process object alive for as long as
 * the handle is open, so the pid cannot be reused underneath us, and every
 * later member call on the object - `StartTime`, `Kill` - goes through that
 * same cached handle rather than re-resolving the pid. `StartTime` is then
 * normalised the way the table scan normalises `CreationDate`
 * (`ROW_CREATION_SCRIPT_LINES`): UTC, ticks since the Unix epoch, truncated to
 * microseconds. Both come from the kernel's creation FILETIME, so for one and
 * the same process they agree to the microsecond. A match is the scan's
 * process and is killed; anything else is skipped and reported, and the
 * confirming scan says what that pid really is now.
 *
 * NOT the scan's `Ticks / 10` though. The scan's ticks are multiples of 10 by
 * construction - CIM carries `CreationDate` as a DMTF datetime with six
 * fractional digits - so its division is exact and PowerShell keeps it a
 * `[long]`. `StartTime` keeps the FILETIME's 100 ns digit, and PowerShell's
 * `/` on a non-exact `[long]` quotient goes through `[double]`, whose
 * precision past 2^53 (ticks since 1970 passed that in 1998, and pass 2^54
 * in January 2027, where it halves again) is 2 ticks: a `...9` rounds up to
 * `...10`, the floor lands one microsecond high, and an
 * exact comparison refuses to kill the host - every stop, for as long as that
 * host lives, with nothing above DEBUG to say why. Falsification, on Windows
 * PowerShell 5.1: `[long][math]::Floor([long]17870000000000019 / 10)` prints
 * `1787000000000002`. `($t - ($t % 10)) / 10` is integer arithmetic
 * throughout. The comparison then allows a difference of 1 µs, which absorbs
 * WMI rounding rather than truncating its last digit; it admits no stranger,
 * because a reused pid is born after the victim exited, which is after the
 * scan that saw the victim alive - never within a microsecond of the
 * victim's own birth.
 *
 * `.Handle` asks for full access to the process. Same-user processes at the
 * same integrity level grant it, which is every process the host and its
 * agents are; the case that refuses it - an elevated host from an unelevated
 * CLI - refuses `PROCESS_TERMINATE` too, so nothing `taskkill /F` could have
 * ended is out of reach here. A refusal is reported as `failed`, and the
 * survivor shows up in the confirming scan like any other.
 *
 * Every statement inside the `try` is a .NET member access, and those throw
 * terminating errors whatever `$ErrorActionPreference` says; the setting is
 * there so nothing outside the `try` can half-succeed silently either.
 * PowerShell wraps a member's exception - `MethodInvocationException` for a
 * method, `GetValueInvocationException` for a property getter such as
 * `.Handle` - and both derive from `RuntimeException`, which is what the
 * catch unwraps so the report names the real cause (`ArgumentException` is
 * "not running").
 *
 * The literal holds only integers this module produced (`WindowsKillTarget`
 * from the scan's own JSON), never text, so there is nothing to quote and no
 * argument-injection surface.
 *
 * `action` "kill" terminates the matched process. "probe" acts on nothing: the
 * matched process is `gone` when its handle says it has exited, `running`
 * otherwise. An exited process can stay in the process table - pid,
 * creation time and all - while another process still holds a handle to it,
 * so neither a scan row nor a successful pin proves it is running; only the
 * handle does. The same rule decides a kill that threw (`Kill()` on a process
 * already exiting throws): a matched process whose handle reports `HasExited`
 * is `gone`, and `failed` only otherwise. Measured on Windows Server 2022: an
 * orphan codex whose launcher held its handle was listed for seconds after it
 * exited, and a kill round's table re-check named it a survivor. A handle
 * opened by an unrelated process did not keep a killed child listed (4 of 4
 * runs), so which holders do is not established; this rule does not depend on
 * it. traycer-host's handle-bound script carries the same rule.
 */
function buildHandleBoundKillScript(
  targets: readonly WindowsKillTarget[],
  action: WindowsHandleBoundAction,
): string {
  const literal = targets
    .map(
      (target) =>
        `  @{ ProcessId = ${killTargetInteger(target.processId)}; Created = ${killTargetInteger(target.created)} }`,
    )
    .join(",\n");
  const act =
    action === "probe"
      ? [
          "        if ($process.HasExited) { $outcome = 'gone' }",
          "        else { $outcome = 'running' }",
        ]
      : ["        $process.Kill()", "        $outcome = 'killed'"];
  return [
    "$ErrorActionPreference = 'Stop'",
    "$targets = @(",
    literal,
    ")",
    "$results = foreach ($target in $targets) {",
    "  $process = $null",
    "  $matched = $false",
    "  $outcome = 'unverifiable'",
    "  try {",
    "    if ([long]$target.Created -gt 0) {",
    "      $process = [System.Diagnostics.Process]::GetProcessById([int]$target.ProcessId)",
    "      $null = $process.Handle",
    "      $ticks = ($process.StartTime.ToUniversalTime() - [datetime]'1970-01-01').Ticks",
    "      $started = [long](($ticks - ($ticks % 10)) / 10)",
    "      if ([math]::Abs($started - [long]$target.Created) -le 1) {",
    "        $matched = $true",
    ...act,
    "      } else {",
    "        $outcome = 'reused'",
    "      }",
    "    }",
    "  } catch {",
    "    $reason = $_.Exception",
    "    if ($reason -is [System.Management.Automation.RuntimeException] -and $null -ne $reason.InnerException) {",
    "      $reason = $reason.InnerException",
    "    }",
    "    if ($reason -is [System.ArgumentException]) { $outcome = 'gone' }",
    "    else {",
    "      $outcome = 'failed: ' + $reason.GetType().Name",
    "      if ($matched) {",
    "        try { if ($process.HasExited) { $outcome = 'gone' } } catch { }",
    "      }",
    "    }",
    "  } finally {",
    "    if ($null -ne $process) { $process.Dispose() }",
    "  }",
    "  [pscustomobject]@{ ProcessId = [int]$target.ProcessId; Outcome = $outcome }",
    "}",
    "@($results) | ConvertTo-Json -Compress",
  ].join("\n");
}

// A value that is not a safe non-negative integer is emitted as 0, which the
// script treats as "no identity" and never kills. Unreachable from the scan
// parser, which only admits such integers; this is the script's own guarantee
// that its literal is integers whatever it is handed.
function killTargetInteger(value: number): string {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : "0";
}

/**
 * Parse the kill script's report, or `null` if it is not the shape this module
 * asked for. Same single-row leniency as the table parser: Windows PowerShell
 * 5.1 emits a bare object for one target.
 */
function parseKillOutcomeJson(
  stdout: string,
): readonly WindowsKillOutcome[] | null {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const outcomes: WindowsKillOutcome[] = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") return null;
    const record = entry as Record<string, unknown>;
    const processId = record.ProcessId;
    const outcome = record.Outcome;
    if (
      typeof processId !== "number" ||
      !Number.isSafeInteger(processId) ||
      typeof outcome !== "string"
    ) {
      return null;
    }
    outcomes.push({ processId, outcome });
  }
  return outcomes;
}

class WindowsRecoveryActuatorRefused extends Error {}

async function startService(
  label: ServiceLabel,
  run: ProcessRunner,
  runDemand: ProcessRunner | null,
): Promise<void> {
  // Writes nothing before its edge - the task is already registered - so a
  // refused publication has nothing to roll back.
  await runTaskAndVerifyStart(
    label,
    run,
    null,
    taskOwnershipDeps(label),
    runDemand,
    null,
    undefined,
    runDemand === null ? "immediate" : "after-stop",
  );
}

function requireWindowsStartOnlyPolicy(
  task:
    | WindowsTaskOwnership
    | { readonly kind: "unattributed"; readonly xml: string | null },
): string {
  // /Run must use a startable task that cannot end a running instance.
  if (task.kind !== "caller") throw updateShutdownDeferred();
  if (
    !windowsTaskIgnoresNew(task.xml) ||
    taskXmlEnabledState(task.xml).kind !== "enabled"
  ) {
    throw updateShutdownDeferred();
  }
  return createHash("sha256").update(task.xml, "utf8").digest("hex");
}

function windowsTaskIgnoresNew(definition: string): boolean {
  const xml = taskDefinitionWithoutComments(definition);
  if (xml === null) return false;
  const settings = xml.match(/<Settings>([\s\S]*?)<\/Settings>/)?.[1];
  return /<MultipleInstancesPolicy>\s*IgnoreNew\s*<\/MultipleInstancesPolicy>/.test(
    settings ?? "",
  );
}

async function runTaskAndVerifyStart(
  label: ServiceLabel,
  run: ProcessRunner,
  // How a publication refused at this edge is reported, for a caller that
  // stopped the host before it; `null` when nothing was stopped (a plain
  // start) or the grant was already published (an install), and a refusal
  // then propagates as itself.
  edgeRefusal: RefusedSpawnEdgeReport | null,
  // The gate's seams: an install passes its own, with the SID it read in
  // front of its install edge, since this read then runs after that edge.
  ownershipDeps: WindowsTaskOwnershipDeps,
  runDemand: ProcessRunner | null,
  unattendedStart: "unattended-update" | "launcher-refresh" | null,
  stopped: RestartStop | undefined,
  launch: "immediate" | "after-stop",
): Promise<void> {
  const taskName = windowsTaskName(label);
  const strict = stopped?.shutdownMode === "require-cooperative";
  // The ownership gate, in front of the baseline and the edge: a task another
  // user owns is never started for them, and a refusal here has published no
  // grant and issued no `/Run`, so nothing is coming and nothing is marked
  // committed. Recovery also refuses a task sampled as disabled or
  // unreadable before it publishes the start grant. The eventual `/Run`
  // uses the task name and runs the definition Task Scheduler finds then.
  const start = await gateWindowsTaskRun(label, ownershipDeps);
  if (
    unattendedStart !== null &&
    (start.kind !== "permitted" ||
      start.task.kind !== "caller" ||
      !taskUsesUnattendedRegistration(start.task.xml) ||
      (await recognizeWindowsTaskAction(label, start.task.xml))?.kind !==
        "current")
  ) {
    if (unattendedStart === "launcher-refresh") withdrawServiceSpawnEdge();
    throw serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${taskName}'`,
      reason: "the unattended task changed during the host update",
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }
  if (start.kind === "not-owned") {
    throw start.error;
  }
  if (
    unattendedStart !== null &&
    startedRegistrationDisabled(start.task) === true
  ) {
    if (unattendedStart === "launcher-refresh") withdrawServiceSpawnEdge();
    reportServiceInstallKeptDisabled();
    return;
  }
  if (
    runDemand !== null &&
    (start.task.kind !== "caller" ||
      taskXmlEnabledState(start.task.xml).kind !== "enabled")
  ) {
    throw new Error(WINDOWS_RESTORE_UNCONFIRMED);
  }
  const waitForReady = strict || launch === "after-stop";
  const xml = start.task.kind === "absent" ? null : start.task.xml;
  const definition =
    waitForReady && xml !== null
      ? createHash("sha256").update(xml, "utf8").digest("hex")
      : null;
  // Strict restarts already captured the evidence before the cooperative
  // commit. Other starts compare against the evidence before /Run.
  const baseline =
    stopped?.windowsRestartBaseline ??
    (await startEvidenceDeps.captureBaseline(label.environment));
  const evidenceReader = startEvidenceDeps.createEvidenceReader(baseline);
  if (waitForReady) {
    try {
      await publishWindowsSuccessorSpawnGrant();
    } catch (cause) {
      if (edgeRefusal === null || isServiceMutationAuthorityError(cause)) {
        throw cause;
      }
      throw refusedSpawnEdgeError(cause, edgeRefusal);
    }
  }

  let demandTask = start.task;
  let executeDemand: WindowsTaskRunExecutor = (runner, options) =>
    start.exec(runner, options);
  if (definition !== null) {
    const successorObserved = async (): Promise<boolean> => {
      try {
        const evidence = await evidenceReader.collect(label.environment);
        return evidence !== null && evidence.kind !== "terminal-marker";
      } catch (cause) {
        if (isServiceMutationAuthorityError(cause)) throw cause;
        return false;
      }
    };
    const deadline =
      Date.now() +
      WINDOWS_SCHTASKS_RUN_TIMEOUT_MS +
      startEvidenceDeps.verifyTimeoutMs;
    let ready = false;
    let taskChanged = false;
    while (Date.now() < deadline) {
      if (await successorObserved()) return;
      const state = await readRegisteredTaskStartState(
        taskName,
        definition,
        run,
        Math.min(WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS, deadline - Date.now()),
        false,
      );
      if (state === "ready" && Date.now() < deadline) {
        ready = true;
        break;
      }
      if (
        state === "disabled" ||
        state === "demand-disabled" ||
        state === "changed"
      ) {
        taskChanged = true;
        break;
      }
      if (state === "unknown") break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await startEvidenceDeps.sleep(
        Math.min(startEvidenceDeps.verifyPollMs, remaining),
      );
    }
    if (await successorObserved()) return;

    const predecessors =
      strict && stopped?.cooperativeExit === true
        ? stopped.windowsPredecessorTaskInstances
        : undefined;
    // When the precommit read failed, a new snapshot cannot distinguish a
    // draining predecessor from a successor that has yet to publish its host.
    // Issue the normal demand and let start evidence report its outcome.
    if (!ready && !taskChanged && predecessors?.length) {
      await retireWindowsTaskPredecessors(
        taskName,
        definition,
        predecessors,
        run,
      );
    }

    if (!ready) {
      const current = await gateWindowsTaskRun(label, ownershipDeps);
      if (current.kind === "not-owned") throw current.error;
      if (await successorObserved()) return;
      demandTask = current.task;
      executeDemand = (runner, options) => current.exec(runner, options);
    }
  }

  if (
    strict &&
    demandTask.kind !== "absent" &&
    demandTask.xml !== null &&
    taskXmlEnabledState(demandTask.xml).kind === "enabled" &&
    !windowsTaskIgnoresNew(demandTask.xml)
  ) {
    throw windowsTaskDemandFailure(
      demandTask,
      taskName,
      "scheduler-refused",
      null,
      false,
    );
  }

  await demandWindowsTaskStart(
    taskName,
    demandTask,
    executeDemand,
    runDemand ?? run,
    edgeRefusal,
    WINDOWS_SCHTASKS_RUN_TIMEOUT_MS,
  );
  const verifyTimeoutMs = startEvidenceDeps.verifyTimeoutMs;
  const deadline = Date.now() + verifyTimeoutMs;
  try {
    while (Date.now() < deadline) {
      if ((await evidenceReader.collect(label.environment)) !== null) return;
      await startEvidenceDeps.sleep(startEvidenceDeps.verifyPollMs);
    }
  } catch (cause) {
    throw markRegistrationCommitted(cause);
  }
  const lastRunResult = await readTaskLastRunResult(taskName, run);
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message:
      lastRunResult === null
        ? `schtasks /Run for ${taskName} accepted the request but no host spawn evidence appeared within ${verifyTimeoutMs}ms`
        : `schtasks /Run for ${taskName} accepted the request but no host spawn evidence appeared within ${verifyTimeoutMs}ms (Last Run Result: ${lastRunResult})`,
    details: {
      task: taskName,
      lastRunResult,
      verifyTimeoutMs,
      // Same post-registration classification as the `/Run` failure above:
      // the task exists and the scheduler accepted the run; only the spawn
      // evidence is missing.
      registrationCommitted: true,
    },
    exitCode: 1,
  });
}

async function demandWindowsTaskStart(
  taskName: string,
  task: StartedWindowsTask,
  execute: WindowsTaskRunExecutor,
  run: ProcessRunner,
  edgeRefusal: RefusedSpawnEdgeReport | null,
  timeoutMs: number,
): Promise<void> {
  // A spawn edge - `/Run` is the only schtasks call that launches the task
  // (the definition carries a logon trigger alone). Awaited outside the `try`
  // on purpose: a refused publication issued no `/Run`, so no child is coming
  // and the post-registration mark below would have a caller wait for one.
  if (edgeRefusal === null) {
    await atServiceSpawnEdge();
  } else {
    await atServiceSpawnEdgeReporting(edgeRefusal);
  }
  try {
    await execute(run, {
      env: undefined,
      cwd: undefined,
      timeoutMs,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (cause instanceof WindowsRecoveryActuatorRefused) throw cause;
    // Post-registration: the task exists with its logon trigger whether or not
    // this `/Run` was accepted - either `/Create` succeeded above, or the task
    // was already registered and this start left its definition alone. A
    // caller holding a host-start adoption lease honours it before surfacing
    // this (`didServiceRegistrationCommit`) rather than refusing a child the
    // scheduler may already be starting - an authority loss landing here
    // included, which keeps its identity and is marked by reference.
    if (isServiceMutationAuthorityError(cause)) {
      throw markRegistrationCommitted(cause);
    }
    // Except a task its owner disabled in Task Scheduler: it refuses this
    // `/Run` and its logon trigger does not fire, so no child is coming.
    // Marked committed, the lease waited its whole acknowledgement window for
    // that child and the start was retried into the same refusal - about
    // 100 s on a real host before the disabled-task refusal reached anyone.
    // Answered from the gate's own definition read - one for this verb - and
    // carried as `registrationDisabled`, so the caller deciding what to do
    // about the refusal does not query again either.
    throw windowsTaskDemandFailure(
      task,
      taskName,
      windowsFailureClass(cause),
      cause instanceof ProcessRunError ? cause.exitCode : null,
      true,
    );
  }
}

function windowsTaskDemandFailure(
  task: StartedWindowsTask,
  taskName: string,
  failure: string,
  exitCode: number | null,
  demandAttempted: boolean,
): CliError {
  const disabled = startedRegistrationDisabled(task);
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `schtasks /Run failed for ${taskName} (${failure}).`,
    details: {
      task: taskName,
      failure,
      exitCode,
      registrationCommitted: demandAttempted && disabled !== true,
      registrationDisabled: disabled,
    },
    exitCode: 1,
  });
}

type RegisteredTaskStartState =
  | "ready"
  | "running"
  | "queued"
  | "disabled"
  | "demand-disabled"
  | "changed"
  | "unknown";

async function readRegisteredTaskStartState(
  taskName: string,
  definition: string,
  run: ProcessRunner,
  timeoutMs: number,
  requireRun: boolean,
): Promise<RegisteredTaskStartState> {
  if (timeoutMs <= 0) return "unknown";
  // RegisteredTask.State describes the task, including queued and running
  // instances. The service's running-instance collection is filtered by
  // caller visibility even when we opt in to hidden tasks.
  // Check the attested definition inside this same bounded read so stale
  // ownership or IgnoreNew cannot authorize /Run after a task replacement.
  const script = [
    ...readExactWindowsTaskScript(taskName, definition),
    // Ready can also precede the first launch. Read its run history before
    // its state so a start between those reads cannot look like completion.
    ...(requireRun
      ? [
          "$lastRun = $task.LastRunTime",
          "if ($task.LastTaskResult -eq 0x41303 -or $null -eq $lastRun -or $lastRun -le [datetime]'1900-01-01') { exit 0 }",
        ]
      : []),
    "if (-not $task.Definition.Settings.AllowDemandStart) { [Console]::Out.Write('demand-disabled'); exit 0 }",
    "[Console]::Out.Write([int]$task.State)",
  ].join("\n");
  try {
    const result = await run(
      windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: undefined, cwd: undefined, timeoutMs, tolerateNonZeroExit: true },
    );
    if (result.exitCode !== 0) return "unknown";
    switch (result.stdout.trim()) {
      case "1":
        return "disabled";
      case "2":
        return "queued";
      case "3":
        return "ready";
      case "4":
        return "running";
      case "demand-disabled":
        return "demand-disabled";
      case "changed":
        return "changed";
      default:
        return "unknown";
    }
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return "unknown";
  }
}

/** `active`: the exact task is queued or running; `unknown`: not established. */
export type WindowsHandoffTaskState = "finished" | "active" | "unknown";

export async function windowsHandoffTaskState(
  id: string,
  xml: string,
  run: ProcessRunner,
  requireRun: boolean,
): Promise<WindowsHandoffTaskState> {
  return readHandoffTaskState(
    id,
    xml,
    run,
    requireRun,
    WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
  );
}

async function readHandoffTaskState(
  id: string,
  xml: string,
  run: ProcessRunner,
  requireRun: boolean,
  timeoutMs: number,
): Promise<WindowsHandoffTaskState> {
  const state = await readRegisteredTaskStartState(
    windowsHandoffTaskName(id),
    createHash("sha256").update(xml, "utf8").digest("hex"),
    run,
    timeoutMs,
    requireRun,
  );
  if (state === "ready" || state === "disabled" || state === "demand-disabled")
    return "finished";
  return state === "running" || state === "queued" ? "active" : "unknown";
}

function readExactWindowsTaskScript(
  taskName: string,
  definition: string,
): readonly string[] {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$scheduler = New-Object -ComObject Schedule.Service",
    "$scheduler.Connect()",
    `$task = $scheduler.GetFolder(${powershellSingleQuoted("\\")}).GetTask(${powershellSingleQuoted(taskName)})`,
    "$sha = [Security.Cryptography.SHA256]::Create()",
    "$digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$task.Xml))).Replace('-', '')",
    `if ($digest -ne '${definition}') { [Console]::Out.Write('changed'); exit 0 }`,
  ];
}

const TASK_INSTANCE_GUID =
  /^\{[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\}$/iu;

// A snapshot failure leaves attribution unknown. The cooperative claim and
// the independent startability preflight, not task ancestry, authorize stop.
async function readWindowsTaskPredecessors(
  taskName: string,
  definition: string,
  run: ProcessRunner,
): Promise<readonly string[] | "changed" | undefined> {
  const script = [
    ...readExactWindowsTaskScript(taskName, definition),
    WINDOWS_EXACT_RUNNING_TASK_INSTANCES,
    "$ids = @(Get-ExactTaskRunningInstances $scheduler $task.Path | ForEach-Object { [string]$_.InstanceGuid })",
    "[Console]::Out.Write((ConvertTo-Json -InputObject $ids -Compress))",
  ].join("\n");
  try {
    const result = await run(
      windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    if (result.exitCode !== 0) return undefined;
    if (result.stdout.trim() === "changed") return "changed";
    const ids: unknown = JSON.parse(result.stdout);
    if (
      !Array.isArray(ids) ||
      !ids.every(
        (id): id is string =>
          typeof id === "string" && TASK_INSTANCE_GUID.test(id),
      )
    ) {
      return undefined;
    }
    return ids;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return undefined;
  }
}

async function retireWindowsTaskPredecessors(
  taskName: string,
  definition: string,
  predecessors: readonly string[],
  run: ProcessRunner,
): Promise<void> {
  const ids = predecessors.map(powershellSingleQuoted).join(", ");
  const script = [
    ...readExactWindowsTaskScript(taskName, definition),
    WINDOWS_EXACT_RUNNING_TASK_INSTANCES,
    `$predecessors = @(${ids})`,
    "foreach ($instance in (Get-ExactTaskRunningInstances $scheduler $task.Path)) {",
    "  if ($predecessors -notcontains [string]$instance.InstanceGuid) { continue }",
    "  try { $instance.Stop() } catch {",
    "    $errorCode = $_.Exception.GetBaseException()",
    // The invocation can retire on its own between enumeration and Stop().
    "    if ($errorCode.HResult -ne [int]0x8004130B) { [Console]::Error.WriteLine($errorCode.HResult) }",
    "  }",
    "}",
  ].join("\n");
  try {
    await run(
      windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_SCHTASKS_END_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
  } catch (cause) {
    // Windows still gets the normal demand if retirement did not complete.
    if (isServiceMutationAuthorityError(cause)) throw cause;
  }
}

/**
 * Whether the task this `/Run` was issued on is switched off in Task
 * Scheduler, from the definition the gate's own read produced - or `null` when
 * that read produced none, which only a definition that could not be read at
 * all does. `null` is not "enabled": the caller that acts on the refusal
 * (`startRefusedOverDisabledRegistration`) reads it as "no answer" and takes
 * its own read, where `false` would have it skip the question and escalate to
 * a re-registration instead. A task the gate could not ATTRIBUTE is a
 * different thing from one it could not READ: ownership is undecided, while
 * `<Enabled>` is whatever the XML it holds says.
 */
function startedRegistrationDisabled(task: StartedWindowsTask): boolean | null {
  // No task at all is not a disabled one, and never was: `/Run` fails here
  // because the task is absent, which `registrationDisabled: false` says
  // correctly and this call has always said.
  if (task.kind === "absent") return false;
  if (task.xml === null) return null;
  return taskXmlEnabledState(task.xml).kind === "disabled";
}

/**
 * Parse `Last Run Result` from a headerless `schtasks /Query /V /FO CSV`
 * response. CSV's fixed output column is locale-independent, unlike the
 * translated `Last Run Result` label from `/FO LIST`.
 */
async function readTaskLastRunResult(
  taskName: string,
  run: ProcessRunner,
): Promise<string | null> {
  try {
    const result = await run(
      "schtasks",
      ["/Query", "/TN", taskName, "/V", "/FO", "CSV", "/NH"],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    return parseSchtasksLastRunResult(result.stdout);
  } catch (cause) {
    // Only ever reached after `/Run` was accepted on a task `/Create` made,
    // so an authority loss here is post-registration like the `/Run` failure
    // it is diagnosing.
    if (isServiceMutationAuthorityError(cause)) {
      throw markRegistrationCommitted(cause);
    }
    return null;
  }
}

export function parseSchtasksLastRunResult(stdout: string): string | null {
  const csv = parseSchtasksCsvRow(stdout);
  // `schtasks /FO CSV` uses column six (zero-based) for Last Run Result.
  // The positions remain stable while their rendered headers are localized.
  if (csv !== null && csv.length > 6) {
    const value = (csv[6] ?? "").trim();
    return value.length === 0 ? null : value;
  }
  // Compatibility for existing callers/tests that still hand us `/FO LIST`
  // output. Production uses the CSV path above.
  const match = /Last\s+Run\s+Result\s*:\s*(.+)\s*$/im.exec(stdout);
  if (match === null) return null;
  const value = (match[1] ?? "").trim();
  return value.length === 0 ? null : value;
}

function parseSchtasksCsvRow(stdout: string): readonly string[] | null {
  const line = stdout
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0);
  if (line === undefined || !line.includes(",")) return null;
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index] ?? "";
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (character === "," && !quoted) {
      values.push(value);
      value = "";
      continue;
    }
    value += character;
  }
  values.push(value);
  return values;
}

async function restartService(
  label: ServiceLabel,
  run: ProcessRunner,
  deps: WindowsControllerDeps,
  createRunner: WindowsRunnerFactory,
): Promise<void> {
  // A restart takes this account's host down first, so it is refused here -
  // before its stop half has taken anything down - unless this read proved the
  // task is this account's: a restart that cannot be sure it can start the
  // host again leaves the running one alone. Stricter than the `/Run` gate
  // below, which starts a task it could not attribute, and deliberately so:
  // there the host is already down, here it is not. The start below asks the
  // gate again on its own read.
  const owner = await readWindowsServiceTaskOwnership(label);
  if (owner.kind === "not-owned") {
    throw serviceTaskNotOwnedError(label, "run", owner.reason);
  }
  await stopTask(label, run, deps, createRunner, {
    force: false,
    standDown: { purpose: "restart", operation: "restart" },
    onHostAddressed: null,
  });
  // Restart reuses the verified start path (baseline + post-/Run evidence)
  // so a stop-then-start that the scheduler accepts but never spawns fails
  // with Last Run Result instead of a silent no-op.
  await runTaskAndVerifyStart(
    label,
    run,
    relaunchRefusedReport(label),
    taskOwnershipDeps(label),
    null,
    null,
    undefined,
    "after-stop",
  );
}

function statusNotInstalled(): ServiceStatus {
  return { state: "not-installed", version: null, listenUrl: null, pid: null };
}

function describeCause(cause: unknown): string {
  if (cause instanceof ProcessRunError) {
    return `${cause.message} (exit=${cause.exitCode})`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

export function windowsFailureClass(cause: unknown): string {
  if (cause instanceof ProcessRunError) {
    return /access is denied\b|0x80070005\b/iu.test(
      `${cause.stderr}\n${cause.stdout}`,
    )
      ? "access-denied"
      : "scheduler-refused";
  }
  if (isErrnoException(cause)) {
    if (cause.code === "EACCES" || cause.code === "EPERM")
      return "access-denied";
    if (cause.code === "ETIMEDOUT") return "timed-out";
  }
  return "operation-failed";
}

// Returns null (rather than an empty list) when the scan could not run at
// all, so the caller can distinguish "verified: nothing to kill" from
// "unknown: PowerShell unavailable".
async function scanSlotProcessTable(
  label: ServiceLabel,
  run: ProcessRunner,
  callerPid: number | null,
): Promise<readonly ScannedWindowsProcessTableRow[] | null> {
  return (
    await readSlotProcessTable(hostHomeDir(label.environment), run, callerPid)
  ).rows;
}

/**
 * The scan, with why it gave no table. `miss` is debug output for the hand-off
 * classification only: classes, counts and timings, never a line of output or
 * a field's value.
 */
async function readSlotProcessTable(
  hostHomes: string | readonly string[],
  run: ProcessRunner,
  callerPid: number | null,
): Promise<
  | {
      readonly rows: readonly ScannedWindowsProcessTableRow[];
      readonly miss: null;
    }
  | { readonly rows: null; readonly miss: { readonly [key: string]: LogValue } }
> {
  const started = performance.now();
  let result: RunResult;
  try {
    result = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        buildSlotProcessTableScanScript(hostHomes, callerPid),
      ],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_PROCESS_SCAN_TIMEOUT_MS,
        tolerateNonZeroExit: true,
        ...(typeof hostHomes === "string"
          ? {}
          : { stdin: JSON.stringify(hostHomes.flatMap(slotHostProcessPaths)) }),
      },
    );
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return {
      rows: null,
      miss: {
        scan: "threw",
        error: cause instanceof Error ? cause.name : "unknown",
        elapsedMs: Math.round(performance.now() - started),
      },
    };
  }
  const parsed = parseProcessTableJson(result.stdout);
  if (parsed.refused === null) return { rows: parsed.rows, miss: null };
  return {
    rows: null,
    miss: {
      // A tolerant run resolves a start failure, a timeout and an overflowed
      // buffer alike, as exit -1; the elapsed time and byte counts tell them apart.
      scan:
        result.exitCode === -1
          ? "no-exit-status"
          : result.exitCode === 0
            ? "exited-zero"
            : "exited-non-zero",
      exitCode: result.exitCode,
      elapsedMs: Math.round(performance.now() - started),
      stdoutBytes: Buffer.byteLength(result.stdout, "utf8"),
      stderrBytes: Buffer.byteLength(result.stderr, "utf8"),
      stderr: classifyScanStderr(result.stderr),
      ...parsed.refused,
    },
  };
}

function classifyScanStderr(stderr: string): string {
  if (stderr.trim().length === 0) return "empty";
  if (
    /ParserError|ParseException|Unexpected token|Missing closing/iu.test(stderr)
  )
    return "parse-error";
  if (/is not recognized as the name of a cmdlet/iu.test(stderr))
    return "command-not-found";
  if (/access (?:is )?denied/iu.test(stderr)) return "access-denied";
  if (
    /could not be loaded|cannot be loaded|could not load file or assembly/iu.test(
      stderr,
    )
  )
    return "module-load";
  if (/language mode|constrainedlanguage/iu.test(stderr))
    return "language-mode";
  if (/invalid (?:class|namespace|query)|rpc server|0x800[47]/iu.test(stderr))
    return "wmi";
  return "other";
}

interface SlotProcessScanOptions {
  readonly hostHome: string;
  readonly currentPid: number;
}

// Sets `$hostMatch` for the pipeline row in `$_`. Shared verbatim by both
// scans, so a change to what counts as a slot process cannot land in one and
// miss the other.
const SLOT_MATCH_SCRIPT_LINES: readonly string[] = [
  "    $exe = ([string]$_.ExecutablePath).ToLowerInvariant().Replace('/', '\\')",
  "    $cmd = ([string]$_.CommandLine).ToLowerInvariant().Replace('/', '\\')",
  '    $text = $exe + "`n" + $cmd',
  "    $hostMatch = $false",
  "    foreach ($path in $hostPaths) {",
  "      if ($text.Contains($path)) { $hostMatch = $true; break }",
  "    }",
];

/**
 * ONE pass over the UNFILTERED process table, projected to what the kill set is
 * computed from: the pid, its parent, and whether the row matches this slot.
 *
 * Unfiltered is the point. The old scan excluded this process before the
 * projection ran and returned bare pids, so it could not answer the only
 * question that matters here - which of the slot's processes are ABOVE this CLI
 * rather than beside it. Parent ids and slot matches now come from the same
 * snapshot, which is what bounds pid reuse between the two reads.
 *
 * The script knows nothing about who we are: no `$excluded`, and emphatically
 * no `$PID` - PowerShell is this CLI's own child, so its `$PID` is not the CLI
 * and using it as "self" spares the wrong branch of the tree. Self-identity is
 * `computeWindowsHostKillSet`'s input, applied to the table in-process.
 *
 * Command lines are matched inside the script and never leave it: they can name
 * arbitrary user data, and the caller needs three fields per row, not a copy of
 * the machine's process table.
 *
 * PARENT IDS ARE VALIDATED HERE, against `CreationDate` from this same read.
 * Windows does not clear `ParentProcessId` when the parent exits - the row keeps
 * the creator's id, and Windows is free to hand that id to an unrelated process
 * afterwards. Believing such an id would attach a stranger to the host's subtree
 * and force-kill it, or attach the CLI to a recycled ancestor and spare a
 * process that should die. A snapshot cannot undo reuse that already happened,
 * but it can refuse to trust it: an edge survives only when the claimed parent
 * is still in the table AND is not younger than its claimed child. Everything
 * else is emitted as parent 0, which the kill-set algebra reads as "no verified
 * parent" - never as an edge.
 */
function buildSlotProcessTableScanScript(
  hostHomes: string | readonly string[],
  callerPid: number | null,
): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    // A move can cover enough source slots to exceed the Windows argv limit.
    typeof hostHomes === "string"
      ? `$hostPaths = @(${powershellStringArray(slotHostProcessPaths(hostHomes))})`
      : [
          "$hostPaths = ConvertFrom-Json -InputObject ([IO.StreamReader]::new([Console]::OpenStandardInput()).ReadToEnd()) -ErrorAction Stop",
          "if (-not $hostPaths) { exit 1 }",
        ].join("\n"),
    // Materialised once: the parent lookup and the row projection must come
    // from the same snapshot, or the ages being compared are from two reads.
    "$table = @(Get-CimInstance Win32_Process)",
    // CIM rounds creation times to microseconds. The worker compares the
    // exact FILETIME on its caller handle, so preserve the full stamp as text.
    ...(callerPid === null
      ? []
      : [
          `$callerStart = (Get-Process -Id ${callerPid} -ErrorAction SilentlyContinue).StartTime`,
          "$callerStartIdentity = if ($null -ne $callerStart) { $callerStart.ToFileTimeUtc().ToString() }",
        ]),
    "$created = @{}",
    "foreach ($row in $table) {",
    "  if ($null -eq $row.CreationDate) { $created[[int]$row.ProcessId] = $null }",
    "  else { $created[[int]$row.ProcessId] = $row.CreationDate.ToUniversalTime() }",
    "}",
    "$rows = $table | ForEach-Object {",
    ...SLOT_MATCH_SCRIPT_LINES,
    ...PARENT_EDGE_VALIDATION_SCRIPT_LINES,
    ...ROW_CREATION_SCRIPT_LINES,
    // Statements stay out of the literal below: Windows PowerShell 5.1 does
    // not parse an `if` used as a hashtable value followed by another key.
    ...(callerPid === null
      ? []
      : [
          "    $rowCallerStart = $null",
          `    if ($_.ProcessId -eq ${callerPid}) { $rowCallerStart = $callerStartIdentity }`,
        ]),
    "    [pscustomobject]@{",
    "      ProcessId = [int]$_.ProcessId",
    "      ParentProcessId = $parentId",
    // The id the row CLAIMS, unvalidated, alongside the validated one. A
    // process whose parent this loop killed in an earlier round has a claimed
    // parent that is in no live table, so the validation above zeroes it - and
    // that is precisely the row the victim carry-over has to recognise.
    "      ClaimedParentProcessId = [int]$_.ParentProcessId",
    "      Created = $createdMicros",
    ...(callerPid === null
      ? []
      : ["      CallerStartIdentity = $rowCallerStart"]),
    "      Slot = $hostMatch",
    "    }",
    "}",
    "@($rows) | ConvertTo-Json -Compress",
  ].join("\n");
}

// Sets `$createdMicros` for the pipeline row in `$_`: when the process started,
// as MICROSECONDS since the Unix epoch, and 0 when Windows reports no creation
// time at all (pid 0 and System have none).
//
// Microseconds, not milliseconds, because the carry-over compares a child's
// birth against a victim's and milliseconds are too coarse to separate them: a
// previous holder of a pid can fork a child and exit, and the replacement be
// created, well inside one millisecond - both then project to the same value
// and a `<=` comparison attributes the stranger to the victim. CIM datetimes
// carry microseconds, so the precision is really there to be used.
//
// Not the native FILETIME (~1.3e17, past exact JSON integers) and not ticks
// (100ns, ~1.7e16 - also past). Epoch microseconds is ~1.7e15, which is under
// 2^53 and survives the round trip intact. `Ticks / 10` converts a TimeSpan's
// 100ns units to microseconds; the floor keeps it an integer rather than
// letting PowerShell hand back a rounded double.
//
// `.ToUniversalTime()` for the same reason the edge validation needs it: a
// local DateTime is ambiguous across a DST fall-back, and an hour in which
// every timestamp can mean two instants is an hour in which "older" is not a
// fact. The epoch these are measured from is UTC, so the operand must be too.
const ROW_CREATION_SCRIPT_LINES: readonly string[] = [
  "    $createdMicros = 0",
  "    if ($null -ne $_.CreationDate) {",
  "      $createdMicros = [long][math]::Floor(($_.CreationDate.ToUniversalTime() - [datetime]'1970-01-01').Ticks / 10)",
  "    }",
];

// Sets `$parentId` for the pipeline row in `$_`: the claimed parent when this
// snapshot can still vouch for it, and 0 when it cannot. A missing
// `CreationDate` on either end (pid 0 and System have none) is uncertainty, so
// it fails closed to 0 like every other unverifiable edge.
//
// BOTH operands are normalised to UTC before they are compared. `CreationDate`
// arrives as a local DateTime, and local time is not monotonic: across a DST
// fall-back the same wall-clock hour happens twice, so a process started in the
// second pass can compare as OLDER than one started in the first. That is not a
// cosmetic ordering error here - it is an edge this scan would then VALIDATE,
// attaching a stranger to a slot process and putting it in the kill set.
const PARENT_EDGE_VALIDATION_SCRIPT_LINES: readonly string[] = [
  "    $parentId = [int]$_.ParentProcessId",
  "    $childCreated = $null",
  "    if ($null -ne $_.CreationDate) { $childCreated = $_.CreationDate.ToUniversalTime() }",
  "    if ($parentId -le 0 -or -not $created.ContainsKey($parentId)) {",
  "      $parentId = 0",
  "    } else {",
  "      $parentCreated = $created[$parentId]",
  "      if ($null -eq $parentCreated -or $null -eq $childCreated) {",
  "        $parentId = 0",
  "      } elseif ($parentCreated -gt $childCreated) {",
  "        $parentId = 0",
  "      }",
  "    }",
];

// Same slot match as the table scan (`SLOT_MATCH_SCRIPT_LINES` is the shared
// text - the filter must never drift between the kill and the diagnostic),
// projecting name + executable path so the install swap's EBUSY error can NAME
// the processes still matching the slot instead of surfacing a bare errno.
// Unlike the table scan this one is a diagnostic, so it keeps its pre-filter:
// naming ourselves as a lock holder would be noise, not evidence.
function buildSlotProcessDetailScanScript(
  options: SlotProcessScanOptions,
): string {
  const hostPaths = powershellStringArray(
    slotHostProcessPaths(options.hostHome),
  );
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$excluded = @(${options.currentPid}, $PID)`,
    `$hostPaths = @(${hostPaths})`,
    "$matches = Get-CimInstance Win32_Process | Where-Object {",
    "  $pidValue = [int]$_.ProcessId",
    "  if ($excluded -contains $pidValue) {",
    "    $false",
    "  } else {",
    ...SLOT_MATCH_SCRIPT_LINES,
    "    $hostMatch",
    "  }",
    "}",
    "@($matches | Select-Object ProcessId, Name, ExecutablePath) | ConvertTo-Json -Compress",
  ].join("\n");
}

function slotHostProcessPaths(hostHome: string): readonly string[] {
  return [
    processPathPrefix(join(hostHome, "install")),
    processPathPrefix(join(hostHome, "install-staging")),
    processPath(join(hostHome, "install.old-")),
    processPath(join(hostHome, "host.log")),
    processPath(join(hostHome, "pid.json")),
  ];
}

function processPath(value: string): string {
  return value
    .replace(/[\\/]+$/, "")
    .toLowerCase()
    .replace(/\//g, "\\");
}

function processPathPrefix(value: string): string {
  return `${processPath(value)}\\`;
}

function powershellStringArray(values: readonly string[]): string {
  return values.map((value) => powershellSingleQuoted(value)).join(", ");
}

// One row of the scanned process table.
export interface WindowsProcessTableRow {
  // 0 is a real, expected row: `Get-CimInstance Win32_Process` reports the
  // System Idle Process, and the scan is deliberately unfiltered.
  readonly processId: number;
  // 0 means "no VERIFIED parent" - either the row genuinely hangs off the idle
  // process, or the scan could not vouch for the id the row claims (see the
  // parent-edge validation in the scan script). It is deliberately NOT the same
  // thing as "the parent exited": Windows keeps the creator's id in that case,
  // and may hand that id to somebody else, which is exactly the claim this
  // field refuses to carry.
  readonly parentProcessId: number;
  // The parent id the row CLAIMS, with no validation applied. Its only use is
  // the cross-round carry-over: a process whose parent this loop killed - or
  // could not place, and which has since gone - has a claimed parent that no
  // longer appears in any table, so `parentProcessId` above is 0 and the claim
  // is the only thing left linking the two. Never treat it as an edge on its
  // own - `created` is what makes it safe (see `computeWindowsHostKillSet`).
  readonly claimedParentProcessId: number;
  // MICROSECONDS since the Unix epoch, or 0 when Windows reports no creation
  // time. Microseconds because the scan floors `CreationDate` to them and the
  // carry-over compares row ages against a `Date.now()`-derived bound in the
  // same unit - a truncation to milliseconds on one side of that comparison
  // would round a child's birth back below its parent's. What turns a claimed
  // parent id into evidence: a process cannot predate its own parent, so an id
  // whose claimed parent is YOUNGER than it is a recycled id, not an ancestry.
  readonly created: number;
  // Whether the row's executable path or command line matches this slot.
  readonly slot: boolean;
}

type ScannedWindowsProcessTableRow = WindowsProcessTableRow & {
  readonly callerStartIdentity: string | null;
};

/**
 * Parse the table scan's output, or `null` if ANY row is not the shape this
 * module asked for.
 *
 * All-or-nothing on purpose. A partially-parsed table produces a kill set built
 * from a partial ancestry, and a missing edge there does not read as an error -
 * it reads as "this process has no parent", which spares nothing and kills a
 * branch that should have been spared. `null` makes `killVerifiedProcessTree`
 * refuse: before its first kill it refuses to start, after one it refuses to
 * report the tree down. There is no weaker path to fall back to - the
 * pid.json `taskkill` that used to be one was removed for being unverified.
 * Empty output is `null` for the same reason: a real Win32_Process scan is
 * never empty, so nothing on stdout means the scan did not run.
 */
function parseProcessTableJson(stdout: string):
  | {
      readonly rows: readonly ScannedWindowsProcessTableRow[];
      readonly refused: null;
    }
  | {
      readonly rows: null;
      readonly refused: { readonly [key: string]: LogValue };
    } {
  const refuse = (refused: { readonly [key: string]: LogValue }) => ({
    rows: null,
    refused,
  });
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return refuse({ refusal: "empty" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return refuse({ refusal: "not-json" });
  }
  // `ConvertTo-Json` on a pipeline still emits a bare object for a single row
  // on Windows PowerShell 5.1 - accept both shapes, like the detail parser.
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const rows: ScannedWindowsProcessTableRow[] = [];
  const seenProcessIds = new Set<number>();
  for (const [row, value] of values.entries()) {
    if (value === null || typeof value !== "object")
      return refuse({
        refusal: "row-not-object",
        row,
        rowCount: values.length,
      });
    const record = value as Record<string, unknown>;
    const processId = record.ProcessId;
    const parentProcessId = record.ParentProcessId;
    const claimedParentProcessId = record.ClaimedParentProcessId;
    const created = record.Created;
    const callerStartIdentity = record.CallerStartIdentity;
    const slot = record.Slot;
    // Every id is accepted at zero and above. The table is unfiltered, so it
    // legitimately contains pid 0 (the System Idle Process) and rows with no
    // verified parent; rejecting either would fail the WHOLE parse on every
    // real machine and silently refuse every stop on the machine.
    // Deliberately NOT `isKillableProcessId` either: that also rejects our own
    // pid, which is expected in the table too. What may be killed is the
    // algebra's answer and the kill boundary's, not the parser's. `Created` is
    // held to the same shape and reads 0 for "Windows reported no creation
    // time", which the algebra treats as unusable rather than as age zero.
    if (
      !isProcessTableId(processId) ||
      !isProcessTableId(parentProcessId) ||
      !isProcessTableId(claimedParentProcessId) ||
      !isProcessTableId(created) ||
      typeof slot !== "boolean"
    ) {
      const field =
        PROCESS_TABLE_ID_FIELDS.find(
          (name) => !isProcessTableId(record[name]),
        ) ?? "Slot";
      return refuse({
        refusal: "field",
        row,
        rowCount: values.length,
        field,
        shape: processTableValueShape(record[field]),
      });
    }
    // A pid twice in one snapshot is not a table this code can reason over: the
    // parent map, the child map and the age lookup would each silently keep a
    // different one of the duplicates depending on iteration order, and the kill
    // set would depend on which. `Get-CimInstance` cannot produce it, so a
    // response that does is malformed - and malformed is refused whole, exactly
    // like every other shape violation above.
    if (seenProcessIds.has(processId))
      return refuse({ refusal: "duplicate-pid", row, rowCount: values.length });
    seenProcessIds.add(processId);
    rows.push({
      processId,
      parentProcessId,
      claimedParentProcessId,
      created,
      slot,
      callerStartIdentity:
        typeof callerStartIdentity === "string" &&
        /^\d{1,20}$/u.test(callerStartIdentity)
          ? callerStartIdentity
          : null,
    });
  }
  return { rows, refused: null };
}

const PROCESS_TABLE_ID_FIELDS = [
  "ProcessId",
  "ParentProcessId",
  "ClaimedParentProcessId",
  "Created",
] as const;

/** A refused field's kind, never its value. */
function processTableValueShape(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (typeof value !== "number") return typeof value;
  if (!Number.isInteger(value)) return "fraction";
  return value < 0 ? "negative" : "integer";
}

/**
 * Which pids a host stop may kill, given the whole process table and the pid of
 * the CLI issuing the stop.
 *
 *   victims = slot ∪ descendants(slot)
 *   spared  = cli ∪ descendants(cli) ∪ (ancestors(cli) − slot)
 *   kill    = victims − spared
 *
 * The host is slot-matched AND an ancestor of a host-spawned CLI, so subtracting
 * the slot from the spared ancestors is what keeps it in the kill set: "exclude
 * the updater's ancestry" would spare the very process this stop exists to
 * terminate. What the ancestor clause actually protects is a Traycer-hosted
 * TERMINAL run, where the shell and its conpty sit between the host and this
 * CLI and match nothing.
 *
 * `cliPid` is the CLI's own pid. Not PowerShell's: the scan runs as this
 * process's child, so `$PID` inside it is a descendant of the answer, and
 * seeding from it spares the branch above the CLI while leaving the CLI's own
 * siblings - the detached upgrade finalizer among them - to be killed.
 *
 * `memory` is what the kill loop remembers from its earlier rounds. Its victims
 * exist because killing a parent DESTROYS the evidence linking its children to
 * the slot. A process the host spawned after round 0's snapshot shows up in
 * round 1 with its parent already dead: the table cannot vouch for that edge, so
 * the row arrives with `parentProcessId` 0, and if the child is a shell or a
 * provider binary its own path matches nothing. It would be an orphan the loop
 * calls convergence on. A row whose CLAIMED parent is a remembered victim, and
 * whose birth falls inside that victim's known lifetime, is therefore treated as
 * a descendant of a verified slot process - seeded, not merely walked to. See
 * `classifyAgainstVictim` for why a lifetime, and why a claim that falls outside
 * it is reported rather than decided.
 *
 * Its suspects are the same memory for rows an earlier round could not place.
 * They carry no verdict, only the fact that the pid is in question: a row
 * claiming one is undecided too (`classifyAgainstSuspect`), because deciding it
 * would mean deciding its parent, which is the thing this loop already said it
 * could not do.
 *
 * `undecided` carries those undecidable rows out to the caller, TOGETHER WITH
 * EVERYTHING BELOW THEM, walked over the same validated edges as the kill set.
 * An undecided root makes its whole subtree undecided - those children are
 * verified children of a process we cannot place, so they are exactly as
 * unplaceable - and naming only the root would send the caller after one pid
 * while the rest of the branch keeps the install dir open. They are all spared
 * from `kill` (killing on a claim we cannot verify is the mistake this scan
 * exists to prevent), and the loop must not read their absence from `kill` as
 * convergence, because a host child spawned just before its parent died looks
 * exactly like this.
 *
 * Precisely: `undecided` is that closure minus everything the loop is about to
 * remember with a window (`kill` and `protectedAncestors`) and minus the CLI's
 * own descendant branch, which is positively identified and never the host's
 * even when its slot-matched scan lands in the closure under an undecided CLI.
 * `unattributed` is `undecided` minus the CLI's uncertain ancestors as well -
 * what the loop reports, as opposed to what it remembers.
 *
 * The CLI-only form of {@link computeWindowsTreeKillSet}: no root, and the CLI
 * the only excluded process.
 */
export function computeWindowsHostKillSet(
  table: readonly WindowsProcessTableRow[],
  cliPid: number,
  memory: WindowsKillMemory,
): WindowsHostKillSet {
  return computeWindowsTreeKillSet(
    table,
    {
      placedRoot: null,
      excludedPids: new Set([cliPid]),
      seedSlotMatches: true,
    },
    memory,
  );
}

/**
 * {@link computeWindowsTreeKillSet}'s view of a {@link WindowsTreeKillScope}
 * once the loop has placed the root for this round: `placedRoot` is the root's
 * pid when this table's row may be seeded (`placeKillRoot`), else `null`.
 */
export interface WindowsKillSetScope {
  readonly placedRoot: number | null;
  readonly excludedPids: ReadonlySet<number>;
  readonly seedSlotMatches: boolean;
}

/**
 * {@link computeWindowsHostKillSet}'s algebra with the caller generalised:
 *
 *   seeds   = slot ∪ {root}   (just {root} when `seedSlotMatches` is false)
 *   victims = seeds ∪ descendants(seeds)
 *   spared  = (excluded ∪ descendants(excluded)) − subtree(root)
 *             ∪ excluded ∪ (ancestors(excluded) − slot)
 *             (all of ancestors(excluded) when `seedSlotMatches` is false)
 *   kill    = victims − spared
 *
 * With no root, `excluded = {cli}` and the slot seeded this is exactly the
 * CLI form. The root
 * is what lets a SUPERVISOR kill its own host: the host is the supervisor's
 * child, so "the caller's own branch" is the whole host tree, and only
 * removing the root's subtree from that branch puts it back in the kill set.
 * The excluded processes themselves are re-added after the subtraction, so no
 * shape of table can put the caller in its own kill set.
 */
export function computeWindowsTreeKillSet(
  table: readonly WindowsProcessTableRow[],
  scope: WindowsKillSetScope,
  memory: WindowsKillMemory,
): WindowsHostKillSet {
  const children = new Map<number, number[]>();
  const parents = new Map<number, number>();
  const slot = new Set<number>();
  for (const row of table) {
    parents.set(row.processId, row.parentProcessId);
    const siblings = children.get(row.parentProcessId);
    if (siblings === undefined) {
      children.set(row.parentProcessId, [row.processId]);
    } else {
      siblings.push(row.processId);
    }
    if (row.slot) slot.add(row.processId);
  }
  // Only a scope that asks for it seeds the slot match: a root-only scope
  // (the supervisor teardown's) kills its root's tree and what the carry-over
  // memory ties to it, never a stranger that merely names the slot's paths.
  const seeds = new Set<number>(scope.seedSlotMatches ? slot : []);
  if (scope.placedRoot !== null) seeds.add(scope.placedRoot);
  const undecided = new Set<number>();
  for (const row of table) {
    const claim = classifyCarryOverClaim(row, memory);
    if (claim === "seed") seeds.add(row.processId);
    else if (claim === "unattributed") undecided.add(row.processId);
  }
  // Seeded from LIVE rows only. A victim's own pid is deliberately never seeded:
  // it is dead, so a row bearing it again is a different process wearing a
  // recycled id, and killing it is the exact mistake this whole scan exists to
  // avoid.
  const victims = withDescendants(seeds, children);
  const suspects = withDescendants(undecided, children);
  // The CLI's own branch: itself and everything under it over validated edges.
  // Positively identified, and never the host's - it is this process's scan
  // and kill subprocesses. Minus the root's subtree, which is what the caller
  // asked to end; plus the excluded processes themselves whatever the table
  // says.
  const cliBranch = withDescendants(scope.excludedPids, children);
  if (scope.placedRoot !== null) {
    for (const pid of withDescendants(new Set([scope.placedRoot]), children)) {
      cliBranch.delete(pid);
    }
  }
  for (const pid of scope.excludedPids) cliBranch.add(pid);
  const spared = new Set(cliBranch);
  // The CLI's non-slot ancestors are spared from the kill, and the ones the
  // scan has placed in the host's tree are ALSO reported as lineage to
  // remember. A shell the host spawned to run the CLI is a host descendant
  // whose other children are the host's; it is never killed, so the kill
  // bookkeeping never records it, and it is under no obligation to outlive the
  // loop - a child it spawns after this scan arrives, once it has exited,
  // claiming a pid nothing else remembers. Ancestors only: the CLI's own
  // descendants are its scan and kill subprocesses, and nothing below them is
  // ever the host's.
  //
  // Two ways to be an ancestor: the live edge walk from the CLI, and a
  // remembered IDENTITY - the same pid with the same creation time an earlier
  // round saw as an ancestor, now orphaned because a wrapper between it and the
  // CLI has exited. The second is what keeps a shell protected after its
  // ancestry can no longer be walked; without it the shell, claiming a
  // remembered pid inside a remembered window, is seeded and killed as an
  // ordinary host descendant. A row that is slot-matched THIS round is killed
  // either way, and a reused pid with a different birth matches nothing.
  const ancestors = new Set<number>();
  for (const excluded of scope.excludedPids) {
    for (const ancestor of ancestorsOf(excluded, parents)) {
      ancestors.add(ancestor);
    }
  }
  for (const row of table) {
    if (row.created === 0 || cliBranch.has(row.processId)) continue;
    const incarnations = memory.protectedAncestors.get(row.processId);
    if (incarnations !== undefined && incarnations.includes(row.created)) {
      ancestors.add(row.processId);
    }
  }
  const protectedAncestors: number[] = [];
  for (const ancestor of ancestors) {
    // A slot-matched ancestor is killed when the slot is seeded (it is the
    // host the CLI runs under); a root-only scope never kills its caller's
    // ancestors, slot-matched or not.
    if (scope.seedSlotMatches && slot.has(ancestor)) continue;
    spared.add(ancestor);
    if (victims.has(ancestor)) protectedAncestors.push(ancestor);
  }
  protectedAncestors.sort((left, right) => left - right);
  const kill = [...victims]
    .filter((pid) => !spared.has(pid))
    .sort((left, right) => left - right);
  // What is remembered with a lifetime window: the kills, and the placed
  // ancestors. Both drop out of the undecided lists - a subtree can hang off an
  // undecided root and still be slot-matched in its own right, and a pid the
  // scan has PLACED is not an open question; the window is the stronger fact.
  // Reporting a pid in two lists would put it in front of the user twice, in
  // two contradictory roles.
  //
  // What is subtracted is what will actually be remembered that way, not the
  // victim closure it was cut from. The two differ by the CLI's own branch,
  // and a spared row can sit in both closures at once; if it is not going to
  // be remembered with a window it has to stay undecided, or it is remembered
  // as nothing at all.
  //
  // The CLI's own branch is out of `undecided` altogether, and that is a
  // different statement from the sparing above. The branch is positively
  // identified - validated edges from this very process - and it is never the
  // host's, but its scan subprocess is slot-MATCHED (its command line names the
  // slot paths), so whenever the CLI itself is undecided (it claims a killed
  // host of unreadable age, say) the scan lands in the suspect closure. Kept
  // there it would be remembered as a HOST suspect, and a stranger that reuses
  // the scan's pid after it exits would have its child refuse a later round.
  // Only the uncertain non-slot ANCESTORS of the CLI stay undecided: sparing
  // them answers nothing about their other children.
  const remembered = new Set([...kill, ...protectedAncestors]);
  const undecidedClosure = [...suspects]
    .filter((pid) => !remembered.has(pid) && !cliBranch.has(pid))
    .sort((left, right) => left - right);
  return {
    kill,
    protectedAncestors,
    undecided: undecidedClosure,
    // The uncertain ancestors are spared from the REPORT. A protected row that
    // happens to claim a victim pid is not an open question about the host - it
    // is a process we have already decided never to kill - and reporting it
    // would fail every stop issued from a Traycer-hosted terminal. It stays in
    // `undecided`, because sparing it answers nothing about its children: the
    // shell above the CLI can exit between rounds, and its other children then
    // arrive as orphans claiming a pid that has to be remembered as undecided,
    // or they read as convergence.
    unattributed: undecidedClosure.filter((pid) => !spared.has(pid)),
  };
}

/**
 * What a round's scan says to do, split by what it can PROVE.
 *
 * `kill` is the ordinary answer.
 *
 * `protectedAncestors` is the CLI's own non-slot ancestors that this scan has
 * placed in the host's tree - a shell the host spawned to run the CLI. They are
 * never killed, and they are remembered with the same lifetime window as a
 * kill, because their children outside the CLI's branch are the host's and the
 * shell can exit between rounds.
 *
 * `undecided` is the rows that claim a remembered process as their parent but
 * cannot be tied to it - born after the victim was last seen alive, or carrying
 * an unreadable creation time - plus everything that hangs off those rows,
 * minus what is being remembered with a window (`kill` and
 * `protectedAncestors`) and minus the CLI's own descendant branch, which is
 * never the host's. They are neither killed (they may be strangers) nor ignored
 * (they may be the host's children).
 *
 * `unattributed` is the subset of `undecided` the loop REPORTS - it refuses to
 * claim a stop rather than pick silently - and it additionally leaves out the
 * CLI's uncertain ancestors, which are never killed and never a reason to
 * refuse. The loop's suspect memory is fed from `undecided`, not from the
 * report: a protected root's uncertainty is inherited by its children whether
 * or not the root itself is ever named, and it has to outlive the root.
 */
export interface WindowsHostKillSet {
  readonly kill: readonly number[];
  readonly protectedAncestors: readonly number[];
  readonly undecided: readonly number[];
  readonly unattributed: readonly number[];
}

/**
 * A pid this loop has placed in the host's tree - killed, or spared as one of
 * the CLI's own ancestors - and the interval in which that pid demonstrably
 * belonged to that process.
 *
 * `seenAliveAt` is the clock sampled once per round, in epoch microseconds,
 * BEFORE the scan that selects the round's victims runs. Before the scan, not
 * before the kill, and the difference is the whole soundness argument: the scan
 * observes the victim alive at some instant AFTER the sample, so the pid was
 * still the victim's at the sampled instant. Sampling before the kill proves
 * nothing of the sort - the victim can exit on its own between the scan and the
 * kill, its pid be reused, and the replacement fork a child, all before the
 * clock is read, and that child's birth then falls inside a window it has no
 * business being in.
 */
export interface WindowsKillVictim {
  readonly created: number;
  readonly seenAliveAt: number;
}

/**
 * What earlier rounds of the kill loop remember, and the only thing carrying
 * either kind of knowledge across a scan boundary.
 *
 * `victims` is what the loop has placed in the host's tree, by pid, one entry
 * per incarnation: every pid it killed, and every ancestor of the CLI it placed
 * and declined to kill (`WindowsHostKillSet.protectedAncestors`) - the name is
 * the kill's, the evidence is the same lifetime window either way. `suspects`
 * is what it could place neither in the slot nor out of it,
 * by pid, one creation time per incarnation it saw - the age is all a suspect
 * needs, because `classifyAgainstSuspect` has no upper bound to compare
 * against. Neither list is ever shortened: a newer holder of a pid is new
 * evidence beside the old, never a replacement for it.
 *
 * `protectedAncestors` is the CLI's own ancestors by identity, so that a
 * shell whose wrapper to the CLI has exited is still recognised as the process
 * the loop decided never to kill (see `WindowsHostKillSet.protectedAncestors`).
 *
 * One value rather than three parameters because the halves are never
 * meaningful apart: every round records into all of them from the same
 * snapshot, and every classification consults them together.
 */
export interface WindowsKillMemory {
  readonly victims: ReadonlyMap<number, readonly WindowsKillVictim[]>;
  readonly suspects: ReadonlyMap<number, readonly number[]>;
  // This CLI's own ancestors by identity - pid to the creation time of each
  // incarnation an earlier round saw as an ancestor. A later row with that pid
  // AND that creation time is the same process, and stays spared even when the
  // live edges that proved its ancestry are gone.
  readonly protectedAncestors: ReadonlyMap<number, readonly number[]>;
}

// How a row that claims a remembered pid as its parent is classified.
//
//   "seed"         - born inside the victim's proven lifetime; kill it.
//   "unattributed" - claims the pid but cannot be tied to it or ruled out of it.
//   "none"         - not a carry-over question at all.
type CarryOverClaim = "seed" | "unattributed" | "none";

// Whether this row was created BY a process an earlier round killed, or by one
// it could not place.
//
// The gate is the row's own validated edge, and it comes first because a
// validated edge is real lineage. The scan validates an edge only when the
// claimed parent is live and NOT younger than the row; a pid reused after its
// holder died always goes to a process younger than any child of the old
// holder, so a stranger wearing the parent's pid can never validate. What CAN
// change between rounds is the scan's ability to read an age: a live parent
// whose creation time was unreadable in one round zeroes its child's edge (and
// the child, claiming a remembered pid, is reported undecided), and a later
// round that reads the age validates the same edge. That later reading is new
// evidence and outranks the earlier suspicion, which is why nothing here keeps a
// row undecided by its own identity once its edge validates. Uncertainty about
// a child whose LIVE parent is itself undecided is preserved by the descendant
// closure in `computeWindowsHostKillSet`, not here; and once that parent has
// exited, by the suspect entry the loop recorded for it - for every member of
// the closure outside the CLI's own descendant branch - its uncertain
// ancestors included - so a child that outlives a spared shell still finds its
// parent's pid remembered.
//
// The gate is NOT redundant with the rules below. The case it decides is a
// live, validated parent wearing a pid this loop killed earlier: an unrelated
// process that took the pid after the victim died and then forked. Its child is
// born after the victim's window and would read as undecided on the window
// alone; the scan has already tied it to a living parent, which is the better
// fact, so it is not a carry-over question.
//
// Every remembered incarnation of the claimed pid is consulted, and the
// STRONGEST verdict wins. A pid can have been a suspect in one round and a
// victim in a later one, or killed twice as two different processes, and each
// incarnation is evidence about the rows born during it: a row older than the
// newest incarnation is "none" against that one but may be inside an older
// window (seed) or after an older suspect's birth (unattributed). Taking the
// first answer would let the newest holder of a pid erase what the loop learned
// about the previous holder's children.
function classifyCarryOverClaim(
  row: WindowsProcessTableRow,
  memory: WindowsKillMemory,
): CarryOverClaim {
  if (row.parentProcessId !== 0) return "none";
  let claim: CarryOverClaim = "none";
  for (const victim of memory.victims.get(row.claimedParentProcessId) ?? []) {
    claim = strongerClaim(claim, classifyAgainstVictim(row.created, victim));
  }
  for (const suspectCreated of memory.suspects.get(
    row.claimedParentProcessId,
  ) ?? []) {
    claim = strongerClaim(
      claim,
      classifyAgainstSuspect(row.created, suspectCreated),
    );
  }
  return claim;
}

const CLAIM_STRENGTH: Readonly<Record<CarryOverClaim, number>> = {
  none: 0,
  unattributed: 1,
  seed: 2,
};

// "seed" outranks "unattributed" outranks "none": a proof beats an open
// question beats the absence of one.
function strongerClaim(
  left: CarryOverClaim,
  right: CarryOverClaim,
): CarryOverClaim {
  return CLAIM_STRENGTH[right] > CLAIM_STRENGTH[left] ? right : left;
}

// A claim on a pid this loop killed, decided by a LIFETIME WINDOW.
//
// The question is lineage, and lineage is a claim about the past: which
// incarnation of this pid created this row. An earlier version of this code
// tried to answer it by inspecting the pid's CURRENT holder, which cannot work
// - a pid reused and vacated between two scans leaves no trace in the table, so
// a stranger forked by that intermediate holder arrives looking exactly like the
// victim's own child.
//
// The window does answer it, provided the upper bound is honest. Pid reuse is
// sequential: from `victim.created` until the victim died, that pid was the
// victim's and nobody else's. `seenAliveAt` is sampled before the scan that
// found the victim alive, so the pid was still the victim's at that instant, and
// a row claiming it that was born at or before then was created BY it.
//
// The order of the three answers is the order of what they can PROVE, and the
// lower bound comes first because it proves the most. A row OLDER than the
// victim cannot be the victim's child - a process cannot predate its own parent
// - so the claimed id is somebody else's, an id this row has worn since before
// the victim existed. That is a decided question, not an open one: reporting it
// would fail the stop over a long-lived stranger that any retry finds sitting in
// exactly the same place, which is a refusal nothing can clear.
//
// A row born after `seenAliveAt` is the genuinely open case. It may be the
// host's child, spawned in the moments before its parent died; it may belong to
// whoever holds that pid next. Nothing in the table distinguishes them, so it is
// reported as `unattributed` and the caller fails the stop rather than silently
// killing a stranger or silently sparing a host process.
//
// Both ends are `<=`. A child born in the same microsecond as its parent is
// ordinary; a child born in the same microsecond as the sample was observed
// alive by the scan that followed it.
function classifyAgainstVictim(
  created: number,
  victim: WindowsKillVictim,
): CarryOverClaim {
  // An unreadable age on either side leaves nothing to compare. This is checked
  // before the lower bound because 0 would pass it - a row of age 0 is older
  // than every real victim - and "we could not read an age" must not be allowed
  // to masquerade as the proof that clears a claim.
  if (victim.created === 0 || created === 0) return "unattributed";
  if (created < victim.created) return "none";
  if (created <= victim.seenAliveAt) return "seed";
  return "unattributed";
}

// A claim on a pid this loop could not place. Uncertainty is inherited: a
// process whose parent we cannot tie to the slot cannot itself be tied to the
// slot, and cannot be ruled out of it either.
//
// The one thing that CAN be ruled out is the same lower bound as above, for the
// same reason - a row older than the pid's remembered incarnation was created by
// an earlier holder, so this suspicion is not about it - and without it any
// long-lived process that happened to claim a recycled pid would poison every
// stop on the machine for as long as it ran.
//
// There is deliberately no upper bound here, and it is not a choice: a suspect's
// `seenAliveAt` cannot change any verdict. Inside it the row is provably the
// suspect's child, and a suspect's child inherits its suspicion; outside it the
// row may be the suspect's or a stranger's, which is undecided too. Both arms
// are `unattributed`, so the comparison is not worth the field it would need.
function classifyAgainstSuspect(
  created: number,
  suspectCreated: number,
): CarryOverClaim {
  if (suspectCreated === 0 || created === 0) return "unattributed";
  if (created < suspectCreated) return "none";
  return "unattributed";
}

/**
 * The same kill set, ordered so a process is issued its kill before its
 * ancestors are. Cheap, and it shrinks the window in which a parent is already
 * gone while its child is not yet reaped: the kill script walks the list in
 * this order, one `TerminateProcess` after another.
 *
 * It does NOT replace the victim carry-over, and must not be mistaken for it:
 * this orders the ISSUE of the kills and nothing more, and a process spawned
 * after the snapshot is not in this list at all at any ordering. The
 * carry-over is what actually catches that one, a round later.
 */
export function orderWindowsKillsDescendantsFirst(
  pids: readonly number[],
  table: readonly WindowsProcessTableRow[],
): readonly number[] {
  const parents = new Map<number, number>();
  for (const row of table) parents.set(row.processId, row.parentProcessId);
  const depthOf = (pid: number): number => {
    let depth = 0;
    const seen = new Set<number>([pid]);
    let cursor = pid;
    for (;;) {
      const parent = parents.get(cursor);
      if (parent === undefined || parent <= 0 || seen.has(parent)) return depth;
      seen.add(parent);
      depth += 1;
      cursor = parent;
    }
  };
  const depths = new Map<number, number>();
  for (const pid of pids) depths.set(pid, depthOf(pid));
  // Ties broken by pid so the order is total: a partially-ordered kill list
  // would make the argv pins below flake on Map iteration order.
  return [...pids].sort(
    (left, right) =>
      (depths.get(right) ?? 0) - (depths.get(left) ?? 0) || left - right,
  );
}

// The seeds plus everything under them, walked over the snapshot's own parent
// edges. Traversal order is immaterial to a closure; `seen` is what matters,
// doubling as the cycle guard a torn table would otherwise turn into a hang.
function withDescendants(
  seeds: ReadonlySet<number>,
  children: ReadonlyMap<number, readonly number[]>,
): Set<number> {
  const seen = new Set<number>(seeds);
  const pending: number[] = [...seeds];
  for (;;) {
    const current = pending.pop();
    if (current === undefined) return seen;
    for (const child of children.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      pending.push(child);
    }
  }
}

// The chain above `pid`, nearest first. Stops at 0 - which the scan emits for
// any parent it could not vouch for, so an unverified edge ends the walk rather
// than extending it - and at any pid already on the chain.
function ancestorsOf(
  pid: number,
  parents: ReadonlyMap<number, number>,
): readonly number[] {
  const chain: number[] = [];
  const seen = new Set<number>([pid]);
  let cursor = pid;
  for (;;) {
    const parent = parents.get(cursor);
    if (parent === undefined || parent <= 0 || seen.has(parent)) return chain;
    seen.add(parent);
    chain.push(parent);
    cursor = parent;
  }
}

function isProcessTableId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function uniqueProcessIds(values: readonly number[]): readonly number[] {
  return Array.from(new Set(values.filter(isKillableProcessId)));
}

// A slot-matching process reported by the detail scan. Field names mirror
// the installer's `SwapLockHolderProcess` so `install-lifecycle.ts` can
// hand these through without an adapter layer.
export interface WindowsSlotLockHolder {
  readonly pid: number;
  readonly name: string | null;
  readonly executablePath: string | null;
}

function parseProcessDetailJson(
  stdout: string,
): readonly WindowsSlotLockHolder[] {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  // `ConvertTo-Json` on `@(...)` still emits a bare object for a single
  // match on Windows PowerShell 5.1 - accept both shapes, like
  // `parseProcessTableJson` above.
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const holders: WindowsSlotLockHolder[] = [];
  for (const value of values) {
    if (value === null || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const pid = record.ProcessId;
    if (!isKillableProcessId(pid)) continue;
    holders.push({
      pid,
      name: readNonEmptyString(record.Name),
      executablePath: readNonEmptyString(record.ExecutablePath),
    });
  }
  return holders;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// The install swap's between-retry escalation (installer
// `SwapLockRecovery.killLingeringProcesses`): re-run the same verified
// kill `stopService` already performed. The first kill ran before the
// swap; anything the rename now trips over either outlived it (an orphan
// re-matching the scan) or spawned since, and both answer to another pass.
// Pass `null` to use the real process runner.
//
// This one is allowed to fail: `swapLockRetryHook` logs a refusal and lets the
// rename retry anyway (only a lost mutation authority propagates), so a stop
// that cannot be verified HERE degrades to the swap's own EBUSY reporting -
// which names the lock holders - rather than aborting a swap that may yet
// succeed.
export async function killLingeringSlotProcesses(
  label: ServiceLabel,
  runner: ProcessRunner | null,
  deps: WindowsControllerDeps,
): Promise<void> {
  await killVerifiedProcessTree(
    label,
    runner ?? runCommand,
    deps,
    callerOnlyKillScope(),
    null,
  );
}

/**
 * The supervisor's lifecycle teardown on Windows (`host/lifecycle-teardown.ts`):
 * end `rootPid` - the host child THIS process spawned - and everything under
 * it, through the same verified scan-and-kill loop `stopService` runs, with
 * this process excluded.
 *
 * Why not `stopService`: its `schtasks /End` ends the task instance this
 * supervisor belongs to, and its CLI-only scope spares everything below the
 * calling process - which, called from the supervisor, is the entire host
 * tree. Here the task is left alone (the supervisor's own exit 0 ends the
 * instance) and the root's subtree is put back in the kill set.
 *
 * Every subprocess re-proves `verifyAuthority` first - the caller's hold on
 * the lifecycle lock - and a lost hold propagates as itself rather than
 * degrading into a scan failure. Throws, like `stopService`, when the tree
 * cannot be proved down; nothing about `pid.json` is decided here.
 */
export async function killSupervisedHostTree(
  environment: ServiceLabel["environment"],
  rootPid: number,
  verifyAuthority: () => Promise<void>,
  runner: ProcessRunner | null,
  deps: WindowsControllerDeps,
): Promise<void> {
  const unverifiedRun: ProcessRunner = runner ?? runCommand;
  const run: ProcessRunner = async (command, args, options) => {
    await verifyServiceMutationAuthority();
    return runAtStopTargetEdge(() => unverifiedRun(command, args, options));
  };
  const runActuator: ProcessRunner | null =
    guardedHostStop() === undefined
      ? null
      : async (command, args, options) => {
          await verifyServiceMutationAuthority();
          return runAtStopTargetEdge(() => {
            noteStopTargetProgress("stop-ran");
            return unverifiedRun(command, args, options);
          });
        };
  await withServiceMutationAuthority(verifyAuthority, () =>
    killVerifiedProcessTree(
      serviceLabelFor(environment),
      run,
      deps,
      {
        rootPid,
        excludedPids: new Set([process.pid]),
        seedSlotMatches: false,
      },
      runActuator,
    ),
  );
}

// The install swap's post-mortem (`SwapLockRecovery.describeLockHolders`):
// name the processes the slot scan still matches after the rename retries
// exhausted. Best-effort - a scan that cannot run reports no holders
// rather than failing the caller, which is already surfacing an error.
export async function describeSlotLockHolders(
  label: ServiceLabel,
  runner: ProcessRunner | null,
): Promise<readonly WindowsSlotLockHolder[]> {
  const run = runner ?? runCommand;
  try {
    const result = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        buildSlotProcessDetailScanScript({
          hostHome: hostHomeDir(label.environment),
          currentPid: process.pid,
        }),
      ],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_PROCESS_SCAN_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    return parseProcessDetailJson(result.stdout);
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return [];
  }
}

function isKillableProcessId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value !== process.pid
  );
}

interface BuildTaskXmlOptions {
  readonly label: ServiceLabel;
  readonly cli: CliInvocation;
  readonly windowsBootRunLevel: InstallServiceOptions["windowsBootRunLevel"];
}

interface TaskExecAction {
  readonly command: string;
  readonly argumentsLine: string;
}

// Quote a single token for a Windows command line the way CommandLineToArgvW
// parses it: a backslash is literal unless it runs up to a `"`. So we double
// only the backslashes immediately before a quote (escaping the quote with one
// extra) and those before the closing quote we append, leaving interior path
// separators like the ones in `C:\Users\foo` untouched.
//
// SCOPE - two different quoting dialects live on Windows and they are NOT
// interchangeable:
//
//   * THIS one (MSVCRT / CommandLineToArgvW argv rules, `"` -> `\"`) is for a
//     command line a process receives directly: `WScript.Shell.Run`, the
//     Scheduled Task `<Arguments>` line, `CreateProcess`.
//   * A string handed to `cmd.exe /d /s /c` needs PLAIN `"` quoting instead -
//     cmd.exe has never understood `\"` and treats the backslash as literal,
//     mangling the command token. See `resolveSpawnInvocation` in
//     commands/host-start.ts for that form.
//
// Passing a cmd.exe line through this function produces a line cmd cannot
// resolve, which fails silently as a non-zero exit. The capability probes below
// run the CLI directly for that reason. The one cmd.exe line in this file is
// the launcher's nonce read, which needs a redirect; see
// `buildHiddenHostLauncher`.
function quoteWindowsArg(arg: string): string {
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

function quoteVbsString(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function hiddenHostLauncherPath(label: ServiceLabel): string {
  // Install-scoped (not the shared environment home): each dev slot registers
  // its own Scheduled Task with its own CliInvocation, so the launcher must be
  // per-slot too - a shared path would let one slot's install overwrite the
  // launcher another slot's task runs.
  return join(cliInstallHomeDir(label.environment), "host-start-hidden.vbs");
}

/**
 * The Scheduled Task's hidden launcher.
 *
 * The Task definition outlives the CLI binary it points at, so the launcher
 * asks that binary whether it understands the identity flag before passing
 * it. The probe is `host capabilities --has service-label` run DIRECTLY via
 * `shell.Run` - same argv quoting as the line right beside it, no `cmd.exe`
 * hop and no `findstr` pipe:
 *
 *   * the previous form wrapped a cmd.exe line with `quoteWindowsArg`, whose
 *     `\"` escaping cmd.exe does not honour - cmd could never resolve the
 *     command token, the probe always returned non-zero, and the task started
 *     the host UNLABELLED on every login, permanently and silently;
 *   * an exit code needs no output parsing, so there is no help-text layout
 *     and no `findstr` availability to depend on.
 *
 * `shell.Run` raises a VBScript runtime error (rather than returning a code)
 * when the image cannot be launched at all, so the probe is wrapped in
 * `On Error Resume Next`: any failure to even ask degrades to the unlabelled
 * start, never to an aborted script that leaves the machine hostless.
 *
 * The adoption nonce is the one probe whose stdout the launcher reads, and it
 * reads it from a file. `shell.Exec` is the only `WScript.Shell` call with a
 * stdout stream, and it takes no window style: from `wscript.exe`, which has no
 * console, it opens a visible console window on every task-managed start. So
 * this line is a hidden `shell.Run` of `cmd.exe` with a redirect, which needs
 * no change to the CLI it runs, however old that slot is. It is in cmd.exe's
 * plain `"` dialect, and the file sits beside this launcher, under the user's
 * own install home, for as long as the read takes.
 */
function buildHiddenHostLauncher(
  cli: CliInvocation,
  label: ServiceLabel,
): string {
  const invocation = [cli.command, ...cli.args];
  const commandLine = [...invocation, "host", "start"]
    .map(quoteWindowsArg)
    .join(" ");
  const labelledCommandLine = [
    commandLine,
    quoteWindowsArg("--service-label"),
    quoteWindowsArg(label.id),
  ].join(" ");
  const capabilityProbe = [
    ...invocation,
    "host",
    "capabilities",
    "--has",
    HOST_CAPABILITY_SERVICE_LABEL,
  ]
    .map(quoteWindowsArg)
    .join(" ");
  const adoptionNonceProbe = [
    ...invocation,
    "host",
    "adoption-nonce",
    "--service-label",
    label.id,
  ]
    .map((arg) => `"${arg}"`)
    .join(" ");
  const adoptionNonceRedirectStart = `${quoteWindowsArg(windowsSystemPath("cmd.exe"))} /d /s /c "${adoptionNonceProbe} > `;
  const adoptionCapabilityProbe = [
    ...invocation,
    "host",
    "capabilities",
    "--has",
    HOST_CAPABILITY_HOST_START_ADOPTION_V2,
  ]
    .map(quoteWindowsArg)
    .join(" ");
  return [
    "Option Explicit",
    "Dim shell",
    "Dim exitCode",
    "Dim commandLine",
    "Dim probeStatus",
    "Dim adoptionCapabilityStatus",
    "Dim fileSystem",
    "Dim nonceFile",
    "Dim nonceStatus",
    "Dim nonceStream",
    "Dim adoptionNonce",
    "Dim noncePattern",
    'Set shell = CreateObject("WScript.Shell")',
    `commandLine = ${quoteVbsString(commandLine)}`,
    "On Error Resume Next",
    `probeStatus = shell.Run(${quoteVbsString(capabilityProbe)}, 0, True)`,
    "If Err.Number <> 0 Then probeStatus = 1",
    "Err.Clear",
    "On Error Goto 0",
    "If probeStatus = 0 Then",
    '  adoptionNonce = ""',
    "  On Error Resume Next",
    `  adoptionCapabilityStatus = shell.Run(${quoteVbsString(adoptionCapabilityProbe)}, 0, True)`,
    "  If Err.Number <> 0 Then adoptionCapabilityStatus = 1",
    "  Err.Clear",
    "  If adoptionCapabilityStatus = 0 Then",
    '    Set fileSystem = CreateObject("Scripting.FileSystemObject")',
    '    nonceFile = fileSystem.BuildPath(fileSystem.GetParentFolderName(WScript.ScriptFullName), "host-start-nonce-" & fileSystem.GetTempName)',
    `    nonceStatus = shell.Run(${quoteVbsString(adoptionNonceRedirectStart)} & Chr(34) & nonceFile & Chr(34) & " 2>NUL" & Chr(34), 0, True)`,
    "    If Err.Number = 0 And nonceStatus = 0 Then",
    "      Set nonceStream = fileSystem.OpenTextFile(nonceFile, 1)",
    // The CLI prints the nonce with a trailing newline. VBScript `Trim`
    // strips SPACES only, and a VBScript RegExp `$` (no Multiline) does not
    // match before a trailing LF, so `Trim(...)` alone left a 37-char string
    // the pattern below rejected: every task-managed start ran `host start`
    // WITHOUT `--adoption-nonce`, the supervisor refused the still-valid
    // grant until it expired (~60 s), and install / restart / update all
    // reported failure while the host came up a minute later. Strip CR and
    // LF explicitly; `$(...)` does this for free on the POSIX launchers.
    '      adoptionNonce = Trim(Replace(Replace(nonceStream.ReadAll, vbCr, ""), vbLf, ""))',
    "      nonceStream.Close",
    "    End If",
    "    fileSystem.DeleteFile nonceFile, True",
    "  End If",
    "  Err.Clear",
    "  On Error Goto 0",
    "  Set noncePattern = New RegExp",
    '  noncePattern.Pattern = "^[0-9A-Fa-f-]{36}$"',
    "  If noncePattern.Test(adoptionNonce) Then",
    `    commandLine = ${quoteVbsString(labelledCommandLine)} & " --adoption-nonce " & Chr(34) & adoptionNonce & Chr(34)`,
    "  Else",
    `    commandLine = ${quoteVbsString(labelledCommandLine)}`,
    "  End If",
    "End If",
    // Exit 75 is the CLI's restart-into-refreshed-slot signal (see
    // EXIT_RESTART_INTO_REFRESHED_SLOT in index.ts): the supervised entry
    // just replaced the slot binary and wants to be relaunched from it. On
    // systemd and launchd the service manager does that relaunch; Task
    // Scheduler's only knob is RestartOnFailure - minute-granularity, three
    // attempts, and whether a nonzero action exit even counts as a
    // "failure" is an OS semantic nothing here can pin down. So the
    // launcher handles its own restart: bounded, because the refreshed slot
    // reports itself current on the very next run, so a second 75 in a row
    // means the refresh is NOT converging and looping on it would burn a
    // ~100 MB copy per lap with the host never up.
    "Dim attempts",
    "attempts = 0",
    "Do",
    "  exitCode = shell.Run(commandLine, 0, True)",
    "  attempts = attempts + 1",
    "Loop While exitCode = 75 And attempts < 3",
    "WScript.Quit exitCode",
    "",
  ].join("\r\n");
}

function buildHiddenHostLauncherBytes(
  cli: CliInvocation,
  label: ServiceLabel,
): Buffer {
  return Buffer.from(`\uFEFF${buildHiddenHostLauncher(cli, label)}`, "utf16le");
}

async function writeHiddenHostLauncher(
  options: BuildTaskXmlOptions,
): Promise<void> {
  const launcherPath = hiddenHostLauncherPath(options.label);
  await verifyServiceMutationAuthority();
  await mkdir(dirname(launcherPath), { recursive: true });
  const body = buildHiddenHostLauncherBytes(options.cli, options.label);
  await verifyServiceMutationAuthority();
  try {
    await writeFile(launcherPath, body);
  } catch (cause) {
    if (
      isErrnoException(cause) &&
      (cause.code === "EPERM" || cause.code === "EACCES")
    ) {
      throw new Error(
        "Windows denied permission to create Traycer's start script. Security software may be blocking it. Allow Traycer's data folder (normally %USERPROFILE%\\.traycer) in your security software, then restart Traycer.",
        { cause },
      );
    }
    throw cause;
  }
}

function buildTaskAction(label: ServiceLabel): TaskExecAction {
  return buildTaskActionForLauncher(hiddenHostLauncherPath(label));
}

/**
 * The task action that runs the launcher at `launcherPath` - the one form
 * every registration writes. Split from `buildTaskAction` for the data-root
 * migration, which writes the action for the DESTINATION root's launcher
 * while this process still resolves the source root.
 */
function buildTaskActionForLauncher(launcherPath: string): TaskExecAction {
  const argv = ["//B", "//Nologo", launcherPath];
  return {
    command: windowsSystemPath("wscript.exe"),
    argumentsLine: argv.map(quoteWindowsArg).join(" "),
  };
}

/**
 * The Task XML `/Create` registers, for a `<UserId>` the caller already
 * resolved (`resolveTaskUserId`): the install reads it in front of its install
 * edge, so the builder never spends the grant's clock on `whoami`.
 */
function buildTaskXmlForUser(
  options: BuildTaskXmlOptions,
  userId: string,
  // The task-level switch Task Scheduler's "Disable" writes. `false` only when
  // an install carries over a task its owner disabled; the logon trigger's own
  // `<Enabled>` is not that switch and stays on.
  settingsEnabled: boolean,
): string {
  // Task Scheduler shows console-subsystem executables launched directly from
  // an interactive task. Use the GUI Windows Script Host as the root process,
  // then have the generated launcher run the CLI hidden.
  //
  // `Priority: 4` (Normal band) instead of Task Scheduler's default 7 (Below
  // Normal CPU + Low I/O priority) - the host does latency-sensitive RPC work
  // and its priority class is inherited by every child it spawns (git,
  // provider CLIs), so the throttled band starved the whole app. Windows
  // counterpart of the macOS LaunchAgent `ProcessType: Interactive` fix in
  // platforms/macos.ts (that one landed in two steps - Background->Standard,
  // then Standard->Interactive once `Standard` turned out to be launchd's
  // throttled default rather than an unthrottled middle band).
  return buildTaskDefinition({
    action: buildTaskAction(options.label),
    description: options.label.displayName,
    userId,
    settingsEnabled,
    runLevel: options.windowsBootRunLevel ?? "LeastPrivilege",
    startsAtBoot: options.windowsBootRunLevel !== null,
    onDemandOnly: false,
    restartOnFailure: true,
  });
}

export function buildWindowsMoveLauncherBytes(
  executable: string,
  fallback: string | null,
  migrationId: string,
): Buffer {
  const argumentsLine = ["data", "recover", "--automatic", migrationId]
    .map(quoteWindowsArg)
    .join(" ");
  const commandLine = (path: string): string =>
    quoteVbsString(`${quoteWindowsArg(path)} ${argumentsLine}`);
  const lines = [
    "Option Explicit",
    "Dim shell, commandLine",
    'Set shell = CreateObject("WScript.Shell")',
    `commandLine = ${commandLine(executable)}`,
  ];
  if (fallback !== null) {
    lines.push(
      "Dim files",
      'Set files = CreateObject("Scripting.FileSystemObject")',
      `If Not files.FileExists(${quoteVbsString(executable)}) Then`,
      `  commandLine = ${commandLine(fallback)}`,
      "End If",
    );
  }
  lines.push("WScript.Quit shell.Run(commandLine, 0, True)", "");
  return Buffer.from(`\uFEFF${lines.join("\r\n")}`, "utf16le");
}

export function buildWindowsMoveTaskXml(input: {
  readonly launcher: string;
  readonly userId: string;
  readonly startsAtBoot: boolean;
  readonly runLevel: NonNullable<InstallServiceOptions["windowsBootRunLevel"]>;
}): string {
  return buildTaskDefinition({
    action: buildTaskActionForLauncher(input.launcher),
    description: "Traycer data move recovery",
    userId: input.userId,
    settingsEnabled: true,
    runLevel: input.runLevel,
    startsAtBoot: input.startsAtBoot,
    onDemandOnly: false,
    restartOnFailure: false,
  });
}

export function buildWindowsHandoffTaskXml(
  launcher: string,
  host: string,
): string {
  const principal = windowsAuxiliaryTaskPrincipal(host);
  if (principal === null)
    throw new Error("Could not copy how Traycer starts on this computer");
  return buildTaskDefinition({
    action: buildTaskActionForLauncher(launcher),
    description: "Traycer command hand-off",
    ...principal,
    settingsEnabled: true,
    onDemandOnly: true,
    restartOnFailure: false,
  });
}

export function buildWindowsHandoffLauncherBytes(
  executable: string,
  profile: string,
  slot: string | null,
  id: string,
): Buffer {
  const action = [executable, "--windows-host-stop-worker", id]
    .map(quoteWindowsArg)
    .join(" ");
  const lines = [
    "Option Explicit",
    "Dim shell, profile",
    'Set shell = CreateObject("WScript.Shell")',
    'Set profile = shell.Environment("PROCESS")',
    `profile("USERPROFILE") = ${quoteVbsString(profile)}`,
    `profile("HOME") = ${quoteVbsString(profile)}`,
    slot === null
      ? 'If Len(profile("DEV_DESKTOP_SLOT")) > 0 Then profile.Remove "DEV_DESKTOP_SLOT"'
      : `profile("DEV_DESKTOP_SLOT") = ${quoteVbsString(slot)}`,
    'profile("TRAYCER_NONINTERACTIVE") = "1"',
    `WScript.Quit shell.Run(${quoteVbsString(action)}, 0, True)`,
    "",
  ];
  return Buffer.from(`\uFEFF${lines.join("\r\n")}`, "utf16le");
}

function buildTaskDefinition(input: {
  readonly action: TaskExecAction;
  readonly description: string;
  readonly userId: string;
  readonly settingsEnabled: boolean;
  readonly runLevel: NonNullable<InstallServiceOptions["windowsBootRunLevel"]>;
  readonly startsAtBoot: boolean;
  readonly onDemandOnly: boolean;
  readonly restartOnFailure: boolean;
}): string {
  const {
    action,
    description,
    userId,
    settingsEnabled,
    runLevel,
    startsAtBoot,
  } = input;
  // Task Scheduler requires the principal's SID in the definition for both
  // logon and boot tasks. The definition is not a log.
  const trigger = startsAtBoot
    ? `    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>`
    : `    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${escapeXml(userId)}</UserId>
    </LogonTrigger>`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>Traycer</Author>
    <Description>${escapeXml(description)}</Description>
  </RegistrationInfo>
${
  input.onDemandOnly
    ? "  <Triggers />"
    : `  <Triggers>
${trigger}
  </Triggers>`
}
  <Principals>
    <Principal id="Author">
      <UserId>${escapeXml(userId)}</UserId>
      <LogonType>${startsAtBoot ? "S4U" : "InteractiveToken"}</LogonType>
      <RunLevel>${runLevel}</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>${settingsEnabled ? "true" : "false"}</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <DisallowStartOnRemoteAppSession>false</DisallowStartOnRemoteAppSession>
    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>${
      input.restartOnFailure
        ? `
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>`
        : ""
    }
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(action.command)}</Command>
      <Arguments>${escapeXml(action.argumentsLine)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

// Resolve the Task XML `<UserId>` value: the SID of the account this CLI
// runs as, and a name from the environment only when that cannot be read.
//
// The SID first, because it is the one form that does not depend on how
// the session was logged on. `USERDOMAIN` does: an interactive logon on a
// workgroup machine sets it to the machine name, but an OpenSSH session
// sets it to `WORKGROUP`, and schtasks rejects `WORKGROUP\<name>` from
// EVERY session ("No mapping between account names and security IDs was
// done") - so a registration run over ssh swapped the host's bytes and then
// failed. Measured on the Windows VM: the SID from `whoami /user` is
// identical in both sessions, schtasks accepts it from both, the task it
// stores carries the
// same `<UserId>` pair as the task Traycer registers interactively (SID
// principal, `<machine>\<name>` logon trigger - schtasks canonicalises every
// accepted form to that pair), and it runs in the console session. It is
// also account-type independent: the token's SID is what
// schtasks resolves every name to, so a Microsoft-account sign-in needs no
// name at all (the old `TODO(microsoft-account-sid)`; not measured on an
// MSA-linked account, since no lane has one).
function resolveTaskUserId(): string {
  return resolveTaskUserIdFrom(
    taskUserSidReader(WINDOWS_CALLER_SID_TIMEOUT_MS),
  );
}

/** `resolveTaskUserId` for a caller that has already read its SID. */
function resolveTaskUserIdFrom(callerSid: string | null): string {
  if (callerSid !== null) return callerSid;
  return resolveTaskUserIdFromEnvironment();
}

/**
 * The SID of the account this process runs as, from `whoami /user`, or `null`
 * when it cannot be read (not Windows, `whoami` missing or refused, output
 * not in the expected shape). Spawned once per process at most: see
 * {@link readCurrentUserSidMemoised}.
 */
const WINDOWS_CALLER_SID_TIMEOUT_MS = 10_000;

function readCurrentUserSidFromWhoami(timeoutMs: number): string | null {
  if (process.platform !== "win32") return null;
  let stdout: string;
  try {
    stdout = execFileSync(
      windowsSystemPath("whoami.exe"),
      ["/user", "/fo", "csv", "/nh"],
      // execFileSync copies a failing child's stderr into this process's
      // stderr unless `stdio` is given; captured here, never forwarded.
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch {
    return null;
  }
  // `"<domain>\<name>","S-1-5-21-..."`: the SID is the last CSV field.
  const match = /"(S-1-[0-9]+(?:-[0-9]+)+)"\s*$/.exec(stdout.trim());
  return match === null ? null : (match[1] ?? null);
}

// The account a process runs as cannot change under it, so its SID is read
// once and kept: the ownership gate asks for it before every task verb. A
// failed read is not kept - the next ask tries `whoami` again - and the task's
// PRINCIPAL is never cached anywhere (`readWindowsTaskOwnership`).
let memoisedCallerSid: string | null = null;

function readCurrentUserSidMemoised(timeoutMs: number): string | null {
  if (memoisedCallerSid !== null) return memoisedCallerSid;
  const sid = readCurrentUserSidFromWhoami(timeoutMs);
  if (sid !== null) memoisedCallerSid = sid;
  return sid;
}

let taskUserSidReader: (timeoutMs: number) => string | null =
  readCurrentUserSidMemoised;

/** Test-only override for the SID reader; `null` restores `whoami`. */
export function setWindowsTaskUserSidReaderForTests(
  reader: ((timeoutMs: number) => string | null) | null,
): void {
  memoisedCallerSid = null;
  taskUserSidReader = reader ?? readCurrentUserSidMemoised;
}

// The OS name lookup a task written from an account NAME needs: a W1 task
// (`cli-v1.0.0`-`v1.1.4`) was registered from `USERDOMAIN\name` or
// `COMPUTERNAME\name`, and although Task Scheduler stores a SID principal for
// every form it accepts, a `<UserId>` that reads back as a name is resolved to
// its SID here rather than compared as text. The name travels in the
// environment, never on the command line, so no argv log can carry it. Its
// timeout, `WINDOWS_ACCOUNT_SID_LOOKUP_TIMEOUT_MS`, is one term of the
// ownership read's bound (`spawn-edge-bounds.ts`).

async function resolveAccountSidViaPowerShell(
  account: string,
  timeoutMs: number,
  decodeAsUtf8: true | undefined,
): Promise<string | null> {
  if (process.platform !== "win32") return null;
  let result: RunResult;
  try {
    result = await runCommand(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "try{(New-Object System.Security.Principal.NTAccount($env:TRAYCER_TASK_PRINCIPAL_ACCOUNT)).Translate([System.Security.Principal.SecurityIdentifier]).Value}catch{exit 3}",
      ],
      {
        env: { ...process.env, TRAYCER_TASK_PRINCIPAL_ACCOUNT: account },
        cwd: undefined,
        timeoutMs,
        ...(decodeAsUtf8 === true ? { decodeAsUtf8 } : {}),
        tolerateNonZeroExit: true,
      },
    );
  } catch {
    return null;
  }
  if (result.exitCode !== 0) return null;
  const sid = result.stdout.trim();
  return isSidShaped(sid) ? sid : null;
}

let accountSidResolver = resolveAccountSidViaPowerShell;

/** Test-only override for the account-name lookup; `null` restores the OS's. */
export function setWindowsAccountSidResolverForTests(
  resolver: typeof resolveAccountSidViaPowerShell | null,
): void {
  accountSidResolver = resolver ?? resolveAccountSidViaPowerShell;
}

/**
 * The ownership gate's seams with the caller's SID fixed at `callerSid`, for
 * an install: it reads the SID once, in front of its install edge, and its
 * reads after that edge must not ask `whoami` again on the grant's clock. A
 * `null` stays `null` - the fail-closed answer for a task that is present.
 */
function taskOwnershipDepsWithCallerSid(
  label: ServiceLabel,
  callerSid: string | null,
): WindowsTaskOwnershipDeps {
  return { ...taskOwnershipDeps(label), callerSid: () => callerSid };
}

/**
 * The ownership gate's seams, read at call time so a test's replacement of any
 * of them reaches the next verb.
 */
function taskOwnershipDeps(
  label: ServiceLabel | null,
): WindowsTaskOwnershipDeps {
  return {
    queryTaskXml: windowsDefinitionDeps.queryTaskXml,
    callerSid: () => taskUserSidReader(WINDOWS_CALLER_SID_TIMEOUT_MS),
    recognizesAction:
      label === null
        ? null
        : async (xml) =>
            (await recognizeWindowsTaskAction(label, xml)) !== null,
    resolveAccountSid: (account) =>
      accountSidResolver(
        account,
        WINDOWS_ACCOUNT_SID_LOOKUP_TIMEOUT_MS,
        undefined,
      ),
    taskHiddenFromCaller: (taskName) => taskHiddenProbe(taskName),
  };
}

export async function refuseUnrecognizedWindowsRestartAction(
  label: ServiceLabel,
): Promise<void> {
  const ownership = await readWindowsTaskOwnership(
    windowsTaskName(label),
    taskOwnershipDeps(label),
  );
  if (
    ownership.kind === "not-owned" &&
    ownership.probe === "unrecognized-action" &&
    ownership.xml !== null &&
    taskUsesUnattendedRegistration(ownership.xml)
  )
    throw refuseNotOwned(label, "run", ownership);
}

// Task Scheduler keeps each task's definition as a file under
// `%SystemRoot%\System32\Tasks`, at the task's own path, and hides a task -
// and its folder - from an account that may not read it: a non-admin's
// `/Query /TN` of another account's task answers "The system cannot find the
// path specified." The file still answers by code, in every language:
// opening it fails EPERM/EACCES when it is there and this account may not
// read it, and ENOENT when there is none - every account may traverse, and a
// name lookup needs no right to list the folder. A local open, no spawn: it
// adds nothing a read's bound (`WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS`) counts,
// and is asked only when the read found no XML, so no name lookup follows it.
async function scheduledTaskHiddenFromCaller(
  taskName: string,
): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const handle = await open(windowsSystemPath(`Tasks${taskName}`), "r");
    await handle.close();
    return false;
  } catch (cause) {
    return (
      isErrnoException(cause) &&
      (cause.code === "EPERM" || cause.code === "EACCES")
    );
  }
}

let taskHiddenProbe: (taskName: string) => Promise<boolean> =
  scheduledTaskHiddenFromCaller;

/** Test-only override for the hidden-task probe; `null` restores the file open. */
export function setWindowsTaskHiddenProbeForTests(
  probe: ((taskName: string) => Promise<boolean>) | null,
): void {
  taskHiddenProbe = probe ?? scheduledTaskHiddenFromCaller;
}

/**
 * Read-only: whether the host's task is this account's, another user's, or
 * absent - the gate's one decision, for callers that report it (`host
 * doctor`, `host uninstall`) or refuse on it before doing anything
 * (`host service uninstall`, a restart, a refresh).
 */
export function readWindowsServiceTaskOwnership(
  label: ServiceLabel,
): Promise<WindowsTaskOwnership> {
  return readWindowsTaskOwnership(
    windowsTaskName(label),
    taskOwnershipDeps(label),
  );
}

export async function readWindowsServiceTaskAbsent(
  label: ServiceLabel,
): Promise<boolean> {
  const taskName = windowsTaskName(label);
  const query = await windowsDefinitionDeps.queryTaskXml(taskName);
  return (
    query.kind === "absent" &&
    !(await taskHiddenProbe(taskName)) &&
    (await windowsTaskFileAbsent(taskName))
  );
}

async function windowsTaskFileAbsent(taskName: string): Promise<boolean> {
  if (process.platform !== "win32") return true;
  // COM can hide a task as absent. Its backing file must also be absent.
  try {
    const handle = await open(windowsSystemPath(`Tasks${taskName}`), "r");
    await handle.close();
    return false;
  } catch (cause) {
    return isErrnoException(cause) && cause.code === "ENOENT";
  }
}

// The fallback when no SID could be read, from the variables the logon
// sets:
//   - USERDNSDOMAIN set → a domain logon: `<USERDOMAIN>\<name>`
//   - otherwise the account is local to this machine: `<COMPUTERNAME>\<name>`,
//     never `<USERDOMAIN>\<name>`, which names the WORKGROUP in an ssh
//     session. At an interactive logon the two are the same value, so that
//     form is unchanged.
//   - no COMPUTERNAME either → `<USERDOMAIN>\<name>` as before, then bare
//     `<name>`
//   - no USERNAME → fail closed; missing identity would produce a Task XML
//     that schtasks rejects with a confusing error
function resolveTaskUserIdFromEnvironment(): string {
  const domain = process.env.USERDOMAIN ?? "";
  const dnsDomain = process.env.USERDNSDOMAIN ?? "";
  const computer = process.env.COMPUTERNAME ?? "";
  const name = process.env.USERNAME ?? "";
  if (name.length > 0) {
    if (dnsDomain.length > 0 && domain.length > 0) return `${domain}\\${name}`;
    if (computer.length > 0) return `${computer}\\${name}`;
    if (domain.length > 0) return `${domain}\\${name}`;
    return name;
  }
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message:
      "schtasks: cannot resolve a Task XML <UserId>; `whoami /user` gave no SID and USERNAME is not set in the environment. " +
      "Run `traycer host service install` from an interactive logon session.",
    details: { USERDOMAIN: domain, USERNAME: name },
    exitCode: 1,
  });
}

// ---- Definition refresh (see ../service-definition.ts) ----------------------
//
// A task's definition is its action plus the launcher script that action
// runs. Both refresh legs leave a running host alone (on a throwaway task
// cloned from Traycer's own): renaming a new `.vbs` over
// the one a running `wscript` executes succeeds first time, because WSH
// compiles the whole script at start and does not hold it open or read it
// incrementally; and `schtasks /Create /F` redefining a RUNNING task returns
// 0 with the instance, its children and its Running state untouched. Neither
// leg runs `/Run`, `/End` or `/Change`.

export type { ScheduledTaskXmlQuery } from "./windows-task-gate";

export interface WindowsDefinitionDeps {
  /** Read-only: the registered task's XML. */
  readonly queryTaskXml: (taskName: string) => Promise<ScheduledTaskXmlQuery>;
  /**
   * The invocation a re-registration would emit, PREDICTED without staging
   * (`predictServiceCliInvocation`). Every plan - `host doctor`'s read-only
   * inspect, and a refresh deciding whether it has anything to write - is
   * made against this, so neither copies the CLI into its slot, renames the
   * running image aside, or spawns a `--version` probe.
   */
  readonly predictCli: (label: ServiceLabel) => Promise<CliInvocation>;
  /**
   * The invocation a re-registration emits, resolved for real - staging the
   * slot, exactly as `host update` re-resolves on Windows
   * (`install-lifecycle.ts`). Only a refresh's write leg calls it, once the
   * plan says there is something to write.
   */
  readonly resolveCli: (label: ServiceLabel) => Promise<CliInvocation>;
}

const defaultWindowsDefinitionDeps: WindowsDefinitionDeps = {
  queryTaskXml: queryScheduledTaskXml,
  predictCli: (label) =>
    predictServiceCliInvocation({
      environment: label.environment,
      override: null,
      allowSelfInvocation: false,
    }),
  resolveCli: (label) =>
    resolveServiceCliInvocation({
      environment: label.environment,
      override: null,
      allowSelfInvocation: false,
    }),
};

let windowsDefinitionDeps: WindowsDefinitionDeps = defaultWindowsDefinitionDeps;

/** Test-only replacement for the task query and CLI resolution seams. */
export function setWindowsDefinitionDepsForTests(
  deps: WindowsDefinitionDeps | null,
): void {
  windowsDefinitionDeps = deps ?? defaultWindowsDefinitionDeps;
}

// How `schtasks` names a task that does not exist, in its (English) error
// text: `/Query /TN` answers "The system cannot find the file specified."
// and some builds "The specified task name ... does not exist in the system."
const SCHTASKS_MISSING_TASK = [
  /cannot find the file specified/i,
  /does not exist in the system/i,
];

function schtasksNamesMissingTask(stderr: string): boolean {
  return SCHTASKS_MISSING_TASK.some((pattern) => pattern.test(stderr));
}

// A task whose stored definition Task Scheduler cannot load (0x80041321, "The
// task image is corrupt or has been tampered with."). Only a re-registration
// replaces it, so the status probe reads it as unregistered; the refresh
// planner, which writes no registration, reports it instead.
function schtasksNamesCorruptTask(stderr: string): boolean {
  return /task image is corrupt/i.test(stderr);
}

// Exits 2 only when Task Scheduler says the task, or the folder it would live
// in, does not exist (HRESULT 0x80070002 / 0x80070003 - PowerShell wraps the
// COM error, hence the InnerException); 0 when the task exists; 4 for every
// other answer, access denied included. Read-only. The task name travels in
// the environment.
const SCHEDULED_TASK_ABSENCE_PROBE =
  "try{$s=New-Object -ComObject Schedule.Service;$s.Connect()}catch{exit 4};try{$null=$s.GetFolder('\\').GetTask($env:TRAYCER_TASK_NAME);exit 0}catch{$e=$_.Exception;if($e.InnerException){$e=$e.InnerException};if(($e.HResult -eq -2147024894) -or ($e.HResult -eq -2147024893)){exit 2};exit 4}";

async function scheduledTaskProvedAbsent(taskName: string): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const result = await runCommand(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        SCHEDULED_TASK_ABSENCE_PROBE,
      ],
      {
        env: { ...process.env, TRAYCER_TASK_NAME: taskName },
        cwd: undefined,
        timeoutMs: WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    return result.exitCode === 2;
  } catch {
    return false;
  }
}

// The task's stored definition, read from Task Scheduler's COM API rather
// than `schtasks /Query /XML`. Through a pipe, schtasks writes its XML in
// whatever encoding that Windows build picks: UTF-16LE on Server 2022, the
// OEM code page on Server 2025 (26100), where `Tráycer` arrives as 0xA0 and a
// character outside the code page as `?`. Nothing in the bytes says which,
// and a guessed decode is a path the task never named. So the XML leaves
// PowerShell as Base64 of its UTF-8 bytes: ASCII on the wire in every code
// page.
//
// Exits 0 with that payload; 2 when the task or its folder does not exist
// (HRESULT 0x80070002 / 0x80070003, the same codes as
// `SCHEDULED_TASK_ABSENCE_PROBE`, so absence reads the same in every
// language); 4 for every other failure, access denied included, writing only
// the HRESULT to stderr. Read-only. The task name travels in the environment.
const SCHEDULED_TASK_XML_READ =
  "try{$s=New-Object -ComObject Schedule.Service;$s.Connect()}catch{[Console]::Error.Write('0x{0:X8}' -f $_.Exception.HResult);exit 4};try{$x=[string]$s.GetFolder('\\').GetTask($env:TRAYCER_TASK_NAME).Xml}catch{$e=$_.Exception;if($e.InnerException){$e=$e.InnerException};if(($e.HResult -eq -2147024894) -or ($e.HResult -eq -2147024893)){exit 2};[Console]::Error.Write('0x{0:X8}' -f $e.HResult);exit 4};[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($x)));exit 0";

// Exported for its unit test; every caller reaches it through
// `windowsDefinitionDeps.queryTaskXml`.
export async function queryScheduledTaskXml(
  taskName: string,
): Promise<ScheduledTaskXmlQuery> {
  return readScheduledTaskXml(
    taskName,
    WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS,
    undefined,
  );
}

async function readScheduledTaskXml(
  taskName: string,
  timeoutMs: number,
  decodeAsUtf8: true | undefined,
): Promise<ScheduledTaskXmlQuery> {
  let result: RunBytesResult;
  try {
    result = await runCommandForBytes(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", SCHEDULED_TASK_XML_READ],
      {
        env: { ...process.env, TRAYCER_TASK_NAME: taskName },
        cwd: undefined,
        timeoutMs,
        ...(decodeAsUtf8 === true ? { decodeAsUtf8 } : {}),
      },
    );
  } catch (cause) {
    return {
      kind: "failed",
      reason: `the task definition read could not run (${windowsFailureClass(cause)})`,
    };
  }
  if (result.exitCode === 2) return { kind: "absent" };
  if (result.exitCode !== 0) {
    // Only the script's own HRESULT is carried into the reason: anything
    // else on stderr is PowerShell's text, unbounded and in the system's
    // language.
    const hresult = /^0x[0-9A-F]{8}$/u.exec(result.stderr.trim());
    return {
      kind: "failed",
      reason: `the task definition read failed (exit ${String(result.exitCode)}${hresult === null ? "" : `, ${hresult[0]}`})`,
    };
  }
  const xml = decodeScheduledTaskXmlPayload(result.stdout);
  return xml === null
    ? { kind: "failed", reason: "the task definition read returned no XML" }
    : { kind: "xml", xml };
}

/**
 * The read's stdout: Base64 of the XML's UTF-8 bytes, or `null` when it is
 * not exactly that. Strict at both layers - Node's Base64 decoder skips
 * characters it does not know and a lenient UTF-8 decode repairs bad
 * sequences, and either would be a path the task never named.
 */
function decodeScheduledTaskXmlPayload(stdout: Buffer): string | null {
  // ASCII whitespace only: `trim()` would also strip a latin1 0xA0, the very
  // byte a code-page answer carries.
  const payload = stdout
    .toString("latin1")
    .replace(/^[\t\n\r ]+|[\t\n\r ]+$/gu, "");
  if (
    payload.length === 0 ||
    payload.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(payload)
  ) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(payload, "base64"),
    );
  } catch {
    return null;
  }
}

/** Whether the host's task is switched off in Task Scheduler. */
export type WindowsTaskEnabledState =
  | { readonly kind: "enabled" }
  | { readonly kind: "disabled" }
  | { readonly kind: "not-registered" }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * Read-only: whether the task is disabled - its TASK-level
 * `<Settings><Enabled>`, which Task Scheduler's "Disable" writes. A trigger's
 * own `<Enabled>` is not it: a task whose logon trigger is off still starts
 * on `/Run`. One read-only query, the one the definition refresh plans from
 * (`WindowsDefinitionDeps.queryTaskXml`); nothing is written. The schema's
 * default is enabled, so a `<Settings>` without `<Enabled>` is enabled.
 */
export async function readWindowsTaskEnabledState(
  label: ServiceLabel,
): Promise<WindowsTaskEnabledState> {
  const query = await windowsDefinitionDeps.queryTaskXml(
    windowsTaskName(label),
  );
  if (query.kind === "absent") return { kind: "not-registered" };
  if (query.kind === "failed") return { kind: "unknown", reason: query.reason };
  return taskXmlEnabledState(query.xml);
}

/**
 * The task-level `<Settings><Enabled>` of a task's own XML - the parse
 * `readWindowsTaskEnabledState` makes of its read, for a caller that already
 * holds the XML from the ownership gate's read (an install carrying the
 * setting over), so the two questions are answered from one definition read.
 */
function taskXmlEnabledState(definition: string): WindowsTaskEnabledState {
  const xml = taskDefinitionWithoutComments(definition);
  if (xml === null) {
    return {
      kind: "unknown",
      reason: "the task has an unterminated XML comment",
    };
  }
  const settings = xml.match(/<Settings>([\s\S]*?)<\/Settings>/)?.[1];
  if (settings === undefined) {
    return { kind: "unknown", reason: "the task has no Settings element" };
  }
  // No element under `<Settings>` has an `<Enabled>` of its own, so the
  // first one is the task's.
  const enabled = settings.match(/<Enabled>\s*([^<]*?)\s*<\/Enabled>/)?.[1];
  if (enabled === undefined || enabled === "true" || enabled === "1") {
    return { kind: "enabled" };
  }
  if (enabled === "false" || enabled === "0") return { kind: "disabled" };
  return {
    kind: "unknown",
    reason: `the task's Settings Enabled value '${enabled}' is not a boolean`,
  };
}

/** The task's single `<Exec>` action, or `null` for any other shape. */
function parseTaskExecAction(definition: string): TaskExecAction | null {
  const xml = taskDefinitionWithoutComments(definition);
  if (xml === null) return null;
  const actions = /<Actions\b[^>]*>([\s\S]*?)<\/Actions>/u.exec(xml)?.[1];
  const body = /^\s*<Exec>([\s\S]*?)<\/Exec>\s*$/u.exec(actions ?? "")?.[1];
  if (
    body === undefined ||
    /<\/?(?:Exec|ComHandler|SendEmail|ShowMessage)\b/u.test(body)
  ) {
    return null;
  }
  return parseTaskExecActionBody(body);
}

// The released refresh path looked for a single Exec anywhere in the
// Scheduler's XML after the SID gate had attributed the task.
function parseReleasedTaskExecAction(
  definition: string,
): TaskExecAction | null {
  const xml = taskDefinitionWithoutComments(definition);
  if (xml === null) return null;
  const execs = [...xml.matchAll(/<Exec>([\s\S]*?)<\/Exec>/gu)];
  const body = execs[0]?.[1];
  return execs.length === 1 && body !== undefined
    ? parseTaskExecActionBody(body)
    : null;
}

function parseTaskExecActionBody(body: string): TaskExecAction | null {
  const command = body.match(/<Command>([\s\S]*?)<\/Command>/)?.[1];
  if (command === undefined) return null;
  const argumentsLine = body.match(/<Arguments>([\s\S]*?)<\/Arguments>/)?.[1];
  return {
    command: unescapeXml(command.trim()),
    argumentsLine: unescapeXml(argumentsLine ?? ""),
  };
}

function sameWindowsPath(a: string, b: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/\//g, "\\").toLowerCase();
  return normalize(a) === normalize(b);
}

function isAbsoluteWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

// The launcher-less generation used the slot's CLI and the two host-start
// arguments. A leading operand can redirect the command to a different slot.
const DIRECT_HOST_START =
  /^[ \t]*(?:"host"|host)[ \t]+(?:"start"|start)[ \t]*$/u;
const RELEASED_DIRECT_HOST_START_TAIL = /(^|\s)"?host"?\s+"?start"?\s*$/u;

async function recognizeWindowsTaskAction(
  label: ServiceLabel,
  xml: string,
): Promise<{
  readonly action: TaskExecAction;
  readonly kind: "current" | "launcher" | "direct";
} | null> {
  const action = parseTaskExecAction(xml);
  if (action === null) return null;

  const expected = buildTaskAction(label);
  const systemLauncher = sameWindowsPath(action.command, expected.command);
  if (systemLauncher && action.argumentsLine === expected.argumentsLine) {
    return { action, kind: "current" };
  }
  if (systemLauncher || sameWindowsPath(action.command, "wscript.exe")) {
    const argument =
      /^\s*(?:"\/\/B"|\/\/B)\s+(?:"\/\/Nologo"|\/\/Nologo)\s+(?:"([^"]+)"|([^\s"]+))\s*$/iu.exec(
        action.argumentsLine,
      );
    const launcher = argument?.[1] ?? argument?.[2];
    return launcher !== undefined &&
      sameWindowsPath(launcher, hiddenHostLauncherPath(label))
      ? { action, kind: "launcher" }
      : null;
  }
  if (
    /^traycer(?:-cli(?:-windows-x64|-win32-x64)?)?\.exe$/iu.test(
      win32.basename(action.command),
    ) &&
    DIRECT_HOST_START.test(action.argumentsLine) &&
    label.devSlot === serviceLabelFor(label.environment).devSlot &&
    !/%[^%\r\n]+%/u.test(action.command)
  ) {
    const slotBinary = join(
      cliInstallHomeDir(label.environment),
      "bin",
      "traycer.exe",
    );
    if (sameWindowsPath(action.command, slotBinary)) {
      return { action, kind: "direct" };
    }
    const manifest = await readCliManifest(label.environment).catch(() => null);
    if (
      manifest !== null &&
      isAbsoluteWindowsPath(manifest.binaryPath) &&
      sameWindowsPath(action.command, manifest.binaryPath)
    ) {
      return { action, kind: "direct" };
    }
  }
  return null;
}

/** The initial `<cli...> host start` line the launcher assigns, as emitted. */
function launcherCommandLine(cli: CliInvocation): string {
  return [cli.command, ...cli.args, "host", "start"]
    .map(quoteWindowsArg)
    .join(" ");
}

/**
 * Whether the launcher on disk already runs `cli`. Every launcher
 * generation assigns its initial command line as one VBScript literal
 * (`commandLine = <literal>`, or the run-only generations'
 * `exitCode = shell.Run(<literal>, 0, True)`), so finding the literal this
 * CLI would emit is proof the invocation is unchanged. Anything else -
 * including no launcher at all - is treated as a change, which only costs
 * the invocation record's transaction.
 */
function launcherRunsInvocation(
  previous: Buffer | null,
  cli: CliInvocation,
): boolean {
  if (previous === null) return false;
  const text = previous.toString("utf16le").replace(/^\uFEFF/, "");
  const literal = quoteVbsString(launcherCommandLine(cli));
  return (
    text.includes(`commandLine = ${literal}\r\n`) ||
    text.includes(`exitCode = shell.Run(${literal}, 0, True)`)
  );
}

type WindowsDefinitionPlan =
  | Exclude<ServiceDefinitionState, { readonly kind: "stale" }>
  | {
      readonly kind: "stale";
      readonly form: ServiceDefinitionForm;
      readonly appliesAt: ServiceDefinitionAppliesAt;
      readonly cli: CliInvocation;
      readonly launcherBytes: Buffer;
      /**
       * The action itself is not today's: the task's own XML with only its
       * action replaced, for `/Create /F` (no `/Run`); `null` when the
       * action is current and only the launcher is written.
       */
      readonly redefinedTaskXml: string | null;
      /** The registered invocation is `cli` already: no record transaction. */
      readonly invocationUnchanged: boolean;
    };

/** The registered task, read back: what every plan below is made against. */
type WindowsRegisteredDefinition =
  | { readonly kind: "not-registered" }
  | { readonly kind: "unrecognized"; readonly reason: string }
  | {
      readonly kind: "registered";
      /** The task's XML with comments removed for action replacement. */
      readonly xml: string;
      readonly action: TaskExecAction;
      /** The action is exactly today's launcher action. */
      readonly actionCurrent: boolean;
      /** The action runs the launcher (today's, or a variant spelling). */
      readonly launcherAction: boolean;
      /** The launcher file's bytes, or `null` when there is none. */
      readonly previous: Buffer | null;
    };

async function readWindowsDefinition(
  label: ServiceLabel,
  queryTaskXml: WindowsDefinitionDeps["queryTaskXml"],
): Promise<WindowsRegisteredDefinition> {
  const query = await queryTaskXml(windowsTaskName(label));
  if (query.kind === "absent") return { kind: "not-registered" };
  if (query.kind === "failed") {
    return { kind: "unrecognized", reason: query.reason };
  }
  const xml = taskDefinitionWithoutComments(query.xml);
  const recognized =
    xml === null
      ? null
      : taskUsesInteractiveLogon(xml)
        ? recognizeLogonRefreshAction(label, xml)
        : await recognizeWindowsTaskAction(label, xml);
  if (xml === null || recognized === null) {
    return {
      kind: "unrecognized",
      reason: "its action is not a Traycer host start",
    };
  }
  const launcherPath = hiddenHostLauncherPath(label);
  let previous: Buffer | null;
  try {
    previous = await readFile(launcherPath);
  } catch (cause) {
    if (!(isErrnoException(cause) && cause.code === "ENOENT")) {
      return {
        kind: "unrecognized",
        reason: `the launcher cannot be read (${windowsFailureClass(cause)})`,
      };
    }
    previous = null;
  }
  return {
    kind: "registered",
    xml,
    action: recognized.action,
    actionCurrent: recognized.kind === "current",
    launcherAction: recognized.kind !== "direct",
    previous,
  };
}

// Match the released logon refresh planner after its SID ownership check.
// The action can refer to an earlier anchor and still be repairable.
function recognizeLogonRefreshAction(
  label: ServiceLabel,
  xml: string,
): {
  readonly action: TaskExecAction;
  readonly kind: "current" | "launcher" | "direct";
} | null {
  const action = parseReleasedTaskExecAction(xml);
  if (action === null) return null;
  const expected = buildTaskAction(label);
  if (
    sameWindowsPath(action.command, expected.command) &&
    action.argumentsLine === expected.argumentsLine
  ) {
    return { action, kind: "current" };
  }
  if (
    sameWindowsPath(
      action.command.slice(action.command.lastIndexOf("\\") + 1),
      "wscript.exe",
    ) &&
    action.argumentsLine
      .toLowerCase()
      .includes(hiddenHostLauncherPath(label).toLowerCase())
  ) {
    return { action, kind: "launcher" };
  }
  return isAbsoluteWindowsPath(action.command) &&
    RELEASED_DIRECT_HOST_START_TAIL.test(action.argumentsLine)
    ? { action, kind: "direct" }
    : null;
}

/** The registered task judged against the invocation `resolveCli` gives. */
async function planWindowsDefinition(
  label: ServiceLabel,
  registered: Extract<
    WindowsRegisteredDefinition,
    { readonly kind: "registered" }
  >,
  resolveCli: (label: ServiceLabel) => Promise<CliInvocation>,
): Promise<WindowsDefinitionPlan> {
  let cli: CliInvocation;
  try {
    cli = await resolveCli(label);
  } catch (cause) {
    return {
      kind: "unrecognized",
      reason: `the CLI to register could not be resolved (${windowsFailureClass(cause)})`,
    };
  }
  const { action, actionCurrent, launcherAction, previous } = registered;
  const launcherBytes = Buffer.from(
    `﻿${buildHiddenHostLauncher(cli, label)}`,
    "utf16le",
  );
  if (actionCurrent && previous !== null && previous.equals(launcherBytes)) {
    return { kind: "current" };
  }
  return {
    kind: "stale",
    form: launcherAction ? "launcher-vbs" : "direct-action",
    appliesAt: "next-start",
    cli,
    launcherBytes,
    redefinedTaskXml: actionCurrent
      ? null
      : redefinedTaskXml(registered.xml, buildTaskAction(label)),
    invocationUnchanged: launcherAction
      ? launcherRunsInvocation(previous, cli)
      : sameWindowsPath(action.command, cli.command) &&
        action.argumentsLine.trim() ===
          [...cli.args, "host", "start"].map(quoteWindowsArg).join(" "),
  };
}

/** Replace the registered action and preserve the rest of its XML. */
function redefinedTaskXml(xml: string, action: TaskExecAction): string {
  return xml.replace(
    /<Exec>[\s\S]*?<\/Exec>/,
    () =>
      `<Exec>\n      <Command>${escapeXml(action.command)}</Command>\n      <Arguments>${escapeXml(action.argumentsLine)}</Arguments>\n    </Exec>`,
  );
}

/**
 * Read-only: what a refresh would find. One read-only `schtasks /Query` and
 * one file read; the CLI invocation is PREDICTED, so nothing is staged,
 * copied or spawned (`WindowsDefinitionDeps.predictCli`).
 */
export async function inspectWindowsServiceDefinition(
  label: ServiceLabel,
): Promise<ServiceDefinitionState> {
  const registered = await readWindowsDefinition(
    label,
    windowsDefinitionDeps.queryTaskXml,
  );
  if (registered.kind !== "registered") return registered;
  const plan = await planWindowsDefinition(
    label,
    registered,
    windowsDefinitionDeps.predictCli,
  );
  if (plan.kind !== "stale") return plan;
  return { kind: "stale", form: plan.form, appliesAt: plan.appliesAt };
}

/**
 * Rewrite the launcher script and, when the task's action predates it,
 * redefine the task with `/Create /F` from its own XML with only the action
 * replaced (`redefinedTaskXml`) - and nothing else: no `/Run`, `/End` or
 * `/Change`, no grant and no restore. A current task costs one read-only
 * query and one file read, and stages nothing: the plan is made against the
 * PREDICTED invocation, and only a stale one resolves - and stages - the CLI
 * for the write.
 *
 * The invocation record (`cli-invocation.json`) is left alone while the
 * launcher already runs the re-resolved CLI; when it would run a different
 * one, the write goes through the record's transaction like any other
 * registration.
 */
export async function refreshWindowsServiceDefinition(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<ServiceDefinitionRefresh> {
  const taskName = windowsTaskName(label);
  // ONE read, the gate's, and everything below is planned from it: refused
  // before anything is planned or written when the task is not this
  // account's (planned against another user's task, its action - their
  // launcher, under their profile - reads as "not a Traycer host start" and
  // the refresh would name a reinstall, the very write this refusal exists to
  // prevent), and otherwise the definition and the plan come from the XML the
  // ownership verdict was made on. The `/Create` below, the one task write,
  // is decided by the gate's confirm-read immediately before it instead.
  const create = await gateWindowsTaskVerb(
    label,
    "create",
    taskOwnershipDeps(label),
  );
  if (create.kind === "not-owned") throw create.error;
  const gated = create.task;
  const registered = await readWindowsDefinition(label, async () =>
    gated.kind === "caller"
      ? { kind: "xml", xml: gated.xml }
      : { kind: "absent" },
  );
  if (registered.kind === "not-registered") return registered;
  if (registered.kind === "unrecognized") {
    throw serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${taskName}'`,
      reason: registered.reason,
      remedy: SERVICE_REINSTALL_COMMAND,
    });
  }
  const predicted = await planWindowsDefinition(
    label,
    registered,
    windowsDefinitionDeps.predictCli,
  );
  // Something to write, or nothing: only now, for a write, is the CLI
  // resolved for real - the write leg of a registration is the one place its
  // slot staging belongs.
  const plan =
    predicted.kind === "stale"
      ? await planWindowsDefinition(
          label,
          registered,
          windowsDefinitionDeps.resolveCli,
        )
      : predicted;
  switch (plan.kind) {
    case "not-registered":
    case "current":
      return plan;
    case "unrecognized":
      throw serviceDefinitionRefreshFailed({
        subject: `Scheduled Task '${taskName}'`,
        reason: plan.reason,
        remedy: SERVICE_REINSTALL_COMMAND,
      });
    case "stale":
      break;
  }
  const launcherPath = hiddenHostLauncherPath(label);
  const restoreOnRewriteFailure =
    plan.redefinedTaskXml !== null &&
    taskUsesUnattendedRegistration(registered.xml);
  const write = async (): Promise<void> => {
    const previousLauncher = restoreOnRewriteFailure
      ? await readPreviousLauncher(launcherPath, taskName)
      : null;
    await verifyServiceMutationAuthority();
    await mkdir(dirname(launcherPath), { recursive: true });
    await replaceDefinitionFile(launcherPath, plan.launcherBytes, null);
    if (plan.redefinedTaskXml !== null) {
      try {
        await rewriteWindowsTaskAction(label, run, create, false);
      } catch (cause) {
        if (!restoreOnRewriteFailure) throw cause;
        throw await stagingFailedAfterLauncherRestore(
          cause,
          taskName,
          launcherPath,
          previousLauncher,
        );
      }
    }
  };
  try {
    if (plan.invocationUnchanged) {
      await write();
    } else {
      await runServiceRegistrationWithInvocationRecord({
        environment: label.environment,
        hostHomeDir: hostHomeDir(label.environment),
        serviceLabel: label.id,
        cli: plan.cli,
        register: write,
        waitMs: CLI_INVOCATION_TXN_WAIT_MS,
        pollIntervalMs: CLI_INVOCATION_TXN_POLL_MS,
      });
    }
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    if (isServiceTaskNotOwnedError(cause)) throw cause;
    const registrationCause = cause instanceof CliError ? cause.cause : cause;
    const schedulerCause =
      registrationCause instanceof CliError
        ? registrationCause.cause
        : registrationCause;
    const error = serviceDefinitionRefreshFailed({
      subject: `Scheduled Task '${taskName}'`,
      reason:
        schedulerCause instanceof ProcessRunError
          ? describeCause(schedulerCause)
          : `Windows could not update the task definition (${windowsFailureClass(cause)})`,
      remedy: SERVICE_REFRESH_COMMAND,
    });
    error.cause = cause;
    throw error;
  }
  return { kind: "refreshed", form: plan.form, appliesAt: plan.appliesAt };
}

/**
 * Update the owned task's action while preserving the principal, triggers and
 * settings from the final ownership read. A launcher-only change needs no verb.
 */
async function rewriteWindowsTaskAction(
  label: ServiceLabel,
  run: ProcessRunner,
  create: Extract<WindowsTaskVerbGate<"create">, { kind: "permitted" }>,
  repair: boolean,
): Promise<Extract<PermittedWindowsTask, { kind: "caller" }>> {
  const unattended =
    create.task.kind === "caller" &&
    taskUsesUnattendedRegistration(create.task.xml);
  const stagedDirs: string[] = [];
  try {
    const written = await create.exec(
      run,
      async (task) => {
        if (task.kind === "absent") {
          throw new Error("the task was removed while it was being refreshed");
        }
        const xml = taskDefinitionWithoutComments(task.xml);
        if (xml === null) {
          throw new Error(
            "the task changed while it was being refreshed and no longer has exactly one Exec action",
          );
        }
        if (taskUsesUnattendedRegistration(xml) !== unattended) {
          throw new Error(
            "the task's registration mode changed while it was being refreshed",
          );
        }
        const action = taskUsesInteractiveLogon(xml)
          ? parseReleasedTaskExecAction(xml)
          : parseTaskExecAction(xml);
        if (action === null) {
          throw new Error(
            "the task changed while it was being refreshed and no longer has exactly one Exec action",
          );
        }
        await verifyServiceMutationAuthority();
        const tmpDir = await mkdtemp(join(tmpdir(), "traycer-task-"));
        stagedDirs.push(tmpDir);
        const xmlPath = join(tmpDir, "task.xml");
        const registration =
          repair && taskXmlEnabledState(xml).kind === "disabled"
            ? xml.replace(/<Settings>[\s\S]*?<\/Settings>/u, (settings) =>
                settings.replace(
                  /<Enabled>\s*(?:false|0)\s*<\/Enabled>/u,
                  "<Enabled>true</Enabled>",
                ),
              )
            : xml;
        await writeFile(
          xmlPath,
          Buffer.from(
            `\uFEFF${redefinedTaskXml(registration, buildTaskAction(label))}`,
            "utf16le",
          ),
        );
        return xmlPath;
      },
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS,
        tolerateNonZeroExit: false,
      },
    );
    if (written.kind !== "caller") {
      throw new Error("the task was removed while it was being refreshed");
    }
    return written;
  } catch (cause) {
    if (!(cause instanceof ProcessRunError)) throw cause;
    throw taskRegistrationFailed(windowsTaskName(label), cause, false);
  } finally {
    for (const tmpDir of stagedDirs) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** Read-time seams of the data-root migration's task actions (`data-migration/external-actions`). */
export function windowsTaskRelocationDeps(): {
  readonly queryTaskXml: WindowsDefinitionDeps["queryTaskXml"];
  readonly predictCli: WindowsDefinitionDeps["predictCli"];
  readonly ownership: WindowsTaskOwnershipDeps;
} {
  return {
    queryTaskXml: windowsDefinitionDeps.queryTaskXml,
    predictCli: windowsDefinitionDeps.predictCli,
    ownership: taskOwnershipDeps(null),
  };
}

/** Observation can use only the time left in the caller's Scheduler budget. */
export function windowsHandoffTaskObservation(deadline: number): {
  readonly ownership: WindowsTaskOwnershipDeps;
  readonly state: (id: string, xml: string) => Promise<WindowsHandoffTaskState>;
} {
  const remaining = (): number => Math.floor(deadline - performance.now());
  const run: ProcessRunner = (command, args, options) =>
    runCommand(command, args, { ...options, decodeAsUtf8: true });
  return {
    ownership: {
      recognizesAction: null,
      // Only a positively read, owned task can prove an interruption.
      taskHiddenFromCaller: () => Promise.resolve(false),
      queryTaskXml: (name) => {
        const timeoutMs = remaining();
        if (timeoutMs <= 0)
          return Promise.resolve({
            kind: "failed",
            reason: "observation timed out",
          });
        return windowsDefinitionDeps.queryTaskXml === queryScheduledTaskXml
          ? readScheduledTaskXml(name, timeoutMs, true)
          : windowsDefinitionDeps.queryTaskXml(name);
      },
      callerSid: () => {
        const timeoutMs = remaining();
        return timeoutMs > 0 ? taskUserSidReader(timeoutMs) : null;
      },
      resolveAccountSid: (account) => {
        const timeoutMs = remaining();
        return timeoutMs > 0
          ? accountSidResolver(account, timeoutMs, true)
          : Promise.resolve(null);
      },
    },
    state: (id, xml) => readHandoffTaskState(id, xml, run, true, remaining()),
  };
}

export {
  hiddenHostLauncherPath as windowsHiddenHostLauncherPath,
  buildTaskActionForLauncher as buildWindowsTaskActionForLauncher,
  parseTaskExecAction as parseWindowsTaskExecAction,
  redefinedTaskXml as windowsRedefinedTaskXml,
  taskXmlEnabledState as windowsTaskXmlEnabledState,
  buildTaskXmlForUser as buildScheduledTaskXml,
  resolveTaskUserId as resolveScheduledTaskUserId,
  buildHiddenHostLauncher as buildWindowsHiddenHostLauncher,
  buildHiddenHostLauncherBytes as buildWindowsHiddenHostLauncherBytes,
  buildSlotProcessTableScanScript as buildWindowsSlotProcessTableScanScript,
  buildSlotProcessDetailScanScript as buildWindowsSlotProcessDetailScanScript,
  buildHandleBoundKillScript as buildWindowsHandleBoundKillScript,
  parseProcessTableJson as parseWindowsProcessTableJson,
  parseProcessDetailJson as parseWindowsProcessDetailJson,
  parseKillOutcomeJson as parseWindowsKillOutcomeJson,
};
