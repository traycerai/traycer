import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { extractExecStartTokens } from "@traycer-clients/shared/host-lifecycle";
import {
  isServiceMutationAuthorityError,
  verifyServiceMutationAuthority,
} from "../mutation-authority";
import { noteStopTargetProgress, runAtStopTargetEdge } from "../stop-target";
import { guardedHostStop } from "../guarded-host-stop";
import { dirname, isAbsolute } from "node:path";
import { hostHomeDir } from "../../store/paths";
import {
  hostHolderProcessGone,
  hostHolderRecordPathIn,
  readHostHolderEvidenceAt,
} from "../../host/holder-record";
import { recordedHostSlotIsEmpty } from "../../host/windows-restart-incumbent";
import { readLiveSupervisorRun } from "../../host/live-supervisor-run";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
  type HostPidMetadataEvidence,
} from "../../host/pid-metadata";
import {
  CLI_ERROR_CODES,
  cliError,
  isErrnoException,
  type CliError,
} from "../../runner/errors";
import { forceStopHostProcessReporting } from "./desktop-agent-shutdown";
import {
  directHostStartInvocation,
  existingFileMode,
  replaceDefinitionFile,
  SERVICE_REFRESH_COMMAND,
  SERVICE_REINSTALL_COMMAND,
  serviceDefinitionRefreshFailed,
  type ServiceDefinitionAppliesAt,
  type ServiceDefinitionForm,
  type ServiceDefinitionRefresh,
  type ServiceDefinitionState,
} from "../service-definition";
import type { CliInvocation } from "../cli-binary";
import { buildCompatibleHostStartScript } from "./host-start-script";
import { fileExists } from "../install-binary";
import { serviceManifestPath, type ServiceLabel } from "../label";
import {
  ProcessRunError,
  ProcessTimeoutError,
  runCommand,
  type RunResult,
} from "../process-runner";
import {
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import type {
  InstallServiceOptions,
  RelaunchRegistration,
  RestartStop,
  ServiceController,
  ServiceStatus,
  StopServiceOptions,
  UninstallServiceOptions,
} from "../index";
import { atServiceInstallEdge, atServiceSpawnEdge } from "../spawn-edge";
import {
  CRASH_REPORT_SCAN_TIMEOUT_MS,
  STDERR_END_WAIT_TIMEOUT_MS,
  STDERR_FLUSH_TIMEOUT_MS,
  SYSTEMCTL_CALL_TIMEOUT_MS,
  SYSTEMCTL_JOB_TIMEOUT_MS,
} from "../spawn-edge-bounds";
import { SYSTEMD_UNIT_SERVICE_DIRECTIVES } from "../systemd-unit-directives";
import {
  tryCooperativeServiceStop,
  tryCooperativeServiceStopWithCause,
} from "./posix-cooperative-stop";
import { requireCooperativeShutdown } from "./required-cooperative-stop";

// Linux service controller - systemd-user. The unit's ExecStart points
// at the per-user CLI binary with `host start` (the slot is baked into
// the CLI build) so an in-place host install never needs a unit-file
// rewrite.
//
// `loginctl enable-linger` is best-effort. The Tech Plan accepts a
// silent skip if polkit would prompt - Doctor surfaces the missing
// linger as a warning so the user can enable it later.

// The pluggable runner seam is live on Linux too: `null` selects the real
// `runCommand`, tests inject a fake to drive the install/uninstall flows
// (preflight, rollback-on-failure) without a systemd instance. Same factory
// signature as macOS/Windows
// (`createMacos|Linux|WindowsController(runner: ProcessRunner | null)`).
export function createLinuxController(
  runner: ProcessRunner | null,
): ServiceController {
  const unverifiedRun: ProcessRunner = runner ?? runCommand;
  const run: ProcessRunner = async (command, args, options) => {
    await verifyServiceMutationAuthority();
    return runAtStopTargetEdge(() => unverifiedRun(command, args, options));
  };
  return {
    install: (options) => installService(options, run),
    uninstall: (options) => uninstallService(options, run, runner === null),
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
      return stopService(
        label,
        run,
        options.force,
        "stop",
        options.onHostAddressed ?? null,
        options.stagedUpdate ? "update" : undefined,
      );
    },
    start: (label) => startService(label, run),
    restart: (label) => restartService(label, run, true),
    hostStartAdoptionLabel: (label) => Promise.resolve(label.id),
    // No longer `stopService` (Q13). A restart's stop must not disarm the
    // service manager, and `systemctl stop` does exactly that - see
    // `stopForRestartService`.
    stopForRestart: (label, options) =>
      stopForRestartService(label, run, options),
    // Consumes `forcedRecycle`, and must (cold review B). A plain
    // `systemctl --user start` no-ops against a unit systemd still considers
    // active - the SAME no-op `forcedRecycle` was invented to name on macOS.
    // So the Linux stop that could not prove the old instance gone would issue
    // a start that does nothing, and the run would proceed to activation over
    // a host still serving the PRE-SWAP bytes: the exact failure the field
    // exists for, on the one platform this round changed.
    //
    // `restart` rather than a second kill: it is an explicit stop job followed
    // by a start, so it tears down whatever still holds the unit and leaves it
    // ACTIVE. That last part is why it is safe here and `stop` is not - the
    // Q13 hazard is a unit left INACTIVE with `Restart=` disarmed, and a
    // restart job never ends there.
    relaunchAfterRestart: async (label, stop) => {
      await refuseWhenUnitNotLoaded(label, "restart", run);
      if (stop.shutdownMode === "require-cooperative") {
        // The addressed host is gone. The unit may already belong to its
        // successor, and waiting for inactivity would block that successor.
        return startService(label, run);
      }
      return stop.forcedRecycle
        ? restartService(label, run, false)
        : startService(label, run);
    },
    relaunchRegistration: (label) => relaunchRegistration(label, run),
    // SMAppService is macOS-only, so there is no second registration path
    // that could compete with systemd's user unit here.
    retireCompetingRegistration: () =>
      Promise.resolve({ kind: "not-applicable" }),
    takeoverDesktopRegistration: () =>
      Promise.resolve({ kind: "not-applicable" }),
  };
}

export type ProcessRunner = typeof runCommand;

/**
 * Proves the user systemd instance is reachable BEFORE anything is changed.
 *
 * `systemctl --user` needs a per-user service manager on a session bus, and
 * that is exactly what does not exist on a WSL distro without systemd
 * enabled, in a `sudo su <user>` shell, or over SSH to a box whose logind
 * never started a user manager. The previous order wrote the unit file
 * first and then let `daemon-reload` throw a raw `ProcessRunError`: an
 * orphan unit file left behind, and a stack trace naming neither systemd
 * nor WSL. Failing here fails with nothing installed and an error that
 * says what to do.
 *
 * A restart needs the same proof for the same reason, and had none: its
 * signal ladder is `systemctl --user kill`, which tolerates a non-zero exit,
 * so on a box with no user manager it waited out the whole ladder (and with
 * `--force` killed the host process directly) before the relaunch's
 * `systemctl --user restart` surfaced the raw bus error as
 * `E_SERVICE_CONTROL_FAILED`. Nothing could have restarted that host, so the
 * unit is not signalled. The restart message makes no claim about processes
 * a caller stopped before reaching here (`host free-port-and-restart` ends
 * the port owner first), or about a manager lost between the stop leg and the
 * relaunch.
 */
async function assertSystemdUserReachable(
  label: ServiceLabel,
  run: ProcessRunner,
  operation: "install" | "restart",
): Promise<void> {
  try {
    await run(
      "systemctl",
      ["--user", "show", "--property=Version", "--value"],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: false,
      },
    );
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    const wslGuidance =
      "If this is WSL, enable systemd ('[boot]' / 'systemd=true' in /etc/wsl.conf, then 'wsl --shutdown' from Windows). ";
    if (operation === "restart") {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          `the systemd user manager is not reachable, so the ${unitName(label)} service cannot be restarted: ${describeCause(cause)}. ` +
          wslGuidance +
          `On a headless machine, log in through a systemd session or enable lingering ('loginctl enable-linger').`,
        details: {
          unit: unitName(label),
          cause: describeCause(cause),
          userManagerReachable: false,
        },
        exitCode: 1,
      });
    }
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message:
        `the systemd user manager is not reachable, so the ${unitName(label)} service cannot be installed: ${describeCause(cause)}. ` +
        wslGuidance +
        `On a headless machine, log in through a systemd session first. Nothing was installed.`,
      details: { unit: unitName(label), cause: describeCause(cause) },
      exitCode: 1,
    });
  }
}

async function installService(
  options: InstallServiceOptions,
  run: ProcessRunner,
): Promise<void> {
  await assertSystemdUserReachable(options.label, run, "install");
  // Linger BEFORE the install edge, not after the start it outlives. It is
  // the one step here that neither the unit nor its launch depends on, and it
  // can run for its whole 30s: issued after `enable --now`, it held the
  // controller call open past the launch, and the host-start lease - whose ack
  // wait only begins when this call returns - out past the bound
  // `HOST_START_ADOPTION_MAX_AGE_MS` documents (62s + 30s + 50s = 142s against
  // 140s). Here it runs off the grant's clock entirely. Best-effort and
  // idempotent either way, so a publication or install that then fails leaves
  // behind only what the doctor would have asked for.
  if (options.enableLinger) {
    await tryEnableLinger(run);
  }
  await letEndingRunEnd(options.label, run);
  // The install edge: the grant is published here, in front of the unit
  // write, so a publication that cannot be made leaves the unit file, its
  // enablement and a running host exactly as they were. The reachability
  // probe and linger above write no part of the service. The `enable --now`
  // edge below returns this same publication.
  await atServiceInstallEdge();
  const manifestPath = serviceManifestPath(options.label);
  await verifyServiceMutationAuthority();
  await mkdir(dirname(manifestPath), { recursive: true });
  await verifyServiceMutationAuthority();
  await writeFile(
    manifestPath,
    buildUnit({ label: options.label, cli: options.cli }),
    "utf8",
  );
  // Roll the write back: a unit file systemd was never told about (or
  // refused to enable) must not outlive the failed install - it would sit
  // in ~/.config/systemd/user as an orphan that a later daemon-reload
  // silently registers. The systemctl cleanup steps are best-effort; the
  // removal is not, because whether the file is gone is what the operator is
  // told. Either way the error they see is the install failure, not the
  // rollback's.
  //
  // `enable --now` is enable-then-start as two separate steps: a start
  // failure after a successful enable leaves the enablement symlinks in
  // place (systemd does not roll them back), so `disable` must run BEFORE
  // the manifest is removed - otherwise the surviving symlinks point at a
  // unit file that no longer exists.
  const rollBackUnit = async (): Promise<void> => {
    await run(
      "systemctl",
      ["--user", "disable", "--now", unitName(options.label)],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    ).catch((cause) => {
      if (isServiceMutationAuthorityError(cause)) throw cause;
    });
    await verifyServiceMutationAuthority();
    await rm(manifestPath, { force: true });
    await run("systemctl", ["--user", "daemon-reload"], {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    }).catch((cleanupCause) => {
      if (isServiceMutationAuthorityError(cleanupCause)) throw cleanupCause;
    });
  };
  const registrationFailed = async (cause: unknown): Promise<never> => {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    let rolledBack = "the partially-written unit file was removed";
    try {
      await rollBackUnit();
    } catch (rollBackCause) {
      if (isServiceMutationAuthorityError(rollBackCause)) throw rollBackCause;
      rolledBack = `removing the partially-written unit file failed too: ${describeCause(rollBackCause)}`;
    }
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `systemd registration failed for ${unitName(options.label)}: ${describeCause(cause)} (${rolledBack})`,
      details: { unit: unitName(options.label), cause: describeCause(cause) },
      exitCode: 1,
    });
  };
  // daemon-reload picks up the new unit; enable --now both registers
  // the auto-start and starts the unit immediately.
  await run("systemctl", ["--user", "daemon-reload"], {
    env: undefined,
    cwd: undefined,
    timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: false,
  }).catch(registrationFailed);
  // A spawn edge: `enable --now` starts the unit. Already published at the
  // install edge above; this returns the same publication.
  await atServiceSpawnEdge();
  await run(
    "systemctl",
    ["--user", "enable", "--now", unitName(options.label)],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_JOB_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    },
  ).catch(registrationFailed);
}

/** How long a supervisor can outlive its host: its report scan and its stderr. */
const ENDING_RUN_WAIT_MS =
  CRASH_REPORT_SCAN_TIMEOUT_MS +
  STDERR_FLUSH_TIMEOUT_MS +
  STDERR_END_WAIT_TIMEOUT_MS;

/**
 * Waits for a run of the unit whose host has already ended. `enable --now`
 * starts nothing on a unit that is still active, so a supervisor that exits
 * right after it left the install reporting success with the host off.
 *
 * Only a supervisor that has recorded itself, and so has spawned a host, is
 * waited for, and only while no live host is published. That is also true of a
 * host still booting and of a relaunch, which this cannot tell from an end. So
 * the wait is short, and a run that outlasts it stays as it is: its supervisor
 * is there to bring the host up. In front of the install edge, off the grant's
 * clock.
 */
async function letEndingRunEnd(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  if ((await readLiveSupervisorRun(label.environment)) === null) return;
  const deadline = performance.now() + ENDING_RUN_WAIT_MS;
  const before = await readUnitRunState(label, run, ENDING_RUN_WAIT_MS);
  if (before?.activeState !== "active") return;
  for (;;) {
    const published = await readHostPidMetadata(label.environment);
    if (published !== null && !publishedHostProcessGone(published)) return;
    const remainingMs = Math.ceil(deadline - performance.now());
    if (remainingMs <= 0) return;
    await sleep(Math.min(FORCE_STOP_POLL_MS, remainingMs));
    const state = await readUnitRunState(label, run, remainingMs);
    if (state !== null && unitRunEnded(state, before)) return;
  }
}

async function tryEnableLinger(run: ProcessRunner): Promise<void> {
  const user = process.env.USER ?? process.env.USERNAME ?? "";
  if (user.length === 0) return;
  // Tolerate non-zero exit so a polkit prompt or already-enabled state
  // doesn't fail the install. Doctor flags the absence later.
  await run("loginctl", ["enable-linger", user], {
    env: undefined,
    cwd: undefined,
    timeoutMs: 30_000,
    tolerateNonZeroExit: true,
  });
}

async function uninstallService(
  options: UninstallServiceOptions,
  run: ProcessRunner,
  systemRunner: boolean,
): Promise<void> {
  const confirmIdle = async () => {
    if (!options.removalStopped && !options.force) return "idle";
    const state = await linuxRemovalState(
      options.label,
      systemRunner ? null : run,
      null,
    );
    if (state === null)
      throw cliError({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message: "Could not confirm the host service stopped. Try again.",
        details: null,
        exitCode: 1,
      });
    return state;
  };
  await verifyServiceMutationAuthority();
  if ((await confirmIdle()) === "absent") return;
  options.onRemovalStarted?.();
  const disabled = await run(
    "systemctl",
    ["--user", "disable", "--now", unitName(options.label)],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: 15_000,
      tolerateNonZeroExit: true,
    },
  );
  if (
    disabled.exitCode !== 0 &&
    (options.removalStopped ||
      options.force ||
      (await fileExists(serviceManifestPath(options.label))))
  )
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: "Could not disable the host service. Try again.",
      details: { unit: unitName(options.label) },
      exitCode: 1,
    });
  await verifyServiceMutationAuthority();
  await confirmIdle();
  await rm(serviceManifestPath(options.label), { force: true });
  await run("systemctl", ["--user", "daemon-reload"], {
    env: undefined,
    cwd: undefined,
    timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  });
  // A unit that ended up `failed` (e.g. it restart-looped before this
  // uninstall) leaves a failed entry in the user manager even after its
  // file is gone; clear it so `systemctl --user list-units` and
  // `is-system-running` stop reporting a service that no longer exists.
  await run("systemctl", ["--user", "reset-failed", unitName(options.label)], {
    env: undefined,
    cwd: undefined,
    timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  }).catch((cause) => {
    if (isServiceMutationAuthorityError(cause)) throw cause;
  });
}

async function statusService(label: ServiceLabel): Promise<ServiceStatus> {
  const manifestExists = await fileExists(serviceManifestPath(label));
  if (!manifestExists) {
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
 * The restart half's stop: take the host down WITHOUT disarming systemd.
 *
 * ## Why this cannot be `systemctl stop` (Q13)
 *
 * `systemctl --user stop` puts the unit in `inactive`, and `Restart=` does
 * not apply to a unit stopped that way - this file already relies on that,
 * in `cancelScheduledAutoRestart`, which uses a stop precisely BECAUSE it
 * cancels a scheduled relaunch. So an update's pre-swap stop turned the
 * service manager off with the manager's own off-switch, and the only thing
 * that turned it back on was the CLI that had just promised the restart. Kill
 * that CLI between the stop and the start - the Linux E6L wedge - and nothing
 * on a CLI-only install ever brings the host back: the reconciler that could
 * lives inside the host that is down.
 *
 * Signalling the unit leaves it loaded and its restart policy armed, so the
 * manager is still the actor that finishes what this stop started. What
 * decides whether the relaunched supervisor may actually spawn is the attempt
 * record, not this function.
 *
 * ## The ladder is now OURS, and that is not a workaround
 *
 * PLATFORM SEMANTICS, citation not pin, because systemd owns it and no test
 * here can observe it: `systemctl kill` delivers a signal and returns - it
 * runs no stop JOB - so `TimeoutStopSec` does not apply to this path at all.
 * Nothing escalates but us. The ladder below is therefore the sole deadline,
 * and it is derived from the host's own force-exit watchdog rather than from
 * a unit directive, exactly as the force path's is.
 *
 * ## Confirmation is INSTANCE-BOUND, and must be
 *
 * Two obvious confirmations are both wrong here, and wrong because of this
 * very change. Unit state never settles to `inactive` any more - the manager
 * is armed, so it keeps starting supervisors. And endpoint liveness is worse
 * than useless: a relaunched host ANSWERS the probe, so "something is
 * serving" would report the old instance alive when it is gone, or a
 * replacement as the thing we signalled.
 *
 * So the question is "is THIS process gone", asked against the identity
 * captured BEFORE the signal. `publishedHostProcessGone` answers it with the
 * polarity this needs: `false` means "not proven gone", never "proven alive".
 *
 * A host that published no identity at all - a pre-stamp `pid.json`, or a
 * platform whose probe returned nothing - is therefore UNPROVABLE, not gone.
 * It falls through to `forcedRecycle: true`, which is the safe direction: a
 * needless recycle costs a restart, a false "gone" activates over a host that
 * is still running.
 *
 * ## Three answers, not two, and the third one pays
 *
 * Unprovable is not one case. A record that is ABSENT means nothing was
 * published and no grace is owed - the ladder may run straight through. A
 * record that is UNREADABLE means we cannot tell, and the host it names may be
 * draining right now, so the ladder serves its full budget before escalating
 * and again before giving up (see `waitForSignalledHostGone`). Both still end
 * at `forcedRecycle: true`; what differs is what the host is given first.
 *
 * That has a price and it lands on `--force`: `host restart --force` against
 * an unreadable `pid.json` now pays the host's own force-exit watchdog -
 * `SHUTDOWN_FORCE_EXIT_MS` plus the margin, then the SIGKILL grace - before
 * reporting. That is the correct direction (the alternative is SIGKILL with no
 * grace at all, on a record whose unreadability is not evidence of anything),
 * and it is exactly what the same command already costs against a record that
 * reads and names a live host. An unreadable record is never cheaper than a
 * live one, because it may be one.
 */
// The exhausted-ladder path is untestable at production timing: proving the
// escalation runs means letting the SIGTERM grace expire, and that grace is
// the host's own force-exit watchdog. Tests inject a short ladder here.
// Mirrors `setSwapRenameDelaysForTests`'s shape. Never set in production.
let restartStopGracesOverrideMs: {
  readonly sigtermMs: number;
  readonly sigkillMs: number;
} | null = null;
export function setRestartStopGracesForTests(
  graces: { readonly sigtermMs: number; readonly sigkillMs: number } | null,
): void {
  restartStopGracesOverrideMs = graces;
}

function restartStopGraces(): {
  readonly sigtermMs: number;
  readonly sigkillMs: number;
} {
  return (
    restartStopGracesOverrideMs ?? {
      sigtermMs: FORCE_STOP_SIGTERM_GRACE_MS,
      sigkillMs: FORCE_STOP_SIGKILL_GRACE_MS,
    }
  );
}

async function stopForRestartService(
  label: ServiceLabel,
  run: ProcessRunner,
  options: StopServiceOptions,
): Promise<RestartStop> {
  const { force } = options;
  // Before the evidence read and before any signal, `--force` included: its
  // escalation reaches the host process directly, and a restart that has no
  // user manager to relaunch it would only leave that host down. The unit is
  // asked for the same reason, with the question the relaunch asks.
  await assertSystemdUserReachable(label, run, "restart");
  await refuseWhenUnitNotLoaded(label, "restart", run);
  if (!force && options.shutdownMode === "require-cooperative") {
    const stopped = await requireCooperativeShutdown(
      label.environment,
      "restart",
      options,
    );
    return {
      forcedRecycle: false,
      shutdownMode: options.shutdownMode,
      ...(stopped === "stopped" ? { cooperativeExit: true } : {}),
    };
  }
  if (!force && (await stopRunForCooperativeRestart(label, run))) {
    return { forcedRecycle: false };
  }
  const graces = restartStopGraces();
  // BEFORE the signal. Captured afterwards, this would read whatever the
  // armed manager has started since, and confirm the death of a process that
  // was never signalled.
  //
  // EVIDENCE, not the folding read: "no record" and "could not read the
  // record" are different facts here and only one of them means no grace is
  // owed. See `waitForSignalledHostGone`.
  const signalled = await readHostPidMetadataEvidence(label.environment);
  await killUnit(label, run, "SIGTERM");
  if (await waitForSignalledHostGone(signalled, graces.sigtermMs)) {
    return { forcedRecycle: false };
  }
  await killUnit(label, run, "SIGKILL");
  if (await waitForSignalledHostGone(signalled, graces.sigkillMs)) {
    return { forcedRecycle: false };
  }
  // The signalled instance could not be proven gone through the unit's own
  // cgroup. For an ordinary restart that is simply `forcedRecycle`: the
  // relaunch recycles instead of starting, and the update proceeds.
  //
  // A forced restart must escalate and report failure if the host hangs.
  //
  // So the last escalation is restored, with the operation carried through
  // so the message names `host restart --force` rather than `host stop
  // --force`. It reaches the host process directly, outside the unit's
  // cgroup, which is the one place left that a unit-scoped kill cannot.
  if (force) {
    await finishForcedStopForPublishedHost(label, "restart", null);
  }
  // `true` even when the forced stop above SUCCEEDED, and that is deliberate
  // rather than a missed branch (cold review B: the obvious tidy here returns
  // `false`, which is the dangerous direction).
  //
  // What a successful `finishForcedStopForPublishedHost` proves is that the
  // PUBLISHED host is gone. It says nothing about the unit instance this
  // function signalled, which the ladder above already failed to prove dead -
  // and the manager is still armed, so a replacement may be starting anyway.
  // `false` would tell the relaunch to `systemctl start`, which no-ops against
  // a unit systemd still considers active; the update would then activate over
  // whatever is still serving. A needless recycle costs one restart. A false
  // "gone" costs the swap.
  return { forcedRecycle: true };
}

async function killUnit(
  label: ServiceLabel,
  run: ProcessRunner,
  signal: "SIGTERM" | "SIGKILL",
): Promise<void> {
  await run(
    "systemctl",
    ["--user", "kill", `--signal=${signal}`, unitName(label)],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    },
  );
}

/**
 * Poll until the instance we signalled is provably gone, or the budget runs
 * out. `false` is always "could not prove", never "still alive".
 *
 * ## Why this takes EVIDENCE and not a folded `HostPidMetadata | null`
 *
 * `readHostPidMetadata` folds "no record" and "could not read the record" into
 * one `null`, and `pid-metadata.ts` says at the fold itself that this is
 * "right for discovery … and wrong for a gate that must fail closed: a torn or
 * momentarily unreadable record is not evidence that no host is running".
 *
 * An unreadable record during a rewrite must not cut short the SIGTERM
 * grace and trigger immediate SIGKILL. The final `forcedRecycle` value
 * alone cannot reveal that timing error.
 */
async function waitForSignalledHostGone(
  signalled: HostPidMetadataEvidence,
  timeoutMs: number,
): Promise<boolean> {
  // Nothing was published, so there is no instance to prove anything about
  // and nothing that a grace could protect. Unprovable, and the caller treats
  // that as a forced recycle.
  if (signalled.kind === "absent") return false;
  // Unreadable is the case the fold used to hide. There is no identity to
  // poll, so this can never return `true` - but the reason it cannot is our
  // ignorance, not the host's absence, and escalating on ignorance kills a
  // host that is exiting exactly as designed. So it costs what a LIVE record
  // costs: the full budget, then "could not prove". An unreadable record must
  // never be cheaper than a live one, because it may be one.
  if (signalled.kind === "unreadable") {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, timeoutMs);
    });
    return false;
  }
  const metadata = signalled.metadata;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (publishedHostProcessGone(metadata)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, FORCE_STOP_POLL_MS);
    });
  }
}

type PlainStopConfirmation =
  | { readonly kind: "stopped" }
  | { readonly kind: "running"; readonly pid: number }
  | { readonly kind: "unconfirmed" };

// Whether a plain stop took effect. Fails closed: only "nothing published"
// or a published process proven gone counts as stopped, and that is judged by
// what is published AFTER the stop, whatever was published before it. An
// unreadable record may belong to a live host mid-write, so it is not
// evidence either way.
async function confirmPlainStop(
  before: HostPidMetadataEvidence,
  environment: ServiceLabel["environment"],
): Promise<PlainStopConfirmation> {
  if (before.kind === "read") {
    if (
      !publishedHostProcessGone(before.metadata) &&
      !(await waitForSignalledHostGone(before, restartStopGraces().sigtermMs))
    ) {
      return { kind: "running", pid: before.metadata.pid };
    }
  } else if (before.kind === "unreadable") {
    // No identity to wait on: give it the same grace a live record gets,
    // then look again.
    await waitForSignalledHostGone(before, restartStopGraces().sigtermMs);
  }
  // What was published before the stop - nothing, a process already gone, or
  // one that has exited since - is not the host being gone. A host can
  // publish while `systemctl stop` is awaited (a unit still starting, a
  // terminal run), and a stop job that timed out leaves the unit failed, so
  // `Restart=on-failure` starts a replacement. Ask what is published now.
  const after = await readHostPidMetadataEvidence(environment);
  if (after.kind === "absent") return { kind: "stopped" };
  if (after.kind === "unreadable") return { kind: "unconfirmed" };
  return publishedHostProcessGone(after.metadata)
    ? { kind: "stopped" }
    : { kind: "running", pid: after.metadata.pid };
}

/** The plain-stop refusal is shared by the adapter and the park's exit check. */
export function linuxPlainStopFailure(
  label: ServiceLabel,
  operation: "stop" | "restart",
  confirmed: Exclude<PlainStopConfirmation, { readonly kind: "stopped" }>,
): Error {
  const pid = confirmed.kind === "running" ? confirmed.pid : null;
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message:
      pid === null
        ? `host ${operation}: could not confirm the host stopped, because its pid record is unreadable. Run 'traycer host status' to check, or re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`
        : `host ${operation}: the host (pid=${pid}) is still running after the stop request; stop did not take effect. Re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`,
    details: { unit: unitName(label), pid },
    exitCode: 1,
  });
}

/**
 * The host stopped as asked, and its supervisor may not have exited yet: a
 * start that finds the unit still `active` starts nothing. One that finds it
 * `deactivating` is queued by systemd behind that end.
 */
async function letStoppedHostsRunEnd(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  const stopped = await readUnitRunState(label, run, SYSTEMCTL_CALL_TIMEOUT_MS);
  if (stopped?.activeState !== "active") return;
  await waitForUnitRunEnd(
    label,
    run,
    (state) =>
      state.activeState === "deactivating" || unitRunEnded(state, stopped),
    "The host stopped, but its background service did not finish stopping.",
  );
}

async function stopService(
  label: ServiceLabel,
  run: ProcessRunner,
  force: boolean,
  operation: "stop" | "restart",
  // See `StopServiceOptions.onHostAddressed`: reported from this route's own
  // read of the record, immediately before the unit is told to stop.
  onHostAddressed: (() => void) | null,
  restartCause: "update" | undefined,
): Promise<void> {
  let reportToFallback = onHostAddressed;
  const reportAddressed = (): void => {
    reportToFallback?.();
    reportToFallback = null;
  };
  if (
    !force &&
    (await tryCooperativeServiceStopWithCause(
      label.environment,
      operation,
      reportAddressed,
      restartCause,
    ))
  ) {
    await letStoppedHostsRunEnd(label, run);
    return;
  }
  const before = await readHostPidMetadataEvidence(label.environment);
  if (before.kind === "read" && !publishedHostProcessGone(before.metadata)) {
    reportAddressed();
  }
  await run("systemctl", ["--user", "stop", unitName(label)], {
    env: undefined,
    cwd: undefined,
    timeoutMs: 15_000,
    tolerateNonZeroExit: true,
  });
  if (guardedHostStop() !== undefined) noteStopTargetProgress("stop-ran");
  if (!force) {
    // The plain stop asks and never escalates, but it must not report a stop
    // that did not happen. A host whose event loop is wedged ignores SIGTERM
    // and outlives the 15 s subprocess; one running outside the unit is not
    // touched by `systemctl stop` at all. Give the published instance the
    // same grace `--force` gives it before escalating (by then systemd's own
    // `TimeoutStopSec` kill has landed on a unit-managed host), and if it is
    // still there, say so and name the one stop that ends it.
    const confirmed = await confirmPlainStop(before, label.environment);
    if (confirmed.kind !== "stopped") {
      throw linuxPlainStopFailure(label, operation, confirmed);
    }
    return;
  }
  // `--force` promises the host is DOWN when this returns, and the plain
  // stop above cannot promise that: the runner caps the subprocess at 15s
  // while the stop job may run for the unit's whole `TimeoutStopSec` (47s,
  // or systemd's 90s default on a unit not yet re-registered), so a
  // host that survives SIGTERM outlives the subprocess and a bare return
  // would report a stop that has not happened. Confirm through systemd's own
  // unit state - never a pid, so a recycled pid.json entry cannot misdirect
  // this - and escalate with `systemctl kill -s SIGKILL`, which signals the
  // unit's OWN cgroup.
  if (await waitForUnitInactive(label, run, FORCE_STOP_SIGTERM_GRACE_MS)) {
    await cancelScheduledAutoRestart(label, run);
    // Re-confirm AFTER the cancel. The settle just observed can be a crash
    // (`failed`) whose Restart=on-failure relaunch already fired - the
    // cancel then races or tears down that replacement, and its runner
    // failures and timeouts are deliberately swallowed, so the cancel
    // itself vouches for nothing. Only a fresh positive read may. An
    // unconfirmed cancel falls through to the SIGKILL escalation instead of
    // reporting a stop it cannot prove.
    if (await waitForUnitInactive(label, run, FORCE_STOP_CONFIRM_GRACE_MS)) {
      await finishForcedStopForPublishedHost(
        label,
        operation,
        reportToFallback,
      );
      return;
    }
  }
  await run(
    "systemctl",
    ["--user", "kill", "--signal=SIGKILL", unitName(label)],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    },
  );
  // Cancel BEFORE polling: if the plain stop above never registered a stop
  // job (a transient user-bus failure is swallowed by tolerateNonZeroExit),
  // the SIGKILL lands outside any stop request and `Restart=on-failure`
  // schedules a relaunch in RestartSec - the unit would sit in
  // activating(auto-restart) and the poll below would time out over a host
  // that IS down. The renewed stop both cancels that schedule and lets the
  // state settle at inactive/failed.
  await cancelScheduledAutoRestart(label, run);
  if (await waitForUnitInactive(label, run, FORCE_STOP_SIGKILL_GRACE_MS)) {
    await finishForcedStopForPublishedHost(label, operation, reportToFallback);
    return;
  }
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `host stop --force: unit ${unitName(label)} is still active after SIGKILL; stop did not take effect.`,
    details: { unit: unitName(label) },
    exitCode: 1,
  });
}

// A settled unit state is not yet proof that NOTHING is scheduled: the unit
// can settle at `failed` because the host CRASHED during the grace rather
// than exiting from our stop request, and `Restart=on-failure` then has a
// relaunch scheduled for RestartSec later - reporting success and purging
// pid.json right before systemd resurrects the host. `systemctl stop` on a
// unit in auto-restart cancels the scheduled relaunch, and is a no-op on a
// unit that is genuinely down, so issuing it after (or around) every
// confirmation is pure insurance. Best-effort: the confirmation itself is
// the poll's job, not this call's.
async function cancelScheduledAutoRestart(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  try {
    await run("systemctl", ["--user", "stop", unitName(label)], {
      env: undefined,
      cwd: undefined,
      timeoutMs: 15_000,
      tolerateNonZeroExit: true,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    // The runner itself failing must not fail a stop the poll confirmed.
  }
}

// The confirmed-down unit is only HALF of what `--force` promises: pid.json
// can name a live host running OUTSIDE the unit (started manually, or
// orphaned by a corrupted teardown), and `is-active` says nothing about it.
// Silently succeeding would leave that host serving - and a
// `restart --force` would then start the unit BESIDE it, manufacturing the
// dual-host state the rest of this codebase actively fights. Finish with
// the same child-kill engine the macOS force paths use: it re-reads
// pid.json, identity-gates every signal, SIGTERM→SIGKILLs a live occupant,
// and purges the record only on an exact instance match - so the Linux
// contract becomes the macOS contract, "unit down AND published host down,
// or a loud failure".
//
// Outcome mapping differs from the macOS ENTRY paths on `no-metadata`
// deliberately: there the child engine is the whole stop, so nothing-to-kill
// is a failure ("a booting host may not have published yet"); here the unit
// teardown already ran with positive confirmation, and an absent record is
// the NORMAL trace of a host that exited gracefully and unlinked its own
// file - success, nothing further to finish.
/**
 * The clause both forced-stop failures open with - and Q13 made it false on
 * one of the two paths (cold review B).
 *
 * Only the VERB was parameterised when `stopForRestart` started reusing this
 * function; the PREMISE stayed "the systemd unit is stopped". That is true
 * after `stop --force`, which really does run `systemctl stop`. It is false
 * after `restart --force`: the ladder is `systemctl kill`, which runs no stop
 * job, so the unit stays LOADED with `Restart=` armed and `RestartSec=5` means
 * systemd is very likely starting a replacement while the operator reads the
 * message. This is the sentence someone reads while deciding whether their
 * host is down, so it has to describe the world they are actually in.
 */
function forcedStopPremise(operation: "stop" | "restart"): string {
  return operation === "stop"
    ? "the systemd unit is stopped"
    : "the unit was signalled and remains armed, so systemd will relaunch it";
}

/**
 * What to actually do about it, which differs for the same reason.
 *
 * "Remove the stale record and reinstall" is advice for a unit that is down
 * and staying down. Given to someone whose unit is cycling it is worse than
 * unhelpful - it invites an uninstall in the middle of a relaunch.
 */
function forcedStopRemediation(operation: "stop" | "restart"): string {
  return operation === "stop"
    ? "Retry in a moment; if the host is known dead, remove the stale record via 'traycer host service uninstall' and reinstall."
    : "Retry in a moment; a replacement host is probably already starting, so check 'traycer host status' before intervening - do not uninstall a unit that is still cycling.";
}

async function finishForcedStopForPublishedHost(
  label: ServiceLabel,
  operation: "stop" | "restart",
  // `null` once the route's own pre-`systemctl` read has reported; otherwise
  // the engine reports a host that published only AFTER that read and is
  // killed here, so no actuator on this route signals silently and none
  // reports twice.
  onHostAddressed: (() => void) | null,
): Promise<void> {
  const outcome = await forceStopHostProcessReporting(
    label.environment,
    operation,
    onHostAddressed,
  );
  const premise = forcedStopPremise(operation);
  switch (outcome.kind) {
    case "stopped":
    case "no-host":
    case "no-metadata":
      return;
    case "identity-unverified":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host ${operation} --force: ${premise}, but pid.json names pid=${outcome.pid} and its identity cannot be verified (the pid may have been recycled), so refusing to signal it. ${forcedStopRemediation(operation)}`,
        details: { unit: unitName(label), pid: outcome.pid },
        exitCode: 1,
      });
    case "hung":
      // "MAY come up beside it" is hedged on purpose, and the hedge is load
      // bearing - do not harden it to "will" (reviewer C). The two-host
      // reading assumes the survivor is genuinely OUTSIDE the unit, which is
      // the case this message names and the one that costs a data dir. It is
      // not the only way to survive SIGKILL: a process INSIDE the cgroup stuck
      // in uninterruptible sleep survives it too, and there the unit stays
      // active, systemd relaunches nothing, and the operator has one stuck
      // process rather than two hosts.
      //
      // Nothing here can tell those apart, which is why the remedy is the same
      // either way - `host status` first, before intervening. The sentence
      // describes the worse branch because that is the one worth planning for;
      // stating it as certain would send an operator hunting a second host
      // that does not exist.
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host ${operation} --force: ${premise}, but the published host (pid=${outcome.pid}, running outside the unit) survived SIGKILL through the exit grace; the stop did not take effect.${
          operation === "restart"
            ? " A relaunched host may come up beside it, so treat this as two hosts over one data dir until the survivor is dealt with."
            : ""
        }`,
        details: { unit: unitName(label), pid: outcome.pid },
        exitCode: 1,
      });
  }
}

// Mirrors the macOS force-stop grace: the host's own force-exit watchdog
// bounds a graceful SIGTERM shutdown, so waiting any less would escalate
// over a host that is draining exactly as designed.
const FORCE_STOP_SIGTERM_GRACE_MS =
  SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;
const FORCE_STOP_SIGKILL_GRACE_MS = 10_000;
// Post-cancel re-confirmation window. The cancel's own subprocess blocks up
// to 15s tearing down any replacement it caught mid-start, so by the time
// this poll begins a torn-down unit has usually settled; one that has not
// falls through to the SIGKILL escalation.
const FORCE_STOP_CONFIRM_GRACE_MS = 10_000;
const FORCE_STOP_POLL_MS = 500;

/**
 * Polls `systemctl is-active` until the unit POSITIVELY reports a settled
 * state (`inactive`/`failed`/`unknown` on stdout) or the deadline passes.
 * Only a recognized state is evidence: `is-active` reports settled states
 * through a nonzero exit WITH the state on stdout, but a probe that cannot
 * reach the user manager at all ("Failed to connect to bus") also exits
 * nonzero - printing nothing - and says nothing about the unit. Anything
 * unrecognized reads as NOT settled, so the caller escalates or fails
 * loudly rather than reporting a stop it could not confirm.
 */
async function waitForUnitInactive(
  label: ServiceLabel,
  run: ProcessRunner,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const settled = await probeUnitSettled(label, run);
    if (settled) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, FORCE_STOP_POLL_MS);
    });
  }
}

async function probeUnitSettled(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<boolean> {
  let result: RunResult;
  try {
    result = await run("systemctl", ["--user", "is-active", unitName(label)], {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return false;
  }
  const state = result.stdout.trim();
  // POSITIVE confirmation only. An exclusion list ("not active, not
  // activating, ...") would also match an EMPTY answer - which is what a
  // probe that could not reach the systemd user manager produces
  // (`tolerateNonZeroExit` resolves it: nonzero exit, error on stderr,
  // nothing on stdout) - and would report a stop this command never
  // confirmed. `inactive`/`failed` are systemd's settled states; `unknown`
  // is older systemctl's answer for a unit that is not loaded at all.
  // Everything else - including `activating` (something is bringing the
  // unit UP), `deactivating`, and any unrecognized or empty answer - reads
  // as not settled, and the caller keeps waiting, escalates, or fails
  // loudly.
  return state === "inactive" || state === "failed" || state === "unknown";
}

/** Prove the unit is down and has no queued job. Disable also requires absence. */
export async function linuxServiceTeardownSettled(
  label: ServiceLabel,
  operation: "stop" | "disable",
  runner: ProcessRunner | null,
): Promise<boolean> {
  if (operation === "disable") {
    try {
      await lstat(serviceManifestPath(label));
      return false;
    } catch (cause) {
      if (!isErrnoException(cause) || cause.code !== "ENOENT") return false;
    }
  }
  if (runner === null && (await linuxSystemdManagerAbsent())) return true;
  const state = await settledUnit(label, runner ?? runCommand, null);
  return operation === "disable" ? state === "absent" : state !== null;
}

async function settledUnit(
  label: ServiceLabel,
  run: ProcessRunner,
  explain: ((message: string) => void) | null,
): Promise<"absent" | "idle" | "registration-unknown" | null> {
  const result = await run(
    "systemctl",
    [
      "--user",
      "--all",
      "show",
      "--property=ActiveState,SubState,MainPID,ControlPID,Job,LoadState,UnitFileState",
      unitName(label),
    ],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    explain?.(
      "Couldn't check the host service. Sign in to this computer as the user who installed Traycer and try again from that login session.",
    );
    return null;
  }
  const fields = new Map<string, string>();
  for (const line of result.stdout.split("\n")) {
    const equals = line.indexOf("=");
    if (equals !== -1)
      fields.set(line.slice(0, equals), line.slice(equals + 1));
  }
  const state = fields.get("ActiveState");
  const substate = fields.get("SubState");
  if (
    (state !== "inactive" && state !== "failed") ||
    (substate !== "dead" && substate !== "failed") ||
    fields.get("MainPID") !== "0" ||
    fields.get("ControlPID") !== "0" ||
    fields.get("Job") !== ""
  )
    return null;
  if (
    fields.get("LoadState") === "not-found" &&
    fields.get("UnitFileState") === ""
  )
    return "absent";
  if (fields.get("LoadState") === "masked") {
    explain?.(
      "The host service is masked. Run 'systemctl --user unmask " +
        unitName(label) +
        "' if you want to remove it, then try again.",
    );
  }
  return fields.get("LoadState") === "loaded" ? "idle" : "registration-unknown";
}

// A host may own the data root before it publishes pid.json. Check the
// manager as well: an activating unit need not have written either file.
export async function linuxRemovalState(
  label: ServiceLabel,
  runner: ProcessRunner | null,
  explain: ((message: string) => void) | null,
): Promise<"idle" | "absent" | null> {
  try {
    const state =
      runner === null && (await linuxSystemdManagerAbsent())
        ? "absent"
        : await settledUnit(label, runner ?? runCommand, explain);
    if (state === null || state === "registration-unknown") return null;
    const holder = await readHostHolderEvidenceAt(
      hostHolderRecordPathIn(hostHomeDir(label.environment)),
      label.environment,
    );
    if (
      holder.kind === "unreadable" ||
      (holder.kind === "read" && !hostHolderProcessGone(holder.holder))
    )
      return null;
    if (!recordedHostSlotIsEmpty(label.environment)) return null;
    if (state === "absent") {
      try {
        await lstat(serviceManifestPath(label));
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT") return "absent";
        throw error;
      }
      return null;
    }
    return state;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return null;
  }
}

/**
 * Whether systemd could start this unit's host on its own before a swap lands.
 *
 * The same hazard as macOS's `macosServiceMayRespawn`, through the same seam:
 * `statusService` here also reports purely from `pid.json`, so a unit sitting
 * in `Restart=on-failure`'s relaunch window reads `stopped` while systemd is
 * about to bring it back.
 *
 * `systemctl is-active` names that state directly. `activating` is systemd
 * bringing the unit UP - which for a crashed unit is the `auto-restart`
 * sub-state - so it is the one answer that means "a writer is coming". Its
 * settled answers do not: `inactive` is a deliberate stop (`Restart=` does not
 * apply to a unit stopped that way, which this file already relies on in
 * `cancelScheduledAutoRestart`), `failed` is a unit whose restart budget is
 * exhausted, and `unknown` is not loaded at all.
 *
 * Anything else - `deactivating`, an unrecognized word, or the empty output a
 * probe that could not reach the user manager produces - is UNPROVEN and reads
 * as "may respawn". That is the same positive-confirmation-only discipline the
 * settle probe above uses, pointed the other way.
 */
export async function linuxServiceMayRespawn(
  label: ServiceLabel,
  runner: ProcessRunner | null,
  // Bounds the `systemctl` call; the caller's settle loop sizes it from its
  // remaining budget.
  timeoutMs: number,
): Promise<boolean> {
  const run = runner ?? runCommand;
  let result: RunResult;
  try {
    result = await run("systemctl", ["--user", "is-active", unitName(label)], {
      env: undefined,
      cwd: undefined,
      timeoutMs,
      tolerateNonZeroExit: true,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return true;
  }
  const state = result.stdout.trim();
  return !(state === "inactive" || state === "failed" || state === "unknown");
}

export async function linuxServiceIsStartable(
  label: ServiceLabel,
): Promise<boolean> {
  const { exitCode, stdout } = await runCommand(
    "systemctl",
    ["--user", "show", "--property=LoadState,UnitFileState", unitName(label)],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    },
  );
  const lines = stdout.split("\n");
  return (
    exitCode === 0 &&
    lines.includes("LoadState=loaded") &&
    (lines.includes("UnitFileState=enabled") ||
      lines.includes("UnitFileState=enabled-runtime"))
  );
}

type UnitRunState = {
  readonly activeState: string;
  readonly subState: string;
  /** Empty when the unit has no current run. */
  readonly invocationId: string;
};

/** The unit's state and current run in one read; `null` when systemctl could not answer. */
async function readUnitRunState(
  label: ServiceLabel,
  run: ProcessRunner,
  timeoutMs: number,
): Promise<UnitRunState | null> {
  let result: RunResult;
  try {
    result = await run(
      "systemctl",
      [
        "--user",
        "show",
        "--property=ActiveState,SubState,InvocationID",
        unitName(label),
      ],
      { env: undefined, cwd: undefined, timeoutMs, tolerateNonZeroExit: true },
    );
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return null;
  }
  if (result.exitCode !== 0) return null;
  const values = new Map<string, string>();
  for (const line of result.stdout.split("\n")) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      values.set(line.slice(0, separator), line.slice(separator + 1).trim());
    }
  }
  const activeState = values.get("ActiveState");
  const subState = values.get("SubState");
  const invocationId = values.get("InvocationID");
  if (
    activeState === undefined ||
    subState === undefined ||
    invocationId === undefined
  ) {
    return null;
  }
  return { activeState, subState, invocationId };
}

/**
 * Asks the running host to stop for a restart and waits until that run of the
 * unit has ended. `false` when the host could not be asked; a run that does
 * not end throws.
 */
async function stopRunForCooperativeRestart(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<boolean> {
  const asked = await readUnitRunState(label, run, SYSTEMCTL_CALL_TIMEOUT_MS);
  if (!(await tryCooperativeServiceStop(label.environment, "restart", null))) {
    return false;
  }
  await waitForUnitRunEnd(
    label,
    run,
    (state) => unitRunEnded(state, asked),
    "The host's background service did not finish stopping before the restart.",
  );
  return true;
}

/**
 * Whether the run of the unit read `before` has ended.
 *
 * The host stopping for a restart leaves its supervisor to exit 77, and under
 * `Restart=on-failure` systemd starts the next run itself: the unit goes from
 * `active` to `activating` (`auto-restart`, on newer systemd briefly
 * `auto-restart-queued`) and back to `active`, and is `inactive` only when an
 * update's record refuses that next run. So a relaunch already under way also
 * counts as the end: either of those states, or a run whose id differs from
 * the one read before the stop was asked (compared only when both are known).
 * The caller's start then joins the waiting relaunch, which still runs out
 * `RestartSec`, or finds the unit running.
 */
function unitRunEnded(
  state: UnitRunState,
  before: UnitRunState | null,
): boolean {
  const invocationId = before?.invocationId ?? "";
  return (
    state.activeState === "inactive" ||
    state.activeState === "failed" ||
    state.subState.startsWith("auto-restart") ||
    (invocationId !== "" &&
      state.invocationId !== "" &&
      state.invocationId !== invocationId)
  );
}

/** Polls the unit until `ended`; past systemd's own bound it throws `message`. */
async function waitForUnitRunEnd(
  label: ServiceLabel,
  run: ProcessRunner,
  ended: (state: UnitRunState) => boolean,
  message: string,
): Promise<void> {
  const deadline = performance.now() + SYSTEMCTL_JOB_TIMEOUT_MS;
  for (;;) {
    const remainingMs = Math.ceil(deadline - performance.now());
    if (remainingMs <= 0) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message,
        details: { unit: unitName(label) },
        exitCode: 1,
      });
    }
    const state = await readUnitRunState(label, run, remainingMs);
    if (state !== null && ended(state)) return;
    await sleep(Math.min(FORCE_STOP_POLL_MS, remainingMs));
  }
}

/** The sd_booted marker is absent when this Linux system did not boot with systemd. */
export async function linuxSystemdManagerAbsent(): Promise<boolean> {
  try {
    await lstat("/run/systemd/system");
    return false;
  } catch (error) {
    return isErrnoException(error) && error.code === "ENOENT";
  }
}

/**
 * Whether the systemd user manager could NOT be reached from this process, for
 * the store-format floor's refusal to say so. It never clears anything: the
 * floor has already refused by the time the answer is read, and only the
 * wording changes.
 *
 * The same manager version query `assertSystemdUserReachable` makes, read
 * the same way: exit 0 is reachable, and anything else is not - a nonzero
 * exit (no bus), the runner's `-1` (a spawn failure or a timeout), or a
 * throw. No stderr text is read.
 */
export async function linuxUserManagerUnreachable(
  runner: ProcessRunner | null,
  timeoutMs: number,
): Promise<boolean> {
  const run = runner ?? runCommand;
  try {
    const result = await run(
      "systemctl",
      ["--user", "show", "--property=Version", "--value"],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs,
        tolerateNonZeroExit: true,
      },
    );
    return result.exitCode !== 0;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return true;
  }
}

// The error for a `start` / `restart` that did not complete. Only a runner
// TIMEOUT is special: systemd may already have queued the job, and killing
// `systemctl` does not cancel it, so it can still finish. Past
// `SYSTEMCTL_JOB_TIMEOUT_MS` that is an anomaly worth failing on, but the CLI
// cannot claim the operation FAILED; it can only say it is unconfirmed.
// Anything else is systemctl's own answer and still reads as a failure.
function systemctlJobFailure(
  verb: "start" | "restart",
  label: ServiceLabel,
  cause: unknown,
): CliError {
  if (cause instanceof ProcessTimeoutError) {
    return cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `systemctl ${verb} for ${unitName(label)} did not return within ${cause.timeoutMs}ms; the ${verb} is unconfirmed and systemd may still complete it. Check 'traycer host status' before retrying.`,
      details: {
        unit: unitName(label),
        timedOut: true,
        timeoutMs: cause.timeoutMs,
        cause: describeCause(cause),
      },
      exitCode: 1,
    });
  }
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `systemctl ${verb} failed for ${unitName(label)}: ${describeCause(cause)}`,
    details: { unit: unitName(label), cause: describeCause(cause) },
    exitCode: 1,
  });
}

async function startService(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  await atServiceSpawnEdge();
  try {
    await run("systemctl", ["--user", "start", unitName(label)], {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_JOB_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw systemctlJobFailure("start", label, cause);
  }
}

async function restartService(
  label: ServiceLabel,
  run: ProcessRunner,
  cooperative: boolean,
): Promise<void> {
  // Ahead of the spawn edge: a restart job that cannot reach the manager must
  // not be admitted as a spawn, nor surface the raw bus error. Nor may its
  // cooperative stop take down a host no loaded unit would start again.
  await assertSystemdUserReachable(label, run, "restart");
  await refuseWhenUnitNotLoaded(label, "restart", run);
  if (cooperative && (await stopRunForCooperativeRestart(label, run))) {
    await startService(label, run);
    return;
  }
  // A spawn edge. The restart job's stop half runs AFTER it, so it is inside
  // `SYSTEMCTL_JOB_TIMEOUT_MS` - which is why that, and not the start alone,
  // is this path's spawn-edge bound.
  await atServiceSpawnEdge();
  try {
    await run("systemctl", ["--user", "restart", unitName(label)], {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_JOB_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw systemctlJobFailure("restart", label, cause);
  }
}

/**
 * What `systemctl --user start` depends on: the unit loaded in the user
 * manager. The manager keeps a unit loaded after its file is removed until
 * the next `daemon-reload`, so the file on disk (`status`) is not the answer.
 */
async function relaunchRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<RelaunchRegistration> {
  let result: RunResult;
  try {
    result = await run(
      "systemctl",
      ["--user", "show", "--property=LoadState", "--value", unitName(label)],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return { kind: "registered" };
  }
  const loadState = result.stdout.trim();
  return result.exitCode !== 0 || loadState === "" || loadState === "loaded"
    ? { kind: "registered" }
    : { kind: "none" };
}

async function refuseWhenUnitNotLoaded(
  label: ServiceLabel,
  operation: "restart",
  run: ProcessRunner,
): Promise<void> {
  if ((await relaunchRegistration(label, run)).kind === "registered") return;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `Cannot ${operation} the host: systemd has no '${unitName(label)}' unit loaded, so nothing would start the host again. Run 'traycer host service install' to register it.`,
    details: { unit: unitName(label) },
    exitCode: 1,
  });
}

function unitName(label: ServiceLabel): string {
  // systemd allows dots in unit-name prefixes - `ai.traycer.host.service`
  // parses unambiguously thanks to the `.service` suffix.
  return `${label.id}.service`;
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

interface BuildUnitOptions {
  readonly label: ServiceLabel;
  readonly cli: CliInvocation;
}

function buildUnit(options: BuildUnitOptions): string {
  const programArgs = [
    "/bin/sh",
    "-c",
    buildCompatibleHostStartScript(options.label.id),
    options.cli.command,
    ...options.cli.args,
  ];
  // systemd treats `%` as a specifier introducer and `;`/`\n`/`\t` as
  // line/argument separators inside an Exec= value. Reject any token
  // containing those rather than emit a unit file systemd parses
  // incorrectly - surface as SERVICE_INSTALL_FAILED with the offending
  // token so the operator can rename / relocate the binary.
  const forbidden = /[%;\n\t]/;
  const offending = programArgs.find((arg) => forbidden.test(arg));
  if (offending !== undefined) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `systemd unit: argument '${offending}' contains a character (% ; \\n \\t) that systemd would mis-parse in ExecStart; relocate the CLI binary to a path without these characters`,
      details: { offending, unit: `${options.label.id}.service` },
      exitCode: 1,
    });
  }
  // systemd ExecStart - quote each token so paths with spaces don't
  // break the unit file; backslash-escape inner quotes per the systemd
  // unit-file spec.
  const execStart = programArgs
    .map((arg) => `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
    .join(" ");
  // A definition can outlive the CLI it points at (the CLI package removed
  // while the unit stays enabled). Without the condition, every login then
  // exec's a missing $0, `Restart=on-failure` loops it into a `failed` unit
  // on every boot, and `systemctl --user is-system-running` degrades. With
  // it, systemd skips the start as "condition not met" - inert and visible
  // in `systemctl --user status`, not failing. A skipped condition does not
  // trigger Restart=, and a later `systemctl start` (the reinstall path)
  // re-evaluates it fresh. Conditions require absolute paths; the CLI
  // command always is one in production (guarded here for the self-invoke
  // fallback).
  const condition = isAbsolute(options.cli.command)
    ? `ConditionFileIsExecutable=${options.cli.command}\n`
    : "";
  // SyslogIdentifier: journald names a stream after the FIRST executable of
  // the Exec line - /bin/sh - and the stream is opened before the wrapper
  // exec's the CLI, so without this every supervisor line lands in the
  // journal as `sh[pid]`. The label id keys the lines to the exact
  // service instance (`journalctl --user -t ai.traycer.host`).
  const directives = SYSTEMD_UNIT_SERVICE_DIRECTIVES;
  // The home that registers the unit is the home it runs. The user manager
  // otherwise hands the service its own HOME, which a login session can
  // replace (`systemctl --user import-environment`), and the host would then
  // run whatever home that is. Written, never read back. `%` is a specifier
  // introducer in every unit value; a newline would end the directive.
  const home = homedir();
  if (/[\n\r]/.test(home)) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message:
        "systemd unit: the home directory path contains a line break, which a unit file cannot carry; register the service from a home whose path has none",
      details: { unit: `${options.label.id}.service` },
      exitCode: 1,
    });
  }
  const homeValue = home
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/%/g, "%%");
  return `[Unit]
Description=${options.label.displayName}
After=default.target
${condition}
[Service]
Type=${directives.Type}
SyslogIdentifier=${options.label.id}
Environment="HOME=${homeValue}"
ExecStart=${execStart}
# Keep an OOM-killed agent/tool process from causing systemd to stop the
# entire host unit and every sibling workload in its cgroup.
OOMPolicy=${directives.OOMPolicy}
Restart=${directives.Restart}
RestartSec=${directives.RestartSec}
# Bound a stop at the host's own shutdown watchdog plus the supervisor's
# wind-down, instead of systemd's 90s default.
TimeoutStopSec=${directives.TimeoutStopSec}

[Install]
WantedBy=default.target
`;
}

export { buildUnit as buildSystemdUnit };

// ---- Definition refresh (see ../service-definition.ts) ----------------------

type LinuxDefinitionPlan =
  | Exclude<ServiceDefinitionState, { readonly kind: "stale" }>
  | {
      readonly kind: "stale";
      readonly form: ServiceDefinitionForm;
      readonly appliesAt: ServiceDefinitionAppliesAt;
      readonly unitText: string;
      /**
       * The file already IS `unitText`, and only systemd has not loaded it
       * (`NeedDaemonReload=yes`): the refresh reloads and writes nothing.
       */
      readonly reloadOnly: boolean;
    };

/**
 * The CLI invocation a unit's `ExecStart` runs, and the form it was written
 * in. Every Traycer wrapper is `/bin/sh -c <script> <cli...>` with the CLI
 * as the script's `"$0" "$@"` (the capability probe, the retired grep probe
 * and today's adoption chain alike); the launcher-less form is
 * `<cli...> host start`. The invocation is carried over unchanged, so a
 * refresh never repoints the service at a different CLI.
 */
function registeredUnitInvocation(
  tokens: readonly string[],
  labelId: string,
): {
  readonly cli: CliInvocation;
  readonly form: ServiceDefinitionForm;
} | null {
  const script = tokens[2];
  const command = tokens[3];
  if (
    tokens[0] === "/bin/sh" &&
    tokens[1] === "-c" &&
    script !== undefined &&
    script.includes('"$0" "$@" host ') &&
    command !== undefined &&
    command.length > 0
  ) {
    return {
      cli: { command, args: tokens.slice(4) },
      form: "inline-script",
    };
  }
  const direct = directHostStartInvocation(tokens, labelId);
  return direct === null ? null : { cli: direct, form: "direct" };
}

export async function linuxServiceRunsCurrentCli(
  label: ServiceLabel,
): Promise<boolean> {
  const tokens = extractExecStartTokens(
    await readFile(serviceManifestPath(label), "utf8"),
  );
  const cli = tokens && registeredUnitInvocation(tokens, label.id)?.cli;
  return cli?.command === process.execPath && cli.args.length === 0;
}

async function planLinuxDefinition(
  label: ServiceLabel,
): Promise<LinuxDefinitionPlan> {
  let text: string;
  try {
    text = await readFile(serviceManifestPath(label), "utf8");
  } catch (cause) {
    if (isErrnoException(cause) && cause.code === "ENOENT") {
      return { kind: "not-registered" };
    }
    return {
      kind: "unrecognized",
      reason: `the unit file cannot be read (${describeCause(cause)})`,
    };
  }
  const tokens = extractExecStartTokens(text);
  if (tokens === null) {
    return { kind: "unrecognized", reason: "the unit has no ExecStart" };
  }
  const registered = registeredUnitInvocation(tokens, label.id);
  if (registered === null) {
    return {
      kind: "unrecognized",
      reason: "its ExecStart is not a Traycer host start",
    };
  }
  let unitText: string;
  try {
    unitText = buildUnit({ label, cli: registered.cli });
  } catch (cause) {
    return { kind: "unrecognized", reason: describeCause(cause) };
  }
  // Whole-text equality against the installer's own emitter: `buildUnit` is
  // deterministic for a given label and invocation, so "current" means
  // exactly what `host service install` would write today - the launcher
  // script and every directive (a changed `TimeoutStopSec` is drift too).
  //
  // The FILE is only half of it. A rewrite whose `daemon-reload` failed
  // leaves the current text on disk and the old unit loaded, and a
  // `Restart=` respawn runs what systemd loaded - so the file alone would call
  // that unit current, the retry its own error asks for would do nothing, and
  // doctor would stay silent. systemd says which it is.
  if (text === unitText) {
    if (!(await unitNeedsDaemonReload(label))) return { kind: "current" };
    return {
      kind: "stale",
      form: registered.form,
      appliesAt: "next-start",
      unitText,
      reloadOnly: true,
    };
  }
  return {
    kind: "stale",
    form: registered.form,
    appliesAt: "next-start",
    unitText,
    reloadOnly: false,
  };
}

/**
 * Whether the user manager holds an older load of this unit than its file
 * (`NeedDaemonReload=yes`). Read-only, and never an error: a manager that
 * cannot be asked is judged by the file, as before - a refresh could not
 * reload it either, and doctor reports an unreachable manager on its own.
 */
async function unitNeedsDaemonReload(label: ServiceLabel): Promise<boolean> {
  try {
    const shown = await runCommand(
      "systemctl",
      ["--user", "show", "-p", "NeedDaemonReload", "--value", unitName(label)],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    return shown.exitCode === 0 && shown.stdout.trim() === "yes";
  } catch {
    return false;
  }
}

/**
 * Read-only: what a refresh would find. No write, and one read-only
 * `systemctl show`.
 */
export async function inspectLinuxServiceDefinition(
  label: ServiceLabel,
): Promise<ServiceDefinitionState> {
  const plan = await planLinuxDefinition(label);
  if (plan.kind !== "stale") return plan;
  return { kind: "stale", form: plan.form, appliesAt: plan.appliesAt };
}

/**
 * Rewrite a stale unit and `daemon-reload` - or only reload, when the file is
 * already current and systemd has not loaded it. That is the whole write: no
 * `enable`, `start`, `restart` or `disable`, no grant and no rollback.
 * `daemon-reload` re-reads unit files without touching running processes
 * (`MainPID` unchanged, the running process still the old
 * argv, `ExecStart` the new one, and a `Restart=` respawn running the new
 * one), so the host keeps running and the new launcher applies from its next
 * start. A current unit costs one file read and one read-only `systemctl
 * show`, and no mutating call.
 *
 * `run` must be the authority-verifying runner the controller uses.
 */
export async function refreshLinuxServiceDefinition(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<ServiceDefinitionRefresh> {
  const plan = await planLinuxDefinition(label);
  switch (plan.kind) {
    case "not-registered":
    case "current":
      return plan;
    case "unrecognized":
      throw serviceDefinitionRefreshFailed({
        subject: unitName(label),
        reason: plan.reason,
        remedy: SERVICE_REINSTALL_COMMAND,
      });
    case "stale":
      break;
  }
  const manifestPath = serviceManifestPath(label);
  try {
    if (!plan.reloadOnly) {
      await replaceDefinitionFile(
        manifestPath,
        plan.unitText,
        await existingFileMode(manifestPath),
      );
    }
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw serviceDefinitionRefreshFailed({
      subject: unitName(label),
      reason: `the unit file could not be rewritten (${describeCause(cause)})`,
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }
  try {
    await run("systemctl", ["--user", "daemon-reload"], {
      env: undefined,
      cwd: undefined,
      timeoutMs: SYSTEMCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    // The file is already the current form - strictly better than the stale
    // one, and what the user manager loads at its next start - so it stays.
    throw serviceDefinitionRefreshFailed({
      subject: unitName(label),
      reason: `the unit file ${plan.reloadOnly ? "is current" : "was rewritten"}, but systemd could not reload it (${describeCause(cause)}), so a restart before the next login would still run the old launcher`,
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }
  return { kind: "refreshed", form: plan.form, appliesAt: plan.appliesAt };
}
