import {
  spawn as nodeSpawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { constants as osConstants } from "node:os";
import { performance } from "node:perf_hooks";
import { access } from "node:fs/promises";
import type { Readable } from "node:stream";
import {
  closeRawFd,
  openBootstrapLogFd,
  writeBootstrapMarker,
  writeBootstrapTerminalMarker,
  type BootstrapMarkerFields,
  type BootstrapPhase,
} from "../host/bootstrap-log";
import { rotateHostLogIfOversized } from "../host/host-log-rotation";
import {
  findLiveIncumbentHost,
  type IncumbentHost,
} from "../host/incumbent-check";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import { applyHostAllocatorEnv } from "../service/host-allocator-env";
import { withHostNodeOptions } from "../service/host-node-options";
import {
  HOST_READY_EXTENDED_TIMEOUT_MS,
  RESTART_EXIT_CODE,
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import {
  CRASH_REPORT_SPAWN_SLACK_MS,
  MAX_KEPT_CRASH_REPORTS,
  StderrLogTee,
  type StderrTee,
  type CrashReportMatch,
  type CrashReportMemory,
  crashReportsDirFor,
  describeExitCode,
  describeFatalSignal,
  findCrashReportSince,
  isWindowsSessionEndExit,
  NO_REPORT_MEMORY,
  prepareCrashReportsDir,
  StderrCaptureBuffer,
} from "../host/crash-diagnostics";
import {
  buildPreviousExit,
  crashKind,
  writePreviousExitRecord,
} from "../host/previous-exit-record";
import {
  CRASH_REPORT_SCAN_TIMEOUT_MS,
  STDERR_END_WAIT_TIMEOUT_MS,
  STDERR_FLUSH_TIMEOUT_MS,
} from "../service/spawn-edge-bounds";
import { hostHomeDir } from "../store/paths";
import {
  HOST_CRASH_REPORT_TIMEOUT_MS,
  reportHostCrashToSentry,
  resumeHostCrashReports,
  settleHostCrashThrottleWrites,
  type HostCrashTelemetry,
} from "../host/crash-telemetry";
import {
  consumeHostStartAdoption,
  readOfferedHostStartAdoptionNonce,
  type HostStartAdoptionConsumeResult,
  type HostStartAdoptionGrant,
} from "../host/host-start-adoption";
import {
  admitSupervisorLifecycle,
  lifecycleGateSettledParkRule,
  type SupervisorLifecycleGateDeps,
  type SupervisorLifecycleGateInput,
} from "../host/lifecycle-admission";
import {
  probeDesktopPresenceLiveness,
  readDesktopPresenceProvingAbsence,
  markSupervisorRunOwed,
  readHostLifecyclePolicy,
  readInheritableRunOwnership,
  removeSupervisorRecords,
  republishSupervisorRecords,
  writeSupervisorRecords,
  type InheritedRunOwnership,
  type ObservedDesktopPresence,
  type SupervisorRecordRemoval,
  type SupervisorRecords,
  type SupervisorRunAdmission,
} from "../host/lifecycle-files";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import {
  defaultLifecycleObserverRuntime,
  LIFECYCLE_OBSERVER_POLL_MS,
  LIFECYCLE_PRESENCE_CRASH_GRACE_MS,
  startLifecycleObserver,
  type LifecycleObserverHandle,
  type LifecycleObserverRuntime,
} from "../host/lifecycle-observer";
import { releaseUnusedHeap } from "../host/release-heap";
import {
  createLifecycleTeardown,
  type LifecycleTeardownPlatform,
  type OwnedHostChild,
} from "../host/lifecycle-teardown";
import { createLifecycleTeardownPlatform } from "../host/update-mutation";
import { SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1 } from "@traycer/protocol/config/supervisor-record";
import type { HostPreviousExit } from "@traycer/protocol/config/host-previous-exit";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import {
  isProcessAlive,
  ownProcessStartIdentityAsync,
  readLiveProcessStartTimeMs,
  type PublishedProcessIdentityVerdict,
} from "../store/process-identity";
import {
  readHostPidMetadataEvidence,
  type HostPidMetadataEvidence,
} from "../host/pid-metadata";
import { isReadablePid } from "../host/pid-value";
import { isPackagedRun } from "../store/well-known-cli";
import { restoreInstallOfCutOffUpdate } from "../host/cut-off-update";
import {
  canStartInterruptedMacUpdate,
  continueMacUpdateAfterStart,
  interruptedMacUpdateCommand,
} from "../host/resume-interrupted-mac-update";
import { resolveCliVersion } from "../cli-version";
import {
  actionableStopIntentReason,
  readStopIntentIdentity,
  stopIntentState,
  type StopIntentIdentity,
  type StopIntentState,
  type StopIntentReason,
} from "../host/stop-intent";
import {
  claimSupervisorHome,
  type SupervisorHomeClaim,
  type SupervisorLock,
} from "../host/supervisor-lock";
import {
  attestLaunchdSupervisorPid,
  readLayer0Frame,
  readLiveProbeContext,
  readLiveProbeContextForServiceLabel,
  writeProbeMarkerAtomically,
  type Layer0FrameRead,
  type LiveProbeContext,
  type LiveProbeContextRead,
} from "../host/lifecycle-probe";
import {
  HostTeardownProcessEvidenceError,
  mapLayer0FrameToProbeOutcome,
  readHostTeardownProcesses,
  type ProbeMarker,
  type ProbeSupervisorAttestation,
} from "@traycer-clients/shared/host-lifecycle";
import { stripGitHubReleaseCredentialsFromEnv } from "@traycer-clients/shared/github-release-auth";
import { config } from "../config";
import {
  applyEnvOverrides,
  listEnvOverrides,
  type EnvOverrideValue,
} from "../store/config-store";
import {
  verifyUpdateMutationCapability,
  withSupervisorRelaunchContender,
  type HostUpdateAttemptRecord,
  type UpdateContenderOutcome,
} from "@traycer-clients/shared/host-update";
import { readSupervisorRelaunchInstalledIdentity } from "../host/update-contender";
import {
  resetTeardownReceiptAfterStart,
  retireExitedTeardownProcessesForStart,
} from "../host/start-teardown-evidence";
import { SUPERVISOR_ADMISSION_WAIT_MS } from "../host/update-budget";
import { RELAUNCH_BACKOFF_MS } from "../host/relaunch-schedule";
import { createCliLogger, errorFromUnknown, type ILogger } from "../logger";
import { kernelUuid } from "../util/kernel-uuid";
import { refreshServiceDefinitionAtSupervisorStart } from "./service-refresh";

// `traycer host start` is the long-running supervisor invoked by the OS
// service manager (launchd, systemd-user, or Windows Scheduled Task). The
// slot is baked into the CLI build via `config.environment`; no slot flag
// is passed. It is the only place that translates the
// environment's `HostInstallRecord` into an actual `spawn()` of the
// installed host executable.
//
// Single launch path (no dev/prod conditional in runtime code):
//   1. Read ~/.traycer/host[/dev]/install/install.json.
//   2. Refuse to start when the record is missing or its executablePath
//      is empty / non-existent - emits stable machine-readable CLI
//      errors so Doctor / Desktop can recover.
//   3. Spawn `record.executablePath` directly. In production this is the
//      SEA host binary; in dev (`make dev-desktop`) the installer
//      stages a tiny wrapper script under `~/.traycer/host/dev/` that
//      internally exec's `node <bundle>` - the supervisor doesn't know
//      or care which it is.
//   4. Redirect stdout/stderr to the environment's host log so the
//      bootstrap markers and host output land in one cohesive file.
//   5. Forward SIGTERM / SIGINT / SIGHUP to the host child.
//   6. Exit with the host's final status (signal → 128+N, code → code).

export type HostStartProbeOptions = {
  readonly transitionId: string;
  readonly probeNonce: string;
  readonly serviceLabel: string;
};

/** Existing service invocations stay label-less until their plist is refreshed. */
export type RunHostStartOptions =
  | {
      readonly environment: Environment;
      readonly cwd: string | null;
    }
  | {
      readonly environment: Environment;
      readonly cwd: string | null;
      /** Identity binding for an ordinary service start; no probe authority. */
      readonly serviceLabel: string;
      /** Opaque grant supplied by the exact service launcher invocation. */
      readonly adoptionNonce: string | null;
      readonly launcherRetry?: boolean;
    }
  | {
      readonly environment: Environment;
      readonly cwd: string | null;
      /** Present only for a journal-authorised reclaim spawn probe. */
      readonly probe: HostStartProbeOptions;
    };

export interface HostStartTarget {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly record: HostInstallRecord;
}

/**
 * Child descriptor carrying the framed Layer-0 status record, named to the
 * host by `--layer0-status-fd`. Three is the first descriptor past
 * stdin/stdout/stderr and is the normal protocol; the flag exists so the host
 * never has to infer the transport from the descriptor's type.
 */
export const LAYER0_STATUS_FD = 3;

/**
 * Crash-relaunch budget (int #4826, from OSS #916).
 *
 * A host that crashes while the desktop app is CLOSED had no guardian: the
 * desktop health monitor is not running, launch converge needs a launch, and on
 * Windows the Scheduled Task's `RestartOnFailure` demonstrably did not relaunch
 * a task whose action exited `0xC0000409`. macOS (`KeepAlive{SuccessfulExit:
 * false}`) and Linux (`Restart=on-failure`) already do this; the supervisor now
 * does it itself so all three behave the same and Windows stops being the odd
 * one out.
 *
 * This layer sits UNDER those service managers, never replacing them: once the
 * budget is spent the supervisor exits with the child's own code, so launchd,
 * systemd, and the next Windows logon remain the outer backstop.
 */
export const MAX_CONSECUTIVE_RELAUNCHES = 5;

// Spacing before each relaunch: see `host/relaunch-schedule.ts`, where a start
// that finds this supervisor alive also reads it.
export { RELAUNCH_BACKOFF_MS };

/**
 * How long a child must have RUN before its death is forgiven and the attempt
 * counter resets.
 *
 * Mirrors `SUSTAINED_HEALTH_MS` in the desktop's recovery governor, and for the
 * same hard-won reason recorded there: a single "it started" observation must
 * not re-arm the budget, because a host that dies 20s into boot every time
 * would then relaunch forever. Only real uptime counts.
 */
export const SUSTAINED_UPTIME_RESET_MS = 300_000;

/**
 * How briefly a child must have run for its REQUESTED restart to count as
 * pathological rather than operator intent.
 *
 * An intentional restart deliberately skips the crash budget and the backoff -
 * it is a hand-off, not a failure - but "skips the budget" cannot mean
 * "unbounded". A host whose restart handshake fires during startup (a config
 * it rejects, a migration that re-triggers `host.restart`) would otherwise
 * spawn, exit 87, and respawn with no delay for the life of the supervisor.
 *
 * Deliberately far shorter than `SUSTAINED_UPTIME_RESET_MS`: a real operator
 * restart follows a host that at least finished starting, so this floor bounds
 * the pathological case without spending an allowance on ordinary use.
 */
export const IMMEDIATE_RESTART_FLOOR_MS = 10_000;

/** How many restarts inside {@link IMMEDIATE_RESTART_FLOOR_MS} end the loop. */
export const MAX_IMMEDIATE_RESTARTS = 5;

/**
 * How long a child gets to honour a raced deliberate SIGTERM before the
 * supervisor escalates to SIGKILL.
 *
 * DERIVED from the shared constants rather than hand-tuned, and the derivation
 * is the safety property: a functioning host arms its own force-exit watchdog
 * at `SHUTDOWN_FORCE_EXIT_MS`, so a shorter grace would SIGKILL hosts that were
 * moments from completing the exact shutdown we asked for. Same rule, same
 * derivation, as `STOP_EXIT_TIMEOUT_MS` on the stop side - raising the watchdog
 * cannot silently leave this too short.
 *
 * What this covers is therefore only what that watchdog cannot: a child that
 * never armed it. That is a narrow case, and it is the one where waiting is
 * unbounded, which is the only reason this exists at all.
 */
export const RACED_STOP_KILL_GRACE_MS =
  SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;

/**
 * How long the supervisor waits for an incumbent its child YIELDED to before
 * concluding that incumbent is a serving host rather than a dying one.
 *
 * The case: a restart recycles the job while the previous host is still in
 * its graceful teardown. The replacement's Layer 0 attempt finds the lock
 * held by that live pid, declines after its own short retry window and exits
 * 0 - a correct verdict about the lock, and a wrong one about the machine,
 * because the pid it lost to is seconds from gone. Treating that 0 as "stood
 * down on purpose" is what left a machine hostless on 2026-10-18.
 *
 * The same derivation as `RACED_STOP_KILL_GRACE_MS`, for the same reason: a
 * host in teardown is bounded by its own force-exit watchdog, so a dying
 * incumbent that has not exited by then is not going to, and a host still
 * alive past this bound is the serving host the never-evict policy protects.
 */
export const YIELDED_INCUMBENT_EXIT_WAIT_MS =
  SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;

/** Liveness poll interval during `YIELDED_INCUMBENT_EXIT_WAIT_MS`. */
export const YIELDED_INCUMBENT_EXIT_POLL_MS = 250;

/**
 * How old the lock an incumbent holds must be before "alive, but publishing
 * no pid.json" reads as WEDGED rather than as a slow boot.
 *
 * A host writes pid.json when its RPC listener binds, and removes it first
 * thing in teardown. So a pid that outlives `YIELDED_INCUMBENT_EXIT_WAIT_MS`
 * and is named by pid.json is a serving host - the never-evict policy's
 * case. One that is NOT named is either still booting (slow first exec of a
 * freshly downloaded binary) or stuck past its own exit: on 2026-10-26 a
 * staging host parked in Node's exit path after its force-exit watchdog had
 * fired, held the lock and the ports for 2h47m, and every supervisor that
 * came by yielded to it and left. Nothing on the machine would ever end it.
 *
 * The two are told apart by the lock's age. Desktop's readiness wait gives
 * a booting host at most `HOST_READY_EXTENDED_TIMEOUT_MS` to publish; a
 * lock older than that with no pid.json is a host nobody is still waiting
 * for. Reused, not restated, so a slower boot ceiling widens this too.
 */
export const STALE_INCUMBENT_LOCK_AGE_MS = HOST_READY_EXTENDED_TIMEOUT_MS;

/**
 * Grace after SIGTERM to a wedged incumbent before SIGKILL. The same
 * derivation as `RACED_STOP_KILL_GRACE_MS`: a host that can still run its
 * shutdown handler is bounded by its own force-exit watchdog, and anything
 * shorter would SIGKILL a host moments from a clean exit.
 */
export const STALE_INCUMBENT_KILL_GRACE_MS =
  SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;

/**
 * How long a SIGKILL is given to take before the supervisor concludes the
 * pid cannot be ended from here (a different user's process, or a kernel
 * holding it in an uninterruptible wait) and leaves it as before.
 */
export const STALE_INCUMBENT_REAP_WAIT_MS = STOP_EXIT_GRACE_MARGIN_MS;

/**
 * Upper bound on the per-attempt Layer 0 frame read.
 *
 * The read settles on its own when the frame arrives or when the pipe closes
 * with the child, so this only bounds a child that lives on without ever
 * writing one (a host older than the status transport). Sixty seconds is the
 * longest any caller waits for a host to come up (Desktop's readiness bound),
 * and Layer 0 is the host's first startup I/O, so a frame later than that
 * reports on a start nobody is still waiting for.
 */
const LAYER0_FRAME_WAIT_MS = 60_000;

/**
 * How long a consumer waits on the shared frame read before answering
 * without it: the transition probe's marker has to be published promptly,
 * and the clean-exit branch consults a frame that - if it exists at all - was
 * written long before the child exited.
 */
const LAYER0_FRAME_CONSUMER_DEADLINE_MS = 3_000;

/**
 * The signals a deliberate stop reaches this supervisor as, and which it
 * forwards to its child.
 *
 * This list decides which handlers get installed and NOTHING ELSE. It is
 * deliberately not used to classify a child's death: the same signal can
 * arrive from a service manager stopping us or from an operator killing the
 * child directly, and the name cannot tell those apart. Only the
 * `shuttingDown` latch and the stop-intent sentinel carry that evidence.
 */
const FORWARDED_SHUTDOWN_SIGNALS = [
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
] as const satisfies readonly NodeJS.Signals[];

/**
 * Exit code for a SERVICE launch refused because another update execution
 * segment owns the restart boundary. See the `retryableServiceRefusal` branch
 * for why this arm alone must not exit 0.
 *
 * A PARKED attempt used to reach that same clean exit and was the worse half
 * of this problem: a reboot while an update waited for a busy host left the
 * service manager told "finished successfully" with nothing left to bring the
 * host back, and on a CLI-only install nothing to notice. That is no longer a
 * refusal at all - `supervisor-relaunch-maintenance` admits the two parked
 * shapes a relaunch legally continues - so what still exits 0 here is the set
 * a retry genuinely cannot clear.
 *
 * "Cannot clear" is the honest claim; "somebody else will" is not. That is
 * why the interrupted-ACTIVE records whose own next act is starting the host
 * -`restarting`, `verifying`, and the `preparing`/`activate` a recovery
 * resume normalizes to - are admitted here as well: on a headless CLI-only
 * install nothing else would ever end them, because the reconciler that would
 * is inside the host this exit keeps down.
 *
 * What still exits 0 is `applying` and the pre-placement phases of this boot,
 * and for those "cannot clear" is literal: `applying` may be mid-swap, and
 * starting a host from a directory a live segment is about to rename is not a
 * recovery. A record of another boot has no live segment, so it is admitted in
 * every phase once the installed executable is whole.
 *
 * The value only has to be non-zero and unambiguous: launchd assigns no meaning
 * to particular codes, and with `KeepAlive.SuccessfulExit = false` any non-zero
 * exit is what triggers the relaunch. Distinct from the codes already in use
 * (notably 75, `EXIT_RESTART_INTO_REFRESHED_SLOT`) so a log or a crash report
 * can tell "deferred, retry me" apart from every other way this supervisor
 * ends.
 */
const SERVICE_RELAUNCH_BUSY_EXIT_CODE = 76;
const SERVICE_ADOPTION_NONCE_REQUIRED_EXIT_CODE = 80;
/** How often a supervisor waiting for admission asks again. */
const ADMISSION_POLL_INTERVAL_MS = 50;

class ServiceAdoptionNonceRequired extends Error {}

/**
 * The supervisor exited because a RESTART was announced, and a restart is
 * owed (Q13).
 *
 * `stop-requested` exits 0 so no manager brings the host back, and that is
 * right for `stop` and `uninstall`. It was wrong for `restart`, which is what
 * every update's pre-swap stop announces (`stopForRestart` ->
 * `announceStop(env, "restart", ...)`) and which the protocol defines as the
 * one reason that DOES promise a comeback. Exiting 0 there told the service
 * manager the job had finished successfully; on a CLI-only install, if the
 * CLI that promised the restart then died, nothing brought the host back and
 * nothing was left that would.
 *
 * So the invariant narrows rather than bends: the record already says which
 * stop this was, and only the one that promises a return re-arms the manager.
 *
 * Distinct from 76 (`SERVICE_RELAUNCH_BUSY_EXIT_CODE`) and 75
 * (`EXIT_RESTART_INTO_REFRESHED_SLOT`) so a support pull can tell "a restart
 * is owed and I am handing it back to the manager" apart from "deferred,
 * retry me" and from every other way this supervisor ends.
 */
const RESTART_OWED_EXIT_CODE = 77;

/**
 * The exit code a Windows host child is left with by our own handle-bound
 * kill: .NET `Process.Kill()` is `TerminateProcess(handle, -1)`, which Node
 * reports as 4294967295. Under a requested stop it is that stop, not a crash
 * (`persistChildExit`).
 */
const WINDOWS_REQUESTED_KILL_EXIT_CODE = 0xffffffff;

/** Enough for the line's steps; the marker stays one short line regardless. */
const FORCED_SHUTDOWN_MARKER_MAX_CHARS = 1_000;

/**
 * A stop announced itself while this supervisor sat in the admission wait.
 *
 * Thrown from INSIDE the admission callback, immediately before `spawn()`,
 * rather than reported after `admitHostStartSpawn` returns - because the
 * difference between the two is whether a host process exists at all. The
 * unadmitted branch below has to kill a child it already created; this never
 * creates one.
 *
 * Throwing out of that callback is an established path, not a new one: the
 * `resolveHostStartTarget` inside it already throws `CliError` and the catch
 * already documents preserving its contract. This rides the same unwind and is
 * tested for FIRST, because a stop is not a spawn failure - it is the answer
 * the supervisor was asked for, and it carries its own exit code.
 */
class StopAnnouncedDuringAdmission extends Error {
  readonly reason: StopIntentReason | null;

  constructor(reason: StopIntentReason | null) {
    super("a stop was requested while the supervisor waited for admission");
    this.name = "StopAnnouncedDuringAdmission";
    this.reason = reason;
  }
}

export interface ResolveHostStartTargetDeps {
  readonly readInstallRecord: (
    environment: Environment,
  ) => Promise<HostInstallRecord | null>;
  readonly pathExists: (path: string) => Promise<boolean>;
}

const defaultDeps: ResolveHostStartTargetDeps = {
  readInstallRecord: readHostInstallRecord,
  pathExists: (path) =>
    access(path).then(
      () => true,
      () => false,
    ),
};

// Pure helper - throws CliError for the three failure modes the
// supervisor must surface as stable codes:
//   - HOST_NOT_INSTALLED            (no install record for the environment)
//   - HOST_INSTALL_RECORD_INVALID   (record present but executablePath empty)
//   - HOST_NOT_INSTALLED            (record points at a file that doesn't exist)
//
// Tests exercise this directly; `runHostStart` calls it once on entry
// and converts a CliError throw into a `failed-to-spawn` marker +
// process.exit with the error's exit code.
export const defaultResolveHostStartTargetDeps: ResolveHostStartTargetDeps =
  defaultDeps;

export async function resolveHostStartTarget(
  opts: RunHostStartOptions,
  deps: ResolveHostStartTargetDeps,
): Promise<HostStartTarget> {
  const record = await deps.readInstallRecord(opts.environment);
  if (record === null) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_NOT_INSTALLED,
      message: `no host installed on environment '${opts.environment}'. Run 'traycer host install' to install one.`,
      details: { environment: opts.environment },
      exitCode: 69,
    });
  }
  if (record.executablePath.length === 0) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      message: `host install record on environment '${opts.environment}' has an empty 'executablePath'`,
      details: { environment: opts.environment, version: record.version },
      exitCode: 1,
    });
  }
  if (!(await deps.pathExists(record.executablePath))) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_NOT_INSTALLED,
      message: `host executable missing on environment '${opts.environment}' at ${record.executablePath}. Re-run 'traycer host install'.`,
      details: {
        environment: opts.environment,
        executablePath: record.executablePath,
        version: record.version,
      },
      exitCode: 69,
    });
  }

  // Tell the host which slot to write its runtime files (pid.json) into,
  // resolved from THIS CLI build's environment. The CLI owns slot resolution
  // (it installed into this dir), so a host binary baked for a different slot -
  // notably a downloaded *production* host under `make dev-desktop` - still
  // publishes pid.json where this environment's desktop watches, instead of
  // self-resolving to its own baked slot. PATH-ONLY: this never selects the
  // host's cloud/auth target, which stays baked into the host binary.
  // The host home dir, NOT the executable's own directory: on Windows a
  // process's CWD is an open handle on that directory, and children the
  // host spawns without an explicit cwd inherit it. With the CWD inside
  // `install/`, any such child that outlives the pre-update kill blocks
  // the install-dir swap rename with EBUSY - and the slot scan cannot see
  // a process whose only tie to the install is its CWD. The host itself
  // resolves nothing cwd-relative (SEA module loads anchor at
  // `import.meta.url`; data paths come from `--host-data-dir`).
  return {
    executable: record.executablePath,
    args: ["--host-data-dir", hostHomeDir(opts.environment)],
    cwd: opts.cwd ?? hostHomeDir(opts.environment),
    record,
  };
}

export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/**
 * The last boundary before this supervisor turns `install.json` into an OS
 * process. It intentionally owns the callback: an admission check followed by
 * a later spawn would recreate the release-gap this module exists to close.
 */
export type AdmitHostStartSpawn = (
  options: RunHostStartOptions,
  run: () => Promise<ChildProcess>,
  /**
   * Called, once, when the admission was granted while a durable attempt
   * record stood - and never otherwise, so "no record" and "nothing to say"
   * are the same silence rather than two.
   *
   * A parameter rather than a log statement inside the admission, because the
   * admission runs in `defaultRunDeps` where the only logger available is a
   * fresh `createCliLogger` writing to the real `~/.traycer/cli/cli.log`.
   * `runHostStart` holds the INJECTED logger, so emitting from there is what
   * makes this line both observable in tests and incapable of escaping a test
   * sandbox - the same hazard `deps.logger`'s own comment names.
   */
  onAdmittedBeside: (record: HostUpdateAttemptRecord) => void,
  adoption: HostStartAdoptionHandoff,
) => Promise<UpdateContenderOutcome<ChildProcess>>;

/**
 * How one admission meets the host-start adoption proof.
 *
 * `consumed` is the first attempt's proof when the lifecycle gate already
 * consumed it to decide the park rule (`host/lifecycle-admission.ts`): the
 * admission uses that result and does NOT consume again, because a grant is
 * one-shot and it is this admission's spawn that must acknowledge it. `null`
 * - every attempt under Background, and every relaunch - means consume here,
 * exactly as before the gate existed.
 *
 * `isRelaunch` says the nonce this process started with is spent. A service
 * relaunch asks for the one on offer now: a command that publishes a grant
 * while this supervisor runs has nobody else to take it.
 *
 * `onGranted` is told the proof's origin when the admission rides a grant, so
 * the supervisor's run state can say who asked for this run. Informational
 * only: it cannot refuse anything.
 */
export interface HostStartAdoptionHandoff {
  readonly attemptId: string;
  readonly isRelaunch: boolean;
  readonly consumed: HostStartAdoptionConsumeResult | null;
  readonly onGranted: (origin: HostStartOrigin | null) => void;
  /**
   * The stop asked of this supervisor so far, `null` for none. Its `reason` is
   * `null` for a forwarded signal. Ends the admission's wait: a supervisor that
   * was told to stop must not stay for the whole of it, because it still holds
   * the host home its successor is waiting for.
   */
  readonly stopRequested: () => Promise<{
    readonly reason: StopIntentReason | null;
  } | null>;
}

/**
 * The supervisor's lifecycle-policy seams: the gate's reads (see
 * `SupervisorLifecycleGateDeps`), the two records it publishes about itself
 * once a run is admitted, and the policy observer's timers plus the teardown
 * actuator's platform machinery. Injected as ONE dependency so a test harness
 * cannot stub the reads and forget the writes, the timers or the stop - the
 * defaults write into the real host home, arm a real interval, and stop a
 * real host.
 */
export interface SupervisorLifecycleDeps extends Omit<
  SupervisorLifecycleGateDeps,
  "now"
> {
  readonly writeRecords: (
    environment: Environment,
    records: SupervisorRecords,
  ) => Promise<void>;
  /** `claimSupervisorHome`: this supervisor's hold on the host home. */
  readonly claimHome: (
    environment: Environment,
    servedStopIntent: StopIntentIdentity | null,
  ) => Promise<SupervisorHomeClaim>;
  /** `republishSupervisorRecords`; never throws. */
  readonly republishRecords: (environment: Environment) => Promise<void>;
  readonly removeRecords: (
    environment: Environment,
    supervisorPid: number,
    removal: SupervisorRecordRemoval,
  ) => Promise<void>;
  /** `readInheritableRunOwnership`: a restart-owed predecessor's ownership. */
  readonly inheritRunOwnership: (
    environment: Environment,
  ) => Promise<InheritedRunOwnership | null>;
  /**
   * This process's start identity, stamped into the run state. ASYNC: the
   * synchronous read remembers a failed first probe for the life of the
   * process, and one slow first read (a lock acquisition's, on a loaded
   * Windows machine) would otherwise leave every run of this supervisor
   * uninheritable (`readInheritableRunOwnership` refuses `null`).
   */
  readonly ownStartIdentity: () => Promise<ProcessStartIdentity | null>;
  readonly cliVersion: string;
  readonly observer: LifecycleObserverRuntime;
  readonly teardown: LifecycleTeardownPlatform;
}

function describeHostStartAdmission(
  outcome: Exclude<UpdateContenderOutcome<unknown>, { readonly kind: "ran" }>,
): string {
  switch (outcome.kind) {
    case "busy":
    case "held-in-process":
      return "another update execution segment currently owns the restart boundary";
    // Reached only for a record the parked exemption did NOT cover: an active
    // or interrupted segment, or a park whose installed bytes no longer match
    // what the attempt claimed. The two parked shapes a relaunch can legally
    // continue - `waiting-for-work`, and `waiting-to-activate` at the claimed
    // install - are admitted upstream and never produce this string.
    case "nonterminal-attempt":
      return `attempt ${outcome.record.attemptId} is ${outcome.record.phase}/${outcome.record.execution}; supervisor relaunch is not a legal continuation for it`;
    case "record-fail-closed":
      return `update attempt evidence is ${outcome.record.kind}; supervisor relaunch refused`;
    case "lock-not-live":
      return `update attempt capability is ${outcome.verdict.kind}; supervisor relaunch refused`;
  }
}

export interface RunHostStartDeps extends ResolveHostStartTargetDeps {
  /** Advisory work beside supervision, after the first admitted spawn. */
  readonly onHostStarted: (() => Promise<void>) | null;
  /**
   * Gives back the memory only a start needed (`releaseUnusedHeap`), once per
   * start of a host. Synchronous, and must never throw. Injected so a test
   * does not collect its whole worker's heap.
   */
  readonly releaseStartMemory: () => void;
  readonly admitHostStartSpawn: AdmitHostStartSpawn;
  readonly spawn: SpawnImpl;
  // Injected so tests can drive the "another host already owns this data
  // dir" branch without a real pid.json or a live loopback listener.
  readonly findIncumbentHost: (
    environment: Environment | undefined,
  ) => Promise<IncumbentHost | null>;
  readonly openLogFd: (environment: Environment) => Promise<number>;
  // Closes the supervisor's OWN copy of the log descriptor once an attempt is
  // over. The child received a duplicate at spawn time, so this never disturbs
  // a running host - it only stops descriptors accumulating one per attempt in
  // a supervisor that can now outlive many of them.
  readonly closeLogFd: (fd: number) => Promise<void>;
  readonly rotateLog: (
    environment: Environment,
  ) => Promise<"rotated" | "skipped">;
  // Puts the previous install back after a boot that cut an update's swap off.
  // The default moves real install directories.
  readonly restoreInstallOfCutOffUpdate: typeof restoreInstallOfCutOffUpdate;
  readonly readEnvOverrides: () => Promise<Record<string, EnvOverrideValue>>;
  readonly writeMarker: typeof writeBootstrapMarker;
  readonly writeTerminalMarker: typeof writeBootstrapTerminalMarker;
  // The previous-exit record the next host reads at boot
  // (`host/previous-exit-record.ts`). Synchronous, like the marker.
  readonly writePreviousExit: typeof writePreviousExitRecord;
  // `process.exit` itself returns `never`, but the dependency is typed
  // `void` so test stubs can record the requested exit code without
  // throwing from inside event-handler callbacks. Real callers should
  // not depend on the function returning.
  readonly exit: (code: number) => void;
  readonly onError: (message: string) => void;
  readonly logger: ILogger | null;
  readonly readLiveProbeContext: (
    environment: Environment,
    input: LiveProbeContext,
    now: string,
  ) => Promise<LiveProbeContextRead>;
  readonly readLiveProbeContextForServiceLabel: (
    environment: Environment,
    serviceLabel: string,
    now: string,
  ) => Promise<LiveProbeContextRead>;
  readonly now: () => string;
  readonly readLayer0Frame: (
    stream: Readable,
    timeoutMs: number,
  ) => Promise<Layer0FrameRead>;
  readonly attestProbeSupervisor: (
    serviceLabel: string,
    supervisorPid: number,
  ) => Promise<ProbeSupervisorAttestation | null>;
  readonly writeProbeMarker: (
    environment: Environment,
    marker: ProbeMarker,
  ) => Promise<void>;
  // Crash-diagnostics operations. Injected so tests never touch the real
  // host data dir: the defaults create/prune/scan real directories and tee
  // real bytes into host.log.
  readonly prepareCrashReportsDir: (dir: string) => Promise<readonly string[]>;
  readonly findCrashReport: (
    dir: string,
    sinceMs: number,
    excludeNames: ReadonlySet<string>,
  ) => Promise<CrashReportMatch | null>;
  readonly createStderrTee: (environment: Environment) => StderrTee;
  // Relaunch-loop seams. `sleep` keeps the backoff out of wall-clock time in
  // tests (a five-attempt run would otherwise cost ~110s and make the suite
  // load-sensitive); `hasStopIntent` is the "was this death asked for?" check.
  readonly sleep: (ms: number) => Promise<void>;
  // Escalation timer for a raced deliberate stop. Injected for the same reason
  // as `sleep` - a 30s wait would make the suite load-sensitive - and returns
  // its own canceller so the caller never has to hold a timer handle.
  readonly escalateAfter: (ms: number, run: () => void) => () => void;
  // `ignoreRequestedBeforeMs` is this supervisor's invocation time: intent
  // older than that was served by our own start. Filtering rather than
  // deleting is what lets attempt one be guarded without a logon-started
  // supervisor refusing to start. See `host/stop-intent.ts`.
  // `servedAtStartup` is the clock-independent half: the record that existed
  // when this supervisor started, which it therefore has already answered.
  // Returns WHY, not whether (Q13): the refusal and the exit code are two
  // decisions that must come from one read of one record. A boolean here plus
  // a second read for the reason could straddle a record that changed between
  // them, and decide the refusal from one stop and the exit code from another.
  readonly hasStopIntent: (
    environment: Environment,
    nowMs: number,
    servedAtStartup: StopIntentIdentity | null,
  ) => Promise<StopIntentReason | null>;
  readonly readStopIntentIdentity: (
    environment: Environment,
  ) => Promise<StopIntentIdentity | null>;
  // What the stop-intent file says, as a closed set, for the crash event's
  // `stop_intent_state` tag. Evidence only: nothing decides from it.
  readonly stopIntentState: (
    environment: Environment,
    nowMs: number,
    servedAtStartup: StopIntentIdentity | null,
  ) => Promise<StopIntentState>;
  // Liveness of the pid a child's Layer 0 decline named. Injected so the
  // yielded-incumbent wait can be scripted without a real process to watch.
  readonly isProcessAlive: (pid: number) => boolean;
  // Signals the pid a child's Layer 0 decline named, once that pid has been
  // judged WEDGED (alive past the wait, publishing no pid.json, holding a
  // lock older than the boot ceiling). Injected so the eviction can be
  // scripted without a real process to kill. The one path on which this
  // supervisor signals a process that is not its own child.
  readonly signalProcess: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  // The two reads that decide whether that pid may be signalled at all.
  // pid.json as EVIDENCE, not a record-or-null: an unreadable file must stay
  // inconclusive, because the teardown port's `readPidMetadata` folds it
  // into "absent" and absent is half of the wedged verdict. And the live
  // process's OS start time, ordered against the lock holder's own
  // `startedAt`: a process that began AFTER the lock was taken is a recycled
  // pid, not the holder, whatever else the records say.
  readonly readPidMetadataEvidence: (
    environment: Environment,
  ) => Promise<HostPidMetadataEvidence>;
  readonly readProcessStartTimeMs: (pid: number) => number | null;
  // Consecutive relaunches allowed before the supervisor gives up and hands
  // the machine back to launchd / systemd / the next logon. A dependency
  // rather than a bare constant so a test can state which behaviour it is
  // exercising: `0` pins a single attempt (the terminal-marker and
  // crash-diagnostics tests), a small number exercises exhaustion without
  // paying for five.
  readonly maxRelaunches: number;
  // Fleet telemetry for a crash (nonzero exit or fatal signal): the same fact
  // the `phase=crashed` marker records, sent to Sentry keyed by host id so
  // silent Windows fast-fails are countable across hosts. Injected so tests
  // assert the payload without a Sentry client, and so the default's bounded
  // pid.json read never touches a real host home. Best-effort: the marker is
  // written first and the relaunch does not wait on the network.
  readonly reportHostCrash: (telemetry: HostCrashTelemetry) => Promise<void>;
  // Called once as a supervisor starts: takes the crash-report throttle state
  // the previous supervisor left on disk, so the bound on full reports holds
  // across the restarts a service manager makes of a host that cannot start,
  // and a count that supervisor left open is still sent. Best-effort; must
  // never throw.
  readonly resumeCrashReports: (environment: Environment) => Promise<void>;
  // Called once by a supervisor its service manager started, before anything
  // else: brings that service's own definition to the current form, so a job
  // an older CLI registered gets today's launcher and stop budget without a
  // re-registration. Definition-only, and must never throw. The default
  // writes the real service definition, so every test harness injects it.
  readonly refreshServiceDefinitionAtStart: (
    environment: Environment,
    serviceLabel: string,
    logger: ILogger,
  ) => Promise<void>;
  // The lifecycle policy's park rule and the supervisor's `supervisor.json` /
  // `supervisor-run.json`. The defaults read and WRITE the real host home, so
  // a test that runs a labelled start, or reaches an admitted spawn, must
  // inject this - see the shared harness in `host-start.test.ts`.
  readonly lifecycle: SupervisorLifecycleDeps;
}

const defaultRunDeps: RunHostStartDeps = {
  onHostStarted: null,
  releaseStartMemory: releaseUnusedHeap,
  ...defaultDeps,
  admitHostStartSpawn: async (options, run, onAdmittedBeside, handoff) => {
    // A service controller that already owns the outer attempt capability
    // publishes a one-shot, target-home-bound adoption proof immediately
    // before asking the OS manager to launch this supervisor. Reacquiring
    // here would make Windows wait-for-spawn and POSIX kickstart compose
    // into a parent-lock/child-lock cycle. The proof is consumed once and
    // revalidates the live parent holder; every standalone/crash relaunch
    // falls through to the normal canonical admission below.
    const serviceLabel =
      "serviceLabel" in options ? options.serviceLabel : null;
    const adoptionNonce =
      "adoptionNonce" in options ? options.adoptionNonce : null;
    const offeredNonce = async (): Promise<string | null> =>
      serviceLabel === null || "probe" in options
        ? null
        : readOfferedHostStartAdoptionNonce(options.environment, serviceLabel);
    // The lifecycle gate asks with the nonce this process started with, so on
    // a relaunch its refusal does not answer for the nonce on offer now.
    const carried =
      handoff.isRelaunch &&
      (handoff.consumed?.kind === "nonce-required" ||
        handoff.consumed?.kind === "refused")
        ? null
        : handoff.consumed;
    const adoption =
      carried ??
      (await consumeHostStartAdoption(
        options.environment,
        serviceLabel,
        handoff.isRelaunch ? await offeredNonce() : adoptionNonce,
      ));
    if (adoption.kind !== "absent" && adoption.kind !== "grant") {
      if (adoption.kind === "nonce-required") {
        throw new ServiceAdoptionNonceRequired(adoption.reason);
      }
      throw new Error(adoption.reason);
    }
    const home = hostHomeDir(options.environment);
    const resetAfterSpawn = (child: ChildProcess): void => {
      void resetTeardownReceiptAfterStart(
        options.environment,
        handoff.attemptId,
        () => child.exitCode !== null || child.signalCode !== null,
      ).catch(() => {
        createCliLogger(options.environment).debug(
          "Could not reconcile earlier host stop evidence after startup",
          { environment: options.environment },
        );
      });
    };
    const spawnUnderGrant = async (
      grant: HostStartAdoptionGrant,
    ): Promise<UpdateContenderOutcome<ChildProcess>> => {
      handoff.onGranted(grant.origin);
      let child: ChildProcess | null = null;
      try {
        // The publisher already retired positively exited rows under the
        // adopted lock. The child may reset unreadable bytes only once ready.
        const unreadable = await readHostTeardownProcesses(home)
          .then(() => false)
          .catch((cause: unknown) => {
            if (cause instanceof HostTeardownProcessEvidenceError) return true;
            throw cause;
          });
        child = await run();
        if (!(await grant.acknowledgeSpawn())) {
          child.kill("SIGTERM");
          throw new Error(
            "host-start adoption parent capability was lost before spawn acknowledgement",
          );
        }
        if (unreadable && !("probe" in options)) resetAfterSpawn(child);
        return { kind: "ran", result: child };
      } catch (error) {
        try {
          child?.kill("SIGTERM");
        } catch {
          // A failed/short-lived child is already refusing the unadmitted
          // start. The supervisor still reports the parent-liveness failure.
        }
        throw error;
      } finally {
        await grant.abandon();
      }
    };
    if (adoption.kind === "grant") return spawnUnderGrant(adoption.grant);
    const stopped: {
      value: { readonly reason: StopIntentReason | null } | null;
    } = { value: null };
    const offered: { nonce: string | null } = { nonce: null };
    const waitUntilMs = performance.now() + SUPERVISOR_ADMISSION_WAIT_MS;
    let interrupted: HostUpdateAttemptRecord | null = null;
    const contend = (): Promise<UpdateContenderOutcome<ChildProcess>> =>
      withSupervisorRelaunchContender(
        {
          hostHomeDir: home,
          reason: "host-supervisor-spawn",
          // NOT zero (Q13). A relaunched supervisor now arrives while the
          // update that stopped the host may still be running, and an instant
          // `busy` refusal would exit, be restarted `RestartSec` later, and be
          // refused again - about ten spurious starts per healthy update, which
          // is also what makes a start-limit unusable. One start, one wait, one
          // admission. See `host/update-budget.ts`.
          //
          // WAITING IS ONLY SAFE BECAUSE TARGET RESOLUTION IS INSIDE THIS
          // CALLBACK. A supervisor that sleeps through a swap must not spawn the
          // bytes it resolved before the swap - and it does not, because
          // `resolveHostStartTarget` is called again below, after admission is
          // granted. The earlier resolve above the loop is the pre-admission
          // read, and its answer is deliberately not the one that gets spawned.
          // Hoist that inner call out for a "cheap early read" and the waiting
          // design breaks silently, with a supervisor launching the pre-swap
          // install. (Cold review B, Q13-H3.)
          waitMs: Math.max(0, waitUntilMs - performance.now()),
          pollIntervalMs: ADMISSION_POLL_INTERVAL_MS,
          // The holder may be waiting for this very supervisor: a start or a
          // registration that published its grant after the read above holds the
          // lock until that grant is acknowledged. A stop is asked first, so a
          // supervisor that is leaving does not use up its successor's grant.
          stopWaiting: async () => {
            stopped.value = await handoff.stopRequested();
            if (stopped.value !== null) return true;
            offered.nonce = await offeredNonce();
            return offered.nonce !== null;
          },
          // Read UNDER the attempt lock, and only for a record whose phase could
          // admit this relaunch. `resolveHostStartTarget` read the same record
          // before we contended, and deliberately is not reused: an install
          // that moved between that read and this lock is exactly the case the
          // baseline comparison exists to catch. That reuse would be sharpest
          // for the interrupted-active arm, whose window is exactly when a live
          // holder is most likely to be moving. The one reader `host ensure`'s
          // start of the installed bytes uses too, so both starts are judged
          // alike.
          recoverInterruptedStart: async (record) => {
            if (
              process.platform !== "darwin" ||
              serviceLabel === null ||
              !(await isPackagedRun()) ||
              (await interruptedMacUpdateCommand(
                options.environment,
                serviceLabel,
                record,
              )) === null ||
              !(await canStartInterruptedMacUpdate(options.environment, record))
            )
              return false;
            interrupted = record;
            return true;
          },
          readInstalledIdentity: () =>
            readSupervisorRelaunchInstalledIdentity(options.environment),
        },
        async (capability, context) => {
          // Announced only when a record actually stood. An admitted relaunch
          // over a durable attempt is invisible otherwise: the host simply comes
          // up, and the record it came up beside stays open for a recovery this
          // supervisor is not performing and holds no capability to perform.
          // Whoever reads the log next has to be able to tell "the host is up
          // and an update is still outstanding" from "the host is up".
          if (context.activeAttempt !== null) {
            onAdmittedBeside(context.activeAttempt);
          }
          if ("probe" in options) return run();
          const receipt = await retireExitedTeardownProcessesForStart(
            capability,
            async () => {
              if (
                (await verifyUpdateMutationCapability(capability, home))
                  .kind !== "live"
              ) {
                throw new Error("The host start lock was lost");
              }
            },
          );
          const child = await run();
          if (receipt === "unreadable") resetAfterSpawn(child);
          return child;
        },
      );
    let outcome = await contend();
    while (
      outcome.kind === "busy" &&
      stopped.value === null &&
      offered.nonce !== null
    ) {
      const late = await consumeHostStartAdoption(
        options.environment,
        serviceLabel,
        offered.nonce,
      );
      if (late.kind === "grant") return spawnUnderGrant(late.grant);
      // Withdrawn between the read and the claim: contend again for what is
      // left of the wait.
      offered.nonce = null;
      if (performance.now() >= waitUntilMs) break;
      await new Promise((resolve) => {
        setTimeout(resolve, ADMISSION_POLL_INTERVAL_MS);
      });
      outcome = await contend();
    }
    if (
      outcome.kind === "ran" &&
      interrupted !== null &&
      serviceLabel !== null
    ) {
      void continueMacUpdateAfterStart(
        options.environment,
        serviceLabel,
        interrupted,
        outcome.result,
        async () => (await handoff.stopRequested()) !== null,
      ).catch((cause: unknown) =>
        createCliLogger(options.environment).warn(
          "Could not resume the interrupted host update after startup",
          { error: errorFromUnknown(cause).message },
        ),
      );
    }
    if (outcome.kind === "busy" && stopped.value !== null) {
      throw new StopAnnouncedDuringAdmission(stopped.value.reason);
    }
    return outcome;
  },
  restoreInstallOfCutOffUpdate,
  spawn: (cmd, args, options) => nodeSpawn(cmd, args.slice(), options),
  findIncumbentHost: findLiveIncumbentHost,
  openLogFd: openBootstrapLogFd,
  closeLogFd: closeRawFd,
  rotateLog: rotateHostLogIfOversized,
  readEnvOverrides: async () => ({ ...(await listEnvOverrides()) }),
  writeMarker: writeBootstrapMarker,
  writeTerminalMarker: writeBootstrapTerminalMarker,
  writePreviousExit: writePreviousExitRecord,
  exit: (code) => {
    process.exit(code);
  },
  onError: (message) => {
    console.error(message);
  },
  logger: null,
  readLiveProbeContext,
  readLiveProbeContextForServiceLabel,
  now: () => new Date().toISOString(),
  readLayer0Frame,
  attestProbeSupervisor: attestLaunchdSupervisorPid,
  writeProbeMarker: writeProbeMarkerAtomically,
  prepareCrashReportsDir: (dir) =>
    prepareCrashReportsDir(dir, MAX_KEPT_CRASH_REPORTS),
  findCrashReport: findCrashReportSince,
  createStderrTee: (environment) => new StderrLogTee(environment),
  // NOT `unref()`ed, and that is load-bearing. During a backoff the child is
  // dead, its stderr is closed, and this supervisor has already released the
  // log descriptor - signal listeners do not ref the loop, and neither does an
  // awaited promise. An unref'd timer would be the only handle left, so Node
  // would drain and exit 0 in the middle of the wait and the relaunch this
  // whole feature exists for would silently never happen. Tests inject their
  // own `sleep`, so no test built on the harness can observe this; the
  // production-defaults suite asserts the timer stays referenced.
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  // Referenced, like `sleep`, and for a related reason: this timer is the only
  // thing that ends an otherwise unbounded wait on a child that will not honour
  // SIGTERM. Unref'ing it would let Node decide the supervisor had nothing left
  // to do and exit while the host it was told to stop kept serving - the exact
  // shape of the `sleep` defect, one path over. Cancelled as soon as the child
  // ends, so the reference costs nothing on the ordinary path.
  escalateAfter: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => {
      clearTimeout(timer);
    };
  },
  hasStopIntent: actionableStopIntentReason,
  readStopIntentIdentity,
  stopIntentState,
  isProcessAlive,
  // On Windows `process.kill` with either name is TerminateProcess; the grace
  // between the two then costs a wait and nothing else.
  signalProcess: (pid, signal) => {
    process.kill(pid, signal);
  },
  readPidMetadataEvidence: readHostPidMetadataEvidence,
  readProcessStartTimeMs: readLiveProcessStartTimeMs,
  maxRelaunches: MAX_CONSECUTIVE_RELAUNCHES,
  reportHostCrash: reportHostCrashToSentry,
  resumeCrashReports: resumeHostCrashReports,
  // Resolved at call time, like the lifecycle members below.
  refreshServiceDefinitionAtStart: (environment, serviceLabel, logger) =>
    refreshServiceDefinitionAtSupervisorStart(
      environment,
      serviceLabel,
      logger,
    ),
  lifecycle: {
    readPolicy: readHostLifecyclePolicy,
    // A presence claimed aside reads `unreadable`: admission parks on it as
    // on `absent`, and the observer holds its stop clock.
    readPresence: (environment) =>
      readDesktopPresenceProvingAbsence(environment),
    probePresence: probeDesktopPresenceLiveness,
    // These two are resolved at call time, not at module load: `index.ts`
    // imports this module, and a suite that mocks `host/host-start-adoption`
    // or `store/process-identity` without these exports would otherwise fail
    // on import rather than never calling them.
    consumeAdoption: (environment, serviceLabel, adoptionNonce) =>
      consumeHostStartAdoption(environment, serviceLabel, adoptionNonce),
    claimHome: claimSupervisorHome,
    writeRecords: writeSupervisorRecords,
    republishRecords: republishSupervisorRecords,
    // An exit that owes a successor marks the run state it keeps: that mark,
    // not the file's mere survival, is what lets a successor inherit it. A
    // SIGKILL, power loss or session end leaves the file too, unmarked.
    removeRecords: async (environment, supervisorPid, removal) => {
      if (removal === "keep-run-state") {
        await markSupervisorRunOwed(environment, supervisorPid);
      }
      await removeSupervisorRecords(environment, supervisorPid, removal);
    },
    inheritRunOwnership: readInheritableRunOwnership,
    ownStartIdentity: () => ownProcessStartIdentityAsync(),
    cliVersion: resolveCliVersion(process.env),
    observer: defaultLifecycleObserverRuntime,
    // Behind the named facade, like every other service and host actuator
    // (the contender architecture gate).
    teardown: createLifecycleTeardownPlatform(),
  },
};

// Long-running entrypoint invoked by the OS service manager. Resolves
// the spawn target, kicks off the child, and only returns when the
// process exits via `deps.exit(...)`. Dependency-injected so tests can
// exercise the resolve / signal / spawn-failure branches without
// touching the real filesystem or process.
export const defaultRunHostStartDeps: RunHostStartDeps = defaultRunDeps;

/**
 * Every bootstrap-marker write in the supervisor goes through here, because a
 * marker is EVIDENCE and must never be control flow.
 *
 * `writeBootstrapMarker` is an `ensureHostHomeDir` plus an `appendFile`, and
 * both can reject for reasons that have nothing to do with whether the host
 * can run - a momentarily locked file on Windows, a transient EACCES, a full
 * disk. Awaited bare, that rejection escapes the relaunch loop entirely: the
 * entrypoint turns it into exit 1, and on the platform this ticket exists for
 * the Scheduled Task does not answer exit 1 with a fresh supervisor. A failed
 * diagnostic write would have left the machine hostless - the exact outcome
 * the loop was added to prevent, reached through the code that was supposed to
 * explain it.
 *
 * This is the rule the rest of the file already follows for diagnostics (the
 * stderr tee swallows, the probe observation is pre-caught, the terminal
 * marker write is wrapped); the loop's own marker writes were the sites that
 * had not been brought under it. Losing a marker costs a line of evidence.
 * Losing the supervisor costs the host.
 */
async function writeMarkerBestEffort(
  deps: Pick<RunHostStartDeps, "writeMarker">,
  logger: ILogger,
  environment: Environment,
  phase: BootstrapPhase,
  fields: BootstrapMarkerFields,
): Promise<void> {
  try {
    await deps.writeMarker(environment, phase, fields);
  } catch (cause) {
    logger.warn("Host supervisor could not write a bootstrap marker", {
      environment,
      phase,
      errorName: errorFromUnknown(cause).name,
      errorMessage: errorFromUnknown(cause).message,
    });
  }
}

export async function runHostStart(
  opts: RunHostStartOptions,
  injected: Partial<RunHostStartDeps>,
): Promise<void> {
  const deps: RunHostStartDeps = { ...defaultRunDeps, ...injected };
  const logger = deps.logger ?? createCliLogger(opts.environment);
  // One attempt id for every marker this supervisor invocation writes so
  // readers can correlate starting → terminal pairs without relying only
  // on a pre-action log baseline (Finding F evidence identity).
  const attemptId = kernelUuid();
  const supervisorPid = process.pid;
  // `supervisor.json`'s `startedAt`: when this supervisor began, not when its
  // records were published or its current child spawned.
  const supervisorStartedAt = deps.now();
  let startObserved = false;
  // Read before any other await, because it defines what "already served" means
  // for this whole invocation: whatever record is on disk NOW is one our own
  // existence answers - something asked for a start after asking for a stop, and
  // the start is the newer instruction. Every record that appears afterwards is
  // aimed at us.
  //
  // Deliberately NOT a timestamp comparison against our start. That was a proxy
  // for this same question, and it read a clock that moves: a backward step
  // makes a live stop look older than us (we relaunch a host the user stopped)
  // and simultaneously makes an already-answered record look future-dated (we
  // decline to spawn and exit 0, which no service manager answers). See
  // `hasActionableStopIntent`.
  const servedStopIntentAtStartup = await deps.readStopIntentIdentity(
    opts.environment,
  );
  const requestedProbe = "probe" in opts ? opts.probe : null;
  const serviceLabel = "serviceLabel" in opts ? opts.serviceLabel : null;
  const probeRead: LiveProbeContextRead | null =
    requestedProbe !== null
      ? await deps.readLiveProbeContext(
          opts.environment,
          requestedProbe,
          deps.now(),
        )
      : serviceLabel === null
        ? null
        : await deps.readLiveProbeContextForServiceLabel(
            opts.environment,
            serviceLabel,
            deps.now(),
          );
  const probeContext =
    probeRead !== null && probeRead.kind === "authorised"
      ? probeRead.context
      : null;

  // Was this supervisor started BY the service manager (launchd / systemd /
  // the Windows Scheduled Task), rather than by a person or by Desktop running
  // `traycer host start` and waiting on the result?
  //
  // It decides who gets to spend the relaunch budget on a FIRST-attempt target
  // or spawn failure. A service start has no caller listening: exiting hands
  // the machine back to the very restart mechanism this loop exists because it
  // cannot be trusted, which on Windows means the host stays down until the
  // next logon. An interactive or Desktop-driven start does have a caller, and
  // making it wait out the full ladder before reporting a genuinely broken
  // install would be a regression in a path that works today.
  //
  // Derived AFTER `probeContext`, and that placement is the substance rather
  // than style: a probe is a ONE-SHOT verdict owned by the install/restart
  // lifecycle and must never retry. Testing `serviceLabel` alone reads as
  // service-started for a LABEL-DERIVED probe too - a `--service-label` start
  // that picks up authority from a live transition journal - and would turn
  // its single honest answer into a retry loop.
  //
  // KNOWN LIMIT: the Windows launcher falls back to an UNLABELLED `host start`
  // if it cannot even ask the CLI whether it understands `--service-label`
  // (see `buildHiddenHostLauncher`). A start arriving through that degraded
  // path is indistinguishable from an interactive one and does not retry.
  const serviceStarted = serviceLabel !== null && probeContext === null;

  logger.info("Host supervisor starting", {
    environment: opts.environment,
    // ms since this CLI process started: with the host's `host boot
    // timeline`, a packaged start's launcher and host stages line up.
    msSinceStart: Math.round(performance.now()),
    hasCwdOverride: opts.cwd !== null,
    attemptId,
    supervisorPid,
    probe: probeContext !== null,
    // Carried so a machine that never enters probe mode says WHY. All three
    // non-authorised arms are equally safe (no incumbent bypass), but a
    // journal at a schema version this build cannot read is a very different
    // situation from one whose deadline elapsed, and neither is "no journal".
    probeAuthority:
      probeRead === null
        ? "not-requested"
        : probeRead.kind === "authorised"
          ? "authorised"
          : probeRead.kind === "unauthorised"
            ? probeRead.reason
            : `indeterminate: ${probeRead.cause}`,
  });

  // A stale/malformed probe invocation has no authority to bypass the normal
  // incumbent guard. Exit cleanly without a marker so the reconciler treats it
  // as ambiguity, never as wedge evidence or permission to evict raw.
  if (requestedProbe !== null && probeContext === null) {
    logger.warn("Host probe declined: no matching live transition journal", {
      environment: opts.environment,
      transitionId: requestedProbe.transitionId,
      serviceLabel: requestedProbe.serviceLabel,
      attemptId,
      supervisorPid,
    });
    return deps.exit(0);
  }

  // The definition this supervisor was started from may predate this CLI: a
  // job registered by an older one keeps its old stop budget (launchd
  // `ExitTimeOut`, systemd `TimeoutStopSec`) until something rewrites it, and
  // a person on a pinned or update-free install never re-registers. Only a
  // service start, and only its own label: an interactive start was not
  // launched by the definition, and Desktop's ships in its bundle.
  if (serviceStarted && serviceLabel !== null) {
    await deps.refreshServiceDefinitionAtStart(
      opts.environment,
      serviceLabel,
      logger,
    );
  }

  // Pick up the crash-report throttle state the previous supervisor left, so a
  // host that crashes on every start does not get a fresh budget of full
  // reports per supervisor life, and a count that supervisor left open is
  // sent. Not awaited here, but an exit before it ends waits for it (bounded),
  // for the summary to be queued and the file written, not for Sentry to
  // deliver it: an overdue count is sent at most once, and not sent twice
  // because its write was cut off.
  trackPendingCrashTelemetry(
    Promise.resolve()
      .then(() => deps.resumeCrashReports(opts.environment))
      .catch(() => undefined),
  );

  // Best-effort backstop against stacking a second host on a live one.
  // BE PRECISE ABOUT WHAT THIS DOES AND DOES NOT COVER.
  //
  // Runs BEFORE `resolveHostStartTarget` on purpose. Another host already
  // owning this data dir settles what this invocation should do regardless
  // of whether THIS label can resolve its own install target, and the two
  // exit codes disagree: a resolution failure exits 69 / 1, which
  // `KeepAlive.SuccessfulExit = false` treats as restartable, so launchd
  // relaunches this job into a throttled crash loop while a perfectly
  // healthy host is serving. Probing first turns that into a quiet exit 0.
  // The record can be missing or invalid while a host is live - an
  // uninstall, a failed install, or the window where `host install` has
  // swapped `install/` aside - so this is reachable, not theoretical. With
  // no incumbent the resolution error still surfaces exactly as before.
  //
  // Covered (deterministic): any STAGGERED start where a host is already
  // publishing - a raw `traycer host start` against a running host, one
  // launchd label starting while the other's host is up, a crash-restart of
  // one label mid-session. That is the shape of the field bug: an install
  // bootstrapping the CLI label beside Desktop's already-running agent.
  //
  // NOT covered: two supervisors starting SIMULTANEOUSLY, which is what a
  // cold login does when a machine carries both the CLI label
  // (`ai.traycer.host`) and Desktop's SMAppService label
  // (`ai.traycer.host.agent`), since both set `RunAtLoad`. pid.json does not
  // exist yet - the host unlinks it on graceful shutdown and publishes only
  // after `listen()` succeeds - so both callers observe no incumbent and
  // both spawn. This check is a read-only observation with no reservation
  // behind it; it cannot serialise that. The host binds an ephemeral port
  // (`listenPort: 0`), so there is no OS-level collision to fall back on
  // either.
  //
  // That residual is contained elsewhere, not here: `installService`'s
  // ownership refusals stop a dual registration from being CREATED at all,
  // and Desktop's `retireLegacyLabelRegistrations` deletes the legacy plist
  // and boots out the stale label - killing a duplicate mid-session, not
  // only at next login. Real mutual exclusion belongs in the host process
  // as a single-instance lock held for its lifetime, which is tracked
  // separately.
  //
  // Declining is the whole policy: never evict the incumbent. Intentional
  // version replacement belongs to the install lifecycle (`beforeSwap`
  // stops the running host before the swap), which knows it is an upgrade;
  // this supervisor cannot tell an upgrade from an accidental second job.
  // Evicting would also flap against KeepAlive - a signal-killed supervisor
  // exits 128+N, which `SuccessfulExit: false` treats as restartable, so
  // the victim comes back and evicts us in turn.
  //
  // Exit 0 specifically: `KeepAlive.SuccessfulExit = false` leaves a
  // cleanly-exited job down until the next login instead of relaunching it
  // in a loop. No bootstrap marker is written - declining is not a spawn
  // attempt, and the existing phases all describe one.
  const incumbent =
    probeContext === null
      ? await deps.findIncumbentHost(opts.environment)
      : null;
  if (incumbent !== null) {
    logger.warn(
      "Host supervisor declined to start - another host already owns this data dir",
      {
        environment: opts.environment,
        incumbentPid: incumbent.pid,
        incumbentVersion: incumbent.version,
        incumbentWebsocketUrl: incumbent.websocketUrl,
        attemptId,
        supervisorPid,
      },
    );
    await settlePendingCrashTelemetry();
    return deps.exit(0);
  }

  // ---- Relaunch loop ------------------------------------------------------
  //
  // Everything above this point is a GATE and runs exactly once: probe
  // authority, and the incumbent check that decides whether this supervisor
  // should exist at all. Everything below is per-attempt.
  let attemptNumber = 0;
  let consecutiveRelaunches = 0;
  // Separate from the crash budget on purpose: a requested restart is not a
  // crash and must not consume crash allowance, but it still needs a bound.
  let consecutiveImmediateRestarts = 0;
  let shuttingDown = false;
  // WHICH stop latched `shuttingDown`, once a record has been read. A raced
  // stop intent (below) keeps the reason it read; a forwarded signal reads no
  // record at the moment it latches - the handler cannot await - so the
  // reason is resolved LAZILY at the settlement sites through
  // `resolveShutdownReason`. `restart` is the one reason that promises a
  // comeback and has to exit `RESTART_OWED_EXIT_CODE` rather than 0: the
  // latch alone was collapsing it to a plain stop, and the service manager
  // then left the host down (Codex, traycerai/traycer#1773 round 8).
  let shutdownReason: StopIntentReason | null = null;
  // The signal path matters as much as the raced path, and for the same
  // reason (CodeRabbit, #1773 round 9). On POSIX every `host restart` and
  // every update's pre-swap stop writes the `restart` record FIRST and only
  // then signals this process: `launchctl kill TERM` on macOS, `systemctl
  // kill --signal=SIGTERM` on Linux - chosen over a stop JOB precisely so the
  // manager's restart policy stays armed (`platforms/linux.ts`, "The restart
  // half's stop"). That policy - `KeepAlive{SuccessfulExit:false}`,
  // `Restart=on-failure` - relaunches on a NON-ZERO exit and nothing else. A
  // signal-latched supervisor that answered the latch with 0 told the
  // manager the job finished, and when the CLI that promised the comeback
  // died between its kill and its start, nothing on a CLI-only install ever
  // brought the host back - the E6L wedge, re-created by the exit code.
  //
  // ONE read, and the guarantee lives HERE rather than in the exit flow
  // (CodeRabbit, round 9): a raced read (which sets `shutdownReason` before
  // the ending can settle, while `shuttingDown` is still false) is preferred,
  // and otherwise the first call takes the record read and every later call
  // returns what it found - `null` included, which is why a separate
  // resolved flag carries it (`??` cannot tell "not read yet" from "read, no
  // record"). Today every consumer - the refusal in `decideRelaunch`, the
  // child's own 87 - exits the supervisor with the answer, so a second call
  // is not reachable; the memo keeps `hasStopIntent`'s contract (the refusal
  // and the exit code from one read) true by construction rather than by the
  // exit flow staying that shape. `servedStopIntentAtStartup` is honoured, so
  // a supervisor relaunched to SERVE a restart does not read the same record
  // as owing another.
  let shutdownReasonResolved = false;
  const resolveShutdownReason = async (): Promise<StopIntentReason | null> => {
    if (shutdownReason !== null) return shutdownReason;
    if (shutdownReasonResolved) return null;
    shutdownReasonResolved = true;
    shutdownReason = await deps.hasStopIntent(
      opts.environment,
      Date.now(),
      servedStopIntentAtStartup,
    );
    return shutdownReason;
  };
  /** `HostStartAdoptionHandoff.stopRequested`, from the same two sources. */
  const askedToStop = async (): Promise<{
    readonly reason: StopIntentReason | null;
  } | null> => {
    const reason = await deps.hasStopIntent(
      opts.environment,
      Date.now(),
      servedStopIntentAtStartup,
    );
    return shuttingDown || reason !== null ? { reason } : null;
  };
  let currentChild: ChildProcess | null = null;
  // The current attempt's Layer 0 status pipe, destroyed at the top of the
  // next attempt. Nothing else closes it: `readLayer0Frame` only detaches its
  // listeners, the host never closes its end after the write, and a provider
  // CLI the host spawned inherits that end - so a grandchild outliving a dead
  // host would hold one socket per attempt open in this process for as long
  // as it lives. Same argument, same remedy, as the stderr pipe.
  //
  // A holder rather than a `let`: the pipe is assigned inside the admission
  // callback, and control-flow narrowing does not see assignments made in a
  // closure, so a plain `let` reads as `null` forever at the loop top.
  const attemptStatusPipe: { current: Readable | null } = { current: null };
  // Resolves the first time a shutdown signal arrives, so a backoff can be
  // ABANDONED rather than merely re-checked once it finishes.
  //
  // Waiting out a 60s backoff before noticing a stop is not just slow, it can
  // defeat the stop entirely. On a CLI-owned macOS host, `host restart` sends
  // `launchctl kill TERM`, then `stopService` waits only on the (already dead)
  // host pid and proceeds to `kickstart` - which no-ops while launchd still
  // considers this supervisor running (see `platforms/macos.ts`). By the time
  // the sleep ends and the latch is read, the restart has already no-op'd and
  // the machine is left hostless.
  let markShutdownRequested: () => void = () => undefined;
  const shutdownRequested = new Promise<void>((resolve) => {
    markShutdownRequested = resolve;
  });

  // Registered ONCE for the supervisor's whole life. Five relaunches must not
  // install five listener sets, so the handler reads a mutable reference to
  // whichever child is current rather than closing over the first one.
  //
  // `shuttingDown` latches BEFORE the forward, and that ordering is the point:
  // `launchctl bootout` and `systemctl stop` stop the host by signalling THIS
  // process, which then kills its child - so without the latch that child's
  // death is indistinguishable from a crash and the loop would relaunch a host
  // in the middle of its own teardown. Setting the flag after forwarding would
  // leave a window where the exit is processed while it is still false.
  //
  // This is the POSIX half of the deliberate-stop guard. Windows needs the
  // other half (`host/stop-intent.ts`): there the supervisor is an orphaned
  // grandchild that `schtasks /End` never signals at all.
  //
  // On Windows the latch is all the handler does: the forward would be a
  // `TerminateProcess` (see `leaveConsoleStopToChild` below).
  const shutdownHandlers = FORWARDED_SHUTDOWN_SIGNALS.map((sig) => {
    const handler = (): void => {
      shuttingDown = true;
      markShutdownRequested();
      if (deps.lifecycle.teardown.platform === "win32") {
        leaveConsoleStopToChild(sig);
        return;
      }
      const child = currentChild;
      logger.debug("Host supervisor forwarding signal to child", {
        environment: opts.environment,
        signal: sig,
        childPidKnown: child?.pid !== undefined,
      });
      if (child !== null && child.pid !== undefined) {
        try {
          child.kill(sig);
        } catch (cause) {
          logger.warn("Host supervisor failed to forward signal", {
            environment: opts.environment,
            signal: sig,
            errorName: errorFromUnknown(cause).name,
            errorMessage: errorFromUnknown(cause).message,
          });
          // Child may have already exited.
        }
      }
    };
    process.on(sig, handler);
    return { sig, handler };
  });

  /**
   * Leave through here, not `deps.exit`, from anywhere below this point.
   *
   * The handlers above are registered for the loop's whole life. In production
   * `deps.exit` is `process.exit`, so they die with the process and removing
   * them is moot - but `runHostStart` is exported and an injected `exit` is
   * explicitly allowed to RETURN (that is why the dependency is typed `void`),
   * and every such call leaves three listeners on `process` behind.
   */
  const releaseShutdownHandlers = (): void => {
    for (const { sig, handler } of shutdownHandlers) {
      process.off(sig, handler);
    }
  };

  // ---- Lifecycle state ----------------------------------------------------
  //
  // Declared before `exitSupervisor`, which reads both on every exit path.
  //
  // `pendingAdoption` - the first attempt's proof, when the lifecycle gate
  // consumed it and no admission has used it yet. A grant held here and never
  // spent (a stop landing before the first spawn, a first attempt that fails
  // setup and then exits) is abandoned on the way out, so its claim file does
  // not outlive this supervisor.
  //
  // `recordsPublished` - whether `supervisor.json` / `supervisor-run.json`
  // are ours to remove. Removal is guarded by our pid as well
  // (`removeSupervisorRecords`), so a second supervisor that parks or declines
  // can never erase the records of the one that is running.
  let pendingAdoption: HostStartAdoptionConsumeResult | null = null;
  let recordsPublished = false;
  // This supervisor's hold on the host home, from before the first attempt.
  let supervisorLock: SupervisorLock | null = null;
  // The policy observer, from the first admitted spawn to the exit. See
  // `host/lifecycle-observer.ts`.
  let observer: LifecycleObserverHandle | null = null;
  const releaseLifecycleResources = async (
    removal: SupervisorRecordRemoval,
  ): Promise<void> => {
    // Stopped FIRST and synchronously - before any await here - so a
    // teardown that has not committed yet sees the supervisor exiting and
    // stands down (see `exitSupervisor`). Then waited on, so a tick still
    // rewriting `supervisor-run.json` cannot land after the removal below.
    const running = observer;
    observer = null;
    if (running !== null) {
      running.stop();
      await running.idle();
    }
    const unspent = pendingAdoption;
    pendingAdoption = null;
    if (unspent !== null && unspent.kind === "grant") {
      await unspent.grant.abandon().catch(() => undefined);
    }
    if (recordsPublished) {
      recordsPublished = false;
      await deps.lifecycle
        .removeRecords(opts.environment, supervisorPid, removal)
        .catch(() => undefined);
    }
    // Last: whoever takes the home next should find these records gone. The
    // removal is best-effort, and one that failed leaves records naming a
    // process that is about to be gone.
    //
    // An exit that owes a successor keeps the lock, and the process's end
    // frees it: the successor inherits the run only from a predecessor that is
    // provably gone, which is also what breaks the lock.
    if (removal === "all") await supervisorLock?.release();
    supervisorLock = null;
  };

  // ---- Lifecycle teardown -------------------------------------------------
  //
  // The supervisor-owned stop the observer hands over to when the desktop
  // that owns this run is gone under a `stop` verdict
  // (`host/lifecycle-teardown.ts`). It acts only on `ownedChild`: the latest
  // host child THIS supervisor spawned, tracked from the instant of spawn -
  // not from `currentChild`, which is assigned only after the admission's
  // remaining awaits, a window a committed teardown must not mistake for "no
  // host".
  let ownedChild: OwnedHostChild | null = null;
  const teardown = createLifecycleTeardown({
    environment: opts.environment,
    logger,
    platform: deps.lifecycle.teardown,
    ownChild: () => ownedChild,
    // The same latch a forwarded stop signal sets, and for the same reason:
    // the child's death that follows is asked for, never a crash to recover.
    commit: () => {
      shuttingDown = true;
      markShutdownRequested();
    },
  });
  // Resolved by the observer once the committed teardown has completed.
  let teardownComplete = false;
  let teardownCompleteWaiters: Array<() => void> = [];
  const markTeardownComplete = (): void => {
    teardownComplete = true;
    const waiters = teardownCompleteWaiters;
    teardownCompleteWaiters = [];
    for (const resolve of waiters) resolve();
  };

  // ---- Windows console stop -----------------------------------------------
  //
  // On Windows the only shutdown signals this process can observe are console
  // events - Ctrl-C (SIGINT) and closing the console (SIGHUP); a SIGTERM from
  // another process is a `TerminateProcess` of THIS process, and no handler
  // runs for it. Forwarding such an event with `child.kill(sig)` is also a
  // `TerminateProcess`: it ended the host with none of its teardown - its
  // ConPTY conhosts orphaned, `pid.json` left naming a dead host (measured,
  // the host's own graceful line never logged).
  //
  // The host does not need the forward. It is spawned on this console (not
  // detached, with an inherited stdio slot, so no CREATE_NO_WINDOW; measured:
  // both processes are in the console's process list), so the same event
  // reaches it and runs its own graceful shutdown, busy or not - what a
  // terminal Ctrl-C does on POSIX too. The handler therefore only latches,
  // and this bounds the wait: a host that has not ended after the raced-stop
  // grace (its own force-exit watchdog plus the stop margin) never armed that
  // watchdog, or never saw the event, and is forced through the lifecycle
  // teardown's actuators - the verified tree kill rooted at the child this
  // supervisor spawned, then `pid.json` purged on an exact instance match,
  // since a forced host cannot remove its own record.
  //
  // Not the cooperative claim: a busy host denies it, and an operator's Ctrl-C
  // must stop a busy host.
  let consoleStopArmed = false;
  let cancelConsoleStopForce: (() => void) | null = null;
  let consoleStopForce: Promise<void> | null = null;
  const forceConsoleStoppedChild = async (
    child: OwnedHostChild,
  ): Promise<void> => {
    if (child.ended()) return;
    logger.warn("Host supervisor forcing a host that outlived a console stop", {
      environment: opts.environment,
      graceMs: RACED_STOP_KILL_GRACE_MS,
    });
    try {
      // No lifecycle lock, as for the POSIX forward: the kill is rooted at
      // this supervisor's own child, and a concurrent stop that holds the
      // lock is waiting for this process to exit.
      await deps.lifecycle.teardown.killHostTree(
        opts.environment,
        child.pid,
        () => Promise.resolve(),
      );
    } catch (cause) {
      logger.warn("Host supervisor could not prove the host tree down", {
        environment: opts.environment,
        errorName: errorFromUnknown(cause).name,
        errorMessage: errorFromUnknown(cause).message,
      });
      // The handle cannot reach a recycled pid, and it ends the root at
      // least, so this wait is never unbounded.
      child.signal("SIGKILL");
    }
    if (!(await child.waitForEnd(STOP_EXIT_GRACE_MARGIN_MS))) {
      logger.warn("Host supervisor's forced host has not exited", {
        environment: opts.environment,
      });
      return;
    }
    const teardownPlatform = deps.lifecycle.teardown;
    try {
      const record = await teardownPlatform.readPidMetadata(opts.environment);
      if (record === null || record.pid !== child.pid) return;
      // Ours by pid, and the handle has seen our child exit. A record whose
      // pid is alive AND wears that start identity is somebody else's on a
      // recycled pid; anything short of that proof is our own dead host's.
      const verdict = await teardownPlatform.verifyPublishedInstance(
        record.pid,
        record.processStartIdentity,
      );
      if (verdict === "current") return;
      await teardownPlatform.removePidMetadataIfUnchanged(
        opts.environment,
        record,
      );
    } catch (cause) {
      logger.warn("Host supervisor could not settle the forced host's record", {
        environment: opts.environment,
        errorName: errorFromUnknown(cause).name,
        errorMessage: errorFromUnknown(cause).message,
      });
    }
  };
  const leaveConsoleStopToChild = (sig: NodeJS.Signals): void => {
    const child = ownedChild;
    if (consoleStopArmed || child === null || child.ended()) return;
    consoleStopArmed = true;
    logger.info("Host supervisor leaving a console stop to its host", {
      environment: opts.environment,
      signal: sig,
      graceMs: RACED_STOP_KILL_GRACE_MS,
    });
    cancelConsoleStopForce = deps.escalateAfter(
      RACED_STOP_KILL_GRACE_MS,
      () => {
        consoleStopForce = forceConsoleStoppedChild(child);
      },
    );
  };

  // Every exit below goes through here, so `supervisor.json` never outlives
  // the supervisor it describes: a desktop that finds one reads it as "a
  // supervisor that enforces the lifecycle policy is running". The records
  // are removed BEFORE the signal handlers are released, so a stop arriving
  // during the removal is latched rather than killing this process with the
  // record half-removed.
  //
  // A COMMITTED lifecycle teardown owns the exit. Whatever path the relaunch
  // loop reached here by - the child's death it caused, a backoff or an
  // admission its latch cut short - the supervisor leaves only once the
  // teardown has confirmed the host gone and handled its `pid.json`, and
  // always with 0: the policy's stop is the answer, and 0 is what every
  // service manager reads as "done, do not restart". Waiting here, rather
  // than exiting from the teardown, is what lets the loop finish the ending
  // it is in the middle of (its terminal bootstrap marker included).
  //
  // The committed check and the observer stop in `releaseLifecycleResources`
  // run with no await between them, and so do the teardown's own abort check
  // and commit: either the teardown committed first and this exit waits for
  // it, or this exit stopped the observer first and the teardown stands down.
  const exitSupervisor = async (code: number): Promise<void> => {
    // A forced console stop that is still settling the record its host could
    // not remove finishes first; a pending one is moot once we are leaving.
    cancelConsoleStopForce?.();
    cancelConsoleStopForce = null;
    if (consoleStopForce !== null) await consoleStopForce;
    const ownedByTeardown = teardown.committed();
    if (ownedByTeardown && !teardownComplete) {
      const waiting = new Promise<void>((resolve) => {
        teardownCompleteWaiters.push(resolve);
      });
      // The loop usually arrives here because the child just ended, which is
      // exactly what the teardown's remaining step was waiting for: resume
      // it now rather than at the next poll.
      observer?.nudge();
      await waiting;
    }
    const exitCode = ownedByTeardown ? 0 : code;
    // An exit that owes a successor is not the end of the run: the successor
    // continues it, desktop ownership included, from the run state kept here.
    await releaseLifecycleResources(
      exitOwesSuccessor(exitCode) ? "keep-run-state" : "all",
    );
    releaseShutdownHandlers();
    await settlePendingCrashTelemetry();
    return deps.exit(exitCode);
  };

  // ---- Lifecycle admission ------------------------------------------------
  //
  // ONCE, before the first attempt writes a marker: an unattended start that
  // the lifecycle policy parks is not a spawn attempt, and a `starting` /
  // `failed-to-spawn` pair at every parked login would read in `host doctor`
  // as a host that keeps failing to spawn. Only a labelled service launch
  // (`serviceStarted`) can park; the rule itself, and why it keys on the
  // consumed proof rather than on `serviceStarted` or the nonce, is in
  // `host/lifecycle-admission.ts`. In-process relaunches are the same run and
  // are never re-admitted here - with the one exception below, a park rule
  // the gate never got to ask.
  const lifecycleGateInput: SupervisorLifecycleGateInput = {
    environment: opts.environment,
    serviceLaunch:
      serviceStarted && serviceLabel !== null
        ? {
            serviceLabel,
            adoptionNonce: "adoptionNonce" in opts ? opts.adoptionNonce : null,
          }
        : null,
  };
  const lifecycleGateDeps = { ...deps.lifecycle, now: deps.now };
  const lifecycleGate = await admitSupervisorLifecycle(
    lifecycleGateInput,
    lifecycleGateDeps,
  );
  if (lifecycleGate.kind === "park") {
    // `mode=` only. Deliberately none of the usual fields: nothing about this
    // line needs an identifier, and a parked login is the most frequent line
    // a non-Background machine writes.
    logger.info("Host supervisor parked by lifecycle policy", {
      mode: lifecycleGate.mode,
    });
    return exitSupervisor(0);
  }
  pendingAdoption = lifecycleGate.consumed;
  // One supervisor per host home. Asked after the park rule, so a parked start
  // leaves the home alone, and before the first attempt spawns or publishes
  // anything. The incumbent question above sees only a host that answers; this
  // one also sees a supervisor whose host is booting or between relaunches.
  const home = await deps.lifecycle.claimHome(
    opts.environment,
    servedStopIntentAtStartup,
  );
  if (home.kind === "taken") {
    logger.warn(
      "Host supervisor declined to start - another supervisor already owns this host home",
      {
        environment: opts.environment,
        incumbentSupervisorPid: home.supervisorPid,
        attemptId,
        supervisorPid,
      },
    );
    return exitSupervisor(0);
  }
  supervisorLock = home.lock;
  if (!home.lock.guarded()) {
    logger.warn("Host supervisor started without the supervisor lock", {
      environment: opts.environment,
      supervisorPid,
    });
  }
  // The presence the park rule last judged, for the run state.
  let lifecyclePresence = lifecycleGate.presence;
  // Whether the park rule still owes this run an answer. The gate asks it
  // only of an `absent` proof, and a grant settles it the other way; a proof
  // it could not use (refused, lost, unreadable) settles NOTHING. The first
  // attempt refuses that proof and the loop relaunches - and a later attempt
  // that then finds no proof at all is exactly the unattended start the rule
  // exists for, arriving past the one place that asked it. So until it is
  // settled, each later attempt goes through the gate again before it admits.
  let parkRuleOwed = !lifecycleGateSettledParkRule(lifecycleGate.consumed);

  for (;;) {
    attemptNumber += 1;
    const isFirstAttempt = attemptNumber === 1;
    // The previous attempt's frame has been consumed by now (every reader of
    // it runs before the loop comes back here), so the pipe can go.
    attemptStatusPipe.current?.destroy();
    attemptStatusPipe.current = null;
    if (!isFirstAttempt) await home.lock.ensure();
    // Only once the gate's own proof is spent: an unspent one is still this
    // attempt's to use, and consuming again would strand it.
    if (parkRuleOwed && !isFirstAttempt && pendingAdoption === null) {
      const regate = await admitSupervisorLifecycle(
        lifecycleGateInput,
        lifecycleGateDeps,
      );
      if (regate.kind === "park") {
        logger.info("Host supervisor parked by lifecycle policy", {
          mode: regate.mode,
        });
        return exitSupervisor(0);
      }
      pendingAdoption = regate.consumed;
      lifecyclePresence = regate.presence ?? lifecyclePresence;
      parkRuleOwed = !lifecycleGateSettledParkRule(regate.consumed);
    }
    // D5: a fresh id per attempt. `spawn-evidence.ts` pairs a post-baseline
    // `starting` marker with its terminal marker, so a relaunch has to read as
    // a genuinely new attempt rather than a second ending for the first one.
    const attemptId = kernelUuid();
    // Probe authority is a ONE-SHOT verdict about a specific transition, owned
    // by the install/restart lifecycle. The first exit answers it honestly;
    // later relaunches are availability work and must never re-arm or
    // resurrect it.
    const attemptProbeContext = isFirstAttempt ? probeContext : null;

    // Re-ask the incumbent question before every RELAUNCH, not just at the top.
    //
    // The gate above answered it once, for a supervisor that used to die with
    // its child. This loop instead holds a claim on the data dir across a
    // backoff - seconds to minutes during which nothing is serving - which
    // materially widens the double-spawn window that gate's own comment
    // describes as only partly covered. `traycer host ensure` can legitimately
    // bring a host up in exactly that window (Desktop's launch converge does
    // this), and stacking a second one on top is the outcome the whole
    // incumbent policy exists to prevent.
    //
    // Declining is still never eviction: exit 0 and leave the winner alone.
    if (!isFirstAttempt && attemptProbeContext === null) {
      const relaunchIncumbent = await deps.findIncumbentHost(opts.environment);
      if (relaunchIncumbent !== null) {
        logger.warn(
          "Host supervisor abandoning relaunch - another host now owns this data dir",
          {
            environment: opts.environment,
            incumbentPid: relaunchIncumbent.pid,
            incumbentVersion: relaunchIncumbent.version,
            attemptId,
            supervisorPid,
          },
        );
        return exitSupervisor(0);
      }
    }

    // D5: re-resolved EVERY attempt, never cached. An install swap renames
    // `install/` aside mid-life, and a supervisor that held the first attempt's
    // path would relaunch a binary that has moved or vanished - today a fresh
    // launchd/systemd-spawned supervisor re-resolves, and the loop has to keep
    // that property.
    let target: HostStartTarget;
    // Its failure decides nothing: the resolution and the admission below judge
    // whatever install there is.
    await deps
      .restoreInstallOfCutOffUpdate(opts.environment, logger)
      .catch((cause: unknown) =>
        logger.warn("Could not check the install an update was replacing", {
          environment: opts.environment,
          error: errorFromUnknown(cause).message,
        }),
      );
    try {
      target = await resolveHostStartTarget(opts, deps);
    } catch (err) {
      // Usually transient - mid-swap, or a still-settling install - so it
      // costs an attempt from the budget and retries.
      //
      // The first attempt retries only when nothing is waiting on the answer
      // (`serviceStarted`). A person or Desktop running `traycer host start`
      // against a genuinely broken install must still get the error now rather
      // than after the full ladder; a Scheduled Task action that exits here
      // instead leaves the machine hostless until the next logon, which is the
      // exact failure this loop exists to end.
      if (!isFirstAttempt || serviceStarted) {
        // Evidence first: a relaunch that could not resolve its target used to
        // retry silently, leaving `host.log` with a `starting` marker for an
        // attempt that never spawned and nothing to say why. int #4839 reads
        // exactly these markers to explain a failed start.
        await writeMarkerBestEffort(
          deps,
          logger,
          opts.environment,
          "failed-to-spawn",
          markerFields(
            attemptId,
            supervisorPid,
            {
              shell: undefined,
              args: undefined,
              bundle: undefined,
              exitCode: undefined,
              signal: undefined,
              error:
                err instanceof CliError
                  ? `${err.code}: ${err.message}`
                  : errorFromUnknown(err).message,
            },
            null,
          ),
        );
        const decision = await decideRelaunch({
          deps,
          logger,
          environment: opts.environment,
          reason: "target-resolution-failed",
          consecutiveRelaunches,
          isShuttingDown: () => shuttingDown,
          shutdownReason: resolveShutdownReason,
          servedStopIntentAtStartup,
          shutdownRequested,
        });
        if (decision.kind === "relaunch") {
          consecutiveRelaunches = decision.consecutiveRelaunches;
          continue;
        }
        // A stop outranks the error that happened to be in flight when it
        // arrived. Reporting 69 here would be launchd's cue to start another
        // supervisor, which would resume this very retry - see
        // `RelaunchStopCause`.
        if (decision.cause === "stop-requested") return exitSupervisor(0);
        if (decision.cause === "restart-requested")
          return exitSupervisor(RESTART_OWED_EXIT_CODE);
        return exitSupervisor(err instanceof CliError ? err.exitCode : 1);
      }
      if (err instanceof CliError) {
        logger.warn("Host supervisor target resolution failed", {
          environment: opts.environment,
          code: err.code,
          exitCode: err.exitCode,
          attemptId,
        });
        const detailLine = JSON.stringify({
          code: err.code,
          message: err.message,
          details: err.details,
        });
        await writeMarkerBestEffort(
          deps,
          logger,
          opts.environment,
          "failed-to-spawn",
          markerFields(
            attemptId,
            supervisorPid,
            {
              shell: undefined,
              args: undefined,
              bundle: undefined,
              exitCode: undefined,
              signal: undefined,
              error: `${err.code}: ${err.message}`,
            },
            null,
          ),
        );
        await writeProbeTerminalIfAttested({
          context: attemptProbeContext,
          attemptId,
          supervisorPid,
          reason: `target-resolution-${err.code}`,
          deps,
          environment: opts.environment,
        });
        deps.onError(`traycer host start: ${err.code}: ${err.message}`);
        deps.onError(detailLine);
        return exitSupervisor(err.exitCode);
      }
      logger.error(
        "Host supervisor target resolution threw unexpectedly",
        { environment: opts.environment, exitCode: 1 },
        errorFromUnknown(err),
      );
      await writeProbeTerminalIfAttested({
        context: attemptProbeContext,
        attemptId,
        supervisorPid,
        reason: "target-resolution-unexpected",
        deps,
        environment: opts.environment,
      });
      // Leaving by `throw` is still leaving. A caller that catches this keeps
      // a stale handler set, and every stale handler goes on mutating the
      // `shuttingDown` of the run that installed it. The same goes for the
      // lifecycle records and an unspent grant (see `exitSupervisor`).
      await releaseLifecycleResources("all");
      releaseShutdownHandlers();
      throw err;
    }

    logger.info("Host supervisor target resolved", {
      environment: opts.environment,
      msSinceStart: Math.round(performance.now()),
      version: target.record.version,
      argCount: target.args.length,
      hasCwdOverride: opts.cwd !== null,
    });

    // Per-attempt setup, guarded as a UNIT.
    //
    // Every await below can fail for reasons that say nothing about whether the
    // host can run: `readEnvOverrides` and `rotateLog` touch files another
    // process may hold open, and `openLogFd` is an `fs.open` a Windows scanner
    // or a momentary EACCES can refuse. Awaited unguarded, any of them rejected
    // straight out of the relaunch loop; the entrypoint turned that into exit 1,
    // and exit 1 is what the Scheduled Task does NOT answer with a fresh
    // supervisor. A transient filesystem error could leave the machine hostless
    // - the outcome this loop exists to prevent.
    //
    // These are not diagnostics, so the best-effort treatment the marker writes
    // get would be wrong here: the attempt genuinely cannot proceed without
    // them. What they need is the policy target resolution and spawn already
    // have - spend an attempt from the bounded budget and retry, while a first
    // attempt with someone waiting on the answer still reports immediately.
    let env: NodeJS.ProcessEnv;
    let crashReportsDirPath: string;
    let preexistingReportNames: Set<string>;
    let logFd: number;
    try {
      const envOverrides = await deps.readEnvOverrides();
      logger.debug("Host supervisor loaded env overrides", {
        environment: opts.environment,
        overrideCount: Object.keys(envOverrides).length,
      });
      env = stripGitHubReleaseCredentialsFromEnv(
        {
          ...applyEnvOverrides(process.env, envOverrides),
          TERM_PROGRAM: "traycer",
        },
        process.platform,
        // Widened for staging builds ONLY, and the asymmetry is deliberate.
        // A staging build downloads its host from a private repository and
        // will authenticate that with `gh auth token`, which sources GH_TOKEN
        // / GITHUB_TOKEN - on that build they ARE the release credential, and
        // this boundary exists so release credentials do not reach the host or
        // the providers it spawns. A production build never takes that path
        // (its release repo is public and the token is empty), so there the
        // same two variables are just the user's own environment, and a host
        // that quietly dropped them would break `gh` for every agent it runs.
        config.environment === "staging"
          ? "traycer-and-gh-cli-tokens"
          : "traycer-token-only",
      );
      // Cap the host's V8 young generation at creation time on EVERY platform.
      // This is the single cross-platform host launch path, so applying it here
      // gives Linux (systemd) and Windows (schtasks, which cannot set env vars in
      // its task XML) the same cap macOS gets from its LaunchAgent plist. The helper
      // dedups when the inherited env already carries it (the macOS plist case).
      env.NODE_OPTIONS = withHostNodeOptions(env.NODE_OPTIONS);
      // The platform's allocator setting for the host process: libmalloc's
      // cache of freed large blocks off on macOS, glibc's arena maximum on
      // Linux. Like the V8 cap above each is read at creation; see the module
      // for the measurements, what each costs, and why the host drops both
      // from its own env.
      applyHostAllocatorEnv(env, process.platform);
      // The host resolves its slot from its own `config.environment` (baked
      // per build) - the supervisor passes no environment arg or env. It also
      // computes its own CLI bin dir (`~/.traycer/cli[/<slot>]/bin`, where the
      // bundled `traycer` is symlinked) and puts it on PATH, so no `traycer` path
      // needs to be handed down here.

      // Bound the log before anything appends to this run. Nothing truncates
      // `host.log` - every writer appends - so a start is the only safe moment to
      // roll it: the fd opened below lives for the child's whole lifetime and would
      // follow the file across a rename, splitting one session across two files.
      // Under the cap this is a no-op, so consecutive starts still share one log.
      const rotation = await deps.rotateLog(opts.environment);
      logger.debug("Host supervisor checked log rotation", {
        environment: opts.environment,
        rotation,
      });

      // The report directory is prepared in the admitted callback below,
      // together with the fresh install-record read that chooses the child's
      // cwd. Preparing it here would mutate an old slot before the contender
      // can reject an active/parked attempt that has already selected newer
      // bytes.
      crashReportsDirPath = crashReportsDirFor(target.cwd);
      preexistingReportNames = new Set();

      await writeMarkerBestEffort(
        deps,
        logger,
        opts.environment,
        "starting",
        markerFields(
          attemptId,
          supervisorPid,
          {
            shell: undefined,
            args: target.args,
            bundle: target.executable,
            exitCode: undefined,
            signal: undefined,
            error: undefined,
          },
          null,
        ),
      );

      logFd = await deps.openLogFd(opts.environment);
    } catch (err) {
      const failure = errorFromUnknown(err);
      logger.warn("Host supervisor attempt setup failed", {
        environment: opts.environment,
        attemptId,
        errorName: failure.name,
        errorMessage: failure.message,
      });
      // Evidence first, for the same reason the target-resolution path writes
      // one: this attempt may already have written `starting`, and
      // `spawn-evidence.ts` pairs that against a terminal marker. An attempt
      // that died in setup must not read as one still in progress.
      await writeMarkerBestEffort(
        deps,
        logger,
        opts.environment,
        "failed-to-spawn",
        markerFields(
          attemptId,
          supervisorPid,
          {
            shell: undefined,
            args: undefined,
            bundle: target.executable,
            exitCode: undefined,
            signal: undefined,
            error:
              err instanceof CliError
                ? `${err.code}: ${err.message}`
                : failure.message,
          },
          null,
        ),
      );
      if (!isFirstAttempt || serviceStarted) {
        const decision = await decideRelaunch({
          deps,
          logger,
          environment: opts.environment,
          reason: "attempt-setup-failed",
          consecutiveRelaunches,
          isShuttingDown: () => shuttingDown,
          shutdownReason: resolveShutdownReason,
          servedStopIntentAtStartup,
          shutdownRequested,
        });
        if (decision.kind === "relaunch") {
          consecutiveRelaunches = decision.consecutiveRelaunches;
          continue;
        }
        // See `RelaunchStopCause`: a nonzero code here would be read as a crash
        // and answered with a fresh supervisor, undoing the stop just honoured.
        if (decision.cause === "stop-requested") return exitSupervisor(0);
        if (decision.cause === "restart-requested")
          return exitSupervisor(RESTART_OWED_EXIT_CODE);
        return exitSupervisor(err instanceof CliError ? err.exitCode : 1);
      }
      // First attempt with someone waiting: report now rather than after the
      // full ladder, and settle any probe that was attested against it.
      await writeProbeTerminalIfAttested({
        context: attemptProbeContext,
        attemptId,
        supervisorPid,
        reason: "attempt-setup-failed",
        deps,
        environment: opts.environment,
      });
      deps.onError(
        err instanceof CliError
          ? `traycer host start: ${err.code}: ${err.message}`
          : `traycer host start: ${failure.message}`,
      );
      return exitSupervisor(err instanceof CliError ? err.exitCode : 1);
    }
    // `--layer0-status-fd` is the AUTHORIZATION for the framed Layer-0 status
    // transport, not a hint about it: the host writes a status frame only when
    // this supervisor names the descriptor, and is a hard no-op otherwise. It
    // is therefore passed if and only if the `stdio` vector below actually
    // opens the pipe - which every attempt now does, probed or not, because
    // the clean-exit branch needs the child's own verdict to tell a host that
    // stood down from one that yielded to a dying incumbent. Naming a
    // descriptor that is not opened would re-create the defect the flag
    // exists to close - the host used to sniff fd 3's type, and Node's own
    // IPC channel is a Unix-domain socket on fd 3, so unrelated IPC received
    // raw frames. Version skew is safe both ways: an N-1 host scans argv and
    // ignores the unknown flag, and the read then settles when the pipe
    // closes with the child.
    // The install record is re-read and the OS invocation is derived inside
    // the attempt-admission callback below. A check outside that callback
    // would let an active/parked attempt swap `install.json` between this
    // supervisor's initial diagnostic read and its eventual spawn.

    // Last look before committing to a child. BOTH halves of the
    // deliberate-stop guard are asked here, on EVERY attempt including the
    // first, because the two platforms deliver a stop by different channels
    // and this is the only point that dominates all of them.
    //
    // POSIX (`shuttingDown`): registering the signal handlers up front (once,
    // for the loop's whole life) SUPPRESSES Node's default "die on SIGTERM"
    // behaviour, which the single-shot supervisor used to rely on - it
    // installed its handler only after spawning, so a signal during setup
    // simply killed the process.
    //
    // Windows (stop intent): `schtasks /End` never signals this process at
    // all, so `shuttingDown` is ALWAYS false there. A latch-only check would
    // therefore be inert on the single platform this whole feature exists for.
    // `decideRelaunch` reads intent around the backoff, but per-attempt setup
    // is a chain of awaits AFTER that read - incumbent probe, target
    // resolution, env overrides, log rotation, crash-report pruning, marker
    // write, fd open - and `host stop` can complete inside it, having found no
    // child to kill because none exists yet.
    //
    // The intent read is sequenced BEFORE the latch, and that order is the
    // guard, not a style choice. `||` short-circuits, so asking `shuttingDown`
    // first would capture it as of BEFORE this await. A POSIX stop arriving
    // DURING the read - `launchctl bootout`, `systemctl stop`, or a CLI stop
    // whose best-effort intent write failed, i.e. every case with no file to
    // find - latches `shuttingDown` while `currentChild` is still null, so the
    // handler forwards the signal to nothing. A false intent answer then let
    // the spawn proceed, and the post-spawn guard could not catch it either:
    // that one is gated on `!shuttingDown`, which is true by then. The result
    // was a child created after a stop, never signalled, still serving.
    // Reading the latch AFTER the await is what closes it.
    //
    // This guard used to add "and from here to `currentChild = child` is
    // unbroken synchronous code, so no signal can land in between". Q13
    // falsified that in the same change that introduced it: the admission
    // wait now sits between this read and the spawn, and it is bounded at
    // `SUPERVISOR_ADMISSION_WAIT_MS` - a minute of real time in which a stop
    // can arrive. What holds the window shut is the second read inside the
    // admission callback, immediately before `spawn()`; this one only decides
    // whether to enter the wait at all. Keep them in step: a check added here
    // and not there covers the smaller half of the gap.
    // The REASON, not a boolean: it decides this branch's exit code below,
    // and `hasStopIntent` is bound to `actionableStopIntentReason` precisely
    // so one read answers both questions (its docblock: "a boolean followed
    // by a second read for the reason could straddle a record that changed in
    // between, and decide the refusal from one stop and the exit code from
    // another"). Reducing it here re-opened that in a single expression.
    const stopAnnounced = await deps.hasStopIntent(
      opts.environment,
      Date.now(),
      servedStopIntentAtStartup,
    );
    if (shuttingDown || stopAnnounced !== null) {
      logger.info("Host supervisor not spawning - a stop was requested", {
        environment: opts.environment,
        attemptId,
        attemptNumber,
        viaSignal: shuttingDown,
        stopReason: stopAnnounced,
      });
      // This attempt already wrote its `starting` marker above. Returning
      // without a terminal one leaves `spawn-evidence.ts` pairing a
      // post-baseline `starting` against nothing, so a cleanly stopped host
      // reads as an attempt still in progress - the same unpaired-marker
      // defect a relaunch that could not resolve its target used to have.
      await writeMarkerBestEffort(
        deps,
        logger,
        opts.environment,
        "failed-to-spawn",
        markerFields(
          attemptId,
          supervisorPid,
          {
            shell: undefined,
            args: undefined,
            bundle: target.executable,
            exitCode: undefined,
            signal: undefined,
            error: "stop requested before spawn",
          },
          null,
        ),
      );
      await deps.closeLogFd(logFd);
      // Same mapping as every other site that exits on an announced stop (the
      // ending path's `standing === "restart"` test, and `decideRelaunch`'s
      // `refused`): `"restart"` is the one reason that PROMISES a comeback, so
      // exiting 0 for it tells the service manager the job finished and, on a
      // CLI-only install, nothing brings the host back if the CLI that
      // promised the restart dies first. `stop`, `uninstall` and - despite its
      // name - `install-swap` all mean "do not bring this back" and keep this
      // branch's 0. This branch reads the record for the signal case too, and
      // so do the settlement sites below (`resolveShutdownReason`): a forwarded
      // POSIX signal is how the record's own writer delivers a restart, so a
      // signal with no record standing is the only case that asks for nothing.
      return exitSupervisor(exitCodeForRequestedStop(stopAnnounced));
    }

    // Captured BEFORE the spawn: a loader-phase crash can write its diagnostic
    // report before any post-spawn statement runs, and the report scan treats
    // this as its lower bound (with additional slack for mtime granularity).
    let childSpawnedAtMs = 0;
    // The same instant on the monotonic clock: the crash telemetry's uptime
    // is a duration, and a wall-clock step between spawn and exit must not
    // turn a host that died at boot into a long run or a negative one.
    let childSpawnedMonoMs = 0;
    let child: ChildProcess;
    const spawnedWhileAdmitting: { child: ChildProcess | null } = {
      child: null,
    };
    // The child's ending, recorded from the instant of spawn rather than
    // observed by listeners attached later. Between the `spawn()` inside the
    // admission callback and the `childEnding` construction below sit real
    // awaits — the adoption grant's `acknowledgeSpawn()` and
    // `withUpdateContender`'s post-callback capability verification — and
    // child events are emitted once, never replayed. An ENOENT `error`
    // emitted in that window was an uncaught event that took the supervisor
    // down instead of settling as a spawn failure; an early `exit` was
    // emitted into no listener, leaving `await childEnding` pending forever.
    // First evidence wins, mirroring `childFinalized` below.
    let recordedEnding: ChildEnding | null = null;
    let onRecordedEnding: (() => void) | null = null;
    const recordEnding = (value: ChildEnding): void => {
      if (recordedEnding !== null) return;
      recordedEnding = value;
      onRecordedEnding?.();
    };
    // The host's error output, collected from that same instant: when a child
    // exits, Node reads out and DISCARDS every pipe nobody listens to, so a
    // listener attached after admission's awaits would miss everything a host
    // said that died during them.
    //
    // A bounded path-addressed mirror into host.log plus the head+tail capture
    // for the crash marker. Failures are swallowed - a diagnostics write must
    // never take the supervisor down.
    const stderrTee = deps.createStderrTee(opts.environment);
    // Resolves when the stderr stream ends (or errors). `exit` fires when the
    // process dies, NOT when its pipes have drained, so the finalize path waits
    // on THIS (bounded) before writing the marker - otherwise the fatal text can
    // still be unread in the pipe and the capture comes out empty in exactly the
    // abnormal-death case this feature exists for.
    //
    // How it settled is kept in `stderrSettle`, first settle wins: `true` when
    // the pipe ended or closed, `false` when it errored first (a dead pipe may
    // have lost bytes, so the capture is not known to be whole). The crash
    // event's `incomplete` kind reads it when it classifies, NOT when the
    // bounded wait returns: the capture is fed until `disposeAttemptStderr`,
    // so a pipe released after the deadline still completes it.
    const stderrSettle: StderrSettle = { drained: null };
    let resolveStderrEnded: () => void = () => undefined;
    const stderrEnded = new Promise<void>((resolve) => {
      resolveStderrEnded = resolve;
    });
    const settleStderr = (drained: boolean): void => {
      stderrSettle.drained ??= drained;
      resolveStderrEnded();
    };
    // Fresh per admission: the grant this admission rode, or `null`. Set only
    // by `onGranted`, so an admission that consumed a grant and then failed
    // cannot leave a later, unattended attempt described as granted. A holder
    // object for the reason `spawnedWhileAdmitting` is one: it is written from
    // inside the admission callback.
    const granted: {
      value: { readonly origin: HostStartOrigin | null } | null;
    } = { value: null };
    const adoptionHandoff: HostStartAdoptionHandoff = {
      attemptId,
      isRelaunch: !isFirstAttempt,
      consumed: pendingAdoption,
      onGranted: (origin) => {
        granted.value = { origin };
      },
      stopRequested: askedToStop,
    };
    // Spent by this admission whatever its outcome; later attempts consume
    // their own.
    pendingAdoption = null;
    // This attempt's Layer 0 frame, read once at the spawn (below) and shared
    // by the transition probe and the clean-exit branch. "No frame" until a
    // readable status pipe exists - a spawn that never happens, or an
    // injected child without one, answers every consumer with this.
    let layer0FrameRead: Promise<Layer0FrameRead> = Promise.resolve({
      kind: "indeterminate",
      reason: "status-absent",
    });
    try {
      const admission = await deps.admitHostStartSpawn(
        opts,
        async () => {
          // Re-resolve the install record under the outer attempt boundary.
          // This makes every initial, crash, and exit-87 relaunch choose its
          // executable from a state the same contender just admitted.
          target = await resolveHostStartTarget(opts, deps);
          crashReportsDirPath = crashReportsDirFor(target.cwd);
          preexistingReportNames = new Set(
            await deps.prepareCrashReportsDir(crashReportsDirPath),
          );
          // The status fd is named only for a DIRECT child. The `.cmd`
          // wrapper path below goes through `cmd.exe`, which does not forward
          // the CRT descriptor table that makes `stdio[3]` fd 3 in the host,
          // so a host started that way would write its frame to whatever its
          // own fd 3 happens to be. The pipe is still opened (one `stdio`
          // shape for every spawn); unnamed, it simply closes with the child.
          const hostArgs = [
            ...target.args,
            "--layer0-attempt-id",
            attemptId,
            ...(spawnsThroughCommandWrapper(target.executable)
              ? []
              : ["--layer0-status-fd", String(LAYER0_STATUS_FD)]),
          ] as const;
          // The `make dev-desktop` host runtime is a `.cmd` wrapper. Resolve
          // it only after the admitted install-record re-read so a Windows
          // path with spaces and a just-promoted target stay one invocation.
          const launch = resolveSpawnInvocation(target.executable, hostArgs);
          // The stop window the pre-spawn guard cannot see. That guard runs
          // BEFORE `admitHostStartSpawn`, whose wait is bounded at
          // `SUPERVISOR_ADMISSION_WAIT_MS` (`host/update-budget.ts`) - so
          // between the two sits up to a minute in which `host stop` writes
          // its intent, scans for a host, finds no child to kill because this
          // one does not exist yet, and returns successfully. The host then
          // comes up after a stop that reported success, and nothing is
          // watching: the stopper has already returned.
          //
          // Read here rather than after admission returns, and this is the
          // whole point of the placement - the next statement is `spawn()`,
          // so no child is created. The post-admission ownership branch below
          // can only kill one that already exists.
          //
          // The latch is read the same way and for the same reason as in the
          // pre-spawn guard: a forwarded POSIX signal writes no file, so an
          // intent read alone would miss `launchctl bootout` and `systemctl
          // stop` entirely.
          const stopped = await askedToStop();
          if (stopped !== null) {
            throw new StopAnnouncedDuringAdmission(stopped.reason);
          }
          childSpawnedAtMs = Date.now();
          childSpawnedMonoMs = performance.now();
          spawnedWhileAdmitting.child = deps.spawn(
            launch.command,
            launch.args,
            {
              cwd: target.cwd,
              env,
              // stdout on the log fd, stderr piped for the crash tail, and
              // the Layer 0 status pipe at `LAYER0_STATUS_FD` on EVERY
              // attempt (see `hostArgs` above).
              stdio: ["ignore", logFd, "pipe", "pipe"],
              windowsHide: process.platform === "win32",
              ...(launch.windowsVerbatimArguments
                ? { windowsVerbatimArguments: true }
                : {}),
            },
          );
          // Attached SYNCHRONOUSLY, before this callback returns into
          // admission's remaining awaits — see `recordEnding`'s doc for what an
          // ending emitted during those awaits used to do.
          spawnedWhileAdmitting.child.once("error", (cause: Error) =>
            recordEnding({ kind: "spawn-error", cause }),
          );
          spawnedWhileAdmitting.child.once("exit", (code, signal) =>
            recordEnding({ kind: "exit", code, signal }),
          );
          // For the lifecycle teardown, from this instant rather than from
          // `currentChild` (see `ownedChild`).
          ownedChild = trackOwnedHostChild(spawnedWhileAdmitting.child);
          // Absent on injected test doubles as well as on a null pipe.
          const stderr = spawnedWhileAdmitting.child.stderr ?? null;
          if (stderr === null) {
            settleStderr(true);
          } else {
            stderr.on("data", (chunk: Buffer) => {
              stderrTee.append(chunk);
            });
            // MANDATORY, not defensive: the stream is a live `Readable` this
            // process owns, and Node rethrows an unhandled stream `error` as an
            // uncaught exception. A read error on this pipe (EIO, or EPIPE after
            // an abnormal child death - i.e. precisely the crash case) would
            // kill the supervisor BEFORE it writes the terminal marker Desktop
            // reads. Swallow it and settle the wait: whatever bytes arrived are
            // still worth recording, and `error` may arrive instead of `end`.
            stderr.on("error", () => settleStderr(false));
            stderr.on("end", () => settleStderr(true));
            stderr.on("close", () => settleStderr(true));
          }
          // The Layer 0 status pipe (fd 3) is one more separate emitter with
          // the same unhandled-`error`-is-a-crash semantics. Inert rather than
          // recorded: an errored pipe simply never yields a frame, and the
          // read below is bounded, so every consumer degrades to "no frame"
          // on its own.
          //
          // Read ONCE, here, at the spawn. The frame is a single
          // length-prefixed record and the pipe buffers nothing a second
          // reader could re-read, so the transition probe and the clean-exit
          // branch share this one promise rather than each attaching a
          // reader. Started synchronously with the spawn so that a child
          // which writes and exits before admission's remaining awaits
          // return still has its frame collected rather than lost to a
          // listener attached after the pipe closed.
          // `Array.isArray` first: injected test doubles are partial
          // `ChildProcess` shapes without a `stdio` array, and the type cannot
          // see that.
          const stdioStreams = spawnedWhileAdmitting.child.stdio;
          const layer0Status = Array.isArray(stdioStreams)
            ? stdioStreams[LAYER0_STATUS_FD]
            : undefined;
          if (isReadable(layer0Status)) {
            attemptStatusPipe.current = layer0Status;
            layer0Status.on("error", () => undefined);
            layer0FrameRead = deps.readLayer0Frame(
              layer0Status,
              LAYER0_FRAME_WAIT_MS,
            );
            // Marked handled for the same reason `probeObservation` is below:
            // a consumer awaits this inside its own guard, but only once it
            // runs, and a rejection before then must not take the supervisor
            // down. `.catch()` returns a new promise, so the consumers still
            // observe the failure.
            void layer0FrameRead.catch(() => undefined);
          }
          return spawnedWhileAdmitting.child;
        },
        (standing) => {
          // The record is left EXACTLY as found - a supervisor holds no
          // capability that could advance, terminalize or complete one - so this
          // line is the only trace that the host came up beside an unfinished
          // update. `leftForRecovery` says so in the payload rather than only in
          // this comment, because the reader who needs it is a person reading
          // `cli.log` after an outage, not a person reading this file.
          logger.info(
            "Host supervisor relaunched beside a durable update attempt",
            {
              environment: opts.environment,
              attemptId: standing.attemptId,
              phase: standing.phase,
              execution: standing.execution,
              continuation: standing.continuation,
              targetVersion: standing.targetVersion,
              leftForRecovery: true,
            },
          );
        },
        adoptionHandoff,
      );
      if (admission.kind !== "ran") {
        // `withUpdateContender` performs a post-callback ownership check. If
        // it detects a loss after `spawn()` synchronously returned, terminate
        // that unadmitted child rather than letting it serve bytes selected
        // from a record we can no longer prove authority over.
        try {
          spawnedWhileAdmitting.child?.kill("SIGTERM");
        } catch {
          // The child may already have failed; the terminal marker below still
          // makes this supervisor's refusal visible.
        }
        const reason = describeHostStartAdmission(admission);
        logger.warn("Host supervisor refused an unadmitted spawn", {
          environment: opts.environment,
          attemptId,
          reason,
        });
        await writeMarkerBestEffort(
          deps,
          logger,
          opts.environment,
          "failed-to-spawn",
          markerFields(
            attemptId,
            supervisorPid,
            {
              shell: undefined,
              args: undefined,
              bundle: target.executable,
              exitCode: undefined,
              signal: undefined,
              error: reason,
            },
            null,
          ),
        );
        await deps.closeLogFd(logFd);
        // A SERVICE launch refused as `busy` is the one arm here that must not
        // exit 0, and the reason is entirely about who is listening.
        //
        // `host download` holds the update-attempt execution segment across its
        // whole transfer (documented in CONTENDER_INVENTORY.md; the inner
        // cli-lock is already narrow). If the host child crashes during that
        // window, the supervisor's relaunch waits `SUPERVISOR_ADMISSION_WAIT_MS`
        // and is refused `busy` if the transfer outlasts it - mutual exclusion
        // on the attempt lock is unconditional on admission, decided before
        // `dispositionFor` is ever consulted. Exiting
        // 0 then tells the service manager the job finished successfully, and
        // the shipped LaunchAgent sets `KeepAlive.SuccessfulExit = false`
        // (inject-host-launch-agent.cjs), which means launchd relaunches on a
        // NON-zero exit and deliberately does not on a clean one. So a clean
        // exit here is not "we gave up politely" - it is the host staying down
        // with nothing left to bring it back, because `host download` only
        // promotes staged bytes and never restarts the service.
        //
        // Scoped to exactly this branch on purpose. `serviceStarted` (not a
        // bare `serviceLabel` test - see its derivation) names the case with no
        // caller listening; an interactive or Desktop-driven start keeps exit 0
        // because its caller sees the refusal and can decide for itself. And
        // only `busy` retries: `held-in-process`, `nonterminal-attempt`,
        // `record-fail-closed` and `lock-not-live` are all states a relaunch
        // cannot clear, so retrying them would be a crash-loop, not a recovery.
        // `nonterminal-attempt` keeps that classification because a relaunch
        // genuinely cannot clear the records that still reach here, and
        // admitting one mid-`applying` would run half-placed bytes.
        //
        // The interrupted-ACTIVE records that used to reach it no longer do.
        // `restarting`, `verifying` and the `preparing`/`activate` a recovery
        // resume normalizes to are admitted upstream, because for those a
        // supervisor start IS the record's own next act - the same reasoning
        // that admits the two parked shapes, applied one phase over. That
        // matters most exactly where it used to fail worst: such a record is
        // otherwise cleared only by `recoverInterruptedAttempt` on the `host
        // update` claim path, and the reconciler that would trigger one lives
        // inside the host this refusal kept down.
        //
        // So this bounds the outage to the transfer's length for the `busy`
        // case (`ThrottleInterval: 10` in the same plist paces the retries),
        // and removes it for the parked shapes and for the interrupted ones
        // whose next act is the start. What remains is `applying` and the
        // pre-placement phases of this boot, where a relaunch is not a
        // continuation of anything and refusing is the correct answer rather
        // than a residue.
        const retryableServiceRefusal =
          serviceStarted && admission.kind === "busy";
        if (retryableServiceRefusal) {
          // INFO, not WARN. This is a routine, expected, self-healing
          // condition: a supervisor arrived while an update segment held the
          // attempt lock, and the exit code is how it hands itself back to the
          // manager to try again. Nothing is wrong and nobody needs to act.
          //
          // The cadence this used to have is what made the level wrong. Under
          // `waitMs: 0` a single healthy update produced roughly a dozen of
          // these - one per `RestartSec` for the length of the segment - and a
          // dozen WARN lines per update is a support-report problem on its
          // own. The wait removed the volume rather than the line: a
          // supervisor now sits out the segment and is refused only if the
          // segment outlasts `SUPERVISOR_ADMISSION_WAIT_MS`, so an ordinary
          // update logs none of these at all and a slow download logs about
          // one a minute.
          //
          // Deliberately NOT deduplicated to DEBUG after the first line per
          // attempt id. Each refusal is a separate short-lived process that
          // logs once and exits, so "first for this attempt" is not
          // in-process state - it would need a cross-process marker written on
          // an error path purely to decide a log level, and the bootstrap
          // markers cannot carry it (see the incumbent-decline comment above:
          // their phases all describe a spawn attempt, and this is a refusal).
          // Once the storm is gone the tier is not worth that.
          //
          // Keyed by attempt id and environment, and the `busy` reason string
          // is a fixed literal - no account, user, or install identifiers
          // reach an INFO+ line here.
          logger.info(
            "Host supervisor exiting non-zero so the service manager retries",
            { environment: opts.environment, attemptId, reason },
          );
        }
        return exitSupervisor(
          retryableServiceRefusal ? SERVICE_RELAUNCH_BUSY_EXIT_CODE : 0,
        );
      }
      child = admission.result;
      logger.info("Host supervisor spawned the host", {
        environment: opts.environment,
        attemptId,
        attemptNumber,
        msSinceStart: Math.round(childSpawnedMonoMs),
      });
    } catch (cause) {
      // FIRST, ahead of the `CliError` arm: a stop that landed during the
      // admission wait is not a spawn failure. It is the answer this
      // supervisor was asked for, it wrote nothing, and it carries its own
      // exit code - so it must not reach the relaunch decision the
      // target-resolution arm makes, which would treat it as a failure with
      // budget left and start the whole attempt again.
      if (cause instanceof StopAnnouncedDuringAdmission) {
        logger.info(
          "Host supervisor not spawning - a stop landed during admission",
          {
            environment: opts.environment,
            attemptId,
            attemptNumber,
            viaSignal: shuttingDown,
            stopReason: cause.reason,
          },
        );
        // Same unpaired-marker obligation as the pre-spawn guard: this
        // attempt's `starting` marker is already on disk, and returning
        // without a terminal one leaves `spawn-evidence.ts` reading a cleanly
        // stopped host as an attempt still in progress.
        await writeMarkerBestEffort(
          deps,
          logger,
          opts.environment,
          "failed-to-spawn",
          markerFields(
            attemptId,
            supervisorPid,
            {
              shell: undefined,
              args: undefined,
              bundle: target.executable,
              exitCode: undefined,
              signal: undefined,
              error: "stop requested during admission",
            },
            null,
          ),
        );
        await deps.closeLogFd(logFd);
        return exitSupervisor(exitCodeForRequestedStop(cause.reason));
      }
      // The fresh record resolution happens inside admission. Preserve the
      // supervisor's existing target-resolution contract if it fails there:
      // a missing/invalid record is not a generic OS spawn failure, and its
      // durable marker must retain the actionable CLI code.
      if (cause instanceof CliError) {
        await writeMarkerBestEffort(
          deps,
          logger,
          opts.environment,
          "failed-to-spawn",
          markerFields(
            attemptId,
            supervisorPid,
            {
              shell: undefined,
              args: undefined,
              bundle: target.executable,
              exitCode: undefined,
              signal: undefined,
              error: `${cause.code}: ${cause.message}`,
            },
            null,
          ),
        );
        await deps.closeLogFd(logFd);
        if (!isFirstAttempt || serviceStarted) {
          const decision = await decideRelaunch({
            deps,
            logger,
            environment: opts.environment,
            reason: "target-resolution-failed-after-admission",
            consecutiveRelaunches,
            isShuttingDown: () => shuttingDown,
            shutdownReason: resolveShutdownReason,
            servedStopIntentAtStartup,
            shutdownRequested,
          });
          if (decision.kind === "relaunch") {
            consecutiveRelaunches = decision.consecutiveRelaunches;
            continue;
          }
          if (decision.cause === "stop-requested") return exitSupervisor(0);
          if (decision.cause === "restart-requested")
            return exitSupervisor(RESTART_OWED_EXIT_CODE);
        }
        await writeProbeTerminalIfAttested({
          context: attemptProbeContext,
          attemptId,
          supervisorPid,
          reason: `target-resolution-${cause.code}-after-admission`,
          deps,
          environment: opts.environment,
        });
        deps.onError(`traycer host start: ${cause.code}: ${cause.message}`);
        return exitSupervisor(cause.exitCode);
      }
      const message = cause instanceof Error ? cause.message : String(cause);
      await writeMarkerBestEffort(
        deps,
        logger,
        opts.environment,
        "failed-to-spawn",
        markerFields(
          attemptId,
          supervisorPid,
          {
            shell: undefined,
            args: undefined,
            bundle: target.executable,
            exitCode: undefined,
            signal: undefined,
            error: message,
          },
          null,
        ),
      );
      await writeProbeTerminalIfAttested({
        context: attemptProbeContext,
        attemptId,
        supervisorPid,
        reason: "host-spawn-failed",
        deps,
        environment: opts.environment,
      });
      deps.onError(
        `traycer host start: ${CLI_ERROR_CODES.HOST_SPAWN_FAILED}: ${message}`,
      );
      await deps.closeLogFd(logFd);
      if (
        cause instanceof ServiceAdoptionNonceRequired &&
        serviceStarted &&
        isFirstAttempt &&
        !recordsPublished &&
        ownedChild === null &&
        (deps.lifecycle.teardown.platform !== "win32" ||
          ("launcherRetry" in opts && opts.launcherRetry === true))
      ) {
        const stop = await askedToStop();
        if (stop !== null) {
          const reason = stop.reason ?? (await resolveShutdownReason());
          return exitSupervisor(exitCodeForRequestedStop(reason));
        }
        logger.error(
          "Host supervisor spawn failed",
          {
            environment: opts.environment,
            exitCode: SERVICE_ADOPTION_NONCE_REQUIRED_EXIT_CODE,
          },
          errorFromUnknown(cause),
        );
        return exitSupervisor(SERVICE_ADOPTION_NONCE_REQUIRED_EXIT_CODE);
      }
      logger.error(
        "Host supervisor spawn failed",
        { environment: opts.environment, exitCode: 66 },
        errorFromUnknown(cause),
      );
      // Identical policy to the ASYNCHRONOUS spawn failure below - whether
      // `spawn()` throws or reports through the `error` event is a platform
      // detail, not a difference in what the machine needs. Leaving the two
      // paths to disagree is how a transient EBUSY mid-swap could still exit a
      // supervisor that had budget left and nothing else watching.
      //
      // "Nothing else watching" is exactly what `serviceStarted` names, which
      // is why it also lifts the first-attempt exception here: gating on
      // attempt number alone reintroduced the same hole one attempt earlier.
      if (!isFirstAttempt || serviceStarted) {
        const decision = await decideRelaunch({
          deps,
          logger,
          environment: opts.environment,
          reason: "spawn-threw",
          consecutiveRelaunches,
          isShuttingDown: () => shuttingDown,
          shutdownReason: resolveShutdownReason,
          servedStopIntentAtStartup,
          shutdownRequested,
        });
        if (decision.kind === "relaunch") {
          consecutiveRelaunches = decision.consecutiveRelaunches;
          continue;
        }
        // See `RelaunchStopCause`: 66 would be read as a crash and answered
        // with a fresh supervisor, undoing the stop this branch just honoured.
        if (decision.cause === "stop-requested") return exitSupervisor(0);
        if (decision.cause === "restart-requested")
          return exitSupervisor(RESTART_OWED_EXIT_CODE);
      }
      return exitSupervisor(66);
    }

    const probeObservation =
      attemptProbeContext === null
        ? null
        : observeProbeStatus({
            frameRead: layer0FrameRead,
            context: attemptProbeContext,
            attemptId,
            supervisorPid,
            deps,
            environment: opts.environment,
          });
    // `persistChildExit` awaits this inside a try/catch, but ONLY on the `exit`
    // path. If the child fails asynchronously (`child.once("error", …)`, e.g.
    // ENOENT) or simply never exits, nothing is ever attached - so a rejected
    // `writeProbeMarker` (disk full, EACCES on the marker path) surfaces as an
    // unhandled rejection and can take the supervisor down. Killing the
    // supervisor because a diagnostic marker could not be written is a strictly
    // worse outcome than not writing it.
    //
    // Marking it handled here rather than replacing the promise: `.catch()`
    // returns a NEW promise and leaves `probeObservation` itself rejected but
    // acknowledged, so `persistChildExit` still observes the failure and still
    // logs it with its own context. Swallowing it into a resolved
    // `{ marker: null }` would trade the crash for silence.
    void probeObservation?.catch(() => undefined);

    // `spawn()` may report a failure asynchronously (notably ENOENT on some
    // platforms).  It is an EventEmitter error, not an exception from spawn,
    // so it needs the same terminal evidence path as a synchronous failure.
    // Guard both listeners: some child implementations subsequently emit exit.
    // The attempt's ending, AWAITED rather than fired-and-forgotten: the loop
    // cannot decide whether to bring the host back without knowing how it
    // died. `childFinalized` still guards the two listeners against
    // double-settling - it is now per-attempt state, which is what makes it
    // genuinely reusable rather than a one-shot latch on a process that was
    // about to exit anyway.
    currentChild = child;
    let childFinalized = false;
    // Constructed SYNCHRONOUSLY, and fed by `recordEnding` — whose listeners
    // were attached inside the admission callback, at the spawn itself —
    // rather than by listeners of its own. The recorder is what closes the
    // admission-await window; this promise only has to consume an ending
    // that may already have been recorded (the reconcile call below) or may
    // arrive later (the callback assignment).
    const childEnding = new Promise<ChildEnding>((resolve) => {
      const settle = (value: ChildEnding): void => {
        if (childFinalized) return;
        childFinalized = true;
        resolve(value);
      };
      onRecordedEnding = () => {
        if (recordedEnding !== null) settle(recordedEnding);
      };
      if (recordedEnding !== null) settle(recordedEnding);
    });

    // The run is admitted: publish `supervisor.json` and the run state once
    // per supervisor, from the admission that first ran.
    if (!recordsPublished) {
      // Latched BEFORE the write, and whatever the write's outcome: a
      // publish that failed halfway may still have landed one of the two
      // files, and every exit path must remove what is ours (the removal is
      // pid-guarded and tolerates an absent file).
      recordsPublished = true;
      // `serviceLabel`, not `serviceStarted`: a label-derived probe is a
      // service launch too - it only must not RETRY (`serviceStarted` above)
      // - and recording it `foreground` made the relaunch wait ignore it, a
      // stop read it as a terminal run, and a 77 successor not inherit.
      const admittedAs: SupervisorRunAdmission =
        granted.value !== null
          ? "granted"
          : serviceLabel !== null
            ? "unattended"
            : "foreground";
      const published = await publishSupervisorRecords({
        deps,
        logger,
        environment: opts.environment,
        supervisorPid,
        startedAt: supervisorStartedAt,
        admission: admittedAs,
        origin: granted.value?.origin ?? null,
        presence: lifecyclePresence,
      });
      // Whatever mode is in force now: a Background run must notice a later
      // switch to Linked with no host restart. A
      // terminal-started (`foreground`) run is never adopted: Linked governs
      // the service-run host only.
      observer = startLifecycleObserver({
        environment: opts.environment,
        logger,
        runtime: deps.lifecycle.observer,
        reads: deps.lifecycle,
        nowIso: deps.now,
        pollMs: LIFECYCLE_OBSERVER_POLL_MS,
        graceMs: LIFECYCLE_PRESENCE_CRASH_GRACE_MS,
        admission: admittedAs,
        initial: {
          adopted: published.runState.adopted,
          lastPresence: published.runState.lastPresence,
        },
        republishOwnRecords: async () => {
          await home.lock.ensure();
          await deps.lifecycle.republishRecords(opts.environment);
        },
        publishRunState: (facts) =>
          writeSupervisorRunStateBestEffort({
            deps,
            logger,
            environment: opts.environment,
            records: {
              record: published.record,
              runState: {
                ...published.runState,
                adopted: facts.adopted,
                lastPresence: facts.lastPresence,
                updatedAt: deps.now(),
              },
            },
          }),
        teardown,
        onTeardownComplete: markTeardownComplete,
      });
    }

    // The pre-spawn guard closes the window it can see, but not a CROSS-PROCESS
    // one: `host stop` can write its intent just after that read returned
    // false, scan for a host while this child does not exist yet, find nothing
    // to kill, and return successfully - leaving a host running that the
    // stopper never saw. The stopper cannot fix this from its side, because it
    // has no way to wait for a process that has not been created.
    //
    // So the supervisor closes it from ours: having created the child, ask
    // once more, and undo the spawn if the answer changed. Latching
    // `shuttingDown` is what makes the death that follows read as requested
    // rather than as a crash to be recovered.
    // The REASON is kept, not just the fact: the ending below goes through
    // `decideRelaunch`, which answers a latched shutdown with the exit code
    // the reason owes.
    const racedStop = shuttingDown
      ? null
      : await deps.hasStopIntent(
          opts.environment,
          Date.now(),
          servedStopIntentAtStartup,
        );
    if (racedStop !== null) {
      logger.info("Host supervisor stopping a child a stop raced", {
        environment: opts.environment,
        attemptId,
        childPidKnown: child.pid !== undefined,
        stopReason: racedStop,
      });
      shuttingDown = true;
      shutdownReason = racedStop;
      markShutdownRequested();
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone - the ending below still settles.
      }
      // Bounded, because on THIS path nothing else escalates. On the forwarded
      // path the signaller owns the escalation - a stop job follows up with
      // SIGKILL against the job, and the restart route's `systemctl kill` /
      // `launchctl kill` runs the CLI's own ladder (`platforms/linux.ts`,
      // "The ladder is now OURS"); here the stop announced itself on disk,
      // `host stop` has already returned, and no one is watching this
      // supervisor. A child
      // that never handles SIGTERM would leave `await childEnding` below
      // waiting forever, holding the job slot open while the host it was told
      // to stop keeps serving.
      //
      // The grace is DERIVED, not chosen: a functioning host arms its own
      // force-exit watchdog at `SHUTDOWN_FORCE_EXIT_MS`, so anything shorter
      // would SIGKILL hosts that were about to complete the very shutdown we
      // asked for - destroying a clean exit to save a few seconds. Same
      // reasoning, and the same derivation, as `STOP_EXIT_TIMEOUT_MS`. What is
      // left is the case that watchdog cannot cover: a child that never armed
      // it.
      const escalation = deps.escalateAfter(RACED_STOP_KILL_GRACE_MS, () => {
        logger.warn("Host supervisor escalating a raced stop to SIGKILL", {
          environment: opts.environment,
          attemptId,
          graceMs: RACED_STOP_KILL_GRACE_MS,
        });
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      });
      void childEnding.finally(escalation);
    }

    // Client-side authorization must not delay readiness or supervision.
    if (
      !shuttingDown &&
      child.pid !== undefined &&
      recordedEnding === null &&
      !startObserved &&
      deps.onHostStarted !== null
    ) {
      startObserved = true;
      void Promise.resolve()
        .then(deps.onHostStarted)
        .catch((cause: unknown) => {
          logger.warn(
            "Host credential provisioning threw; the command itself was unaffected",
            {
              kind: "error",
            },
          );
          logger.debug(
            "Host credential provisioning threw; the command itself was unaffected",
            { errorMessage: errorFromUnknown(cause).message },
          );
        });
    }

    // From here on this process only waits, so what the start needed would stay
    // with it for as long as the host runs. After the observer's first tick,
    // the last of the start's own work.
    void observer?.firstTick.then(deps.releaseStartMemory);

    const ending = await childEnding;
    // Stamped HERE, at the child's death, not where uptime is finally compared.
    // Everything between the two is diagnostics - the stderr end wait (2s), the
    // tee flush (1s) and the bounded crash-report scan (2s) - so reading the
    // clock later credits a dead child with up to five seconds it did not run.
    // That is enough to carry a host that died just short of
    // `SUSTAINED_UPTIME_RESET_MS` over the line and reset the budget, which is
    // the governor's own re-arming bug in a narrower window.
    const childEndedAtMs = Date.now();
    const childEndedMonoMs = performance.now();
    currentChild = null;

    if (ending.kind === "spawn-error") {
      await deps.closeLogFd(logFd);
      await persistAsyncChildSpawnFailure({
        cause: ending.cause,
        deps,
        logger,
        environment: opts.environment,
        attemptId,
        supervisorPid,
        bundle: target.executable,
        probeContext: attemptProbeContext,
      });
      // Same reasoning as a failed re-resolve: usually transient, so it spends
      // budget and retries, and a first attempt does so only when nothing is
      // waiting on the answer.
      if (!isFirstAttempt || serviceStarted) {
        const decision = await decideRelaunch({
          deps,
          logger,
          environment: opts.environment,
          reason: "spawn-failed",
          consecutiveRelaunches,
          isShuttingDown: () => shuttingDown,
          shutdownReason: resolveShutdownReason,
          servedStopIntentAtStartup,
          shutdownRequested,
        });
        if (decision.kind === "relaunch") {
          consecutiveRelaunches = decision.consecutiveRelaunches;
          continue;
        }
        // See `RelaunchStopCause`: 66 would be read as a crash and answered
        // with a fresh supervisor, undoing the stop this branch just honoured.
        if (decision.cause === "stop-requested") return exitSupervisor(0);
        if (decision.cause === "restart-requested")
          return exitSupervisor(RESTART_OWED_EXIT_CODE);
      }
      return exitSupervisor(66);
    }

    // The child is gone, so the supervisor's own copy of the log descriptor has
    // no further use. Released HERE rather than at process exit because this
    // process now outlives many attempts: a sustained-uptime reset can extend
    // the loop indefinitely, which would otherwise leak one descriptor per
    // relaunch for the life of the machine.
    await deps.closeLogFd(logFd);

    // `host.restart` is a deliberate process hand-off, not a crash. Its
    // non-zero code tells outer service supervisors to relaunch if this CLI
    // supervisor itself dies, while THIS supervisor replaces its child
    // immediately. Do this before terminal-marker persistence: crash markers
    // are diagnostic evidence and recording one here would make the doctor's
    // recent-crash signal lie about an operator-requested restart.
    if (ending.signal === null && ending.code === RESTART_EXIT_CODE) {
      // This is not crash persistence, but it is still the end of an attempt.
      // In particular, an adapter/grandchild can retain the old stderr pipe
      // after the host exits. Carrying its data listener into the replacement
      // would bleed old bytes into the new attempt's tee and retain one stream
      // graph per requested restart. Finalize the bounded diagnostic resources
      // and one-shot probe without writing crash evidence before relaunching.
      await finalizeIntentionalRestartAttempt({
        code: ending.code,
        signal: ending.signal,
        deps,
        logger,
        environment: opts.environment,
        probeObservation,
        stderrTee,
        stderrEnded,
      });
      disposeAttemptStderr(child.stderr);
      // No crash marker, but still an exit the next host must not mistake for
      // an older one: without this, the replacement reads whatever attempt
      // last wrote the record (an out-of-memory crash days ago, say) as how
      // its predecessor ended.
      recordPreviousExit({
        deps,
        logger,
        environment: opts.environment,
        previousExit: buildPreviousExit({
          attemptId,
          endedAtMs: childEndedAtMs,
          kind: "stopped",
          exitCode: ending.code,
          signal: null,
          report: null,
        }),
      });
      // The relaunch below is the same either way; this only says it followed
      // a teardown that did not finish.
      const forcedShutdown = stderrTee.capture.forcedShutdownLine();
      if (forcedShutdown !== null) {
        logger.warn("Host child did not finish its shutdown", {
          environment: opts.environment,
          exitCode: ending.code,
          attemptId,
          forcedShutdown,
        });
      }
      // Same forgiveness rule the abnormal path applies below, and it has to be
      // applied HERE too because this branch never reaches it. A host that
      // consumed part of the budget, then ran past `SUSTAINED_UPTIME_RESET_MS`,
      // then was restarted on purpose would otherwise hand its replacement the
      // stale crash history that the sustained run had already earned off - so
      // an operator-requested restart would silently shorten the next real
      // crash allowance. Only real uptime forgives; the restart itself is not a
      // crash and neither consumes nor forgives anything on its own.
      const restartRanForMs = childEndedAtMs - childSpawnedAtMs;
      if (restartRanForMs >= SUSTAINED_UPTIME_RESET_MS) {
        consecutiveRelaunches = 0;
      }
      // The bound this branch would otherwise lack. Exiting with the child's
      // own 87 hands the decision to the service supervisor, which relaunches
      // under ITS throttle - the same shape as the crash budget exiting with
      // the child's code, and the only layer here that can space the attempts.
      if (restartRanForMs >= IMMEDIATE_RESTART_FLOOR_MS) {
        consecutiveImmediateRestarts = 0;
      } else {
        consecutiveImmediateRestarts += 1;
        if (consecutiveImmediateRestarts >= MAX_IMMEDIATE_RESTARTS) {
          logger.error(
            "Host child requested restarts faster than it can start",
            {
              environment: opts.environment,
              attemptId,
              consecutiveImmediateRestarts,
            },
            null,
          );
          return exitSupervisor(RESTART_EXIT_CODE);
        }
      }
      // SHUTDOWN WINS over a requested restart, and this check has to be here
      // because the `continue` below never reaches `decideRelaunch`, which is
      // the only other place that consults the latch.
      //
      // The race is narrow but its consequence is not: a SIGTERM (or a raced
      // stop intent) can land while the child is already exiting 87 for a
      // `host.restart` it accepted moments earlier. Relaunching then starts a
      // replacement that the one-shot signal has already been spent on, so an
      // explicit stop leaves the service running.
      if (shuttingDown) {
        // The same record read `decideRelaunch` settles from: a `restart`
        // intent - raced, or delivered by the signal that latched - still
        // owes the comeback it promised.
        const latchedBy = await resolveShutdownReason();
        logger.info("Ignoring a requested restart during shutdown", {
          environment: opts.environment,
          exitCode: RESTART_EXIT_CODE,
          attemptId,
          stopReason: latchedBy,
        });
        return exitSupervisor(exitCodeForRequestedStop(latchedBy));
      }
      logger.info("Host child requested an intentional restart", {
        environment: opts.environment,
        exitCode: RESTART_EXIT_CODE,
        attemptId,
      });
      continue;
    }

    // Whether this death was ASKED for, read before the marker from the same
    // evidence `decideRelaunch` reads below: the latch, and the stop intent,
    // which `hasStopIntent` only reads (the intent stays on disk for that
    // later read). A Windows kill has no signal to say so, only an exit code.
    const stopRequested =
      shuttingDown ||
      (await deps.hasStopIntent(
        opts.environment,
        Date.now(),
        servedStopIntentAtStartup,
      )) !== null;
    const outcome = await persistChildExit({
      code: ending.code,
      signal: ending.signal,
      platform: deps.lifecycle.teardown.platform,
      stopRequested,
      // A second read of the same file, right after the one above: the two can
      // straddle a change to the record, so the tag can disagree with
      // `stopRequested` once in a blue moon. Accepted: the tag is evidence
      // only and nothing decides from it, and a rare pair that disagrees
      // reads as noise in a fleet query, not as a cell.
      stopIntentState: await readStopIntentStateBestEffort(
        deps,
        opts.environment,
        servedStopIntentAtStartup,
      ),
      deps,
      logger,
      environment: opts.environment,
      attemptId,
      supervisorPid,
      bundle: target.executable,
      childPid: child.pid ?? null,
      hostVersion: target.record.version,
      probeObservation,
      childSpawnedAtMs,
      childEndedAtMs,
      childSpawnedMonoMs,
      childEndedMonoMs,
      stderrTee,
      stderrEnded,
      stderrSettle,
      crashReportsDirPath,
      preexistingReportNames,
    });

    // The diagnostic wait above is bounded precisely BECAUSE a grandchild can
    // inherit the dead host's stderr and hold the pipe open indefinitely. When
    // that bound expires the stream is still live, still has a `data` listener
    // feeding this attempt's tee, and still holds a libuv handle - so a
    // supervisor that goes on to relaunch keeps every one of them, per attempt,
    // for as long as it lives. The five-relaunch budget does not bound that: a
    // child surviving the sustained-uptime window resets the counter, so spaced
    // crash cycles accumulate without limit. Same argument as the log fd.
    //
    // Best-effort and deliberately last: the marker and the capture have both
    // already been written from this stream by the time we get here. It must
    // stay after `persistChildExit`, which classifies the capture from the
    // stream's settle state while the stream is still being read.
    disposeAttemptStderr(child.stderr);

    // A clean exit is the host standing down on purpose - never relaunch it.
    // This is `KeepAlive{SuccessfulExit: false}` and `Restart=on-failure`
    // restated, which is the point: one semantic on all three platforms.
    //
    // ...with ONE reading of "on purpose" that was wrong, and it is the E6L
    // outage (Q13). An update's pre-swap stop announces `restart` and then
    // SIGTERMs the host, which exits 0 - so this branch reported success to
    // the service manager and stood down. On a CLI-only install, if the CLI
    // that promised the restart died before making it, nothing brought the
    // host back and nothing was left that would: the reconciler that could
    // lives inside the host this exit keeps down.
    //
    // A clean exit UNDER A STANDING `restart` INTENT is not the host standing
    // down; it is the first half of a restart somebody still owes. Handing it
    // back to the manager non-zero is what makes the manager the actor that
    // finishes it - and the relaunched supervisor is not admitted blindly, it
    // goes through the same attempt-record admission as any other start.
    //
    // The other reasons keep this branch's answer. `stop` and `uninstall`
    // mean do not bring this back. `install-swap`, despite its name, is the
    // reason that "deliberately promises no comeback, because a CLI swap's
    // relaunch is unbounded" - it rides the RPC leg, not a service stop.
    if (!outcome.abnormal) {
      const standing = await deps.hasStopIntent(
        opts.environment,
        Date.now(),
        servedStopIntentAtStartup,
      );
      if (standing === "restart") {
        logger.info("Host supervisor exiting with a restart still owed", {
          environment: opts.environment,
          attemptId,
          exitCode: RESTART_OWED_EXIT_CODE,
        });
        return exitSupervisor(RESTART_OWED_EXIT_CODE);
      }

      // ...and ONE more reading of "on purpose" that was wrong, from the
      // other side of the lock. A child whose Layer 0 attempt found the data
      // dir held by a LIVE pid declines and exits 0 - and when that pid is
      // the previous host still in its graceful teardown (a restart recycled
      // the job before it had finished exiting; the incumbent probe above saw
      // no SERVING host and spawned), the 0 is not a host standing down, it
      // is a host that arrived early. Exiting 0 here then leaves the machine
      // hostless: the manager does not relaunch a clean exit, and the dying
      // incumbent takes nothing's place when it goes.
      //
      // The frame names the pid, so the question is answerable: wait for it,
      // bounded by the host's own force-exit watchdog, and relaunch once it is
      // gone. A pid that outlives the bound is a serving host, and the answer
      // for that is unchanged - leave it alone, exit 0. The wait is a window
      // like the admission wait and the backoff: a stop that lands inside it
      // is a newer instruction than the relaunch and is honoured the same way
      // `decideRelaunch` honours one.
      //
      // Not for a PROBED attempt. A probe skips the incumbent gate on purpose
      // and is expected to decline against the live host it is reclaiming
      // from; its answer is the marker, and the desktop owns what happens
      // next. Waiting here would hold that supervisor for the whole bound and
      // could relaunch the host from under the desktop's own kickstart.
      const yieldedTo =
        attemptProbeContext === null
          ? await yieldedIncumbent(layer0FrameRead, attemptId)
          : null;
      if (yieldedTo !== null) {
        const settlement = await settleYieldedIncumbent({
          pid: yieldedTo.pid,
          lockStartedAt: yieldedTo.startedAt,
          attemptId,
          deps,
          logger,
          environment: opts.environment,
          isShuttingDown: () => shuttingDown,
          shutdownRequested,
          resolveShutdownReason,
          servedStopIntentAtStartup,
        });
        if (settlement.kind === "relaunch") continue;
        if (settlement.kind === "exit") return exitSupervisor(settlement.code);
      }
      return exitSupervisor(outcome.exitCode);
    }

    // D7: only real uptime forgives the budget. The desktop recovery governor
    // records why a weaker rule is wrong - a host that dies shortly after boot
    // every time answers "it started" every time, and treating that as recovery
    // is what let the original respawn loop re-arm itself forever.
    const ranForMs = childEndedAtMs - childSpawnedAtMs;
    if (ranForMs >= SUSTAINED_UPTIME_RESET_MS) {
      consecutiveRelaunches = 0;
      // The immediate-restart budget is forgiven by the same evidence, and by
      // the same argument: a run that lasted this long PROVED the restart
      // storm ended, whatever it eventually died of. Resetting only the crash
      // counter here let a stale `consecutiveImmediateRestarts` survive a
      // healthy run and then terminate the supervisor on the FIRST short
      // requested restart afterwards - punishing a new episode with an old
      // one's history.
      consecutiveImmediateRestarts = 0;
    }

    const decision = await decideRelaunch({
      deps,
      logger,
      environment: opts.environment,
      reason: ending.signal !== null ? "fatal-signal" : "crashed",
      consecutiveRelaunches,
      isShuttingDown: () => shuttingDown,
      shutdownReason: resolveShutdownReason,
      servedStopIntentAtStartup,
      shutdownRequested,
    });
    if (decision.kind !== "relaunch") {
      // The load-bearing one. A stop landing during the backoff is the case
      // `refused("after")` exists for, and the child it interrupts died
      // abnormally by definition - so `outcome.exitCode` is nonzero, and
      // reporting it would have launchd start a replacement supervisor that
      // reads the intent as already served and brings the host back. The
      // refusal and the exit code have to agree. See `RelaunchStopCause`.
      return exitSupervisor(
        decision.cause === "stop-requested"
          ? 0
          : decision.cause === "restart-requested"
            ? RESTART_OWED_EXIT_CODE
            : outcome.exitCode,
      );
    }
    consecutiveRelaunches = decision.consecutiveRelaunches;
  }
}

/**
 * The shared per-attempt frame read, bounded for ONE consumer without
 * disturbing the read itself: the promise keeps settling for the next
 * consumer whether or not this one waited for it.
 */
function withFrameDeadline(
  frameRead: Promise<Layer0FrameRead>,
  deadlineMs: number,
): Promise<Layer0FrameRead> {
  let timer: NodeJS.Timeout | null = null;
  const deadline = new Promise<Layer0FrameRead>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: "indeterminate", reason: "status-timeout" });
    }, deadlineMs);
  });
  return Promise.race([frameRead, deadline]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * The pid a child's Layer 0 decline named, with the time the lock holder
 * recorded when it took the lock, or `null` when the child did not decline,
 * named no pid (`held-retry-window`: a held flock nothing attests, so there
 * is no process to wait on), or left no readable frame. Total: a rejected
 * read answers `null`, which is today's behaviour.
 */
async function yieldedIncumbent(
  frameRead: Promise<Layer0FrameRead>,
  attemptId: string,
): Promise<{ readonly pid: number; readonly startedAt: string } | null> {
  let read: Layer0FrameRead;
  try {
    read = await withFrameDeadline(
      frameRead,
      LAYER0_FRAME_CONSUMER_DEADLINE_MS,
    );
  } catch {
    return null;
  }
  if (read.kind !== "frame" || read.frame.attemptId !== attemptId) return null;
  if (read.frame.layer0 !== "declined") return null;
  const evidence = read.frame.incumbentEvidence;
  if (evidence.kind !== "pid-metadata") return null;
  // The frame decoder accepts any number as a pid, and this pid reaches
  // `process.kill`. `isReadablePid` owns why 0, a negative and a fraction
  // are not pids; pid 1 and this supervisor's own pid are nothing a child
  // of ours can have yielded to, and the one answer for a frame naming them
  // is today's: nothing to wait on.
  if (
    !isReadablePid(evidence.pid) ||
    evidence.pid <= 1 ||
    evidence.pid === process.pid
  ) {
    return null;
  }
  return { pid: evidence.pid, startedAt: evidence.startedAt };
}

type YieldedIncumbentSettlement =
  | { readonly kind: "relaunch" }
  | { readonly kind: "exit"; readonly code: number }
  // The incumbent outlived the wait and is serving, booting, or could not be
  // ended: left alone as today.
  | { readonly kind: "leave-incumbent" };

/**
 * What a clean exit that yielded to `pid` turns into: a relaunch once that pid
 * is gone - on its own, or evicted because it was wedged - an exit when a
 * stop landed meanwhile (with `restart` owing its comeback, as everywhere
 * else), or nothing when the pid outlived the wait and is a host worth
 * leaving alone.
 */
async function settleYieldedIncumbent(input: {
  readonly pid: number;
  // The lock holder's own `startedAt`, as the child's frame reported it.
  readonly lockStartedAt: string;
  readonly attemptId: string;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly isShuttingDown: () => boolean;
  readonly shutdownRequested: Promise<void>;
  readonly resolveShutdownReason: () => Promise<StopIntentReason | null>;
  readonly servedStopIntentAtStartup: StopIntentIdentity | null;
}): Promise<YieldedIncumbentSettlement> {
  const { logger, environment, attemptId, pid } = input;
  logger.info(
    "Host child yielded to an incumbent that still holds the data dir; waiting for it to exit",
    {
      environment,
      attemptId,
      incumbentPid: pid,
      waitMs: YIELDED_INCUMBENT_EXIT_WAIT_MS,
    },
  );
  const waited = await awaitYieldedIncumbentExit({
    pid,
    waitMs: YIELDED_INCUMBENT_EXIT_WAIT_MS,
    deps: input.deps,
    isShuttingDown: input.isShuttingDown,
    shutdownRequested: input.shutdownRequested,
  });
  if (waited === "shutdown") {
    const latchedBy = await input.resolveShutdownReason();
    logger.info("Host supervisor not relaunching - shutting down", {
      environment,
      reason: "yielded-to-incumbent",
      observed: "during-wait",
      stopReason: latchedBy,
    });
    return { kind: "exit", code: exitCodeForRequestedStop(latchedBy) };
  }
  if (waited === "still-alive") {
    // Alive past the bound. Serving, booting or wedged - and only the last
    // may be ended from here. See `STALE_INCUMBENT_LOCK_AGE_MS`.
    const standing = await classifyLiveIncumbent({
      pid,
      lockStartedAt: input.lockStartedAt,
      deps: input.deps,
      environment,
    });
    if (standing.kind !== "wedged") {
      logger.warn(
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
        {
          environment,
          attemptId,
          incumbentPid: pid,
          waitMs: YIELDED_INCUMBENT_EXIT_WAIT_MS,
          standing: standing.kind,
          ...(standing.kind === "booting" ? { lockAgeMs: standing.ageMs } : {}),
          ...(standing.kind === "serving" ? { verdict: standing.verdict } : {}),
          ...(standing.kind === "recycled"
            ? { startedAfterLockByMs: standing.startedAfterLockByMs }
            : {}),
          ...(standing.kind === "indeterminate"
            ? { reason: standing.reason }
            : {}),
        },
      );
      return { kind: "leave-incumbent" };
    }
    logger.warn(
      "Host supervisor evicting a wedged incumbent - alive past the wait, publishing no pid.json, holding a lock older than the boot ceiling",
      {
        environment,
        attemptId,
        incumbentPid: pid,
        lockAgeMs: standing.ageMs,
        lockAgeCeilingMs: STALE_INCUMBENT_LOCK_AGE_MS,
        graceMs: STALE_INCUMBENT_KILL_GRACE_MS,
      },
    );
    const evicted = await evictWedgedIncumbent({
      pid,
      attemptId,
      deps: input.deps,
      logger,
      environment,
      isShuttingDown: input.isShuttingDown,
      shutdownRequested: input.shutdownRequested,
    });
    if (evicted === "shutdown") {
      const latchedBy = await input.resolveShutdownReason();
      logger.info("Host supervisor not relaunching - shutting down", {
        environment,
        reason: "yielded-to-incumbent",
        observed: "during-eviction",
        stopReason: latchedBy,
      });
      return { kind: "exit", code: exitCodeForRequestedStop(latchedBy) };
    }
    if (evicted === "still-alive") {
      logger.warn(
        "Host supervisor leaving a live incumbent in place - it survived SIGKILL",
        { environment, attemptId, incumbentPid: pid },
      );
      return { kind: "leave-incumbent" };
    }
  }
  const announced = await input.deps.hasStopIntent(
    environment,
    Date.now(),
    input.servedStopIntentAtStartup,
  );
  if (announced !== null) {
    logger.info("Host supervisor not relaunching - a stop was requested", {
      environment,
      reason: "yielded-to-incumbent",
      observed: "after-wait",
      stopReason: announced,
    });
    return { kind: "exit", code: exitCodeForRequestedStop(announced) };
  }
  logger.info(
    "Host supervisor relaunching after the incumbent it yielded to exited",
    { environment, attemptId, incumbentPid: pid, evicted: waited !== "exited" },
  );
  return { kind: "relaunch" };
}

type LiveIncumbentStanding =
  // pid.json names the pid and the identity check does not rule it out.
  | {
      readonly kind: "serving";
      readonly verdict: PublishedProcessIdentityVerdict;
    }
  // No pid.json for it, but the lock is young enough to be a boot in
  // progress. The next supervisor cycle looks again.
  | { readonly kind: "booting"; readonly ageMs: number }
  // The live process began AFTER the lock was taken: a recycled pid, not the
  // holder. Nothing of ours to end.
  | { readonly kind: "recycled"; readonly startedAfterLockByMs: number }
  // A read the verdict needs did not answer. Leave, as before; the next
  // cycle may read it.
  | {
      readonly kind: "indeterminate";
      readonly reason:
        | "pid-json-unreadable"
        | "lock-time-unparseable"
        | "process-start-unreadable";
    }
  // No pid.json for it, the lock is older than any boot is allowed to be,
  // and the process is old enough to be the one that took it.
  | { readonly kind: "wedged"; readonly ageMs: number };

/**
 * What a pid that outlived `YIELDED_INCUMBENT_EXIT_WAIT_MS` is. Decided from
 * records that exist today - pid.json, the lock holder's `startedAt` and
 * the OS's start time for the pid - and biased toward leaving: an
 * unreadable pid.json, an identity verdict that cannot rule the record out,
 * an unparseable lock time or an unreadable process start all read as "not
 * wedged". Only the combination the incident showed - no record for the
 * pid, a lock older than the boot ceiling, a process at least as old as the
 * lock - earns an eviction.
 */
async function classifyLiveIncumbent(input: {
  readonly pid: number;
  readonly lockStartedAt: string;
  readonly deps: RunHostStartDeps;
  readonly environment: Environment;
}): Promise<LiveIncumbentStanding> {
  const { deps } = input;
  let evidence: HostPidMetadataEvidence;
  try {
    evidence = await deps.readPidMetadataEvidence(input.environment);
  } catch {
    return { kind: "indeterminate", reason: "pid-json-unreadable" };
  }
  // Unreadable is NOT absent. A file that exists and cannot be read (a torn
  // write, a permission slip) may well name this pid, and absent is half of
  // the wedged verdict.
  if (evidence.kind === "unreadable") {
    return { kind: "indeterminate", reason: "pid-json-unreadable" };
  }
  const record = evidence.kind === "read" ? evidence.metadata : null;
  if (record !== null && record.pid === input.pid) {
    let verdict: PublishedProcessIdentityVerdict;
    try {
      verdict = await deps.lifecycle.teardown.verifyPublishedInstance(
        record.pid,
        record.processStartIdentity,
      );
    } catch {
      verdict = "indeterminate";
    }
    // `mismatch` is the one verdict that says the record belongs to an
    // EARLIER process with this pid, so the live one is not the publisher.
    // `dead` contradicts the liveness poll that got us here and is treated
    // as the inconclusive answer it is.
    if (verdict !== "mismatch") return { kind: "serving", verdict };
  }
  const lockStartedAtMs = Date.parse(input.lockStartedAt);
  if (Number.isNaN(lockStartedAtMs)) {
    return { kind: "indeterminate", reason: "lock-time-unparseable" };
  }
  const ageMs = Date.now() - lockStartedAtMs;
  if (ageMs < STALE_INCUMBENT_LOCK_AGE_MS) return { kind: "booting", ageMs };
  // Old lock, no record: the shape of a wedged host. Before a signal goes
  // anywhere, is the live process the one that took the lock? The frame's
  // pid was the holder when the child read it, but that was the whole wait
  // ago; a pid freed and reused inside one poll would be a stranger. The
  // holder recorded `startedAt` after it had started, so the holder's OS
  // start time is at or before it; a process that started later is not it.
  const processStartedAtMs = deps.readProcessStartTimeMs(input.pid);
  if (processStartedAtMs === null) {
    return { kind: "indeterminate", reason: "process-start-unreadable" };
  }
  if (processStartedAtMs > lockStartedAtMs) {
    return {
      kind: "recycled",
      startedAfterLockByMs: processStartedAtMs - lockStartedAtMs,
    };
  }
  return { kind: "wedged", ageMs };
}

/**
 * End a wedged incumbent: SIGTERM, the host's own force-exit bound as grace,
 * then SIGKILL and a short reap wait. Answers `exited` once the pid is gone,
 * `still-alive` when even SIGKILL did not take (the never-evict answer then
 * stands), or `shutdown` when a stop latched meanwhile - the signal already
 * sent is not withdrawn, since a host judged wedged is one nothing else will
 * end. A signal that cannot be delivered (`ESRCH`: already gone; `EPERM`:
 * not ours to end) is answered by the liveness poll that follows it.
 */
async function evictWedgedIncumbent(input: {
  readonly pid: number;
  readonly attemptId: string;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly isShuttingDown: () => boolean;
  readonly shutdownRequested: Promise<void>;
}): Promise<"exited" | "still-alive" | "shutdown"> {
  const { deps, logger, environment, attemptId, pid } = input;
  // The classifier awaited reads between the wait and this call, and a stop
  // may have latched in that gap. A stopping supervisor signals nothing: the
  // stop is a newer instruction than the eviction, same as it is than the
  // relaunch. Checked HERE, before the first signal, not only in the polls.
  if (input.isShuttingDown()) return "shutdown";
  const signal = (name: "SIGTERM" | "SIGKILL"): void => {
    try {
      deps.signalProcess(pid, name);
    } catch (error) {
      logger.warn("Host supervisor could not signal the wedged incumbent", {
        environment,
        attemptId,
        incumbentPid: pid,
        signal: name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  signal("SIGTERM");
  const afterTerm = await awaitYieldedIncumbentExit({
    pid,
    waitMs: STALE_INCUMBENT_KILL_GRACE_MS,
    deps,
    isShuttingDown: input.isShuttingDown,
    shutdownRequested: input.shutdownRequested,
  });
  if (afterTerm !== "still-alive") return afterTerm;
  logger.warn("Host supervisor escalating the wedged incumbent to SIGKILL", {
    environment,
    attemptId,
    incumbentPid: pid,
    graceMs: STALE_INCUMBENT_KILL_GRACE_MS,
  });
  signal("SIGKILL");
  return awaitYieldedIncumbentExit({
    pid,
    waitMs: STALE_INCUMBENT_REAP_WAIT_MS,
    deps,
    isShuttingDown: input.isShuttingDown,
    shutdownRequested: input.shutdownRequested,
  });
}

/**
 * `restart` is the one stop reason that owes a comeback, so it alone re-arms
 * the service manager (`RESTART_OWED_EXIT_CODE`); every other stop, and a
 * teardown with no record standing, exits 0 and stays down.
 */
function exitCodeForRequestedStop(reason: StopIntentReason | null): number {
  return reason === "restart" ? RESTART_OWED_EXIT_CODE : 0;
}

/**
 * Wait for the pid a child yielded to, polling liveness, for at most
 * `waitMs`. Counted in polls rather than wall clock so an injected no-op
 * `sleep` runs the whole wait deterministically; in production each poll is
 * a real `YIELDED_INCUMBENT_EXIT_POLL_MS` sleep. Abandoned, not merely
 * re-checked, when a shutdown signal latches - the same reason the backoff
 * races `shutdownRequested`.
 */
async function awaitYieldedIncumbentExit(input: {
  readonly pid: number;
  readonly waitMs: number;
  readonly deps: RunHostStartDeps;
  readonly isShuttingDown: () => boolean;
  readonly shutdownRequested: Promise<void>;
}): Promise<"exited" | "still-alive" | "shutdown"> {
  const polls = Math.ceil(input.waitMs / YIELDED_INCUMBENT_EXIT_POLL_MS);
  for (let poll = 0; poll < polls; poll += 1) {
    if (input.isShuttingDown()) return "shutdown";
    if (!input.deps.isProcessAlive(input.pid)) return "exited";
    await Promise.race([
      input.deps.sleep(YIELDED_INCUMBENT_EXIT_POLL_MS),
      input.shutdownRequested,
    ]);
  }
  if (input.isShuttingDown()) return "shutdown";
  return input.deps.isProcessAlive(input.pid) ? "still-alive" : "exited";
}

/**
 * Publish `supervisor.json` (the desktop's "does the running supervisor
 * enforce the lifecycle policy?") and `supervisor-run.json` (who asked for
 * this run and whether a desktop owns it) for an admitted run.
 *
 * Evidence, never control flow - the same rule as the bootstrap markers: a
 * host home that refuses a write must not cost the host. A failed publish is
 * logged at WARN; a reader that then finds no `supervisor.json` treats this
 * supervisor exactly like an old one (nothing is known to be enforced).
 *
 * `adopted` is set here from two sources only: a presence the admission gate
 * itself probed and found alive, or - for the successor of an exit that owed
 * one (`continuesPredecessorRun`) - the predecessor's kept ownership, when
 * that predecessor is provably gone (`readInheritableRunOwnership`). Anything
 * else did not look, and says so (`lastPresence: null`) until the policy
 * observer does.
 *
 * Returns what it wrote (or tried to), which the observer rewrites with new
 * ownership facts from then on.
 */
async function publishSupervisorRecords(input: {
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly supervisorPid: number;
  readonly startedAt: string;
  readonly admission: SupervisorRunAdmission;
  readonly origin: HostStartOrigin | null;
  readonly presence: ObservedDesktopPresence | null;
}): Promise<SupervisorRecords> {
  // Read BEFORE the write below replaces the predecessor's kept file.
  const inherited = continuesPredecessorRun(input.admission, input.origin)
    ? await input.deps.lifecycle
        .inheritRunOwnership(input.environment)
        .catch(() => null)
    : null;
  if (inherited !== null) {
    input.logger.info(
      "Host supervisor continues a desktop-owned run across its relaunch",
      { reason: "successor-of-owed-exit", admission: input.admission },
    );
  }
  const records: SupervisorRecords = {
    record: {
      v: 1,
      pid: input.supervisorPid,
      cliVersion: input.deps.lifecycle.cliVersion,
      capabilities: [SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1],
      startedAt: input.startedAt,
    },
    runState: {
      v: 1,
      supervisorPid: input.supervisorPid,
      supervisorStartIdentity: await input.deps.lifecycle.ownStartIdentity(),
      admission: input.admission,
      origin: input.origin,
      adopted: inherited !== null || input.presence?.liveness === "alive",
      // The gate's own observation is the fresher one when it made one.
      lastPresence: input.presence ?? inherited?.lastPresence ?? null,
      updatedAt: input.deps.now(),
    },
  };
  await writeSupervisorRunStateBestEffort({
    deps: input.deps,
    logger: input.logger,
    environment: input.environment,
    records,
  });
  return records;
}

/**
 * Does this exit owe the run a successor, so its run state must outlive it?
 *
 * - 77 (`RESTART_OWED_EXIT_CODE`) - a restart was promised; the service
 *   manager or the CLI that promised it brings the run back.
 * - 76 (`SERVICE_RELAUNCH_BUSY_EXIT_CODE`) - a relaunch refused `busy`
 *   hands itself back to the service manager to try again.
 *
 * Every other exit ends the run: 0 is a stop, a park or the lifecycle
 * teardown, and the failure codes are a run that could not continue.
 */
export function exitOwesSuccessor(exitCode: number): boolean {
  return (
    exitCode === RESTART_OWED_EXIT_CODE ||
    exitCode === SERVICE_RELAUNCH_BUSY_EXIT_CODE
  );
}

/**
 * May this start be the successor an owed exit was waiting for, and so ask to
 * continue that run rather than begin a new one?
 *
 * - `granted` with origin `maintenance` - the relaunch leg of `host update`
 *   or `host restart`, which by definition brings back a run that existed.
 * - `unattended` - it MAY be the service manager's own relaunch of a 77 or 76
 *   exit, which can win the race against the CLI's granted start (launchd's
 *   `KeepAlive{SuccessfulExit:false}`, systemd's `Restart=on-failure`). It
 *   may equally be a logon trigger, or a relaunch after a crash, following a
 *   run that owed nothing. This predicate only says who may ask; the answer
 *   is `readInheritableRunOwnership`'s, which inherits only from the owed
 *   exit's footprint (the run state kept, `supervisor.json` gone).
 *
 * Never a `foreground` start or a `desktop` / `terminal` / N-1 (`null`
 * origin) grant: those are new runs, and a person's terminal start must not
 * inherit a stop it never asked for. A desktop-granted start is adopted by
 * observing its own live presence anyway.
 */
export function continuesPredecessorRun(
  admission: SupervisorRunAdmission,
  origin: HostStartOrigin | null,
): boolean {
  if (admission === "unattended") return true;
  return admission === "granted" && origin === "maintenance";
}

/**
 * One write of both records, never throwing: the first publish, and every
 * rewrite of the run state by the policy observer. A host home that refuses
 * a write must not cost the host (or the observer's tick).
 */
async function writeSupervisorRunStateBestEffort(input: {
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly records: SupervisorRecords;
}): Promise<void> {
  try {
    await input.deps.lifecycle.writeRecords(input.environment, input.records);
  } catch (cause) {
    input.logger.warn(
      "Host supervisor could not publish its lifecycle records",
      {
        environment: input.environment,
        errorName: errorFromUnknown(cause).name,
        errorMessage: errorFromUnknown(cause).message,
      },
    );
  }
}

/**
 * The lifecycle teardown's view of a spawned host child
 * (`host/lifecycle-teardown.ts`'s `OwnedHostChild`), or `null` when the spawn
 * produced no pid - a failed spawn, which reports through `error` and has no
 * process for the teardown to stop.
 *
 * Only `exit` ends it. `error` is not an ending here: Node also emits it when
 * a `kill()` could not be delivered, and a child that refused a signal is the
 * one case the teardown must not mistake for gone. Signals go through the
 * `ChildProcess` handle, which Node refuses once the child is reaped, so they
 * can never reach a pid the OS has handed to someone else.
 */
function trackOwnedHostChild(child: ChildProcess): OwnedHostChild | null {
  const pid = child.pid;
  if (pid === undefined) return null;
  let ended = false;
  let waiters: Array<() => void> = [];
  child.once("exit", () => {
    ended = true;
    const settled = waiters;
    waiters = [];
    for (const resolve of settled) resolve();
  });
  return {
    pid,
    ended: () => ended,
    waitForEnd: (timeoutMs) =>
      ended
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            // Referenced for the same reason the supervisor's `sleep` is: it
            // may be the only handle left while a killed child is reaped.
            const timer = setTimeout(() => {
              waiters = waiters.filter((waiter) => waiter !== onEnded);
              resolve(false);
            }, timeoutMs);
            const onEnded = (): void => {
              clearTimeout(timer);
              resolve(true);
            };
            waiters.push(onEnded);
          }),
    signal: (signal) => {
      try {
        child.kill(signal);
      } catch {
        // Already gone; `ended` says so once the exit is observed.
      }
    },
  };
}

type ChildEnding =
  | { readonly kind: "spawn-error"; readonly cause: Error }
  | {
      readonly kind: "exit";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    };

type RelaunchDecision =
  | { readonly kind: "relaunch"; readonly consecutiveRelaunches: number }
  | { readonly kind: "stop"; readonly cause: RelaunchStopCause };

/**
 * WHY the loop stopped, because the two answers need opposite exit codes.
 *
 * `stop-requested` must exit 0. Nothing else in the exit path can express "do
 * not bring this back": `KeepAlive{SuccessfulExit:false}`, `Restart=on-failure`
 * and the Scheduled Task's `RestartOnFailure` all read a nonzero exit as a crash
 * and start a fresh supervisor - which then reads the stop intent as older than
 * its own invocation, treats it as already served, and starts the host. The
 * refusal would hold for one process and be undone by the next.
 *
 * `budget-exhausted` keeps the child's own nonzero code, deliberately: after
 * five relaunches this supervisor stops guessing and hands the machine back to
 * the platform, whose throttling is the outer bound on the loop.
 */
type RelaunchStopCause =
  | "stop-requested"
  | "restart-requested"
  | "budget-exhausted";

/**
 * The single place that answers "may this dead child be brought back?".
 *
 * Three refusals:
 *
 *  1. **Shutting down.** The POSIX stop path signals this supervisor, which
 *     forwards to the child; relaunching there fights our own teardown.
 *  2. **Budget.** Exhaustion exits with the child's own code, handing the
 *     machine back to launchd / systemd / the next logon rather than spinning.
 *  3. **Stop intent.** The Windows stop path never signals this process at all
 *     (`schtasks /End` kills only the task's root `wscript.exe`), so a stop
 *     announces itself on disk instead.
 *
 * ### The refusals are re-evaluated AFTER the backoff, not only before it
 *
 * This is the whole correctness of the guard, and an earlier revision got it
 * wrong: it sampled both signals once and then slept for up to a minute, so a
 * `traycer host stop` or a `launchctl bootout` arriving DURING that backoff was
 * decided against before it happened, and the supervisor spawned a replacement
 * for a host the user had just stopped. The backoff window is precisely when a
 * stop is most likely to land, because the host is already down and that is
 * when a person or an installer acts.
 *
 * `isShuttingDown` is therefore a getter, not a boolean: a snapshot taken
 * before an await cannot observe a signal that arrives during it.
 *
 * A relaunch that survives all three still has to get past the incumbent
 * re-check at the top of the next iteration.
 */
async function decideRelaunch(input: {
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly reason: string;
  readonly consecutiveRelaunches: number;
  readonly isShuttingDown: () => boolean;
  /**
   * The reason the shutdown was latched with, resolved from the record: the
   * one a raced intent read, or - for a forwarded signal, which reads nothing
   * when it latches - one record read, memoised by the resolver so every
   * settlement site sees the same answer. `null` = no actionable record
   * stands (a plain teardown).
   */
  readonly shutdownReason: () => Promise<StopIntentReason | null>;
  readonly servedStopIntentAtStartup: StopIntentIdentity | null;
  readonly shutdownRequested: Promise<void>;
}): Promise<RelaunchDecision> {
  const { deps, logger, environment, reason } = input;
  // `null` = not refused. A non-null value is the CAUSE to stop with, and it
  // carries which stop it was, because the two stops need opposite exit codes.
  const refused = async (
    when: "before" | "after",
  ): Promise<RelaunchStopCause | null> => {
    if (input.isShuttingDown()) {
      const latchedBy = await input.shutdownReason();
      logger.info("Host supervisor not relaunching - shutting down", {
        environment,
        reason,
        observed: when,
        stopReason: latchedBy,
      });
      // `restart` is the reason that owes a comeback, whichever way the latch
      // was set: a raced intent read it, and a forwarded signal is how the
      // record's own writer delivers it on POSIX (`launchctl kill TERM`,
      // `systemctl kill`), so the record is consulted for the signal too. A
      // signal with no record standing is this process being torn down, and
      // takes the exit that asks for nothing.
      return latchedBy === "restart" ? "restart-requested" : "stop-requested";
    }
    const announced = await deps.hasStopIntent(
      environment,
      Date.now(),
      input.servedStopIntentAtStartup,
    );
    if (announced !== null) {
      logger.info("Host supervisor not relaunching - a stop was requested", {
        environment,
        reason,
        observed: when,
        stopReason: announced,
      });
      return announced === "restart" ? "restart-requested" : "stop-requested";
    }
    return null;
  };

  // Checked before the sleep too - purely so an already-known stop does not
  // pay a minute of backoff before being honoured.
  const refusedBefore = await refused("before");
  if (refusedBefore !== null) return { kind: "stop", cause: refusedBefore };
  if (input.consecutiveRelaunches >= deps.maxRelaunches) {
    logger.error(
      "Host supervisor relaunch budget exhausted - leaving the host down",
      {
        environment,
        reason,
        attempts: input.consecutiveRelaunches,
      },
      null,
    );
    return { kind: "stop", cause: "budget-exhausted" };
  }
  // `Math.min` keeps the index in range, so the lookup cannot be undefined;
  // the last entry repeats for every attempt past the ladder's length.
  const backoffMs =
    RELAUNCH_BACKOFF_MS[
      Math.min(input.consecutiveRelaunches, RELAUNCH_BACKOFF_MS.length - 1)
    ] ??
    RELAUNCH_BACKOFF_MS[RELAUNCH_BACKOFF_MS.length - 1] ??
    1_000;
  // The only evidence a support pull will have that this loop ran at all.
  logger.warn("Host supervisor relaunching the host", {
    environment,
    reason,
    attempt: input.consecutiveRelaunches + 1,
    maxAttempts: deps.maxRelaunches,
    backoffMs,
  });
  // Whichever comes first. A stop ENDS the wait rather than being noticed
  // after it, whether a signal announced it (see the note on
  // `shutdownRequested`) or the stop intent did, the only channel there is on
  // Windows. The start that follows a restart waits for this supervisor to
  // leave the host home, and only for `SUPERVISOR_LEAVING_WAIT_MS`.
  const stop = watchForStop(() =>
    deps.hasStopIntent(
      environment,
      Date.now(),
      input.servedStopIntentAtStartup,
    ),
  );
  try {
    await Promise.race([
      deps.sleep(backoffMs),
      input.shutdownRequested,
      stop.announced,
    ]);
  } finally {
    stop.cancel();
  }
  // The load-bearing one: a stop that landed while we slept.
  const refusedAfter = await refused("after");
  if (refusedAfter !== null) return { kind: "stop", cause: refusedAfter };
  return {
    kind: "relaunch",
    consecutiveRelaunches: input.consecutiveRelaunches + 1,
  };
}

const STOP_WATCH_POLL_MS = 1_000;

/** Resolves `announced` once `read` finds a stop, until cancelled. */
function watchForStop(read: () => Promise<StopIntentReason | null>): {
  readonly announced: Promise<void>;
  readonly cancel: () => void;
} {
  let timer: NodeJS.Timeout | undefined;
  const announced = new Promise<void>((resolve) => {
    timer = setInterval(() => {
      void read().then(
        (reason) => {
          if (reason !== null) resolve();
        },
        () => undefined,
      );
    }, STOP_WATCH_POLL_MS);
  });
  return { announced, cancel: () => clearInterval(timer) };
}

async function persistAsyncChildSpawnFailure(input: {
  readonly cause: Error;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly attemptId: string;
  readonly supervisorPid: number;
  readonly bundle: string;
  readonly probeContext: LiveProbeContext | null;
}): Promise<void> {
  const message = input.cause.message;
  input.logger.error(
    "Host supervisor asynchronous spawn failed",
    { environment: input.environment, exitCode: 66 },
    errorFromUnknown(input.cause),
  );
  await writeMarkerBestEffort(
    input.deps,
    input.logger,
    input.environment,
    "failed-to-spawn",
    markerFields(
      input.attemptId,
      input.supervisorPid,
      {
        shell: undefined,
        args: undefined,
        bundle: input.bundle,
        exitCode: undefined,
        signal: undefined,
        error: message,
      },
      null,
    ),
  );
  await writeProbeTerminalIfAttested({
    context: input.probeContext,
    attemptId: input.attemptId,
    supervisorPid: input.supervisorPid,
    reason: "host-spawn-failed",
    deps: input.deps,
    environment: input.environment,
  });
  input.deps.onError(
    `traycer host start: ${CLI_ERROR_CODES.HOST_SPAWN_FAILED}: ${message}`,
  );
}

/**
 * Finalizes the non-crash state of an intentional host replacement.
 *
 * Exit 87 deliberately skips crash classification and crash markers, but it
 * cannot skip attempt cleanup: the supervisor keeps running and may otherwise
 * retain a grandchild-held stderr pipe and an unresolved first-attempt probe
 * across every requested restart. The stderr waits are bounded by the same
 * limits as the crash path, while the probe's framed read owns its own 3s
 * bound. A restart therefore remains intentional without leaking per-attempt
 * resources or abandoning an attested probe verdict.
 */
async function finalizeIntentionalRestartAttempt(input: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly probeObservation: Promise<ProbeObservation> | null;
  readonly stderrTee: StderrTee;
  readonly stderrEnded: Promise<void>;
}): Promise<void> {
  await finalizeAttemptProbe({
    code: input.code,
    signal: input.signal,
    deps: input.deps,
    logger: input.logger,
    environment: input.environment,
    probeObservation: input.probeObservation,
  });
  await flushAttemptStderr({
    stderrEnded: input.stderrEnded,
    stderrTee: input.stderrTee,
  });
}

async function finalizeAttemptProbe(input: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly probeObservation: Promise<ProbeObservation> | null;
}): Promise<void> {
  if (input.probeObservation === null) return;
  try {
    const observation = await input.probeObservation;
    if (
      observation.marker !== null &&
      observation.marker.outcome.kind === "awaiting-readiness"
    ) {
      await input.deps.writeProbeMarker(input.environment, {
        ...observation.marker,
        outcome: {
          kind: "terminal",
          reason:
            input.signal === null
              ? `child-exit-${input.code ?? 0}`
              : `child-signal-${input.signal}`,
        },
      });
    }
  } catch (error) {
    input.logger.warn("Host probe marker finalization failed", {
      environment: input.environment,
      errorName: errorFromUnknown(error).name,
      errorMessage: errorFromUnknown(error).message,
    });
  }
}

/**
 * How the child's stderr pipe settled, first settle wins: `true` when it
 * ended or closed, `false` when it errored first, `null` while it is open.
 */
interface StderrSettle {
  drained: boolean | null;
}

/**
 * Wait for the child pipe and its path-addressed tee exactly once per attempt.
 * Both calls are bounded: an inherited stderr descriptor must not make a
 * restart (or a crash exit) wait forever.
 */
async function flushAttemptStderr(input: {
  readonly stderrEnded: Promise<void>;
  readonly stderrTee: StderrTee;
}): Promise<void> {
  await withDeadline(input.stderrEnded, STDERR_END_WAIT_TIMEOUT_MS);
  await input.stderrTee.flush(STDERR_FLUSH_TIMEOUT_MS);
}

/**
 * Detaches the tee callback before destroying the attempt's pipe. Other
 * listeners settle the already-awaited end wait; removing `data` is what
 * releases this attempt's tee/capture from a grandchild-held pipe.
 */
function disposeAttemptStderr(
  attemptStderr: Readable | null | undefined,
): void {
  if (attemptStderr === null || attemptStderr === undefined) return;
  attemptStderr.removeAllListeners("data");
  try {
    attemptStderr.destroy();
  } catch {
    // A stream that is already closed must not end the supervisor.
  }
}

async function persistChildExit(input: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** The supervisor's platform (injected, so the win32 arm is testable). */
  readonly platform: NodeJS.Platform;
  /**
   * A stop was requested of this child: the shutdown latch, or an actionable
   * stop intent. Only the Windows requested-kill arm reads it.
   */
  readonly stopRequested: boolean;
  // What the stop-intent file said when the child ended; evidence for the
  // crash event only (`stopRequested` above is what decides).
  readonly stopIntentState: StopIntentState;
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly attemptId: string;
  readonly supervisorPid: number;
  readonly bundle: string;
  // The child's pid as spawned (`null` only if the spawn yielded none); the
  // crash telemetry uses it to decide whether the pid.json on disk is this
  // child's before attributing its published version to the crash.
  readonly childPid: number | null;
  // Version from the install record the child was spawned from; the crash
  // telemetry tags it so a fleet count can be split by host version.
  readonly hostVersion: string;
  readonly probeObservation: Promise<ProbeObservation> | null;
  readonly childSpawnedAtMs: number;
  // When the child's exit event fired. The telemetry's uptime is spawn to
  // exit, and everything this function awaits before reporting (probe
  // finalization, the stderr drain, the report scan) would otherwise be
  // counted as time the child ran.
  readonly childEndedAtMs: number;
  // The same two instants on the monotonic clock; the telemetry's uptime is
  // taken from these.
  readonly childSpawnedMonoMs: number;
  readonly childEndedMonoMs: number;
  readonly stderrTee: StderrTee;
  readonly stderrEnded: Promise<void>;
  readonly stderrSettle: StderrSettle;
  readonly crashReportsDirPath: string;
  readonly preexistingReportNames: ReadonlySet<string>;
}): Promise<ChildExitOutcome> {
  await finalizeAttemptProbe({
    code: input.code,
    signal: input.signal,
    deps: input.deps,
    logger: input.logger,
    environment: input.environment,
    probeObservation: input.probeObservation,
  });

  const {
    code,
    signal,
    logger,
    environment,
    attemptId,
    supervisorPid,
    bundle,
    deps,
  } = input;
  await flushAttemptStderr({
    stderrEnded: input.stderrEnded,
    stderrTee: input.stderrTee,
  });
  // `process.exit()` is synchronous. Terminal markers are therefore written
  // synchronously before exit rather than scheduling an append that the
  // process could abandon. Desktop uses these as fail-now readiness evidence.
  if (signal !== null) {
    // A fatal signal is a CRASH, not a shutdown: a Node fatal abort surfaces
    // on macOS/Linux as `code=null, signal=SIGABRT`, and routing it through
    // the bare killed path would discard the report and stderr evidence
    // exactly where it matters most. Forwarded shutdown signals stay bare.
    const fatalMeaning = describeFatalSignal(signal);
    const crashReport =
      fatalMeaning === null ? null : await boundedCrashReportScan(input);
    logger.warn("Host child exited by signal", {
      environment,
      signal,
      exitCode: 128 + signalNumber(signal),
      attemptId,
    });
    if (fatalMeaning !== null) {
      // Same support-log line as the nonzero-exit crash branch: a POSIX
      // fatal is the same event wearing a signal, and cli.log is where a
      // support pull reads the OOM-vs-native answer.
      logger.error(
        "Host crash diagnostics",
        {
          environment,
          attemptId,
          exitMeaning: fatalMeaning,
          report: crashReport?.filename ?? "none",
          reportSummary: crashReport?.summary ?? "none",
        },
        null,
      );
    }
    const outcome = persistTerminalMarker({
      deps,
      logger,
      environment,
      phase: "killed",
      fields: markerFields(
        attemptId,
        supervisorPid,
        {
          shell: undefined,
          args: undefined,
          bundle,
          exitCode: undefined,
          signal,
          error: undefined,
        },
        fatalMeaning === null
          ? null
          : {
              exitMeaning: fatalMeaning,
              report: crashReport?.filename,
              stderrTail: input.stderrTee.capture.isEmpty()
                ? undefined
                : input.stderrTee.capture.escapedForMarker(),
            },
      ),
      exitCode: 128 + signalNumber(signal),
      previousExit: buildPreviousExit({
        attemptId,
        endedAtMs: input.childEndedAtMs,
        // A decodable fatal signal is a crash. Any other signal is a stop
        // only when one was asked for (the latch or a stop intent): the
        // signal name says nothing about intent, so an unsolicited SIGKILL
        // (a kernel OOM kill) or SIGTERM is a crash, never "stopped".
        kind:
          fatalMeaning === null
            ? input.stopRequested
              ? "stopped"
              : "crashed"
            : crashKind(
                input.stderrTee.capture.classifyFatal(
                  input.stderrSettle.drained === true,
                ),
                crashReport,
              ),
        exitCode: null,
        signal,
        report: crashReport,
      }),
      // EVERY signal death is abnormal here, and the deliberate-stop question
      // is answered where it is actually known - `decideRelaunch`, which reads
      // the `shuttingDown` latch and the stop-intent file.
      //
      // Two earlier shapes of this line were both wrong, in the same way:
      // they answered "was this death asked for" with a proxy.
      //
      //   1. `fatalMeaning !== null` used `describeFatalSignal`, which answers
      //      "can this be explained in a support log" - a narrow whitelist of
      //      native-crash signals that deliberately omits SIGKILL. An
      //      OOM-killed host, the likeliest signal death on Linux, was never
      //      relaunched.
      //   2. `!isForwardedShutdownSignal(signal)` used the signal NAME. But a
      //      name only says the signal COULD have been forwarded, not that it
      //      was: an operator or watchdog signalling the child directly leaves
      //      the latch false and no intent on disk, and the host stayed down.
      //
      // The signal carries no evidence about intent. Only the latch and the
      // sentinel do, and both are already consulted downstream.
      abnormal: true,
    });
    // Same gate as the "Host crash diagnostics" line above: a decodable fatal
    // signal is a crash; a forwarded shutdown signal is not, and a bare
    // SIGKILL cannot be told from an operator's kill here. Not awaited: the
    // relaunch backoff must start now, not after the reporter's bound.
    if (fatalMeaning !== null) {
      void boundedCrashTelemetry(input, {
        environment,
        attemptId,
        supervisorPid,
        childPid: input.childPid,
        hostVersion: input.hostVersion,
        exitCode: null,
        signal,
        exitMeaning: fatalMeaning,
        hasDiagnosticReport: crashReport !== null,
        reportMemory: crashReportMemory(crashReport),
        uptimeMs: Math.max(
          0,
          input.childEndedMonoMs - input.childSpawnedMonoMs,
        ),
        stopRequested: input.stopRequested,
        stderrEmpty: input.stderrTee.capture.isEmpty(),
        stderrFatal: input.stderrTee.capture.classifyFatal(
          input.stderrSettle.drained === true,
        ),
        ...stderrEvidence(input.stderrTee.capture),
        stopIntentState: input.stopIntentState,
      });
    }
    return outcome;
  }
  // A forced stop keeps the code its intent chose, so only its own line tells
  // it from a clean one. Recorded as `killed`, the phase of a host that was
  // ended rather than one that finished; it stays not `abnormal`, so what
  // happens next is exactly what a clean exit gets: no relaunch and no crash
  // budget. The line goes on the marker because it names the step that hung.
  const forcedShutdown =
    code === 0 ? input.stderrTee.capture.forcedShutdownLine() : null;
  if (forcedShutdown !== null) {
    logger.warn("Host child did not finish its shutdown", {
      environment,
      exitCode: code,
      attemptId,
      forcedShutdown,
    });
    return persistTerminalMarker({
      deps,
      logger,
      environment,
      phase: "killed",
      fields: markerFields(
        attemptId,
        supervisorPid,
        {
          shell: undefined,
          args: undefined,
          bundle,
          exitCode: code,
          signal: undefined,
          error: StderrCaptureBuffer.toSingleLine(
            forcedShutdown,
            FORCED_SHUTDOWN_MARKER_MAX_CHARS,
          ),
        },
        null,
      ),
      exitCode: 0,
      abnormal: false,
      previousExit: buildPreviousExit({
        attemptId,
        endedAtMs: input.childEndedAtMs,
        kind: "stopped",
        exitCode: code,
        signal: null,
        report: null,
      }),
    });
  }
  if (code === null || code === 0) {
    logger.info("Host child exited cleanly", {
      environment,
      exitCode: code ?? 0,
      attemptId,
    });
    return persistTerminalMarker({
      deps,
      logger,
      environment,
      phase: "exited",
      fields: markerFields(
        attemptId,
        supervisorPid,
        {
          shell: undefined,
          args: undefined,
          bundle,
          exitCode: code,
          signal: undefined,
          error: undefined,
        },
        null,
      ),
      exitCode: code ?? 0,
      abnormal: false,
      previousExit: buildPreviousExit({
        attemptId,
        endedAtMs: input.childEndedAtMs,
        kind: "exited",
        exitCode: code ?? 0,
        signal: null,
        report: null,
      }),
    });
  }
  if (
    input.platform === "win32" &&
    input.stopRequested &&
    code === WINDOWS_REQUESTED_KILL_EXIT_CODE
  ) {
    // The Windows twin of a forwarded SIGTERM or SIGKILL death: a stop was
    // asked for, and this is the exit code our own handle-bound kill leaves
    // (`$process.Kill()`, i.e. TerminateProcess(-1), in
    // `service/platforms/windows.ts`). Recorded as `killed`, as a POSIX
    // signal death is - no crash diagnostics, no crash telemetry, and doctor
    // does not read it as a crash. `abnormal` stays true for the same reason
    // it does there: `decideRelaunch` owns the relaunch answer. Any OTHER
    // code under a stop (an access violation during shutdown, say) is still
    // a crash below.
    logger.info("Host child ended by a requested stop", {
      environment,
      exitCode: code,
      attemptId,
    });
    return persistTerminalMarker({
      deps,
      logger,
      environment,
      phase: "killed",
      fields: markerFields(
        attemptId,
        supervisorPid,
        {
          shell: undefined,
          args: undefined,
          bundle,
          exitCode: code,
          signal: undefined,
          error: undefined,
        },
        null,
      ),
      exitCode: code,
      abnormal: true,
      previousExit: buildPreviousExit({
        attemptId,
        endedAtMs: input.childEndedAtMs,
        kind: "stopped",
        exitCode: code,
        signal: null,
        report: null,
      }),
    });
  }
  logger.error(
    "Host child exited with non-zero status",
    {
      environment,
      exitCode: code,
      attemptId,
    },
    null,
  );
  // Crash enrichment: decode the exit status, reference the diagnostic
  // report this child wrote (if any), and attach the stderr capture - the
  // fatal-error text that used to be stranded in a rotated-away log
  // generation. All best-effort and time-bounded; the marker must be
  // written regardless.
  const exitMeaning = describeExitCode(code) ?? undefined;
  const crashReport = await boundedCrashReportScan(input);
  if (exitMeaning !== undefined || crashReport !== null) {
    logger.error(
      "Host crash diagnostics",
      {
        environment,
        attemptId,
        exitMeaning: exitMeaning ?? "unknown",
        report: crashReport?.filename ?? "none",
        reportSummary: crashReport?.summary ?? "none",
      },
      null,
    );
  }
  const outcome = persistTerminalMarker({
    deps,
    logger,
    environment,
    phase: "crashed",
    fields: markerFields(
      attemptId,
      supervisorPid,
      {
        shell: undefined,
        args: undefined,
        bundle,
        exitCode: code,
        signal: undefined,
        error: undefined,
      },
      {
        exitMeaning,
        report: crashReport?.filename,
        stderrTail: input.stderrTee.capture.isEmpty()
          ? undefined
          : input.stderrTee.capture.escapedForMarker(),
      },
    ),
    exitCode: code,
    abnormal: true,
    previousExit: buildPreviousExit({
      attemptId,
      endedAtMs: input.childEndedAtMs,
      // A Windows session end is the logoff, not a crash.
      kind:
        input.platform === "win32" && isWindowsSessionEndExit(code)
          ? "stopped"
          : crashKind(
              input.stderrTee.capture.classifyFatal(
                input.stderrSettle.drained === true,
              ),
              crashReport,
            ),
      exitCode: code,
      signal: null,
      report: crashReport,
    }),
  });
  // After the marker, never before it: the marker is readiness authority and
  // a telemetry stall must not delay it. Not awaited either: the relaunch
  // decision and its backoff start now, and a stalled reporter is bounded
  // and discarded on its own. Every nonzero exit is reported, not only the
  // decodable ones - an undecoded code is still a crash to count. The one
  // exception is the Windows session ending: the marker and the diagnostics
  // line above stay, but the fleet crash count does not carry a logoff.
  if (input.platform === "win32" && isWindowsSessionEndExit(code)) {
    return outcome;
  }
  void boundedCrashTelemetry(input, {
    environment,
    attemptId,
    supervisorPid,
    childPid: input.childPid,
    hostVersion: input.hostVersion,
    exitCode: code,
    signal: null,
    exitMeaning: exitMeaning ?? null,
    hasDiagnosticReport: crashReport !== null,
    reportMemory: crashReportMemory(crashReport),
    uptimeMs: Math.max(0, input.childEndedMonoMs - input.childSpawnedMonoMs),
    stopRequested: input.stopRequested,
    stderrEmpty: input.stderrTee.capture.isEmpty(),
    stderrFatal: input.stderrTee.capture.classifyFatal(
      input.stderrSettle.drained === true,
    ),
    ...stderrEvidence(input.stderrTee.capture),
    stopIntentState: input.stopIntentState,
  });
  return outcome;
}

/** The closed-set stderr evidence of a capture, for the crash event's tags. */
function stderrEvidence(
  capture: StderrCaptureBuffer,
): Pick<HostCrashTelemetry, "hostLastLine" | "errorClass" | "errorCode"> {
  return {
    hostLastLine: capture.lastHostLine(),
    errorClass: capture.uncaughtErrorClass(),
    errorCode: capture.uncaughtErrorCode(),
  };
}

/**
 * The stop-intent state for the crash event. Evidence only, so a read that
 * fails is `none` and never delays or fails the exit handling.
 */
async function readStopIntentStateBestEffort(
  deps: RunHostStartDeps,
  environment: Environment,
  servedAtStartup: StopIntentIdentity | null,
): Promise<StopIntentState> {
  try {
    return await deps.stopIntentState(environment, Date.now(), servedAtStartup);
  } catch {
    return "none";
  }
}

/**
 * Crash telemetry bounded by {@link HOST_CRASH_REPORT_TIMEOUT_MS} and never
 * rejecting. Callers fire it without awaiting, so the bound is not about the
 * relaunch's latency (that is already unblocked) but about the pending
 * promise: a reporter that never settles must not keep a rejection path or a
 * timer alive per attempt in a supervisor that outlives many attempts, which
 * is why the timer is unref'd and the race resolves either way.
 */
function boundedCrashTelemetry(
  input: { readonly deps: RunHostStartDeps },
  telemetry: HostCrashTelemetry,
): Promise<void> {
  const bounded = Promise.race([
    Promise.resolve()
      .then(() => input.deps.reportHostCrash(telemetry))
      .catch(() => undefined),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, HOST_CRASH_REPORT_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
  trackPendingCrashTelemetry(bounded);
  return bounded;
}

function trackPendingCrashTelemetry(task: Promise<void>): void {
  pendingCrashTelemetry.add(task);
  void task.then(() => pendingCrashTelemetry.delete(task));
}

/**
 * Reports (and the throttle-state resume at start) still in flight; a report
 * is inside its {@link HOST_CRASH_REPORT_TIMEOUT_MS} bound. The
 * relaunch never waits on them, but the supervisor's own exit does: the last
 * crash of a supervisor's life is reported just before it exits, and the
 * throttle state that report writes is what the next supervisor starts from.
 */
const pendingCrashTelemetry = new Set<Promise<void>>();

/** Wait, for at most the report bound, for the reports still in flight. */
async function settlePendingCrashTelemetry(): Promise<void> {
  const waiting = [...pendingCrashTelemetry];
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    (async () => {
      await Promise.allSettled(waiting);
      // After the reports, not beside them: a summary timer can fire while
      // they are awaited, and its write and upload are queued only then. The
      // throttle's own writes and uploads are waited for within the same
      // deadline, since nothing else awaits them before a clean stop.
      await settleHostCrashThrottleWrites().catch(() => undefined);
    })(),
    new Promise<void>((resolve) => {
      // Referenced on purpose: with the report's own timer unref'd, this is
      // what keeps the process alive until the wait ends.
      timer = setTimeout(resolve, HOST_CRASH_REPORT_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  // Waited for, or given up on: either way nothing is left to wait for.
  for (const task of waiting) pendingCrashTelemetry.delete(task);
}

/** The report's memory numbers, every field `null` when there was no report. */
function crashReportMemory(report: CrashReportMatch | null): CrashReportMemory {
  return report === null ? NO_REPORT_MEMORY : report.memory;
}

/**
 * Report scan bounded by {@link CRASH_REPORT_SCAN_TIMEOUT_MS}: the terminal
 * marker is readiness authority and must not be lost to a slow disk - past
 * the budget the marker goes out without a `report=` field. The lower bound
 * gets {@link CRASH_REPORT_SPAWN_SLACK_MS} of slack for loader-phase crashes
 * and mtime granularity.
 */
function boundedCrashReportScan(input: {
  readonly deps: RunHostStartDeps;
  readonly crashReportsDirPath: string;
  readonly childSpawnedAtMs: number;
  readonly preexistingReportNames: ReadonlySet<string>;
}): Promise<CrashReportMatch | null> {
  return Promise.race([
    // `.catch` is load-bearing, not decoration. `persistChildExit` is invoked
    // as `void persistChildExit(...)`, so a rejection here would skip the
    // terminal marker AND `deps.exit` - leaving the supervisor alive with no
    // evidence written, which is strictly worse than having no `report=`
    // field. The default implementation swallows its own I/O errors, but the
    // INJECTED dependency contract makes no such promise.
    input.deps
      .findCrashReport(
        input.crashReportsDirPath,
        input.childSpawnedAtMs - CRASH_REPORT_SPAWN_SLACK_MS,
        input.preexistingReportNames,
      )
      .catch(() => null),
    new Promise<null>((resolve) => {
      const timer = setTimeout(
        () => resolve(null),
        CRASH_REPORT_SCAN_TIMEOUT_MS,
      );
      timer.unref?.();
    }),
  ]);
}

/**
 * Resolves when `promise` settles or `timeoutMs` elapses, whichever is first.
 * Never rejects: every caller here is on the exit path, where the only
 * acceptable outcome is "continue and write the marker".
 */
function withDeadline(
  promise: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  return Promise.race([
    promise.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
}

/**
 * Failure markers are meaningful only when the live launchd job can attest
 * itself.  An unattested failure deliberately remains ambiguity: it may
 * defer a reclaim, but can never authorise raw-host eviction.
 */
async function writeProbeTerminalIfAttested(input: {
  readonly context: LiveProbeContext | null;
  readonly attemptId: string;
  readonly supervisorPid: number;
  readonly reason: string;
  readonly deps: RunHostStartDeps;
  readonly environment: Environment;
}): Promise<void> {
  if (input.context === null) return;
  const attestation = await input.deps.attestProbeSupervisor(
    input.context.serviceLabel,
    input.supervisorPid,
  );
  if (attestation === null) return;
  await input.deps.writeProbeMarker(input.environment, {
    v: 1,
    transitionId: input.context.transitionId,
    probeNonce: input.context.probeNonce,
    serviceLabel: input.context.serviceLabel,
    supervisorPid: input.supervisorPid,
    attestation,
    outcome: { kind: "terminal", reason: input.reason },
  });
}

type ProbeObservation = { readonly marker: ProbeMarker | null };

async function observeProbeStatus(input: {
  readonly frameRead: Promise<Layer0FrameRead>;
  readonly context: LiveProbeContext;
  readonly attemptId: string;
  readonly supervisorPid: number;
  readonly deps: RunHostStartDeps;
  readonly environment: Environment;
}): Promise<ProbeObservation> {
  const read = await withFrameDeadline(
    input.frameRead,
    LAYER0_FRAME_CONSUMER_DEADLINE_MS,
  );
  if (read.kind !== "frame" || read.frame.attemptId !== input.attemptId) {
    return { marker: null };
  }
  const attestation = await input.deps.attestProbeSupervisor(
    input.context.serviceLabel,
    input.supervisorPid,
  );
  if (attestation === null) return { marker: null };
  const marker: ProbeMarker = {
    v: 1,
    transitionId: input.context.transitionId,
    probeNonce: input.context.probeNonce,
    serviceLabel: input.context.serviceLabel,
    supervisorPid: input.supervisorPid,
    attestation,
    outcome: mapLayer0FrameToProbeOutcome(read.frame),
  };
  await input.deps.writeProbeMarker(input.environment, marker);
  return { marker };
}

function isReadable(value: unknown): value is Readable {
  return (
    typeof value === "object" &&
    value !== null &&
    "on" in value &&
    typeof value.on === "function"
  );
}

/**
 * Writes the attempt's terminal marker and reports how the child died.
 *
 * Deliberately no longer exits the process. The marker is per-ATTEMPT evidence
 * (Desktop's readiness authority reads it, and `spawn-evidence.ts` pairs it
 * with that attempt's `starting` marker), whereas exiting is a decision about
 * the SUPERVISOR - which now outlives individual attempts. Collapsing the two
 * is what made a crash necessarily fatal to the supervisor.
 */
/**
 * Replace `previous-exit.json` with how this attempt ended. Every child exit
 * the supervisor observes writes one, including a requested restart that
 * writes no terminal marker, so the next host never reads an older attempt's
 * exit as its predecessor's. Best effort: a failure is logged, never thrown.
 */
function recordPreviousExit(options: {
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly previousExit: HostPreviousExit;
}): void {
  try {
    options.deps.writePreviousExit(options.environment, options.previousExit);
  } catch (cause) {
    options.logger.warn("Host supervisor could not record the previous exit", {
      environment: options.environment,
      kind: options.previousExit.kind,
      cause: errorFromUnknown(cause).name,
    });
  }
}

function persistTerminalMarker(options: {
  readonly deps: RunHostStartDeps;
  readonly logger: ILogger;
  readonly environment: Environment;
  readonly phase: Exclude<BootstrapPhase, "starting">;
  readonly fields: BootstrapMarkerFields;
  readonly exitCode: number;
  readonly abnormal: boolean;
  /** How the child ended, for the next host (`previous-exit.json`). */
  readonly previousExit: HostPreviousExit;
}): ChildExitOutcome {
  try {
    options.deps.writeTerminalMarker(
      options.environment,
      options.phase,
      options.fields,
    );
  } catch (cause) {
    options.logger.error(
      "Host supervisor could not persist terminal marker",
      {
        environment: options.environment,
        phase: options.phase,
        exitCode: options.exitCode,
      },
      errorFromUnknown(cause),
    );
  }
  // After the marker, never before it: the marker is readiness authority, and
  // this record only tells the next host what to say about this exit.
  recordPreviousExit(options);
  // Marker persistence is best effort; it must never replace the child's
  // actual exit code or cause a spurious service-manager restart.
  return { exitCode: options.exitCode, abnormal: options.abnormal };
}

export interface ChildExitOutcome {
  readonly exitCode: number;
  // Whether this is the kind of death the relaunch loop exists for. A clean
  // exit (including the incumbent-declined path) and a forwarded shutdown
  // signal are NOT abnormal; a nonzero exit and a fatal signal are.
  readonly abnormal: boolean;
}

// Stamp every marker with the attempt's identity fields. Diagnostics stay
// caller-supplied so write sites remain explicit about which payload they
// attach (project style: no optional/default parameters).
function markerFields(
  attemptId: string,
  supervisorPid: number,
  fields: {
    readonly shell: string | undefined;
    readonly args: readonly string[] | undefined;
    readonly bundle: string | undefined;
    readonly exitCode: number | null | undefined;
    readonly signal: string | null | undefined;
    readonly error: string | undefined;
  },
  // Crash-only enrichment (decoded exit status, diagnostic-report reference,
  // stderr tail). `null` everywhere except the `phase=crashed` writer.
  diagnostics: {
    readonly exitMeaning: string | undefined;
    readonly report: string | undefined;
    readonly stderrTail: string | undefined;
  } | null,
): BootstrapMarkerFields {
  return {
    shell: fields.shell,
    args: fields.args,
    bundle: fields.bundle,
    exitCode: fields.exitCode,
    signal: fields.signal,
    error: fields.error,
    exitMeaning: diagnostics?.exitMeaning,
    report: diagnostics?.report,
    stderrTail: diagnostics?.stderrTail,
    attemptId,
    supervisorPid,
  };
}

function signalNumber(signal: NodeJS.Signals): number {
  // The platform's own table first: the newly crash-classified fatal signals
  // (SIGABRT, SIGSEGV, ...) must map to their real numbers - reporting
  // SIGABRT as the generic 15 fallback (exit 143 instead of 134) misfiles
  // the crash for every consumer of the supervisor's exit code. Some numbers
  // are platform-dependent (SIGBUS is 7 on Linux, 10 on macOS), which is why
  // this is a lookup, not a table.
  const known = osConstants.signals[signal];
  if (typeof known === "number") {
    return known;
  }
  if (signal === "SIGINT") return 2;
  if (signal === "SIGTERM") return 15;
  if (signal === "SIGHUP") return 1;
  if (signal === "SIGKILL") return 9;
  return 15;
}

export interface SpawnInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly windowsVerbatimArguments: boolean;
}

// Wrap a Windows `.cmd`/`.bat` host wrapper (the dev-desktop runtime) in an
// explicit, fully-quoted `cmd.exe /d /s /c "..."` invocation so a wrapper path
// containing spaces survives - bun/Node otherwise hand the spaced path to
// cmd.exe unquoted and it fails with "'C:\Users\Traycer' is not recognized".
// `/s /c "<line>"` makes cmd strip only the OUTERMOST quote pair and run
// `<line>` verbatim, so each token stays individually quoted. Non-Windows and
// real `.exe` hosts (production SEA) spawn directly. Exported for unit tests.
export function resolveSpawnInvocation(
  executable: string,
  args: readonly string[],
): SpawnInvocation {
  if (spawnsThroughCommandWrapper(executable)) {
    const line = [executable, ...args].map((token) => `"${token}"`).join(" ");
    return {
      command: process.env.COMSPEC ?? "cmd.exe",
      args: ["/d", "/s", "/c", `"${line}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: executable, args, windowsVerbatimArguments: false };
}

/** Whether `resolveSpawnInvocation` routes this executable through `cmd.exe`. */
function spawnsThroughCommandWrapper(executable: string): boolean {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
}
