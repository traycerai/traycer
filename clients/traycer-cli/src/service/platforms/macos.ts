import { lstatSync } from "node:fs";
import { readRegularFileBytesNoFollowSync } from "@traycer/protocol/config/host-update-attempt-fs";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  chmod,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
} from "../../host/pid-metadata";
import {
  observePublishedProcess,
  waitForPublishedProcessExit,
  type PublishedProcess,
} from "../../host/published-process-exit";
import { hostPidMetadataPath } from "../../store/paths";
import { probeHostHealth } from "../health-probe";
import {
  tryCooperativeServiceStop,
  tryCooperativeServiceStopWithCause,
} from "./posix-cooperative-stop";
import {
  releasedHostUpdateShutdown,
  requireCooperativeShutdown,
  updateShutdownDeferred,
} from "./required-cooperative-stop";
import { removalRecordsClear } from "../../host/windows-restart-incumbent";
import { createCliLogger } from "../../logger";
import {
  CLI_ERROR_CODES,
  cliError,
  isErrnoException,
  type CliError,
} from "../../runner/errors";
import { isProcessAlive } from "../../store/cli-lock";
import {
  getPublishedProcessIdentityVerdict,
  readProcessStartIdentity,
} from "../../store/process-identity";
import type { CliInvocation } from "../cli-binary";
import { HOST_V8_FLAGS } from "../host-node-options";
import { escapeXml, unescapeXml } from "../escape-xml";
import {
  buildHostStartLauncherScript,
  COMPATIBLE_HOST_START_SCRIPT_PREFIX,
} from "./host-start-script";
import { fileExists } from "../install-binary";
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
import {
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import {
  serviceLauncherScriptPath,
  serviceManifestPath,
  smAppServiceAgentLabelId,
  type ServiceLabel,
} from "../label";
// The launchctl-print parsing primitives are the shared module's - one
// implementation for every consumer. The depth-enforced parser (top-level
// fields only, `^\t?` anchor) replaces the any-depth variant that used to
// live here, so a nested `path` inside `endpoints = { ... }` can never
// masquerade as the job's plist path.
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import {
  forceStopHostProcessReporting,
  ReleasedHostShutdownIdentityError,
  requestCooperativeShutdown,
  requestCooperativeShutdownReporting,
  requestCooperativeShutdownReportingWithCause,
  type CooperativeShutdownOutcome,
} from "./desktop-agent-shutdown";
import {
  classifyLaunchctlPrintResult,
  launchdJobRemovalState,
  deriveWedgeVerdict,
  type ProbeCommandResult,
  isSmAppServiceLaunchAgentPath,
  parseLaunchctlPrintFields,
  SMAPPSERVICE_PATH_UNKNOWN,
  SERVICE_MANAGEMENT_JOB_TYPE,
  SERVICE_MANAGEMENT_MANAGED_BY,
} from "@traycer-clients/shared/host-lifecycle";
import {
  ProcessRunError,
  ProcessSpawnError,
  ProcessTimeoutError,
  runCommand,
  type RunOptions,
  type RunResult,
} from "../process-runner";
import type {
  CompetingRegistrationRetirement,
  DesktopRegistrationTakeover,
  InstallServiceOptions,
  RelaunchRegistration,
  RestartStop,
  ServiceController,
  ServiceStatus,
  StopServiceOptions,
  UninstallServiceOptions,
} from "../index";
import {
  isServiceMutationAuthorityError,
  verifyServiceMutationAuthority,
} from "../mutation-authority";
import { mayEnableDisabledFallback, runAtStopTargetEdge } from "../stop-target";
import { markRegistrationCommitted } from "../cli-invocation-record";
import { atServiceInstallEdge, atServiceSpawnEdge } from "../spawn-edge";
import {
  LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS,
  LAUNCHCTL_CALL_TIMEOUT_MS,
  LAUNCHCTL_INSTALL_KICKSTART_TIMEOUT_MS,
  LAUNCHCTL_RECYCLE_TIMEOUT_MS,
  LAUNCHD_EXIT_TIMEOUT_SECONDS,
  LAUNCHD_THROTTLE_INTERVAL_SECONDS,
} from "../spawn-edge-bounds";

// The CLI manages its own launchctl registration. Desktop can invoke
// it by subprocess. The plist invokes the per-user CLI binary
// with `host start` (the slot is baked into the CLI build via
// `config.environment`, so no flag is passed), never the host binary
// directly. NOTE: a launchctl agent pointing at a bare CLI binary/wrapper
// has no responsible `.app`, so its System Settings → Login Items row has
// no icon. The icon-attributed row is produced only by the desktop's
// `SMAppService` registration of the in-bundle plist (see
// `electron-main/app/host-login-item.ts`), which shipped builds use.

// Tests inject a launchctl runner. `null` selects `runCommand`.
export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options: RunOptions,
) => Promise<RunResult>;

// Only the versioned maintenance-lease endpoint may bind a service mutation
// to another user's GUI launchd domain. AsyncLocalStorage makes the binding
// request-scoped, so an ambient environment variable or a parallel command
// cannot retarget an ordinary CLI service action to `gui/<other uid>`.
const maintenanceServiceUid = new AsyncLocalStorage<number>();

export async function withMacosMaintenanceServiceUid<T>(
  serviceUid: number,
  run: () => Promise<T>,
): Promise<T> {
  if (!Number.isSafeInteger(serviceUid) || serviceUid < 0) {
    throw new Error("maintenance service uid was invalid");
  }
  return maintenanceServiceUid.run(serviceUid, run);
}

export function createMacosController(
  runner: ProcessRunner | null,
): ServiceController {
  const unverifiedRun: ProcessRunner = runner ?? runCommand;
  function guardedRunner(repair: InstallServiceOptions | null): ProcessRunner {
    return async (command, args, options) => {
      await verifyServiceMutationAuthority();
      // Check the bytes after the final asynchronous authority read.
      if (
        repair !== null &&
        (args[0] === "enable" || args[0] === "bootstrap")
      ) {
        checkFallbackFiles(repair, "written");
      }
      return runAtStopTargetEdge(() => unverifiedRun(command, args, options));
    };
  }
  const run = guardedRunner(null);
  return {
    install: (options) =>
      installService(
        options,
        mayEnableDisabledFallback() ? guardedRunner(options) : run,
      ),
    uninstall: (options) => uninstallService(options, run),
    status: (label) => statusService(label, run),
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
    restart: (label) => restartService(label, run),
    hostStartAdoptionLabel: async (label) => {
      if (mayEnableDisabledFallback()) return label.id;
      const desktopAgent = await probeDesktopAgentOwnership(label, run);
      return desktopAgent?.agentLabelId ?? label.id;
    },
    stopForRestart: (label, options) =>
      stopServiceForRestart(label, run, options),
    relaunchAfterRestart: (label, stop) =>
      relaunchServiceAfterRestart(label, stop, run),
    relaunchRegistration: (label) => relaunchRegistration(label, run),
    retireCompetingRegistration: (label) =>
      retireCompetingRegistration(label, run),
    takeoverDesktopRegistration: (label) =>
      takeoverDesktopRegistration(label, run),
  };
}

// `service install --takeover`: explicit-consent move of host management
// from the Desktop app to the CLI. The three-step contract:
//
//   1. Cooperative stop through the host's own lifecycle RPCs - a busy
//      denial ABORTS (never a takeover over live work); an unreachable
//      host proceeds (it is the broken part; the takeover is the recovery).
//   2. Bootout of Desktop's agent registration, verified by re-probe - a
//      bootout that silently failed must not let install continue into
//      the agent refusal with a confusing second error.
//   3. Return, letting the caller run the normal `install` path.
//
// The takeover holds until the Desktop app next runs an SMAppService
// register cycle (an app relaunch may re-register its agent); the info log
// says so, because "my host went back to the app" is otherwise
// undiagnosable from the shell.
//
// The whole decision, by the two labels' `launchctl print` evidence
// (`probeLabelForTakeover`: absent | indeterminate | loaded{ownership,
// running, pid}). Two invariants hold in every cell: no process is booted
// out without a cooperative claim made while ITS label held the machine's
// only process - the claim follows `pid.json`, so the residual is a host
// run by hand outside launchd racing a label's host, itself the dual-host
// state, and a process launchd starts between a probe and the bootout that
// follows it, microseconds old - and no replacement is registered while a
// process of the evicted job, or a host `pid.json` names, may be alive.
//
//   agent label            CLI label              action
//   ---------------------  ---------------------  ---------------------------
//   indeterminate          any                    refuse (unreadable)
//   any                    indeterminate          refuse (unreadable)
//   any                    smappservice           refuse (pre-split label)
//   running                running                refuse (two hosts)
//   loaded, not Desktop's  any                    refuse (foreign agent job)
//   absent                 absent                 not-applicable
//   absent                 idle                   unload, no claim
//   absent                 running                claim -> busy/no-metadata/
//                                                 no-host refuse; stopped/
//                                                 unreachable/hung unload
//   smappservice           running                no claim here; unload the
//                                                 agent (idle); the CLI
//                                                 label's stand-down asks
//   smappservice running   absent | idle          claim (reaches only the
//                                                 agent's host, or a hand-
//                                                 run one) -> busy/
//                                                 no-metadata/no-host
//                                                 refuse; else bootout
//   smappservice idle      absent | idle          claim (for a hand-run host
//                                                 only) -> busy refuses;
//                                                 else unload the agent
//
// Every "unload"/"bootout" is `bootoutAndWait` (bootout, then the label polled
// until it is gone), a positive label re-probe,
// and `processMayLiveOn` against the process's creation stamp; any of the
// three failing refuses, naming the retired agent when there is one. After
// the agent is gone the CLI label is read again and takes the CLI-label
// rows above with its own claim, which by then can reach only its host.
// Both arms end in `refuseIfPublishedHostAlive`: a host `pid.json` still
// names alive - under neither label - refuses the registration. Only then
// does `installService` run, reading the CLI label as `not-loaded`; its
// bare bootout never runs on a takeover.
async function takeoverDesktopRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<DesktopRegistrationTakeover> {
  const guiTarget = guiDomain();
  // A disabled override survives unloading the job. Never retire a working
  // registration or ask a host to stop for a bootstrap launchd will refuse.
  if (mayEnableDisabledFallback()) {
    await requireFallbackState(label, run, "disabled");
    await refuseIfPublishedHostAlive(label, null);
    return { kind: "not-applicable" };
  }
  if ((await takeoverFallbackState(label, run)) === "disabled") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_FALLBACK_DISABLED,
      message:
        "The fallback host service is disabled. Enable it in Traycer Desktop to start the host now and at login.",
      details: { label: label.id },
      exitCode: 1,
    });
  }
  // Both probes fail CLOSED here, unlike the advisory ownership probes the
  // stop/restart paths use. Those collapse a non-zero or thrown `launchctl
  // print` into "not loaded" because for an ownership question an unreadable
  // label is safely "not ours". For a takeover the safe direction is the
  // opposite: a label read as absent by a transient fault skips the
  // cooperative stop below, and `installService`'s later probe then finds
  // the loaded job and boots it out with no claim (Codex, traycer#1761).
  //
  // The agent is probed FIRST so that the CLI-label read is the freshest
  // evidence the no-agent arm acts on: `standDownLiveCliLabelHost` decides
  // from it, and a job that becomes loaded during an earlier probe would
  // otherwise be missed (the took-over arm re-reads the label after the
  // agent's bootout for the same reason).
  const agentLabelId = smAppServiceAgentLabelId(label);
  const agentProbe = await probeLabelForTakeover(
    `${guiTarget}/${agentLabelId}`,
    run,
  );
  if (agentProbe.kind === "indeterminate") {
    throw takeoverProbeIndeterminate(
      label,
      agentLabelId,
      agentProbe.cause,
      null,
    );
  }
  const cliProbe = await probeLabelForTakeover(`${guiTarget}/${label.id}`, run);
  if (cliProbe.kind === "indeterminate") {
    throw takeoverProbeIndeterminate(label, label.id, cliProbe.cause, null);
  }
  // Pre-split machines: the CLI label itself is Desktop's SMAppService
  // registration. Booting THAT out corrupts the BTM state the app manages.
  if (
    cliProbe.kind === "loaded" &&
    cliProbe.ownership.kind === "smappservice"
  ) {
    throw preSplitCliLabelRefusal(label, cliProbe.ownership.path, null);
  }
  // The cooperative claim is machine-wide: `requestCooperativeShutdown`
  // follows `pid.json`, and nothing in it names a launchd label. Its answer
  // is therefore evidence about ONE process, and every arm below must know
  // which. Three rules make that so by construction:
  //   1. Both labels reporting a process is refused outright, whatever owns
  //      them. That is two hosts racing over the same stores, the
  //      dual-registration state `retireCompetingRegistration` / `host
  //      doctor` repair; a claim made there stops one of them and says
  //      nothing about the other, which was then booted out unasked (Codex,
  //      traycer#1761, round 6). After this rule at most ONE label has a
  //      process, and every claim below can reach only that label's host -
  //      or a host run by hand outside launchd (rule 3).
  //   2. In the took-over arm the claim before the agent's bootout is
  //      skipped when the CLI label is the one with a process: that host is
  //      asked by the stand-down after the agent is gone, with a claim that
  //      reaches only it, instead of being asked here, stopped, and then
  //      refused by a second claim that finds its metadata gone. In every
  //      other case the claim is made even for an idle agent, because a
  //      hand-run host may be what `pid.json` names and it must be asked.
  //   3. Nothing is registered while `pid.json` still names a live process
  //      (`refuseIfPublishedHostAlive`, at the end of both arms). A host the
  //      claims could not stop and the bootouts could not reach - one run by
  //      hand, or an unreachable one whose supervisor is not under either
  //      label - would otherwise be the incumbent the replacement declines
  //      to, and `KeepAlive{SuccessfulExit: false}` leaves the machine
  //      hostless.
  if (
    agentProbe.kind === "loaded" &&
    agentProbe.running &&
    cliProbe.kind === "loaded" &&
    cliProbe.running
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install --takeover: launchd reports a running process under both '${agentLabelId}' and '${label.id}' - two hosts on one machine. A cooperative stop cannot tell which one it reached, so the takeover was stopped rather than interrupt a host it never asked. Run 'traycer host doctor' to repair the dual registration, or 'traycer host service uninstall', then re-run this command.`,
      details: {
        label: label.id,
        agentLabel: agentLabelId,
        agentPid: agentProbe.pid,
        cliPid: cliProbe.pid,
      },
      exitCode: 1,
    });
  }
  if (agentProbe.kind === "absent") {
    const standDown = await standDownLiveCliLabelHost(
      label,
      cliProbe,
      run,
      null,
    );
    await refuseIfPublishedHostAlive(label, null);
    return standDown;
  }
  // A job under the agent label that Desktop did not register (a raw
  // `~/Library/LaunchAgents/<label>.agent.plist`) is nothing this command
  // manages: idle, launchd could start it beside the CLI label it is about
  // to register; running, its host was never asked. Refused either way.
  if (agentProbe.ownership.kind !== "smappservice") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install --takeover: launchd has '${agentLabelId}' loaded from ${agentProbe.ownership.path ?? "an unknown path"}, which is not Traycer Desktop's registration; this command does not manage that job and will not register the CLI label beside it. Unload it (launchctl bootout gui/<uid>/${agentLabelId}) and re-run this command.`,
      details: {
        label: label.id,
        agentLabel: agentLabelId,
        loadedPath: agentProbe.ownership.path,
        pid: agentProbe.pid,
      },
      exitCode: 1,
    });
  }
  const desktopAgent: DesktopAgentOwnership = {
    agentLabelId,
    loadedPath: agentProbe.ownership.path,
  };
  // The CLI is taking this label over; Desktop's registration is retired, not
  // relaunched. Nothing is coming back under this identity. Rule 2: with the
  // CLI label holding the only process, the stand-down below makes the claim.
  const claimHere = !(cliProbe.kind === "loaded" && cliProbe.running);
  const outcome: CooperativeShutdownOutcome | null = claimHere
    ? await requestDesktopTakeoverShutdown(label, agentProbe.running)
    : null;
  if (outcome !== null && outcome.kind === "busy") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message:
        "service install --takeover: the running host has work in progress and denied the shutdown claim; retry once the work completes.",
      details: { label: label.id, agentLabel: desktopAgent.agentLabelId },
      exitCode: 1,
    });
  }
  // A running agent process that nobody could ask - no metadata yet, or
  // metadata naming a child that has exited while the supervisor lives - is
  // refused on the same terms the stand-down refuses it for the CLI label:
  // a host in its first seconds, or between children; the window closes on
  // its own and the next run asks it. With the agent IDLE the same answers
  // mean there was nothing to ask (the claim was for a hand-run host, and
  // none is there), and the unload below has no process to interrupt.
  if (
    outcome !== null &&
    agentProbe.running &&
    (outcome.kind === "no-metadata" || outcome.kind === "no-host")
  ) {
    throw unaskableHost(
      label,
      desktopAgent.agentLabelId,
      agentProbe.pid,
      outcome.kind,
      null,
    );
  }
  if (
    claimHere &&
    agentProbe.running &&
    (await releasedHostUpdateShutdown(label.environment)) !== undefined
  ) {
    throw updateShutdownDeferred();
  }
  const logger = createCliLogger(label.environment);
  if (
    outcome !== null &&
    (outcome.kind === "unreachable" || outcome.kind === "hung")
  ) {
    logger.warn(
      "Takeover: the Desktop-managed host could not be stopped cooperatively; booting the job out underneath it.",
      {
        label: label.id,
        agentLabel: desktopAgent.agentLabelId,
        cause:
          outcome.kind === "unreachable"
            ? outcome.cause
            : `pid ${outcome.pid} outlived the shutdown grace`,
      },
    );
  }
  const agentTarget = `${guiTarget}/${desktopAgent.agentLabelId}`;
  // The wait (`bootoutAndWait`) is load-bearing here for the same reason it is in
  // `retireCompetingRegistration` (see the note there): a bare bootout
  // returns when launchd ACCEPTS the request, not when the process is gone.
  //
  // This line is reached with the old host possibly still running -
  // `unreachable` and `hung` never waited for exit; the claim skipped under
  // rule 2, or answered `no-metadata`/`no-host` for an idle agent, may leave
  // a supervisor between children - and the evicted host publishes
  // `pid.json` until the very end of its teardown. `service install` calls
  // `controller.install` immediately after this returns, and that host's
  // first act is `findLiveIncumbentHost`. Without the barrier it reads the
  // corpse as a live incumbent, declines, and exits 0 - which
  // `KeepAlive{SuccessfulExit: false}` leaves DOWN until the next login.
  // That is the hostless lockout this command exists to resolve, on exactly
  // the machines it targets.
  //
  // `verifyAgentBootedOut` below does not cover this: it confirms the LABEL
  // is unloaded, which says nothing about whether the process has exited.
  //
  // `tolerateNonZeroExit` stays `true`, unlike the retirement path, because
  // that positive probe is the gate here - a benign "no such process" exit
  // must reach it rather than abort a takeover that in fact succeeded.
  const agentBootout = await bootoutAndWait(agentTarget, run, true);
  // Verification must be POSITIVE. `inspectLaunchdOwnership` collapses every
  // non-zero exit - and its caller every thrown error - into `not-loaded`,
  // so an EPERM, a timeout, or a launchctl that could not spawn would all
  // have read as "the bootout worked". Registering the CLI LaunchAgent on
  // that evidence is how a machine ends up with BOTH registrations live,
  // which is the dual-host state this command exists to resolve.
  //
  // So: proceed only when the probe positively says the label is gone. A
  // still-loaded agent and an unreadable probe both abort, with the same
  // actionable routing - the user is never left holding a half-takeover.
  const postBootout = await verifyAgentBootedOut(
    agentTarget,
    run,
    LAUNCHCTL_CALL_TIMEOUT_MS,
  );
  if (postBootout !== "absent") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message:
        postBootout === "still-loaded"
          ? `service install --takeover: launchctl bootout of '${desktopAgent.agentLabelId}' did not take effect (the agent is still loaded). Use the Traycer app to remove the host, or run 'traycer host service uninstall'.`
          : `service install --takeover: could not confirm that '${desktopAgent.agentLabelId}' was booted out (launchctl did not answer), so the takeover was stopped rather than risk running two hosts. Re-run the command, or use the Traycer app to remove the host, or run 'traycer host service uninstall'.`,
      details: {
        label: label.id,
        agentLabel: desktopAgent.agentLabelId,
        verification: postBootout,
      },
      exitCode: 1,
    });
  }
  // The label is gone; the PROCESS may not be. `bootoutAndWait` returns at
  // its budget as well as at exit (`tolerateNonZeroExit` resolves
  // the timeout as exit -1), and a `hung` host is by definition still alive
  // at that point, still publishing `pid.json`. Registering the CLI label on
  // the label evidence alone is the hostless bootstrap-beside-a-corpse this
  // barrier exists to prevent, so the process launchd reported is checked
  // too - against its own creation stamp, so neither a `stopped` answer that
  // may have come from another host nor a recycled pid decides it (see
  // `processMayLiveOn`).
  if (await processMayLiveOn(agentProbe, agentBootout.exitCode)) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install --takeover: launchctl bootout unloaded '${desktopAgent.agentLabelId}', but ${agentProbe.pid !== null ? `its process (pid ${agentProbe.pid}) is still running after the wait` : "launchd had reported it running with no pid to check and the wait did not end with its exit"}, so the takeover was stopped rather than start a replacement beside it. Re-run the command once it has exited, or use the Traycer app to remove the host, or run 'traycer host service uninstall'.`,
      details: {
        label: label.id,
        agentLabel: desktopAgent.agentLabelId,
        pid: agentProbe.pid,
        verification:
          agentProbe.pid !== null ? "process-alive" : "process-unverified",
      },
      exitCode: 1,
    });
  }
  // The CLI label is read AGAIN, not from `cliProbe`: that snapshot predates
  // the whole claim and the agent's bootout wait (a minute at the limit), and
  // a job loaded since - a throttled `KeepAlive` respawn of an idle CLI label
  // - would otherwise be left for the install's bare bootout. The fresh read
  // goes through the same stand-down as the no-agent arm, with its own claim:
  // either the CLI label held the machine's only process and no claim was
  // made above (rule 2), or it held none and a process here is new; in both
  // cases the stand-down's claim can reach only it.
  const cliAfterAgent = await probeLabelForTakeover(
    `${guiTarget}/${label.id}`,
    run,
  );
  if (cliAfterAgent.kind === "indeterminate") {
    throw takeoverProbeIndeterminate(
      label,
      label.id,
      cliAfterAgent.cause,
      desktopAgent.agentLabelId,
    );
  }
  if (
    cliAfterAgent.kind === "loaded" &&
    cliAfterAgent.ownership.kind === "smappservice"
  ) {
    throw preSplitCliLabelRefusal(
      label,
      cliAfterAgent.ownership.path,
      desktopAgent.agentLabelId,
    );
  }
  const cliStandDown = await standDownLiveCliLabelHost(
    label,
    cliAfterAgent,
    run,
    desktopAgent.agentLabelId,
  );
  await refuseIfPublishedHostAlive(label, desktopAgent.agentLabelId);
  logger.info(
    "Takeover: booted out Traycer Desktop's SMAppService agent; the CLI now owns host registration. Launching the Desktop app again may re-register its agent - uninstall or update the app to make the takeover permanent.",
    {
      label: label.id,
      agentLabel: desktopAgent.agentLabelId,
      loadedPath: desktopAgent.loadedPath,
      cliLabel:
        cliStandDown.kind === "cli-host-stopped"
          ? `unloaded (${cliStandDown.cooperativeStop})`
          : "not loaded",
    },
  );
  return {
    kind: "took-over",
    agentLabelId: desktopAgent.agentLabelId,
    // With the claim deferred to the CLI label's stand-down (rule 2), that
    // stand-down's answer is the machine's cooperative outcome.
    cooperativeStop:
      outcome === null
        ? cliStandDown.kind === "cli-host-stopped"
          ? cliStandDown.cooperativeStop
          : "no-host"
        : outcome.kind === "stopped"
          ? "stopped"
          : outcome.kind === "no-host" || outcome.kind === "no-metadata"
            ? "no-host"
            : "skipped-unreachable",
  };
}

async function requestDesktopTakeoverShutdown(
  label: ServiceLabel,
  agentRunning: boolean,
): Promise<CooperativeShutdownOutcome> {
  try {
    return await requestCooperativeShutdown(
      label.environment,
      "takeover",
      "shutdown",
    );
  } catch (error) {
    if (agentRunning || !(error instanceof ReleasedHostShutdownIdentityError)) {
      throw error;
    }
    // An idle label may be unloaded if the unstamped publication is stale.
    // The liveness probe does not claim or stop the process it names.
    await refuseIfPublishedHostAlive(label, null);
    return { kind: "no-metadata" };
  }
}

// Rule 3 of `takeoverDesktopRegistration`: the positive gate before the
// caller registers the CLI label. Every bootout above is judged against the
// process launchd reported, but a host `pid.json` names need not be under
// either label - started by hand, or a child whose supervisor already
// exited - and a replacement bootstrapped beside it declines to it as the
// incumbent, exits 0, and `KeepAlive{SuccessfulExit: false}` leaves the
// machine hostless. A process proven gone (dead, or the pid recycled) lets
// the registration run; an alive one refuses; one that cannot be judged
// refuses too, except that a record with no identity to judge BY is settled
// by dialling the endpoint it advertises (see below). The record is read
// with absence kept apart from failure: `readHostPidMetadata` folds a torn
// or unreadable file into `null`, and here that would let the one gate a
// hand-run host has pass on no evidence (Codex, traycer#1761, round 7).
async function refuseIfPublishedHostAlive(
  label: ServiceLabel,
  retiredAgentLabelId: string | null,
): Promise<void> {
  const record = await readHostPidMetadataEvidence(label.environment);
  if (record.kind === "absent") return;
  if (record.kind === "unreadable") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install --takeover: the published host record ${hostPidMetadataPath(label.environment)} could not be read (${record.cause}), so whether a host is still running could not be judged and the reload was stopped rather than register a replacement beside one. Re-run the command; if it persists and no Traycer host is running, remove that record first. ${takeoverRerunRouting(retiredAgentLabelId)}`,
      details: {
        label: label.id,
        record: hostPidMetadataPath(label.environment),
        cause: record.cause,
        agentLabel: retiredAgentLabelId,
      },
      exitCode: 1,
    });
  }
  const { metadata } = record;
  const verdict = await getPublishedProcessIdentityVerdict(
    metadata.pid,
    metadata.processStartIdentity,
  );
  if (verdict === "dead" || verdict === "mismatch") return;
  // `indeterminate` with a record that predates identity tracking
  // (`processStartIdentity === null`, which every field record before the
  // field shipped is) means a live pid the record cannot vouch for: the old
  // host still running, or a record it left behind whose pid another process
  // now holds. Refusing outright would strand exactly the hostless machine
  // this command recovers (macOS `uninstall` does not remove the record), so
  // the endpoint the record advertises is dialled once: a host that answers
  // is a host, and refuses; nothing answering means the record is stale and
  // the reload proceeds under a warning. With a stamp to compare, an
  // `indeterminate` is a probe fault and refuses like `current`.
  if (verdict === "indeterminate" && metadata.processStartIdentity === null) {
    const health = await probeHostHealth({
      environment: label.environment,
      checkProcessAlive: null,
      checkTcpReachable: null,
      checkReadiness: null,
      totalBudgetMs: 0,
      retryDelayMs: 0,
    });
    if (!health.healthy) {
      createCliLogger(label.environment).warn(
        "Takeover: the published host record names a live pid with no process identity to compare and nothing answers on its endpoint; treating the record as stale and proceeding.",
        {
          label: label.id,
          pid: metadata.pid,
          record: hostPidMetadataPath(label.environment),
          detail: health.detail,
        },
      );
      return;
    }
  }
  const state =
    verdict === "current"
      ? `a host is still running (pid ${metadata.pid}, per its published endpoint) after the takeover retired the launchd registration; it is not under a label this command booted out - most likely started by hand - so the reload was stopped rather than register a replacement that would decline to it and leave the machine hostless. Stop it with 'traycer host stop', then re-run this command.`
      : metadata.processStartIdentity === null
        ? `a host answered on the endpoint the published host record ${hostPidMetadataPath(label.environment)} advertises (pid ${metadata.pid}; the record carries no process identity), so the reload was stopped rather than register a replacement beside it. Stop it with 'traycer host stop', then re-run this command.`
        : `the published host record names pid ${metadata.pid} and its process identity could not be read, so the reload was stopped rather than register a replacement beside a host that may still be running. Re-run the command; if it persists, stop the host with 'traycer host stop' first.`;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `service install --takeover: ${state} ${takeoverRerunRouting(retiredAgentLabelId)}`,
    details: {
      label: label.id,
      pid: metadata.pid,
      verdict,
      agentLabel: retiredAgentLabelId,
    },
    exitCode: 1,
  });
}

type TakeoverLabelProbe =
  | { readonly kind: "absent" }
  | { readonly kind: "indeterminate"; readonly cause: string }
  | {
      readonly kind: "loaded";
      readonly ownership: LoadedLaunchdOwnership;
      // launchd's pid for the job whatever its ownership (`LaunchdOwnership`
      // carries one only for `cli-or-other`), so a bootout of either label is
      // checked against the PROCESS afterwards, not only the label.
      readonly pid: number | null;
      // Whether launchd reports a process under the job: a positive pid, or
      // `state = running` with no pid field printed - the same reading the
      // desktop's parked-registration probe makes (Codex, traycer#1761); an
      // exact match, like that probe, because no live bytes show a
      // decorated form (`wedge.ts` documents the same rule for its tokens). A
      // running job with no pid is still asked to stand down; only the
      // liveness check after the bootout has nothing to key on, and it fails
      // closed on the wait's timeout instead.
      readonly running: boolean;
      readonly removalState: "idle" | "scheduled" | "unknown";
      // The kernel's creation stamp for `pid` at probe time (null without a
      // pid, or when it could not be read). Read synchronously (`ps`, 3 s
      // cap) at most once per loaded label per takeover. After a bootout it tells a
      // process that is STILL the one launchd reported from a recycled pid,
      // which `isProcessAlive` alone cannot; the takeover's liveness check
      // after every bootout keys on it.
      readonly startIdentity: ProcessStartIdentity | null;
    };

// Three-state `launchctl print` for the takeover's two labels: `absent` only
// on launchctl's own not-found answer, `indeterminate` for everything that
// is not an answer (spawn failure, timeout, permission, unrecognized
// output), `loaded` with the same ownership classification the advisory
// probes use. A revoked mutation capability still rethrows, as everywhere.
async function probeLabelForTakeover(
  target: string,
  run: ProcessRunner,
): Promise<TakeoverLabelProbe> {
  const result = await printLaunchdTarget(target, run);
  const probe = classifyLaunchctlPrintResult(result, null, null);
  if (probe.kind === "absent") return { kind: "absent" };
  if (probe.kind === "indeterminate") {
    return { kind: "indeterminate", cause: probe.cause };
  }
  // An exit-0 answer with no recognizable job fields (truncated output, a
  // changed format) is `observed` with an indeterminate OWNERSHIP; the
  // CLI-local classifier below would read it as `cli-or-other` with no pid
  // and the stand-down would unload it with no claim (Codex, traycer#1761).
  // Same fail-closed verdict as a non-answer, naming the cause.
  if (probe.ownership.kind === "indeterminate") {
    return { kind: "indeterminate", cause: probe.ownership.cause };
  }
  const ownership = classifyLaunchdPrintOutput(probe.raw);
  if (ownership.kind === "not-loaded") return { kind: "absent" };
  const { pid, jobState } = probe.runState;
  const livePid = pid.kind === "observed" && pid.value > 0 ? pid.value : null;
  return {
    kind: "loaded",
    ownership,
    pid: livePid,
    removalState: launchdJobRemovalState(probe.fields, probe.raw, target),
    running:
      livePid !== null ||
      (jobState.kind === "observed" &&
        jobState.value.toLowerCase() === "running"),
    startIdentity: livePid === null ? null : readProcessStartIdentity(livePid),
  };
}

// One `launchctl print`, as the shared classifier's input. A spawn that failed
// or a runner fault reads as `spawnFailed`, which that classifier answers
// `indeterminate`; a revoked mutation capability still rethrows.
async function printLaunchdTarget(
  target: string,
  run: ProcessRunner,
): Promise<ProbeCommandResult> {
  try {
    const value = await run("launchctl", ["print", target], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    });
    return {
      exitCode: value.exitCode,
      stdout: value.stdout,
      stderr: value.stderr,
      timedOut: value.timedOut === true,
      spawnFailed: false,
      signal: null,
    };
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return {
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnFailed: true,
      signal: null,
    };
  }
}

// Whether launchd has a job under `labelId` at all, loaded or running. The
// takeover probe's reading without the process evidence only a takeover
// needs: `absent` only on launchctl's own not-found answer, `indeterminate`
// for everything that is not an answer.
export async function probeLabelLoaded(
  labelId: string,
  run: ProcessRunner,
): Promise<"absent" | "loaded" | "indeterminate"> {
  const result = await printLaunchdTarget(`${guiDomain()}/${labelId}`, run);
  const probe = classifyLaunchctlPrintResult(result, null, labelId);
  return probe.kind === "observed" ? "loaded" : probe.kind;
}

/** Read the registration selected by the macOS relaunch path. */
export async function macosServiceIsStartable(
  label: ServiceLabel,
): Promise<boolean> {
  const agent = await probeDesktopAgentOwnership(label, runCommand);
  const labelId = agent?.agentLabelId ?? label.id;
  if (
    agent === null &&
    (await probeLabelLoaded(labelId, runCommand)) !== "loaded"
  ) {
    return false;
  }
  return (await probeLabelDisabled(labelId, runCommand)) === "enabled";
}

// Overrides survive bootout. A missing key means enabled only in a complete
// listing. Read both labels from one snapshot when deciding on a repair.
async function disabledServices(
  run: ProcessRunner,
): Promise<ReadonlyMap<string, boolean> | null> {
  try {
    const result = await run("launchctl", ["print-disabled", guiDomain()], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    });
    if (result.exitCode !== 0) return null;
    const body = /^disabled services\s*=\s*\{([\s\S]*)\}$/u.exec(
      result.stdout.trim(),
    )?.[1];
    if (body === undefined) return null;
    const entries = new Map<string, boolean>();
    for (const line of body.split("\n")) {
      if (!line.trim()) continue;
      const entry = /^"([^"]+)"\s*=>\s*(disabled|enabled|true|false)$/u.exec(
        line.trim(),
      );
      const key = entry?.[1];
      if (entry === null || key === undefined || entries.has(key)) return null;
      entries.set(key, entry[2] === "disabled" || entry[2] === "true");
    }
    return entries;
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return null;
  }
}

export async function probeLabelDisabled(
  labelId: string,
  run: ProcessRunner,
): Promise<"disabled" | "enabled" | "unknown"> {
  const entries = await disabledServices(run);
  if (entries === null) return "unknown";
  return entries.get(labelId) === true ? "disabled" : "enabled";
}

// The CLI label is where a start or relaunch goes whenever no Desktop agent is
// loaded, which is right only while that label HAS a job. With neither label
// loaded - Desktop's agent booted out by hand, or a registration that was
// removed - launchctl answers "Could not find service" for the CLI label, a
// label this machine may never have registered, and the command fails naming
// the wrong thing to fix. That is how the Traycer app's Restart reported
// `ai.traycer.host` missing on a machine that only ever ran
// `ai.traycer.host.agent` (in-app report rpt_d761e0b00e2c400482ece24821a20920).
//
// So the relaunch's target is chosen as the relaunch chooses it: Desktop's
// agent when `probeDesktopAgentOwnership` positively finds its SMAppService
// registration, otherwise the CLI label. Only a definite absence of that
// target refuses; an unanswerable probe never blocks a start. A job loaded at
// the agent label that is not Desktop's registration is not a target: the
// relaunch kickstarts the CLI label then.
async function relaunchRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<RelaunchRegistration> {
  if ((await probeDesktopAgentOwnership(label, run)) !== null) {
    return { kind: "registered" };
  }
  return cliLabelRegistration(label, run);
}

/**
 * The CLI label as the relaunch's target, once no Desktop agent owns it. A
 * definitely absent CLI label is `none` unless the agent label's own state
 * could not be read: then the target is uncertain, not absent.
 */
async function cliLabelRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<RelaunchRegistration> {
  if ((await probeLabelLoaded(label.id, run)) !== "absent") {
    return { kind: "registered" };
  }
  return (await probeLabelLoaded(smAppServiceAgentLabelId(label), run)) ===
    "indeterminate"
    ? { kind: "registered" }
    : { kind: "none" };
}

async function refuseWhenNeitherLabelIsLoaded(
  label: ServiceLabel,
  operation: "start" | "restart",
  run: ProcessRunner,
): Promise<void> {
  if ((await cliLabelRegistration(label, run)).kind === "registered") return;
  const agentLabelId = smAppServiceAgentLabelId(label);
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `Cannot ${operation} the host: launchd has no job loaded under either host label - neither '${agentLabelId}' (registered by the Traycer app) nor '${label.id}' (registered by 'traycer host service install') - so there is nothing to ${operation}. Quit and reopen the Traycer app, which registers its agent again, or run 'traycer host service install' to register the CLI's own.`,
    details: { label: label.id, agentLabel: agentLabelId },
    exitCode: 1,
  });
}

// The process evidence a takeover bootout is checked against afterwards.
type TakeoverJobProcess = Pick<
  Extract<TakeoverLabelProbe, { kind: "loaded" }>,
  "pid" | "running" | "startIdentity"
>;

// After a `bootoutAndWait`: may the job's process live on? The evidence is
// what launchd reported at probe time and is never cleared by a cooperative
// answer - the claim goes through `pid.json`, which need not name THIS
// label's process (Codex, traycer#1761, round 6) - so the question is
// settled against the process itself:
//   - no process reported: no.
//   - a pid the kernel says is dead: no.
//   - a pid alive whose creation stamp still matches the one read at probe
//     time: yes, whatever launchctl's exit was (`getPublishedProcessIdentity
//     Verdict` is the tree's recycled-pid detector).
//   - a pid alive with a DIFFERENT stamp: no - the pid was recycled after the
//     process exited (a `stopped` host's teardown can take that long).
//   - no stamp to compare (`indeterminate`), or `state = running` with no pid
//     printed: launchd's own exit is the tiebreak - its 0 means it reaped
//     the process, anything else (the runner's timeout resolves as -1) means
//     it may still be killing it.
async function processMayLiveOn(
  job: TakeoverJobProcess,
  bootoutExitCode: number,
): Promise<boolean> {
  if (!job.running) return false;
  if (job.pid === null) return bootoutExitCode !== 0;
  if (!isProcessAlive(job.pid)) return false;
  const verdict = await getPublishedProcessIdentityVerdict(
    job.pid,
    job.startIdentity,
  );
  if (verdict === "current") return true;
  if (verdict === "dead" || verdict === "mismatch") return false;
  return bootoutExitCode !== 0;
}

function preSplitCliLabelRefusal(
  label: ServiceLabel,
  loadedPath: string,
  retiredAgentLabelId: string | null,
): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `service install --takeover: label '${label.id}' is Desktop's own SMAppService registration (pre-label-split machine, loaded from ${loadedPath}); takeover cannot bootout this label without corrupting the login-item state the app manages.${retiredAgentLabelId === null ? "" : ` Traycer Desktop's agent '${retiredAgentLabelId}' is already deregistered.`} Run 'traycer host service uninstall', then re-run 'traycer host service install'.`,
    details: { label: label.id, loadedPath, agentLabel: retiredAgentLabelId },
    exitCode: 1,
  });
}

// Routing tail for every refusal the takeover can issue AFTER it has
// deregistered Desktop's agent: at that point the machine's only remaining
// registration is the one being refused, and the re-run that finishes the
// takeover has to be spelled out.
function takeoverRerunRouting(retiredAgentLabelId: string | null): string {
  return retiredAgentLabelId === null
    ? "Re-run the command, or run 'traycer host service uninstall' first."
    : `Traycer Desktop's agent '${retiredAgentLabelId}' is already deregistered; re-run the command to finish the takeover, or run 'traycer host service uninstall' first.`;
}

function takeoverProbeIndeterminate(
  label: ServiceLabel,
  probedLabelId: string,
  cause: string,
  retiredAgentLabelId: string | null,
): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `service install --takeover: could not read launchd's state for '${probedLabelId}' (${cause}), so the takeover was stopped rather than reload a job it could not see. ${takeoverRerunRouting(retiredAgentLabelId)}`,
    details: {
      label: label.id,
      probedLabel: probedLabelId,
      cause,
      agentLabel: retiredAgentLabelId,
    },
    exitCode: 1,
  });
}

// The takeover's handling of the CLI label itself, under the CLI's lock.
// Its caller (`installService`) boots out a loaded CLI label with a plain
// `launchctl bootout` and no cooperative claim - fine for a job with no
// process, and exactly wrong for a host that started between the caller's
// own probe and this lock: the Desktop's parked-registration fallback admits
// the takeover only after it has seen no live process under the label, but
// a throttled `KeepAlive` respawn can start in that gap (Codex,
// traycer#1761). Under this lock, a live process is asked to stand down on
// the same terms as a Desktop-managed host: a busy denial ABORTS, a stopped
// host proceeds, an unreachable one is booted out underneath because it is
// the broken part - and a host nobody can ask is refused:
//
// `no-metadata` and `no-host` while launchd reports a process (a positive
// pid, or `state = running` with none printed) both REFUSE instead of
// proceeding. launchd's pid is the supervisor; `pid.json` names its host
// child. A supervisor that is alive while the metadata is absent, or names a
// child that is gone, is a host in its first seconds (fresh start, or a
// respawn after the old child exited and before the new one published) -
// there is no endpoint to ask yet, and booting it out now is the very
// interruption this guard exists to prevent. The window closes on its own;
// the caller retries. Only a host that answered - stood down, or is
// provably unreachable behind a published endpoint - lets the reload run.
//
// A job that is loaded with NO process is not left for the caller either.
// It is either idle for good (a clean exit: `traycer host stop`, or a child
// that declined to an incumbent, which `KeepAlive{SuccessfulExit: false}`
// never respawns) or inside launchd's throttle window before a respawn, and
// the two cannot be told apart from `launchctl print`. Left loaded, the
// throttled one can start while `installService` writes its launcher and
// manifest, after which the install's bare bootout interrupts a host that
// was never asked (Codex, traycer#1761, round 3). So the job is unloaded
// HERE, under this lock, through `unloadCliLabelJob`: once it is verified
// gone nothing can start under the label - launchd does not spawn an
// unloaded job, another CLI is excluded by the contender lock, and a
// Desktop SMAppService load of this label is the pre-split refusal the
// install re-checks - and the install's own probe then reads it as
// `not-loaded` and skips its bootout. What remains is the gap between
// launchd answering the probe and the bootout reaching it,
// normally microseconds; a process launchd starts inside it is terminated
// by that bootout without a claim, at an age where it has no client and no
// work to lose.
//
// `retiredAgentLabelId` names Desktop's agent when the took-over arm calls
// this after deregistering it; the refusals then say so, because at that
// point the machine's only registration is the one being refused and the
// re-run that finishes the takeover must be spelled out. Both callers refuse
// an SMAppService-owned CLI label before calling.
async function standDownLiveCliLabelHost(
  label: ServiceLabel,
  cliProbe: Exclude<TakeoverLabelProbe, { kind: "indeterminate" }>,
  run: ProcessRunner,
  retiredAgentLabelId: string | null,
): Promise<DesktopRegistrationTakeover> {
  if (
    cliProbe.kind !== "loaded" ||
    cliProbe.ownership.kind !== "cli-or-other"
  ) {
    return { kind: "not-applicable" };
  }
  const { pid } = cliProbe;
  const logger = createCliLogger(label.environment);
  if (!cliProbe.running) {
    logger.info(
      "Takeover: the CLI label is loaded with no running process; unloading it before the reload so launchd cannot start it underneath the install.",
      { label: label.id, path: cliProbe.ownership.path },
    );
    await unloadCliLabelJob(label, cliProbe, run, retiredAgentLabelId);
    return { kind: "cli-host-stopped", cooperativeStop: "no-host" };
  }
  if ((await releasedHostUpdateShutdown(label.environment)) !== undefined) {
    throw updateShutdownDeferred();
  }
  const outcome = await requestCooperativeShutdown(
    label.environment,
    "takeover",
    "shutdown",
  );
  if (outcome.kind === "busy") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: `service install --takeover: the host running under the CLI label has work in progress and denied the shutdown claim; retry once the work completes.${retiredAgentLabelId === null ? "" : ` Traycer Desktop's agent '${retiredAgentLabelId}' is already deregistered; the re-run finishes the takeover.`}`,
      details: { label: label.id, pid, agentLabel: retiredAgentLabelId },
      exitCode: 1,
    });
  }
  if (outcome.kind === "no-metadata" || outcome.kind === "no-host") {
    throw unaskableHost(
      label,
      label.id,
      pid,
      outcome.kind,
      retiredAgentLabelId,
    );
  }
  if (outcome.kind === "unreachable" || outcome.kind === "hung") {
    logger.warn(
      "Takeover: the host running under the CLI label could not be stopped cooperatively; the reload will boot the job out underneath it.",
      {
        label: label.id,
        pid,
        cause:
          outcome.kind === "unreachable"
            ? outcome.cause
            : `pid ${outcome.pid} outlived the shutdown grace`,
      },
    );
  } else {
    logger.info(
      "Takeover: the host running under the CLI label stood down before the reload.",
      { label: label.id, pid, outcome: outcome.kind },
    );
  }
  await unloadCliLabelJob(label, cliProbe, run, retiredAgentLabelId);
  return {
    kind: "cli-host-stopped",
    cooperativeStop:
      outcome.kind === "stopped" ? "stopped" : "skipped-unreachable",
  };
}

// The refusal for a process under `probedLabelId` that nobody can ask (see
// `standDownLiveCliLabelHost` and the took-over arm): `no-metadata` is a
// host that has not published yet; `no-host` is metadata whose endpoint
// names a process that is gone - exited, or a pid the OS has since handed to
// an unrelated process - while launchd still reports one under the label
// (its supervisor between children, or a supervisor whose child just stood
// down and has not exited itself yet). After the took-over arm has
// deregistered Desktop's agent the message says so and names the re-run.
function unaskableHost(
  label: ServiceLabel,
  probedLabelId: string,
  pid: number | null,
  metadata: "no-metadata" | "no-host",
  retiredAgentLabelId: string | null,
): Error {
  const subject = pid === null ? "a running job" : `a process (pid ${pid})`;
  const state =
    metadata === "no-metadata"
      ? `launchd reports ${subject} under '${probedLabelId}' that has not published a live endpoint yet, so it could not be asked to stand down; it is most likely still starting.`
      : `launchd reports ${subject} under '${probedLabelId}', but the endpoint it published names a host that is gone - exited, or a pid that now belongs to an unrelated process - so nothing could be asked to stand down; it is most likely between hosts (starting the next one, or exiting after the last).`;
  const routing =
    retiredAgentLabelId === null
      ? "Retry in a moment, or run 'traycer host service uninstall' first if it never comes up."
      : `Traycer Desktop's agent '${retiredAgentLabelId}' is already deregistered; re-run the command in a moment to finish the takeover, or run 'traycer host service uninstall' first if it never comes up.`;
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `service install --takeover: ${state} ${routing}`,
    details: {
      label: label.id,
      probedLabel: probedLabelId,
      pid,
      metadata,
      agentLabel: retiredAgentLabelId,
    },
    exitCode: 1,
  });
}

// Unload the CLI label under the takeover's lock, and prove it: the same
// `bootoutAndWait` barrier and positive re-probe the Desktop-agent arm uses,
// plus a liveness check of the process launchd reported. A cooperative stop
// waits for the host child, not the supervisor launchd runs, and an
// unreachable host was never asked at all; `installService`'s own bootout
// does not wait, so without the barrier it can bootstrap the replacement
// while the incumbent is still tearing down and still publishing `pid.json`
// - the replacement's `findLiveIncumbentHost` then reads the corpse as live,
// declines, exits 0, and `KeepAlive{SuccessfulExit: false}` leaves the
// machine hostless (CodeRabbit, traycer#1761). The label probe alone cannot
// close that: `bootoutAndWait` also returns at its budget
// (`tolerateNonZeroExit` resolves it as exit -1), which under `hung` is the
// expected exit, and launchd can have dropped the label while the process
// it is still killing lives on. So the process launchd reported is checked
// too, against its own creation stamp (`processMayLiveOn`): the same
// process still alive refuses whatever launchctl's exit was, a pid recycled
// after a `stopped` host's teardown does not, and only an unreadable stamp
// (or `state = running` with no pid printed) falls back to launchctl's exit
// as the tiebreak - its 0 means it reaped the process.
async function unloadCliLabelJob(
  label: ServiceLabel,
  job: TakeoverJobProcess,
  run: ProcessRunner,
  retiredAgentLabelId: string | null,
): Promise<void> {
  const { pid } = job;
  const serviceTarget = `${guiDomain()}/${label.id}`;
  const bootout = await bootoutAndWait(serviceTarget, run, true);
  const postBootout = await verifyAgentBootedOut(
    serviceTarget,
    run,
    LAUNCHCTL_CALL_TIMEOUT_MS,
  );
  const verification =
    postBootout === "absent" && (await processMayLiveOn(job, bootout.exitCode))
      ? pid !== null
        ? "process-alive"
        : "process-unverified"
      : postBootout;
  if (verification === "absent") return;
  const routing = takeoverRerunRouting(retiredAgentLabelId);
  const what =
    verification === "still-loaded"
      ? `launchctl bootout of '${label.id}' did not take effect (the job is still loaded), so the reload was stopped rather than start a replacement beside the old host.`
      : verification === "process-alive"
        ? `launchctl bootout unloaded '${label.id}', but its process (pid ${pid}) is still running after the wait, so the reload was stopped rather than start a replacement beside it.`
        : verification === "process-unverified"
          ? `launchctl bootout unloaded '${label.id}', but launchd had reported the job running with no pid to check and the wait did not end with its exit, so the reload was stopped rather than start a replacement beside a process that may still be running.`
          : `could not confirm that '${label.id}' was booted out (launchctl did not answer), so the reload was stopped rather than risk running two hosts.`;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: `service install --takeover: ${what} ${routing}`,
    details: {
      label: label.id,
      pid,
      verification,
      agentLabel: retiredAgentLabelId,
    },
    exitCode: 1,
  });
}

function fallbackRefusal(label: ServiceLabel): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message:
      "Could not confirm that the fallback service is safe to start. Check the host in Traycer Desktop.",
    details: { label: label.id },
    exitCode: 1,
  });
}

// Desktop's approval check precedes the CLI lock wait. A newer opt-out on
// its agent rules out takeover, even when the fallback is also disabled.
async function takeoverFallbackState(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<"disabled" | "enabled"> {
  const overrides = await disabledServices(run);
  if (overrides === null) {
    throw takeoverProbeIndeterminate(
      label,
      label.id,
      "unknown enabled state",
      null,
    );
  }
  const agentLabel = smAppServiceAgentLabelId(label);
  if (overrides.get(agentLabel) === true) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message:
        "Allow Traycer to run in the background under Login Items in System Settings, then try again.",
      details: { label: label.id, agentLabel },
      exitCode: 1,
    });
  }
  return overrides.get(label.id) === true ? "disabled" : "enabled";
}

// Consent covers an unloaded fallback only. Even an idle loaded job can
// launch a cached definition when enabled. Never unload a competing job here.
async function requireFallbackState(
  label: ServiceLabel,
  run: ProcessRunner,
  expected: "disabled" | "enabled",
): Promise<void> {
  if (
    (await takeoverFallbackState(label, run)) !== expected ||
    !(await macosServiceTeardownSettled(label, "disable", run))
  ) {
    throw fallbackRefusal(label);
  }
}

function fallbackFile(label: ServiceLabel, path: string): string | null {
  try {
    const file = readRegularFileBytesNoFollowSync(path, 256 * 1024);
    if (file.kind === "absent") return null;
    const info = lstatSync(path);
    if (
      file.kind === "bytes" &&
      info.isFile() &&
      info.uid === process.getuid?.() &&
      (info.mode & 0o022) === 0
    ) {
      return file.bytes.toString("utf8");
    }
  } catch {
    // An unreadable definition cannot establish ownership.
  }
  throw fallbackRefusal(label);
}

function checkFallbackFiles(
  options: InstallServiceOptions,
  phase: "existing" | "written",
): void {
  const { label } = options;
  const launcher = fallbackFile(label, serviceLauncherScriptPath(label));
  const manifest = fallbackFile(label, serviceManifestPath(label));
  if (phase === "written") {
    if (
      launcher !== buildHostStartLauncherScript(label.id) ||
      manifest !== buildPlist(options)
    )
      throw fallbackRefusal(label);
    return;
  }
  if (
    launcher !== null &&
    !launcher.startsWith(
      "#!/bin/sh\n# Traycer host launcher. Written by 'traycer host service install'",
    )
  )
    throw fallbackRefusal(label);
  if (manifest === null) return;
  const args = launchAgentProgramArguments(manifest);
  const id = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/u.exec(
    manifest,
  )?.[1];
  if (
    id !== label.id ||
    args === null ||
    registeredLaunchAgentInvocation(args, label) === null
  )
    throw fallbackRefusal(label);
}

async function installService(
  options: InstallServiceOptions,
  run: ProcessRunner,
): Promise<void> {
  // Register the host by writing a user-domain LaunchAgent plist:
  // `RunAtLoad` makes it auto-start at login and surface in System Settings →
  // Login Items / "Allow in the Background" (that BTM row is driven by the
  // registration itself, not by `ProcessType`). `ProcessType: Interactive`
  // is the only band that runs "with the same resource limitations as apps,
  // that is to say, none" (launchd.plist(5)) - the host does
  // latency-sensitive RPC work and being CPU/IO-throttled (and pinned to
  // efficiency cores on Apple Silicon) starved the event loop on open.
  // `Standard` is NOT that band: the man page defines it as "equivalent to
  // no ProcessType being set", and unset means launchd applies "light
  // resource limits to the job, throttling its CPU usage and I/O
  // bandwidth". Measured under `Standard`, the host and every process it
  // spawns sat at scheduling priority 20 (BASEPRI_UTILITY) while idle,
  // versus 31 for a normal shell and 47 for a foreground app - so it lost
  // every CPU race to the GUI it serves.
  const guiTarget = guiDomain();
  const serviceTarget = `${guiTarget}/${options.label.id}`;
  // Refuse to take over a label Desktop already owns via SMAppService.
  // A stale `~/Library/LaunchAgents/<label>.plist` can coexist with an
  // in-bundle SMAppService load of the same label; bootout/bootstrap of
  // the raw path would corrupt BTM / CDHash state that Desktop manages.
  const ownership = await inspectLaunchdOwnership(serviceTarget, run);
  if (ownership.kind === "smappservice") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install: label '${options.label.id}' is owned by SMAppService (loaded from ${ownership.path}); the CLI must not bootout/bootstrap this label. If the Desktop-managed host is broken, run 'traycer host service uninstall' to remove its registration and re-run this command; otherwise relaunch the Traycer app to let it repair its own host.`,
      details: {
        label: options.label.id,
        loadedPath: ownership.path,
      },
      exitCode: 1,
    });
  }
  // Same refusal for the label-split world: post-split Desktop builds
  // register `<label>.agent` via SMAppService and leave the CLI label
  // unloaded. Without this probe, a manual `service install` beside a
  // desktop-owned agent would silently bootstrap a SECOND host under the
  // CLI label - two hosts racing over the same pid metadata and stores.
  const agentLabelId = smAppServiceAgentLabelId(options.label);
  const agentOwnership = await inspectLaunchdOwnership(
    `${guiTarget}/${agentLabelId}`,
    run,
  );
  if (agentOwnership.kind === "smappservice") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install: Traycer Desktop owns host registration on this machine (SMAppService agent '${agentLabelId}' loaded from ${agentOwnership.path}); installing the raw '${options.label.id}' LaunchAgent would run a second host beside it. If you only need the host running again, run 'traycer host restart' (it starts the Desktop-managed host). To move host management to the CLI instead, re-run with --takeover (the running host is stopped cooperatively first), or relaunch the Traycer app to let it repair its own host.`,
      details: {
        label: options.label.id,
        agentLabel: agentLabelId,
        loadedPath: agentOwnership.path,
      },
      exitCode: 1,
    });
  }
  const repair = mayEnableDisabledFallback();
  if (repair) {
    if (ownership.kind !== "not-loaded" || agentOwnership.kind !== "not-loaded")
      throw fallbackRefusal(options.label);
    await requireFallbackState(options.label, run, "disabled");
    checkFallbackFiles(options, "existing");
  }
  // The install edge: the grant is published here, in front of the first
  // write, so a publication that cannot be made leaves the launcher, the
  // plist, a loaded registration and the host it runs exactly as they were.
  // The two ownership probes above only read. The spawn edges below return
  // this same publication.
  await atServiceInstallEdge();
  const launcherPath = serviceLauncherScriptPath(options.label);
  const manifestPath = serviceManifestPath(options.label);
  const launcher = buildHostStartLauncherScript(options.label.id);
  const plist = buildPlist(options);
  await verifyServiceMutationAuthority();
  await mkdir(dirname(launcherPath), { recursive: true });
  await verifyServiceMutationAuthority();
  await mkdir(dirname(manifestPath), { recursive: true });
  if (repair) {
    await replaceDefinitionFile(launcherPath, launcher, 0o755);
    await replaceDefinitionFile(manifestPath, plist, 0o644);
    await requireFallbackState(options.label, run, "disabled");
    try {
      await run("launchctl", ["enable", serviceTarget], {
        env: undefined,
        cwd: undefined,
        timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: false,
      });
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message:
          "macOS could not enable the fallback host service. Check Login Items in System Settings.",
        details: { label: options.label.id },
        exitCode: 1,
      });
    }
    await requireFallbackState(options.label, run, "enabled");
  } else {
    await verifyServiceMutationAuthority();
    await writeFile(launcherPath, launcher, "utf8");
    // writeFile's mode would apply only when creating the launcher.
    await verifyServiceMutationAuthority();
    await chmod(launcherPath, 0o755);
    await verifyServiceMutationAuthority();
    await writeFile(manifestPath, plist, "utf8");
  }
  // Reload pattern: only `bootout` when there is actually an existing
  // registration to remove, then bootstrap the freshly-written plist.
  // launchd refuses a `bootstrap` of a job it still holds with EALREADY (37),
  // and `launchctl` reports that as `Bootstrap failed: 5: Input/output
  // error`, which names no cause. The EIO branch was breaking the Settings →
  // Re-register path.
  //
  // Probing with `launchctl print` first instead of unconditionally
  // calling bootout has two benefits over a blanket
  // `tolerateNonZeroExit: true` bootout:
  //   1. Real bootout failures (permission denied, corrupted launchd
  //      state) are surfaced as `SERVICE_INSTALL_FAILED` instead of
  //      being silently swallowed and rediscovered as a downstream
  //      bootstrap symptom.
  //   2. Skip bootout on a fresh machine with no loaded service.
  //
  // `jobHoldingRefusedBootstrap` below stays as defence-in-depth for the
  // race where another process re-bootstraps between our probe and our
  // bootstrap call.
  if (ownership.kind !== "not-loaded") {
    // Wait for the job to leave: a bare bootout returns when launchd ACCEPTS
    // the request, and a job still draining its shutdown makes the bootstrap
    // below fail with
    // `Bootstrap failed: 5: Input/output error`. The wait is bounded by the
    // job's `ExitTimeOut`.
    await bootoutAndWait(serviceTarget, run, false).catch((cause: unknown) => {
      // An authority loss - a stop's confirmed host replaced included - is
      // not a bootout failure, and keeps its identity and code.
      if (isServiceMutationAuthorityError(cause)) throw cause;
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: `launchctl bootout failed for ${options.label.id}: ${describeCause(cause)}`,
        details: { label: options.label.id, cause: describeCause(cause) },
        exitCode: 1,
      });
    });
  }
  // `bootstrap` loads the agent into launchd; plain `kickstart` (NOT
  // `kickstart -k`) then ensures it is running. We deliberately avoid
  // `-k`: the plist sets `ThrottleInterval: 10`, so force-killing a
  // healthy host would make launchd block the respawn ~10s. Version
  // swaps that genuinely need a fresh process go through the install
  // lifecycle's explicit stop-before-swap / re-register-after-swap
  // (service/install-lifecycle.ts), not this register step alone.
  //
  // Ticket a849b064: launchctl is run with `tolerateNonZeroExit: false`
  // so genuine failures (permission denied, malformed plist, missing
  // program, etc.) surface as `SERVICE_INSTALL_FAILED` / `SERVICE_CONTROL_FAILED`
  // instead of being silently swallowed. The only failure mode we still
  // classify as recoverable is the racey "service already bootstrapped"
  // case - and recovery is a full bootout → bootstrap reload against the
  // freshly written plist, never a bare kickstart of launchd's cache.
  // Doctor and first-launch readiness both rely on this signal to drive
  // recovery cards, so the previous blanket tolerance was masking real
  // bugs (the user saw a clean install + later a host-not-ready
  // failure with no service-install diagnostic to link them).
  //
  // A spawn edge: `RunAtLoad` launches the supervisor from `bootstrap`
  // itself. Already published at the install edge above; this returns the
  // same publication.
  await atServiceSpawnEdge();
  try {
    await run("launchctl", ["bootstrap", guiTarget, manifestPath], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    const raceOwnership = repair
      ? null
      : await jobHoldingRefusedBootstrap(cause, serviceTarget, run);
    if (raceOwnership === null) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: `launchctl bootstrap failed for ${options.label.id}: ${describeCause(cause)}`,
        details: { label: options.label.id, cause: describeCause(cause) },
        exitCode: 1,
      });
    }
    // Already-loaded after our probe/bootout means another process
    // re-bootstrapped (or bootout did not fully clear) between steps.
    // Kickstart would only run the *cached* definition and leave the
    // regenerated SoftResourceLimits / ProgramArguments inactive - so
    // retry a full reload against the on-disk plist instead.
    await reloadRegisteredService({
      labelId: options.label.id,
      guiTarget,
      serviceTarget,
      manifestPath,
      raceOwnership,
      run,
    });
  }
  // A spawn edge. Already published at the install edge above; this returns
  // the same publication.
  await atServiceSpawnEdge();
  try {
    await run("launchctl", ["kickstart", `${guiTarget}/${options.label.id}`], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_INSTALL_KICKSTART_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    // Post-registration: `bootstrap` succeeded, so launchd holds a
    // `RunAtLoad` registration and may already be launching the supervisor.
    // A caller holding a host-start adoption lease must honour it before
    // surfacing this (`didServiceRegistrationCommit`), or the child launchd
    // is bringing up is refused and the registered service is left hostless.
    // That holds for an authority loss landing here just as much as for a
    // kickstart failure: the error keeps its authority identity (a hard stop
    // for the callers that classify it) and is marked by reference.
    if (isServiceMutationAuthorityError(cause)) {
      throw markRegistrationCommitted(cause);
    }
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `launchctl kickstart failed for ${options.label.id}: ${describeCause(cause)}`,
      details: {
        label: options.label.id,
        cause: describeCause(cause),
        registrationCommitted: true,
      },
      exitCode: 1,
    });
  }
}

interface ReloadRegisteredServiceOptions {
  readonly labelId: string;
  readonly guiTarget: string;
  readonly serviceTarget: string;
  readonly manifestPath: string;
  // Who holds the label now, as read right after the refused bootstrap.
  readonly raceOwnership: LoadedLaunchdOwnership;
  readonly run: ProcessRunner;
}

// Force launchd to drop and re-read the agent definition from disk.
// Used when bootstrap reports "already loaded" after we already wrote
// a new plist - kickstart alone does not apply that file.
async function reloadRegisteredService(
  options: ReloadRegisteredServiceOptions,
): Promise<void> {
  // The competing registrar that won the race this reload exists to fix
  // may be Desktop's SMAppService, not another CLI process - the probe that
  // found it decides before anything is mutated. Booting out an
  // SMAppService-owned job would corrupt the BTM state Desktop manages,
  // exactly what `installService`'s own upfront refusal exists to prevent.
  const { raceOwnership } = options;
  if (raceOwnership.kind === "smappservice") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `service install: label '${options.labelId}' was taken over by SMAppService (loaded from ${raceOwnership.path}) during the reload race; the CLI must not bootout/bootstrap this label. Desktop owns registration on .app builds.`,
      details: { label: options.labelId, loadedPath: raceOwnership.path },
      exitCode: 1,
    });
  }
  try {
    // The wait carries the install's own reason.
    await bootoutAndWait(options.serviceTarget, options.run, false);
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    // Race may have cleared the job between the failed bootstrap and
    // this bootout; treat "not loaded" as success and continue to
    // bootstrap the fresh file. Real bootout failures must surface.
    if (!isBenignBootoutFailure(cause)) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: `launchctl bootout failed for ${options.labelId} while recovering from bootstrap race: ${describeCause(cause)}`,
        details: {
          label: options.labelId,
          cause: describeCause(cause),
        },
        exitCode: 1,
      });
    }
  }
  // A spawn edge, the second on this path (see
  // `LAUNCHCTL_INSTALL_SPAWN_EDGE_BOUND_MS` in `spawn-edge-bounds.ts`).
  await atServiceSpawnEdge();
  try {
    await options.run(
      "launchctl",
      ["bootstrap", options.guiTarget, options.manifestPath],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: false,
      },
    );
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    // A job loaded again after our own explicit bootout means a
    // concurrent registrar won the reload race - and it bootstrapped the
    // same freshly regenerated on-disk plist this process just wrote (every
    // path that bootstraps this label rewrites the manifest first). The
    // loaded definition is therefore current, not the stale pre-rewrite
    // cache this reload exists to evict: treat it as success and let the
    // caller's kickstart run the winner's definition. Reporting
    // SERVICE_INSTALL_FAILED here failed a healthy install for losing a
    // benign race.
    //
    // But the winner of THIS race could also be Desktop's SMAppService
    // grabbing the label in the window between our own bootout and this
    // bootstrap attempt - re-verify before accepting the failure as benign,
    // since kickstart-ing "the winner's definition" would otherwise
    // kickstart Desktop's SMAppService-owned job. A winner loaded from any
    // path but this manifest is outside that rewrite, so it is no success.
    const postRaceOwnership = await jobHoldingRefusedBootstrap(
      cause,
      options.serviceTarget,
      options.run,
    );
    if (postRaceOwnership !== null) {
      if (postRaceOwnership.kind === "smappservice") {
        throw cliError({
          code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
          message: `service install: label '${options.labelId}' was taken over by SMAppService (loaded from ${postRaceOwnership.path}) after the CLI's own bootout; the CLI's install did not complete. Desktop now owns this label.`,
          details: {
            label: options.labelId,
            loadedPath: postRaceOwnership.path,
          },
          exitCode: 1,
        });
      }
      if (await loadedFromManifest(postRaceOwnership, options.manifestPath)) {
        return;
      }
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: `service install: label '${options.labelId}' was loaded from ${postRaceOwnership.path ?? "an unknown path"} after the CLI's own bootout, not from ${options.manifestPath}, so the host would not run what this install wrote. Stop whatever loaded it, then re-run 'traycer host service install'.`,
        details: {
          label: options.labelId,
          loadedPath: postRaceOwnership.path,
        },
        exitCode: 1,
      });
    }
    // A genuine second-bootstrap failure leaves the label fully
    // deregistered (the bootout above already succeeded) - launchd has no
    // atomic reload, so this window is inherent. Fail closed with the
    // explicit error rather than kickstart a definition we know is gone.
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: `launchctl bootstrap failed for ${options.labelId} after reload retry; the previous registration was booted out, so the service is now unregistered until 'traycer host service install' succeeds: ${describeCause(cause)}`,
      details: {
        label: options.labelId,
        cause: describeCause(cause),
      },
      exitCode: 1,
    });
  }
}

// Whether launchd loaded the job from this manifest. Compared as files, not
// spellings, because a symlinked home names one plist two ways. A path that is
// missing, or cannot be resolved, is not evidence that it is this manifest.
async function loadedFromManifest(
  ownership: Extract<LaunchdOwnership, { kind: "cli-or-other" }>,
  manifestPath: string,
): Promise<boolean> {
  if (ownership.path === null) return false;
  try {
    const [loaded, manifest] = await Promise.all([
      realpath(ownership.path),
      realpath(manifestPath),
    ]);
    return loaded === manifest;
  } catch {
    return false;
  }
}

// Who holds the label when launchd refused a `bootstrap`, or `null` when
// nothing does and the refusal is the bootstrap's own failure. launchd's
// answer to a job it already holds is EALREADY (37), which `launchctl` prints
// as `Bootstrap failed: 5: Input/output error`, so neither the exit code nor
// the message says whether a job is in the way: only asking launchd does. A
// timeout or a failed spawn says nothing about the refusal, and a probe
// that cannot answer is no evidence either; both leave the bootstrap's error
// standing.
async function jobHoldingRefusedBootstrap(
  cause: unknown,
  serviceTarget: string,
  run: ProcessRunner,
): Promise<LoadedLaunchdOwnership | null> {
  if (
    !(cause instanceof ProcessRunError) ||
    cause instanceof ProcessSpawnError ||
    cause instanceof ProcessTimeoutError
  ) {
    return null;
  }
  const ownership = await inspectLaunchdOwnership(serviceTarget, run).catch(
    (probeCause: unknown): LaunchdOwnership => {
      if (isServiceMutationAuthorityError(probeCause)) throw probeCause;
      return { kind: "not-loaded" };
    },
  );
  return ownership.kind === "not-loaded" ? null : ownership;
}

// Ownership of a launchd label from the CLI's point of view.
//
// Desktop .app builds register the same reverse-DNS label via SMAppService
// against the *in-bundle* LaunchAgent
// (`<App>.app/Contents/Library/LaunchAgents/<label>.plist`). The CLI owns
// the raw user-domain path (`~/Library/LaunchAgents/<label>.plist`). When
// both exist, status used to treat the raw file as "CLI registered" and
// host update reloaded it - bootouting the SMAppService-managed job.
type LaunchdOwnership =
  | { readonly kind: "not-loaded" }
  | { readonly kind: "smappservice"; readonly path: string }
  | {
      readonly kind: "cli-or-other";
      readonly path: string | null;
      // launchd's `pid` for the job, or null when the job is loaded but has
      // no running process (a clean exit under `KeepAlive{SuccessfulExit:
      // false}`, or the throttle window between crashes).
      readonly pid: number | null;
    };

type LoadedLaunchdOwnership = Exclude<LaunchdOwnership, { kind: "not-loaded" }>;

// Probe launchd for who currently owns this label. `launchctl print`
// exits 0 when loaded; non-zero means not loaded. Tolerate non-zero so a
// fresh install skips bootout. Genuine launchctl unavailability surfaces
// later at bootstrap with a clearer error.
//
// Point-in-time by design: this reads what launchd has LOADED right now.
// With Desktop's login item disabled (requires-approval) or BTM unloaded,
// the label reads `not-loaded` even though an SMAppService registration
// record exists - a stale raw `~/Library/LaunchAgents` plist can then
// re-register here and recreate the dual-registration collision when the
// user re-enables the login item. Detecting the unloaded-record case would
// need SMAppService itself (only callable from inside the .app), so the
// CLI accepts this edge; Desktop's own register cycle (bootout first)
// self-heals it on its next ensure.
async function inspectLaunchdOwnership(
  serviceTarget: string,
  run: ProcessRunner,
): Promise<LaunchdOwnership> {
  const result = await run("launchctl", ["print", serviceTarget], {
    env: undefined,
    cwd: undefined,
    timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  });
  if (result.exitCode !== 0) {
    return { kind: "not-loaded" };
  }
  return classifyLaunchdPrintOutput(`${result.stdout}\n${result.stderr}`);
}

/**
 * Decide who owns a loaded label from `launchctl print` output.
 *
 * Three independent signals, because the output format is NOT stable across
 * macOS releases and keying on any single one has already broken once:
 *
 *   - `managed_by = com.apple.xpc.ServiceManagement` - the precise marker.
 *   - `type = Submitted` - the same job family; a plist bootstrapped from
 *     `~/Library/LaunchAgents` always reports `type = LaunchAgent`, so this
 *     cannot misclassify a CLI-managed job.
 *   - an in-bundle `<App>.app/Contents/Library/LaunchAgents/` plist path.
 *
 * The bundle-path signal alone was the original implementation. On macOS
 * builds that print
 *
 *     path = (submitted by smd.321)
 *     type = Submitted
 *     managed_by = com.apple.xpc.ServiceManagement
 *
 * there is no bundle path at all, so ownership fell through to
 * `cli-or-other` and EVERY consumer of this probe failed at once:
 * `installService`'s two SMAppService refusals, `statusService`'s
 * `externally-managed` state, install-lifecycle's externally-managed
 * short-circuit, and the stop/start/restart guards. The observable damage
 * was a second host bootstrapped under the CLI label beside Desktop's
 * agent, both racing the same `pid.json` and stores.
 */
function classifyLaunchdPrintOutput(printOutput: string): LaunchdOwnership {
  const fields = parseLaunchctlPrintFields(printOutput);
  const path = fields.get("path") ?? null;
  const isServiceManagement =
    fields.get("managed_by") === SERVICE_MANAGEMENT_MANAGED_BY ||
    fields.get("type") === SERVICE_MANAGEMENT_JOB_TYPE ||
    (path !== null && isSmAppServiceLaunchAgentPath(path));
  if (isServiceManagement) {
    return { kind: "smappservice", path: path ?? SMAPPSERVICE_PATH_UNKNOWN };
  }
  const pidField = fields.get("pid");
  const pid =
    pidField === undefined ? Number.NaN : Number.parseInt(pidField, 10);
  return {
    kind: "cli-or-other",
    path,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
  };
}

/**
 * Whether launchd could start a host for this label on its own before a swap
 * lands - i.e. whether "no host process right now" is a promise about the next
 * few seconds or merely a snapshot.
 *
 * The store-format floor's post-stop quiescence check needs this and cannot
 * get it from `statusService`, which reports from `pid.json` and so calls a
 * LOADED, crash-throttled job `stopped`. That is the epic's headline shape: a
 * 1.2.0 host crash-looping on v9 data while an install lands underneath it.
 *
 * BOTH labels are asked - the CLI's own and Desktop's SMAppService `.agent` -
 * because either can be the loaded job on a given machine, and
 * `stopDesktopManagedHost` can return `no-host` on missing metadata without
 * suppressing the agent's next launch. Whichever is loaded answers; if neither
 * is, nothing can start a writer.
 */
export async function macosServiceMayRespawn(
  label: ServiceLabel,
  runner: ProcessRunner | null,
  // ONE deadline for the whole probe, shared by both labels: the caller's
  // settle loop sizes it from its remaining budget, and a first `launchctl`
  // that spends most of it must leave the second only the rest.
  timeoutMs: number,
): Promise<boolean> {
  const run = runner ?? runCommand;
  const deadline = performance.now() + timeoutMs;
  const targets = [
    `${guiDomain()}/${label.id}`,
    `${guiDomain()}/${smAppServiceAgentLabelId(label)}`,
  ];
  for (const target of targets) {
    // A spent budget hands the next label a 1 ms probe, which times out and
    // reads as MAY RESPAWN (`launchdJobMayRespawn` on a negative exit). That
    // is the fail-closed answer on purpose: a label this probe never got to
    // ask has not been cleared, and the settle loop's own deadline - not a
    // guess about the unasked label - decides the refusal.
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    if (await launchdJobMayRespawn(target, run, remaining)) return true;
  }
  return false;
}

/**
 * One launchd job's respawn risk, read straight off `launchctl print`.
 *
 * Deliberately NOT routed through `inspectLaunchdOwnership`: that classifies
 * WHO owns the job and drops the two fields this needs for an SMAppService
 * one. The question here is the same whoever owns it.
 *
 * A LIVE `pid` means MAY RESPAWN, which reads backwards until you know whose
 * pid it is. `launchctl`'s `pid` is the JOB's process - the supervisor - while
 * the floor's other evidence (`publishedHostProcessGone`) probes the HOST
 * CHILD from `pid.json`. Reaching this function at all means that child is
 * gone or was never published, so a live supervisor is one sitting BETWEEN
 * children: the internal crash-relaunch loop, which can spawn the next writer
 * without launchd being involved at all.
 *
 * With no supervisor either, the decision falls to launchd's own policy, and
 * only a CLEAN last exit clears - `KeepAlive{SuccessfulExit:false}` does not
 * respawn one, which is what keeps a deliberate `host stop` safe to downgrade
 * over.
 */
async function launchdJobMayRespawn(
  serviceTarget: string,
  run: ProcessRunner,
  timeoutMs: number,
): Promise<boolean> {
  const result = await run("launchctl", ["print", serviceTarget], {
    env: undefined,
    cwd: undefined,
    timeoutMs,
    tolerateNonZeroExit: true,
  });
  // A NEGATIVE code is this runner saying it never got an answer:
  // `tolerateNonZeroExit` resolves a spawn failure or a timeout as `-1`
  // (`process-runner.ts` maps a non-numeric `err.code` to it), and reading
  // that as "not loaded" would clear the swap on a probe that never ran.
  // launchctl's own "could not find service" is a positive exit code.
  if (result.exitCode < 0) return true;
  // Not loaded. Nothing holds a definition, so nothing can start it.
  if (result.exitCode !== 0) return false;
  const fields = parseLaunchctlPrintFields(
    `${result.stdout}\n${result.stderr}`,
  );
  const pidField = fields.get("pid");
  const pid =
    pidField === undefined ? Number.NaN : Number.parseInt(pidField, 10);
  if (Number.isInteger(pid) && pid > 0) return true;
  return !lastExitWasClean(fields);
}

/** The job's process, `null` for none, `unknown` when launchctl gave no answer. */
async function readLaunchdJobPid(
  serviceTarget: string,
  run: ProcessRunner,
): Promise<number | null | "unknown"> {
  const result = await printLaunchdTarget(serviceTarget, run);
  const probe = classifyLaunchctlPrintResult(result, null, null);
  if (probe.kind === "indeterminate") return "unknown";
  if (probe.kind === "absent") return null;
  const { pid, jobState } = probe.runState;
  if (pid.kind === "observed" && pid.value > 0) return pid.value;
  if (
    jobState.kind !== "observed" ||
    jobState.value.toLowerCase() === "running"
  )
    return "unknown";
  return null;
}

/**
 * The host process launchd's supervisor started from `installDir`, whether or
 * not it has published `pid.json`. Orphans and the host's own children run
 * from the same folder, so only a direct child of the supervisor counts.
 * `unknown` when launchctl or ps gave no answer.
 */
export async function findLaunchdHostProcess(
  label: ServiceLabel,
  installDir: string,
): Promise<number | null | "unknown"> {
  const run = runCommand;
  const supervisors = await Promise.all(
    [smAppServiceAgentLabelId(label), label.id].map((id) =>
      readLaunchdJobPid(`${guiDomain()}/${id}`, run),
    ),
  );
  if (supervisors.includes("unknown")) return "unknown";
  if (supervisors.every((pid) => pid === null)) return null;
  const listed = await run("ps", ["-axww", "-o", "pid=,ppid=,command="], {
    env: undefined,
    cwd: undefined,
    timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  }).catch((cause: unknown) => {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return null;
  });
  if (listed === null || listed.exitCode !== 0) return "unknown";
  for (const line of listed.stdout.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (
      row !== null &&
      supervisors.includes(Number(row[2])) &&
      row[3].includes(`${installDir}/`)
    ) {
      return Number(row[1]);
    }
  }
  return null;
}

/** Only explicit absence or a settled clean exit establishes a parked stop. */
export async function macosServiceTeardownSettled(
  label: ServiceLabel,
  operation: "stop" | "disable",
  runner: ProcessRunner | null,
): Promise<boolean> {
  const run = runner ?? runCommand;
  for (const target of [
    `${guiDomain()}/${label.id}`,
    `${guiDomain()}/${smAppServiceAgentLabelId(label)}`,
  ]) {
    const result = await printLaunchdTarget(target, run);
    if (result.exitCode < 0) return false;
    const proof = classifyLaunchctlPrintResult(result, null, null);
    if (proof.kind === "absent") continue;
    if (operation === "disable" || proof.kind !== "observed") return false;
    const state = proof.runState.jobState;
    const pid = proof.fields.get("pid");
    if (
      (pid !== undefined && pid !== "0") ||
      state.kind !== "observed" ||
      (state.value !== "waiting" && state.value !== "not running") ||
      !lastExitWasClean(proof.fields)
    )
      return false;
  }
  return true;
}

/**
 * Whether `launchctl print`'s exit fields describe a CLEAN last exit.
 *
 * Only an actual `0` is clean. `(never exited)` is NOT: both jobs this file
 * knows are `RunAtLoad`, so a loaded job that has not run yet is one launchd
 * is about to start - the survey or swap could be racing its first spawn,
 * which is the writer race the settle wait exists to close. It reads as may
 * respawn and the settle loop keeps asking; a job that does start shows a
 * pid on the next poll, and one that never does spends the window and
 * refuses, which is the honest answer for a job nobody can prove idle. A
 * `last exit reason` means the process was signalled or jetsammed, which is
 * never clean. An absent code field is UNKNOWN and answers false - the format
 * is not stable across macOS releases (this file has been broken by that once
 * already), and the safe direction for the caller is "may respawn".
 */
function lastExitWasClean(fields: ReadonlyMap<string, string>): boolean {
  if (fields.get("last exit reason") !== undefined) return false;
  return fields.get("last exit code") === "0";
}

const BOOTOUT_JOB_POLL_MS = 250;

/**
 * Boot the job out and return only once it has left launchd's domain: a bare
 * `bootout`, then `launchctl print` until the label is positively gone, under
 * one budget (`LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS`) with every call and sleep
 * capped to what is left of it.
 *
 * Not `bootout --wait`: that flag is a usage error on macOS 15 (exit 64,
 * "Unrecognized target specifier"; pingdotgg/t3code#11995), which leaves the
 * job loaded. A bootout only accepts the request, and the label stays in the
 * domain (state `SIGTERMed`) until the job's process has exited, so the label
 * going away is the same barrier on every macOS version. Probed on macOS 27
 * with a job that ignores SIGTERM for 8 s: `print` kept finding the label
 * until the process exited, 8.1 s after the bootout returned.
 *
 * Fails closed: a job still loaded when the budget ends, or a probe that
 * cannot tell, is reported the way the native wait reports a timeout (a
 * `ProcessTimeoutError`, or exit code -1 when `tolerateNonZeroExit`), never as
 * a drain. A bootout that itself fails is returned or thrown as `run` does, for
 * the caller's own verification.
 */
async function bootoutAndWait(
  target: string,
  run: ProcessRunner,
  tolerateNonZeroExit: boolean,
): Promise<RunResult> {
  const deadline = Date.now() + LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS;
  const remainingMs = (): number => Math.max(0, deadline - Date.now());
  const notDrained = (reason: string): RunResult => {
    if (tolerateNonZeroExit) {
      return { exitCode: -1, stdout: "", stderr: reason };
    }
    throw new ProcessTimeoutError(
      `launchctl bootout ${target}: ${reason}`,
      "launchctl",
      ["bootout", target],
      -1,
      "",
      reason,
      LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS,
    );
  };
  // Each subprocess is admitted on ONE read of the clock: a second read could
  // see 0, and a zero timeout means no timeout.
  const bootoutLeftMs = remainingMs();
  if (bootoutLeftMs <= 0) return notDrained("the wait ran out before bootout");
  const bootout = await run("launchctl", ["bootout", target], {
    env: undefined,
    cwd: undefined,
    timeoutMs: Math.min(LAUNCHCTL_CALL_TIMEOUT_MS, bootoutLeftMs),
    tolerateNonZeroExit,
  });
  if (bootout.exitCode !== 0) return bootout;
  for (;;) {
    const probeLeftMs = remainingMs();
    if (probeLeftMs <= 0) break;
    const loaded = await verifyAgentBootedOut(
      target,
      run,
      Math.min(LAUNCHCTL_CALL_TIMEOUT_MS, probeLeftMs),
    );
    if (loaded === "absent") return bootout;
    if (loaded === "indeterminate") {
      return notDrained("could not tell whether the job is gone");
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(BOOTOUT_JOB_POLL_MS, remainingMs()));
    });
  }
  return notDrained("the job was still loaded when the wait ran out");
}

async function macJobsForRemoval(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<
  | {
      agent: LaunchdOwnership;
      service: LaunchdOwnership;
    }
  | "scheduled"
  | null
> {
  const [agent, service] = await Promise.all([
    probeLabelForTakeover(
      `${guiDomain()}/${smAppServiceAgentLabelId(label)}`,
      run,
    ),
    probeLabelForTakeover(`${guiDomain()}/${label.id}`, run),
  ]);
  if (
    agent.kind === "indeterminate" ||
    service.kind === "indeterminate" ||
    (agent.kind === "loaded" && agent.removalState === "unknown") ||
    (service.kind === "loaded" && service.removalState === "unknown") ||
    !removalRecordsClear(label.environment)
  )
    return null;
  if (
    (agent.kind === "loaded" && agent.removalState === "scheduled") ||
    (service.kind === "loaded" && service.removalState === "scheduled")
  )
    return "scheduled";
  return {
    agent: agent.kind === "absent" ? { kind: "not-loaded" } : agent.ownership,
    service:
      service.kind === "absent" ? { kind: "not-loaded" } : service.ownership,
  };
}

// afterPack copies Resources/cli/darwin-<arch>/traycer into the helper
// inside the same signed app. An independently installed CLI says nothing
// about that helper, nor does the mere presence of a second, idle job.
export async function macLoginItemRunsBundledCli(
  label: ServiceLabel,
  supervisor: { readonly pid: number; readonly startIdentity: string },
): Promise<boolean> {
  const bundle = process.execPath.match(
    /^(.*\.app\/Contents)\/Resources\/cli\/darwin-(?:arm64|x64)\/traycer$/,
  )?.[1];
  if (!bundle) return false;
  const agent = smAppServiceAgentLabelId(label);
  const jobs = await Promise.all(
    [agent, label.id].map(async (id) => ({
      id,
      job: await probeLabelForTakeover(guiDomain() + "/" + id, runCommand),
    })),
  );
  let matched = false;
  for (const { id, job } of jobs) {
    if (job.kind === "absent") continue;
    if (
      job.kind !== "loaded" ||
      matched ||
      job.pid !== supervisor.pid ||
      job.ownership.kind !== "smappservice" ||
      job.ownership.path !== bundle + "/Library/LaunchAgents/" + id + ".plist"
    )
      return false;
    matched = true;
  }
  return (
    matched &&
    (await getPublishedProcessIdentityVerdict(
      supervisor.pid,
      supervisor.startIdentity,
    )) === "current"
  );
}

export async function macRemovalSlotEmpty(
  label: ServiceLabel,
  onScheduled: () => void,
): Promise<boolean> {
  const jobs = await macJobsForRemoval(label, runCommand);
  if (jobs === "scheduled") {
    onScheduled();
    return false;
  }
  return jobs !== null;
}

async function uninstallService(
  options: UninstallServiceOptions,
  run: ProcessRunner,
): Promise<void> {
  const serviceTarget = `${guiDomain()}/${options.label.id}`;
  // Deliberate asymmetry with `installService`'s SMAppService refusal: the
  // refusal exists because bootout + bootstrap of the RAW plist would
  // corrupt / dual-register the BTM state Desktop manages. Uninstall only
  // removes - bootout is the strongest teardown the CLI has (and on macOS
  // 26+ it is exactly what flushes the BTM entry), and refusing here would
  // strand users whose .app is already gone with an un-removable agent.
  // Desktop's own in-app uninstall unregisters SMAppService BEFORE invoking
  // this, so it never hits this branch. What the CLI cannot do is drop the
  // SMAppService *record* on macOS <= 25 - warn so the leftover login item
  // (which can respawn the host at next login) is not a silent surprise.
  //
  // A service-only disable uses ownership for the warning. Host removal
  // must also prove both jobs idle before every destructive step.
  const confirmIdle = async () => {
    if (!options.removalStopped && !options.force) return null;
    const jobs = await macJobsForRemoval(options.label, run);
    if (jobs === null || jobs === "scheduled") {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message: "Could not confirm that both host jobs stopped. Try again.",
        details: null,
        exitCode: 1,
      });
    }
    return jobs;
  };
  const jobs = await confirmIdle();
  const ownership =
    jobs?.service ??
    (await inspectLaunchdOwnership(serviceTarget, run).catch(
      (cause: unknown): LaunchdOwnership => {
        if (isServiceMutationAuthorityError(cause)) throw cause;
        return { kind: "not-loaded" };
      },
    ));
  if (ownership.kind === "smappservice") {
    createCliLogger(options.label.environment).warn(
      "Service uninstall: label is registered by Traycer Desktop's login item (SMAppService); booting it out now, but macOS may keep the login-item record. If the host reappears at next login, remove Traycer in the Desktop app or System Settings -> Login Items.",
      { label: options.label.id, loadedPath: ownership.path },
    );
  }
  // Post-label-split Desktop builds run the host under `<label>.agent`;
  // tear that job down too (agent first - it is the live one on such
  // machines) so `host uninstall --all` doesn't leave a running host
  // pointed at the install dir being removed. Same BTM-record caveat as
  // the CLI-label bootout above.
  const agentLabelId = smAppServiceAgentLabelId(options.label);
  const agentTarget = `${guiDomain()}/${agentLabelId}`;
  let agentOwnership: LaunchdOwnership;
  try {
    agentOwnership =
      jobs?.agent ?? (await inspectLaunchdOwnership(agentTarget, run));
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    agentOwnership = { kind: "not-loaded" };
  }
  if (agentOwnership.kind === "smappservice") {
    createCliLogger(options.label.environment).warn(
      "Service uninstall: Traycer Desktop's SMAppService agent is registered for this environment; booting it out now, but macOS may keep the login-item record. If the host reappears at next login, remove Traycer in the Desktop app or System Settings -> Login Items.",
      { label: agentLabelId, loadedPath: agentOwnership.path },
    );
  }
  // Attempt both targets even when one fails hard: a hard failure on the
  // agent label (iterated first, since it's the live job on migrated
  // machines) must not skip the CLI-label bootout - `host uninstall --all`
  // promises best-effort-per-target cleanup, not "stop at the first
  // failure". The manifest `rm` below stays gated on BOTH attempts being
  // clean (success or benign not-loaded): `statusService` treats a missing
  // manifest as "not-installed", so deleting it after a genuinely failed
  // bootout would misreport a still-loaded job as gone.
  const bootoutFailures: Array<{ labelId: string; cause: unknown }> = [];
  for (const [labelId, target] of [
    [agentLabelId, agentTarget],
    [options.label.id, serviceTarget],
  ] as const) {
    await confirmIdle();
    options.onRemovalStarted?.();
    try {
      // The wait returns once the job has exited, at worst after its whole
      // `ExitTimeOut`: a host that takes its full forced shutdown watchdog is
      // waited on, not abandoned.
      await bootoutAndWait(target, run, false);
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      if (!isBenignBootoutFailure(cause)) {
        bootoutFailures.push({ labelId, cause });
      }
    }
  }
  await confirmIdle();
  if (bootoutFailures.length > 0) {
    const [{ labelId, cause }] = bootoutFailures;
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `launchctl bootout failed for ${labelId}: ${describeCause(cause)}`,
      details: { label: labelId, cause: describeCause(cause) },
      exitCode: 1,
    });
  }
  await verifyServiceMutationAuthority();
  await rm(serviceManifestPath(options.label), { force: true });
  // The launcher directory is per-label and exists solely for the plist
  // that was just removed.
  await confirmIdle();
  await verifyServiceMutationAuthority();
  await rm(dirname(serviceLauncherScriptPath(options.label)), {
    recursive: true,
    force: true,
  });
}

function isBenignBootoutFailure(cause: unknown): boolean {
  if (!(cause instanceof ProcessRunError)) return false;
  const haystack = `${cause.stderr}\n${cause.stdout}`.toLowerCase();
  return (
    haystack.includes("no such process") ||
    haystack.includes("could not find specified service")
  );
}

async function statusService(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<ServiceStatus> {
  // SMAppService-owned loads of this label are not CLI-managed, even when a
  // stale raw LaunchAgents plist still exists on disk from a prior
  // CLI-managed install. Reporting the dedicated `externally-managed` state
  // (NOT `not-installed`) does two things at once: install-lifecycle /
  // provisioning still stay away from the reload path (stop +
  // bootout/bootstrap) against Desktop's BTM registration, and
  // auto-bootstrap / doctor see that a registration exists - `not-installed`
  // here used to make every `traycer login` on a Desktop-managed machine
  // select "service repair" and run straight into `installService`'s
  // SMAppService refusal.
  const serviceTarget = `${guiDomain()}/${label.id}`;
  const ownership = await inspectLaunchdOwnership(serviceTarget, run);
  if (ownership.kind === "smappservice") {
    return {
      state: "externally-managed",
      version: null,
      listenUrl: null,
      pid: null,
    };
  }
  // Post-label-split Desktop builds register `<label>.agent` and leave the
  // CLI label unloaded with its raw manifest deleted - without this probe
  // such a machine reads `not-installed` and doctor/auto-bootstrap route
  // into `installService`'s agent-label refusal instead of recognizing the
  // healthy Desktop-owned registration.
  const agentOwnership = await inspectLaunchdOwnership(
    `${guiDomain()}/${smAppServiceAgentLabelId(label)}`,
    run,
  );
  if (agentOwnership.kind === "smappservice") {
    return {
      state: "externally-managed",
      version: null,
      listenUrl: null,
      pid: null,
    };
  }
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

// Grace window for the host process to actually exit after SIGTERM. In
// normal operation graceful shutdown completes in milliseconds, so the poll
// below resolves almost immediately. As a last resort the host arms a
// force-exit watchdog (`SHUTDOWN_FORCE_EXIT_MS`) for the case where close()
// itself wedges. This grace MUST stay above that watchdog: if it gives up
// first it reports a spurious "stop did not take effect" failure - and aborts
// `restart` before it re-launches - for a host that is in fact guaranteed to
// exit moments later. Derived from the SHARED constants (not a hand-tuned
// literal) so raising the watchdog can't silently leave this grace too short.
const STOP_EXIT_TIMEOUT_MS = SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;
const STOP_EXIT_POLL_MS = 150;

// Who owns the host on this machine: Traycer Desktop's post-label-split
// SMAppService agent, or nobody but the CLI.
//
// Ownership routes the operation, it never refuses it. On a Desktop-managed
// machine, stop/restart go through the running host's own lifecycle-claim
// RPCs (`desktop-agent-shutdown.ts`) - the host stands itself down, so no
// bootout/bootstrap of Desktop's registration is ever needed - and
// start/restart's relaunch is a `launchctl kickstart` of the AGENT label,
// which only starts an already-loaded job (no bootstrap, no bootout, no BTM
// or LWCR mutation). The old behavior - refusing with "use the Traycer app" -
// cornered exactly the users whose Desktop app was the broken part.
//
// The probe is advisory (a hung/unspawnable launchctl reads as not-loaded)
// so it can never block an operation on a genuinely CLI-managed machine.
type DesktopAgentOwnership = {
  readonly agentLabelId: string;
  readonly loadedPath: string;
};

async function probeDesktopAgentOwnership(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<DesktopAgentOwnership | null> {
  const agentLabelId = smAppServiceAgentLabelId(label);
  const agentOwnership = await inspectLaunchdOwnership(
    `${guiDomain()}/${agentLabelId}`,
    run,
  ).catch((cause: unknown): LaunchdOwnership => {
    // Advisory means tolerant of launchctl faults, not of a revoked mutation
    // capability: reporting "no Desktop agent" for an authority failure would
    // route adoption to the logical label and publish a grant the Desktop
    // supervisor rejects. Same re-throw discipline as every other probe here.
    if (isServiceMutationAuthorityError(cause)) throw cause;
    return { kind: "not-loaded" };
  });
  if (agentOwnership.kind !== "smappservice") return null;
  return { agentLabelId, loadedPath: agentOwnership.path };
}

// Ordinary stops ask the host to stand down. Desktop's KeepAlive would
// respawn it after SIGTERM, and bootout would change Desktop's registration.
// Missing or unreachable endpoints warrant takeover guidance. Busy or
// hung hosts get a force option. `--force` uses a separate path.
async function stopDesktopManagedHost(
  label: ServiceLabel,
  agent: DesktopAgentOwnership,
  force: boolean,
  onHostAddressed: (() => void) | null,
  restartCause: "update" | undefined,
): Promise<void> {
  if (force) {
    await forceStopDesktopManagedHost(label, agent, onHostAddressed);
    return;
  }
  const outcome =
    restartCause === undefined
      ? await requestCooperativeShutdownReporting(
          label.environment,
          "stop",
          "shutdown",
          onHostAddressed,
        )
      : await requestCooperativeShutdownReportingWithCause(
          label.environment,
          "stop",
          "update",
          onHostAddressed,
        );
  switch (outcome.kind) {
    case "stopped":
    case "no-host":
      return;
    case "no-metadata":
      // Nothing published an endpoint, so there is nothing this command can
      // ask to stand down - and no launchd mutation the CLI may perform on
      // a registration Desktop owns. Reporting success would be a lie if a
      // host is mid-boot, so say exactly what is known.
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop: no host endpoint is published for '${label.id}' (pid metadata is missing or unreadable), so the running host - if any - cannot be asked to stand down. If the host is starting, retry in a moment; if it is wedged, run 'traycer host service uninstall' and relaunch the Traycer app, or take over with 'traycer host service install --takeover'.`,
        details: { label: label.id, agentLabel: agent.agentLabelId },
        exitCode: 1,
      });
    case "busy":
      throw cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message:
          "host stop: the running host has work in progress and denied the shutdown claim; retry once the work completes, or re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).",
        details: { label: label.id, agentLabel: agent.agentLabelId },
        exitCode: 1,
      });
    case "hung":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop: the host acknowledged the shutdown claim but pid=${outcome.pid} did not exit within the shutdown grace; stop did not take effect. Re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`,
        details: {
          label: label.id,
          agentLabel: agent.agentLabelId,
          pid: outcome.pid,
        },
        exitCode: 1,
      });
    case "unreachable":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop: Traycer Desktop owns host registration on this machine (SMAppService agent '${agent.agentLabelId}' loaded from ${agent.loadedPath}) and the running host's RPC endpoint is unreachable (${outcome.cause}); stopping it from the CLI would deregister Desktop's agent. If the host is not responding, re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed). Otherwise use the Traycer app to stop it, or take over management with 'traycer host service uninstall' followed by 'traycer host service install', then retry.`,
        details: {
          label: label.id,
          agentLabel: agent.agentLabelId,
          loadedPath: agent.loadedPath,
          cause: outcome.cause,
        },
        exitCode: 1,
      });
  }
}

// `host stop --force` on a Desktop-managed machine: kill the host child
// directly. This mutates NO launchd registration - the SMAppService agent
// stays exactly as Desktop left it - and the stop-intent record (written by
// `withStopIntent` before any controller stop runs) tells the supervisor the
// death was asked for, so nothing relaunches the host. Cooperative stays the
// default; this exists because a host with any open terminal tab denies the
// claim indefinitely, and the only escape previously offered was a full
// `service uninstall`.
async function forceStopDesktopManagedHost(
  label: ServiceLabel,
  agent: DesktopAgentOwnership,
  onHostAddressed: (() => void) | null,
): Promise<void> {
  const outcome = await forceStopHostProcessReporting(
    label.environment,
    "stop",
    onHostAddressed,
  );
  switch (outcome.kind) {
    case "stopped":
    case "no-host":
      return;
    case "no-metadata":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: no host endpoint is published for '${label.id}' (pid metadata is missing or unreadable), so there is no process to kill. If the host is starting, retry in a moment; if it is wedged, run 'traycer host service uninstall' and relaunch the Traycer app.`,
        details: { label: label.id, agentLabel: agent.agentLabelId },
        exitCode: 1,
      });
    case "identity-unverified":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: could not verify that pid=${outcome.pid} is still the host process pid.json describes (the pid may have been recycled), so refusing to signal it. Retry in a moment; if the host is wedged, run 'traycer host service uninstall' and relaunch the Traycer app.`,
        details: {
          label: label.id,
          agentLabel: agent.agentLabelId,
          pid: outcome.pid,
        },
        exitCode: 1,
      });
    case "hung":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: pid=${outcome.pid} survived SIGKILL through the exit grace; stop did not take effect.`,
        details: {
          label: label.id,
          agentLabel: agent.agentLabelId,
          pid: outcome.pid,
        },
        exitCode: 1,
      });
  }
}

// `host restart` on a Desktop-managed machine. Cooperative stop first (a
// busy host denies and the denial is surfaced - never escalate over live
// work); then relaunch via kickstart of the agent label. When the host's
// RPC is unreachable or it hung through its own force-exit watchdog, the
// job is recycled with `kickstart -k` instead: an explicit, user-invoked
// restart of a host that cannot be asked nicely, still with zero
// registration mutation.
async function restartDesktopManagedHost(
  label: ServiceLabel,
  agent: DesktopAgentOwnership,
  run: ProcessRunner,
): Promise<void> {
  const stop = await standDownDesktopManagedHost(label, agent, {
    force: false,
    stagedUpdate: false,
  });
  await kickstartDesktopAgent(agent, stop.forcedRecycle, run);
}

// The stop half of a Desktop-managed restart. Unlike `stopDesktopManagedHost`
// a host that cannot be asked to stand down is NOT terminal here: the caller
// is going to relaunch the job either way, so the inability to ask is
// reported as `forcedRecycle` instead of throwing. `busy` still throws -
// never escalate over live work.
async function standDownDesktopManagedHost(
  label: ServiceLabel,
  agent: DesktopAgentOwnership,
  options: StopServiceOptions,
): Promise<RestartStop> {
  const onHostAddressed = options.onHostAddressed ?? null;
  if (options.force) {
    const outcome = await forceStopHostProcessReporting(
      label.environment,
      "restart",
      onHostAddressed,
    );
    // A managed update whose addressed child exited has already armed
    // launchd. A plain kickstart leaves its successor alone. Explicit repair
    // restarts still recycle a job whose child could not be identified.
    // Keep a degraded install on the non-destructive start route.
    if (
      options.restartForUpdate &&
      outcome.kind !== "stopped" &&
      outcome.kind !== "no-host"
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `Could not confirm the managed host stopped for the update (${outcome.kind}).`,
        details: { label: label.id },
        exitCode: 1,
      });
    }
    return { forcedRecycle: options.restartForUpdate !== true };
  }
  // The stop half of a restart: this caller relaunches the job immediately
  // afterwards, so the host may publish its restart tombstone and spare every
  // attached client the death-then-recovery bounce.
  const outcome = await requestCooperativeShutdownReporting(
    label.environment,
    "restart",
    "restart",
    onHostAddressed,
  );
  if (outcome.kind === "busy") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message:
        "host restart: the running host has work in progress and denied the shutdown claim; retry once the work completes, or re-run with --force to restart anyway (running terminal sessions and in-flight agent work will be killed).",
      details: { label: label.id, agentLabel: agent.agentLabelId },
      exitCode: 1,
    });
  }
  return {
    forcedRecycle:
      outcome.kind === "unreachable" ||
      outcome.kind === "hung" ||
      // Neither of the next two says anything about the JOB, and the job is
      // what gets kickstarted. Unreadable metadata is not proof the host is
      // gone; `no-host` proves only that the CHILD pid.json named is gone -
      // exited, or its pid recycled onto an unrelated process - while
      // launchd may still be running the supervisor that spawned it. A
      // plain kickstart of a job launchd considers running is a no-op, so
      // the restart would silently not happen and the command would report
      // success. Recycling is correct in every one of those readings: it
      // replaces a quietly-live host, and it starts one that really had
      // exited.
      outcome.kind === "no-metadata" ||
      outcome.kind === "no-host",
  };
}

async function kickstartDesktopAgent(
  agent: DesktopAgentOwnership,
  forcedRecycle: boolean,
  run: ProcessRunner,
): Promise<void> {
  if (forcedRecycle) {
    await recycleJob(agent.agentLabelId, run);
    return;
  }
  await kickstartJob(agent.agentLabelId, run);
}

// Start a loaded job: a spawn edge. Waits on no old instance, so it gets the
// ordinary launchctl bound; against a job launchd considers running it is a
// silent no-op (the hazard `forcedRecycle` names).
async function kickstartJob(
  labelId: string,
  run: ProcessRunner,
): Promise<void> {
  await atServiceSpawnEdge();
  try {
    await run("launchctl", ["kickstart", `${guiDomain()}/${labelId}`], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `launchctl kickstart failed for ${labelId}: ${describeCause(cause)}`,
      details: { label: labelId, cause: describeCause(cause) },
      exitCode: 1,
    });
  }
}

// Recycle a job (`kickstart -k`): a spawn edge. Only the recycle waits for an
// old instance to exit, so only it gets `LAUNCHCTL_RECYCLE_TIMEOUT_MS`.
async function recycleJob(labelId: string, run: ProcessRunner): Promise<void> {
  await atServiceSpawnEdge();
  try {
    await run("launchctl", ["kickstart", "-k", `${guiDomain()}/${labelId}`], {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_RECYCLE_TIMEOUT_MS,
      tolerateNonZeroExit: false,
    });
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw recycleFailure(labelId, cause);
  }
}

// The error for a recycle (`kickstart -k`) that did not complete. Only a
// runner TIMEOUT is special: launchd may already have accepted the request,
// and killing `launchctl` withdraws nothing, so the recycle can still finish -
// which is how the field case ended. Past `LAUNCHCTL_RECYCLE_TIMEOUT_MS` that
// is an anomaly worth failing on, but the CLI cannot claim the restart FAILED;
// it can only say it is unconfirmed. Anything else is launchctl's own answer
// and still reads as a failure.
function recycleFailure(labelId: string, cause: unknown): CliError {
  if (cause instanceof ProcessTimeoutError) {
    return cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `launchctl kickstart -k for ${labelId} did not return within ${cause.timeoutMs}ms, longer than launchd's own bound for stopping and restarting the job; the restart is unconfirmed and launchd may still complete it. Check 'traycer host status' before retrying.`,
      details: {
        label: labelId,
        timedOut: true,
        timeoutMs: cause.timeoutMs,
        cause: describeCause(cause),
      },
      exitCode: 1,
    });
  }
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `launchctl kickstart -k failed for ${labelId}: ${describeCause(cause)}`,
    details: { label: labelId, cause: describeCause(cause) },
    exitCode: 1,
  });
}

// Whether the competing CLI manifest is there. `unreadable` is distinct from
// `absent` on purpose - see the probe in `retireCompetingRegistration`.
type ManifestProbe =
  | { readonly kind: "present" }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly cause: unknown };

/**
 * The repair counterpart to `installService`'s agent refusal: that stops a
 * competing CLI registration from being CREATED, this removes one that
 * already exists.
 *
 * Both halves of the dual-registration bug are needed to reach this state,
 * and both shipped in v1.1.7: the label split let a CLI-label job coexist
 * with Desktop's `<label>.agent` SMAppService job (launchd sees no
 * collision), and the ownership probe was blind to the `launchctl print`
 * format current macOS emits - so every guard that should have refused the
 * second registration passed. Machines that ran `host install` /
 * `host status` / `host ensure` in a terminal during that window carry two
 * `RunAtLoad` registrations and start two hosts at every login. Neither the
 * v1.1.8 classifier fix nor the supervisor's incumbent guard cleans that up:
 * the classifier only prevents new ones, and at login both jobs start
 * simultaneously - `pid.json` does not exist yet, so neither sees an
 * incumbent to defer to.
 *
 * Preconditions, both required, both probed here rather than inferred from
 * the caller's `ServiceState` (which folds two very different machines into
 * one `externally-managed` value):
 *
 *   1. The AGENT label is SMAppService-owned - positive proof Desktop owns
 *      registration and a host will still start at login after we retire
 *      the CLI one. Without this the CLI label may be the machine's only
 *      host, and retiring it would leave no host at all.
 *   2. The CLI label is NOT SMAppService-owned. When it is, that IS
 *      Desktop's registration on a pre-label-split machine, and
 *      bootout/manifest-removal against the raw path would corrupt the BTM
 *      state Desktop manages - the exact thing `installService`'s first
 *      refusal exists to prevent.
 *
 * The manifest is removed even when the bootout failed: "does not come back
 * at the next login" is the durable half of the repair and is worth having
 * on its own. That deliberately can leave a loaded job with no backing file,
 * which is harmless - launchd holds the job definition in memory, so the
 * orphaned job keeps running (and keeps `KeepAlive`-respawning on crash)
 * until logout, which is exactly the intended "converges at next login"
 * outcome. The ordering is therefore not load-bearing in either direction.
 * Unlike `uninstallService`, removing the manifest here cannot make
 * `statusService` misreport a still-loaded job as `not-installed` - its
 * agent-label probe returns `externally-managed` before it ever looks at the
 * manifest.
 *
 * AVAILABILITY: a successful bootout - which waits for the evicted process
 * to actually exit - is followed by a best-effort `kickstart` of the agent
 * label, because precondition 1 proves the agent job is LOADED, not that it
 * has a live process. On this exact cohort it
 * frequently does not: both jobs are `RunAtLoad`, so at login they race, the
 * loser declines via `findLiveIncumbentHost` and exits 0, and
 * `KeepAlive{SuccessfulExit:false}` never respawns a clean exit - leaving
 * that job loaded-but-dead for the rest of the session. When the decliner
 * was the agent, the CLI-label job we are about to evict is the machine's
 * ONLY live host, and nothing downstream would start another: this branch
 * sets `postSwapAction: "none"`, and nothing else in this install path
 * kickstarts the agent label on precisely this machine. The
 * kickstart also makes the just-swapped bytes go live immediately instead of
 * at the next login.
 *
 * Never throws: every failure is logged and folded into the returned
 * summary. This runs as a side effect of an install the user asked for, so
 * it must not be able to fail that install.
 */
/**
 * Post-bootout verification for `--takeover`, as three states rather than
 * two. The shared classifier is what makes "gone" separable from "could not
 * tell": it recognises launchctl's not-found output as `absent` and maps a
 * permission error, a timeout, or a spawn failure to `indeterminate` -
 * distinctions `inspectLaunchdOwnership` deliberately discards because for
 * ownership questions an unreadable label is safely "not ours".
 *
 * For a takeover the safe direction is the opposite one, so this probe
 * exists instead of reusing that one.
 */
async function verifyAgentBootedOut(
  agentTarget: string,
  run: ProcessRunner,
  timeoutMs: number,
): Promise<"absent" | "still-loaded" | "indeterminate"> {
  const result = await run("launchctl", ["print", agentTarget], {
    env: undefined,
    cwd: undefined,
    timeoutMs,
    tolerateNonZeroExit: true,
  }).then(
    (value): ProbeCommandResult => ({
      exitCode: value.exitCode,
      stdout: value.stdout,
      stderr: value.stderr,
      timedOut: false,
      spawnFailed: false,
      signal: null,
    }),
    (cause: unknown): ProbeCommandResult => {
      // A lost mutation authority keeps its identity: the drain poll can run
      // for the whole stop bound, so it is a realistic place to lose it.
      if (isServiceMutationAuthorityError(cause)) throw cause;
      return {
        exitCode: -1,
        stdout: "",
        stderr: "",
        timedOut: false,
        spawnFailed: true,
        signal: null,
      };
    },
  );
  const probe = classifyLaunchctlPrintResult(result, null, null);
  switch (probe.kind) {
    case "absent":
      return "absent";
    case "observed":
      return "still-loaded";
    case "indeterminate":
      return "indeterminate";
  }
}

/**
 * Positive-evidence wedge probe for the retirement gate, read from the
 * agent's own `launchctl print` through the shared classifier.
 *
 * Only a POSITIVE `not-wedged` unlocks the destructive path: an
 * indeterminate probe (spawn failure, timeout, permission) reports
 * `unknown`, and callers must treat that like `wedged`. `loginItemEnabled`
 * stays `null` so the loaded-but-no-pid heuristic remains disarmed - the
 * agent may legitimately not have spawned yet, and only the explicit
 * markers may condemn it.
 */
async function probeAgentWedge(
  agentTarget: string,
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<"wedged" | "not-wedged" | "unknown"> {
  const result = await run("launchctl", ["print", agentTarget], {
    env: undefined,
    cwd: undefined,
    timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  }).then(
    (value): ProbeCommandResult => ({
      exitCode: value.exitCode,
      stdout: value.stdout,
      stderr: value.stderr,
      timedOut: false,
      spawnFailed: false,
      signal: null,
    }),
    (): ProbeCommandResult => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnFailed: true,
      signal: null,
    }),
  );
  const verdict = deriveWedgeVerdict(
    classifyLaunchctlPrintResult(result, null, smAppServiceAgentLabelId(label)),
    {
      loginItemEnabled: null,
      hasPidMetadata: (await readHostPidMetadata(label.environment)) !== null,
      hasAttemptProgress: false,
    },
  );
  switch (verdict.kind) {
    case "wedged":
      return "wedged";
    case "healthy-or-unknown":
      return "not-wedged";
    case "indeterminate":
      return "unknown";
  }
}

/**
 * The host this CLI label's own supervisor runs, captured before the bootout.
 * `none` only on positive evidence: the label runs no process, nothing is
 * published, the published host is another supervisor's child (Desktop's
 * agent's host, which a retirement keeps), or it has already exited. Only a
 * host whose parent IS the job is waited on. A host whose parent cannot be
 * read, or an unreadable `pid.json`, is `unidentified`: it may be the label's
 * host or Desktop's, so it is neither waited on (Desktop's would never exit)
 * nor started beside.
 */
type RetiredCliHost =
  | { readonly kind: "none" }
  | { readonly kind: "published"; readonly host: PublishedProcess }
  | { readonly kind: "unidentified" };

export function readParentPidWithPs(
  pid: number,
  run: ProcessRunner,
): Promise<number | null> {
  return run("ps", ["-o", "ppid=", "-p", String(pid)], {
    env: undefined,
    cwd: undefined,
    timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
    tolerateNonZeroExit: true,
  }).then(
    (result) =>
      result.exitCode === 0 ? Number.parseInt(result.stdout.trim(), 10) : null,
    (cause: unknown) => {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      return null;
    },
  );
}

async function readRetiredCliHost(
  label: ServiceLabel,
  ownership: LaunchdOwnership,
  run: ProcessRunner,
): Promise<RetiredCliHost> {
  if (ownership.kind !== "cli-or-other" || ownership.pid === null) {
    return { kind: "none" };
  }
  const evidence = await readHostPidMetadataEvidence(label.environment);
  if (evidence.kind === "absent") return { kind: "none" };
  if (evidence.kind === "unreadable") return { kind: "unidentified" };
  const { pid, processStartIdentity } = evidence.metadata;
  const parentPid = await readParentPidWithPs(pid, run);
  const host = { pid, startIdentity: processStartIdentity };
  if (parentPid === ownership.pid) return { kind: "published", host };
  if (parentPid !== null && !Number.isNaN(parentPid)) return { kind: "none" };
  // `ps -p` also fails for a pid that no longer runs - a stale `pid.json` -
  // so one identity read clears a host that is already gone.
  const seen = await observePublishedProcess(
    getPublishedProcessIdentityVerdict,
    host,
    () => {},
  );
  return seen === "gone" ? { kind: "none" } : { kind: "unidentified" };
}

async function retireCompetingRegistration(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<CompetingRegistrationRetirement> {
  const guiTarget = guiDomain();
  const agentLabelId = smAppServiceAgentLabelId(label);
  // The AGENT probe collapses failure into not-loaded on purpose: this whole
  // repair is predicated on positive proof that Desktop owns registration,
  // so anything short of that must bail out at `not-applicable`. A repair
  // must never be the thing that breaks a machine it could not inspect.
  const agentOwnership = await inspectLaunchdOwnership(
    `${guiTarget}/${agentLabelId}`,
    run,
  ).catch((): LaunchdOwnership => ({ kind: "not-loaded" }));
  if (agentOwnership.kind !== "smappservice") {
    return { kind: "not-applicable" };
  }
  // Desktop owning registration is NOT enough to justify deleting the CLI
  // one. If the agent is loaded but unspawnable (spawn failed / EX_CONFIG /
  // stale LWCR), the CLI registration below may be the only host this
  // machine can actually run - including one deliberately created by
  // `service install --takeover`. Retiring it there boots out the working
  // job and kickstarts one already known not to spawn, which is precisely
  // the hostless lockout this whole change exists to remove.
  //
  // Fail toward KEEPING the CLI registration: only a probe that positively
  // reports "not wedged" may proceed. This mirrors the gate Desktop's
  // launch-time retirement already applies to the identical destructive
  // direction (`host-login-item.ts`, `agent-possibly-wedged`).
  const agentWedge = await probeAgentWedge(
    `${guiTarget}/${agentLabelId}`,
    label,
    run,
  );
  if (agentWedge !== "not-wedged") {
    createCliLogger(label.environment).warn(
      "Service repair: the Traycer Desktop agent may not be spawnable, so the competing CLI registration was kept - it may be the only host that starts on this machine.",
      { label: label.id, agentLabel: agentLabelId, probe: agentWedge },
    );
    return { kind: "kept-agent-possibly-wedged", probe: agentWedge };
  }
  const serviceTarget = `${guiTarget}/${label.id}`;
  // The CLI-label probe canNOT be collapsed the same way. `null` is a fourth
  // state - "we could not read who owns this label" - and it has to stay
  // distinct from not-loaded in BOTH directions: folding it into not-loaded
  // would let an unprobeable machine report `nothing-to-retire` ("already
  // clean") or `retired` while a competing host is still running.
  const ownership = await inspectLaunchdOwnership(serviceTarget, run).catch(
    (): LaunchdOwnership | null => null,
  );
  if (ownership !== null && ownership.kind === "smappservice") {
    return { kind: "not-applicable" };
  }
  const manifestPath = serviceManifestPath(label);
  // `fileExists` swallows only ENOENT and rethrows the rest, so an
  // unreadable `~/Library/LaunchAgents` would escape the never-throws
  // contract above. It is kept as a THIRD state rather than folded into
  // "absent": absent means "this machine is already clean", and reporting an
  // unreadable manifest that way would hide a login-time relapse behind
  // `nothing-to-retire` - the same conflation the summary below refuses to
  // make for a failed bootout.
  const manifestProbe: ManifestProbe = await fileExists(manifestPath).then(
    (exists): ManifestProbe =>
      exists ? { kind: "present" } : { kind: "absent" },
    (cause: unknown): ManifestProbe => ({ kind: "unreadable", cause }),
  );
  if (
    ownership !== null &&
    ownership.kind === "not-loaded" &&
    manifestProbe.kind === "absent"
  ) {
    return { kind: "nothing-to-retire" };
  }
  const logger = createCliLogger(label.environment);
  let bootedOut = false;
  let bootoutFailed = false;
  // Attempted and not confirmed - distinct from `bootoutFailed`, which is
  // also set below when NO bootout runs. The record decorator reads this as
  // "the registration may be gone" (see `CompetingRegistrationRetirement`).
  let bootoutIndeterminate = false;
  let retiredHost: RetiredCliHost = { kind: "none" };
  if (ownership === null) {
    // Deliberately no bootout on an unknown owner. The one thing that would
    // make eviction catastrophic here is the CLI label BEING Desktop's
    // pre-split SMAppService registration - bootout/manifest-removal against
    // that corrupts the BTM state Desktop manages - and identifying it is
    // precisely what the failed probe could not do. So we skip the live half
    // rather than gamble, and record it as unconfirmed so it cannot read as
    // success. The durable half below still runs: removing a stale
    // user-domain manifest is safe even on a pre-split machine, whose
    // registration is loaded from inside the .app bundle.
    bootoutFailed = true;
    logger.warn(
      "Service repair: could not read who owns the competing CLI label, so it was not evicted; if the host is unreachable, open Traycer or log out and back in.",
      { label: label.id, agentLabel: agentLabelId },
    );
  } else if (ownership.kind !== "not-loaded") {
    // Captured before the bootout, which is what ends it: the host this CLI
    // label's own supervisor runs, never the one Desktop's agent runs.
    retiredHost = await readRetiredCliHost(label, ownership, run);
    try {
      // The wait is load-bearing, not tidiness: a bare bootout returns when
      // launchd ACCEPTS the request, not when the process is gone, and the
      // agent we start below runs `findLiveIncumbentHost` as its very first
      // act. Without this barrier the new agent would routinely meet the
      // evicted host still holding the host home, decline, and exit 0 -
      // which `KeepAlive{SuccessfulExit: false}` leaves DOWN until the next
      // login. That is the exact outcome this whole repair exists to
      // prevent. Same barrier, same timeout as `uninstallService`'s bootout.
      await bootoutAndWait(serviceTarget, run, false);
      bootedOut = true;
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      // A benign failure means the job was already gone - nothing was
      // evicted, but nothing failed either.
      if (!isBenignBootoutFailure(cause)) {
        bootoutFailed = true;
        // Indeterminate only if `launchctl` may have RUN. A spawn failure
        // (`ProcessSpawnError`: the binary could not be started at all) is
        // the one failure that proves the request never reached launchd, so
        // the registration is provably untouched and the record decorator
        // must not invalidate for it.
        bootoutIndeterminate = !(cause instanceof ProcessSpawnError);
        // Deliberately does NOT claim the competing host is still running.
        // With the wait the likeliest way here is the timeout, and the
        // timeout kills `launchctl` - the waiter - not the job: launchd
        // already accepted the bootout, so the host is probably gone or
        // going. A hard failure (EPERM, wedged launchd) genuinely does leave
        // it running. We cannot tell which from here, so say what is
        // certain - the eviction was not confirmed - and carry the same
        // recovery guidance as the kickstart-failure warning, because this
        // branch runs neither the kickstart nor the eviction log and is
        // therefore the user's only signal.
        logger.warn(
          "Service repair: could not confirm the competing CLI-label host was evicted; if the host is unreachable, open Traycer or log out and back in.",
          {
            label: label.id,
            agentLabel: agentLabelId,
            cause: describeCause(cause),
          },
        );
      }
    }
  }
  if (bootedOut) {
    // Logged unconditionally, and BEFORE any later step can fail us out of
    // this function: evicting a host the user was using is the single most
    // consequential thing this repair does, and "my host went away after an
    // install" is diagnosed from this log. A partially-failed repair returns
    // early below, so recording the eviction only in the success line would
    // hide exactly the case worth reading about.
    logger.info(
      "Service repair: evicted the competing CLI-label host - Traycer Desktop's SMAppService agent owns the host on this machine.",
      { label: label.id, agentLabel: agentLabelId },
    );
  }
  // The manifest removal is local, instantaneous and the durable half of the
  // repair ("does not come back at the next login"), so it runs before the
  // kickstart rather than behind a subprocess that can burn its timeout.
  let manifestRemoved = false;
  let manifestRemovalFailed = false;
  if (manifestProbe.kind === "unreadable") {
    // No `rm` attempt: `rm(force)` cannot distinguish "removed" from "was
    // never there", so on a path we could not even stat it would report a
    // durable half that may not have happened. Counting it as a removal
    // failure is the honest reading - for all we know the manifest is still
    // there. The warning stays hedged for the same reason: we cannot tell a
    // present manifest from an absent one through an unreadable directory,
    // so it names the risk without asserting the relapse.
    manifestRemovalFailed = true;
    logger.warn(
      "Service repair: could not read the competing CLI LaunchAgent manifest, so it was not removed; if one is present it will start a second host at the next login.",
      {
        label: label.id,
        manifestPath,
        cause: describeCause(manifestProbe.cause),
      },
    );
  } else if (manifestProbe.kind === "present") {
    try {
      await verifyServiceMutationAuthority();
      await rm(manifestPath, { force: true });
      manifestRemoved = true;
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      manifestRemovalFailed = true;
      logger.warn(
        "Service repair: failed to remove the competing CLI LaunchAgent manifest; it will start a second host at the next login.",
        { label: label.id, manifestPath, cause: describeCause(cause) },
      );
    }
  }
  // The label leaving launchd is not the host leaving: a job still on
  // launchd's default 5 s `ExitTimeOut` has only its supervisor SIGKILLed, and
  // the host lives on in its own session through its graceful shutdown. The
  // agent started below would meet it, decline, and exit 0, so wait for the
  // captured host itself first. After the manifest removal, so the durable
  // half never waits behind it.
  let retiredHostStillExiting = false;
  if (bootedOut && retiredHost.kind === "unidentified") {
    retiredHostStillExiting = true;
  } else if (bootedOut && retiredHost.kind === "published") {
    const captured = retiredHost.host;
    retiredHostStillExiting =
      (await waitForPublishedProcessExit(
        getPublishedProcessIdentityVerdict,
        captured,
        () => {
          logger.info(
            "Service repair: waiting for the evicted CLI-label host to finish shutting down.",
            { label: label.id, pid: captured.pid },
          );
        },
        (cause) => {
          logger.warn(
            "Service repair: could not probe the evicted CLI-label host.",
            { label: label.id, pid: captured.pid, cause: describeCause(cause) },
          );
        },
      )) !== "gone";
  }
  if (retiredHostStillExiting) {
    logger.warn(
      "Service repair: removed the competing CLI registration, but its host may still be running; Traycer starts its own host once it has exited (open Traycer, or log out and back in, if the host stays unreachable).",
      { label: label.id, agentLabel: agentLabelId },
    );
  }
  // ONLY after an eviction actually happened. A failed bootout means the
  // competing host is still running, and starting the agent beside it would
  // manufacture the very dual-host state this repair removes. Plain
  // `kickstart`, never `-k` - the plist sets `ThrottleInterval: 10`, so
  // force-killing a healthy agent would make launchd block its respawn.
  // Starting an already-loaded job does not touch BTM, so it stays within
  // the "CLI must not mutate Desktop's registration" rule that
  // `installService`'s refusals enforce. Not while the evicted host is still
  // exiting either: the agent's host would decline beside it and stay down.
  let agentStartRequested = false;
  if (bootedOut && !retiredHostStillExiting) {
    // A spawn edge, awaited outside the `try` below: that catch downgrades a
    // failed kickstart to a warning, and a refused publication must not be.
    await atServiceSpawnEdge();
    try {
      await run("launchctl", ["kickstart", `${guiTarget}/${agentLabelId}`], {
        env: undefined,
        cwd: undefined,
        timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
        tolerateNonZeroExit: false,
      });
      agentStartRequested = true;
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      logger.warn(
        "Service repair: evicted the competing CLI-label host but could not start Traycer Desktop's agent; open Traycer or log out and back in if the host is unreachable.",
        {
          label: label.id,
          agentLabel: agentLabelId,
          cause: describeCause(cause),
        },
      );
    }
  }
  // A hard failure must never read as `nothing-to-retire`. That value means
  // "this machine is already clean", and conflating the two hides a repair
  // that did not happen - reachable whenever the job is loaded but the
  // manifest is already gone, which is now a NORMAL steady state because
  // Desktop's launch repair removes manifests without booting out.
  if (bootoutFailed || manifestRemovalFailed) {
    return {
      kind: "retire-failed",
      bootoutFailed,
      manifestRemovalFailed,
      bootedOut,
      bootoutIndeterminate,
      manifestRemoved,
      retiredHostStillExiting,
    };
  }
  if (!bootedOut && !manifestRemoved) {
    return { kind: "nothing-to-retire" };
  }
  if (retiredHostStillExiting) {
    return { kind: "removed-host-still-exiting", manifestRemoved };
  }
  logger.info("Service repair: retired the competing CLI registration.", {
    label: label.id,
    agentLabel: agentLabelId,
    bootedOut,
    manifestRemoved,
    agentStartRequested,
  });
  return { kind: "retired", bootedOut, manifestRemoved, agentStartRequested };
}

async function stopService(
  label: ServiceLabel,
  run: ProcessRunner,
  force: boolean,
  operation: "stop" | "restart",
  // See `StopServiceOptions.onHostAddressed`.
  onHostAddressed: (() => void) | null,
  restartCause: "update" | undefined,
): Promise<void> {
  const desktopAgent = await probeDesktopAgentOwnership(label, run);
  if (desktopAgent !== null) {
    await stopDesktopManagedHost(
      label,
      desktopAgent,
      force,
      onHostAddressed,
      restartCause,
    );
    return;
  }
  if (force) {
    // Force takes the child-kill engine from the OUTSET, not as an
    // escalation after the launchctl route: the child helper delivers the
    // same cooperative SIGTERM the supervisor route forwards (the host's own
    // handler and force-exit watchdog run identically whoever sends it), so
    // TERMing the job first and waiting the full exit grace before handing
    // over would only stack a SECOND full grace on top - over a minute of
    // wall clock for a wedged host before the SIGKILL it asked for.
    //
    // And never `launchctl kill KILL` at the job. The job's service process
    // is the `host start` SUPERVISOR, and SIGKILL is untrappable: the
    // supervisor dies without consuming the stop intent,
    // `KeepAlive{Crashed:true}` reads the signal death as a crash and starts
    // a replacement, and the replacement snapshots the on-disk intent as
    // ALREADY SERVED (see `runHostStart` - a record present at supervisor
    // startup is answered by its own existence) and spawns a fresh host. The
    // stop would report success and be undone seconds later. Killing the
    // identity-verified child leaves the supervisor alive to consume the
    // fresh intent and exit 0 - a clean exit that
    // `KeepAlive{SuccessfulExit:false}` does not respawn - so the job stays
    // loaded and DOWN. Same engine as the Desktop-managed force path, so the
    // pid-identity gate and the instance-matched pid.json purge hold here
    // too, including when no endpoint is published at all (reported as
    // `no-metadata`, never as an unverified success).
    await forceStopCliOwnedHost(label, operation, onHostAddressed);
    return;
  }
  let reportOnFallback = onHostAddressed;
  if (
    await tryCooperativeServiceStopWithCause(
      label.environment,
      operation,
      () => {
        reportOnFallback?.();
        reportOnFallback = null;
      },
      restartCause,
    )
  )
    return;
  await stopRawServiceBySignal(label, run, reportOnFallback);
}

async function stopRawServiceBySignal(
  label: ServiceLabel,
  run: ProcessRunner,
  onHostAddressed: (() => void) | null,
): Promise<void> {
  // Snapshot the live host pid BEFORE signalling so we can confirm the
  // process truly exits. `host restart` does stop→start: if `start`'s
  // kickstart fires while the old process is still winding down, launchd
  // sees the job as already-running and the kickstart no-ops - leaving the
  // host DOWN after a "restart" (and `host stop` reporting success
  // while the host keeps serving). Waiting for real exit here is what
  // makes both commands actually take effect.
  //
  // EVIDENCE, not the folding read. `readHostPidMetadata` collapses "no record
  // was published" and "the record could not be read" into one `null`, and the
  // line below used to return SUCCESS on both - so a `pid.json` that was torn
  // or momentarily unreadable as the signal landed made `host stop` and `host
  // restart` report a stop they never confirmed, which is precisely the no-op
  // stop this whole snapshot exists to prevent. Same reader, same misuse, and
  // the same correction `refuseIfPublishedHostAlive` took in an earlier round
  // (traycer#1761 round 7); `linux.ts`'s restart ladder is the sibling site.
  const before = await readHostPidMetadataEvidence(label.environment);
  if (before.kind === "read" && !publishedHostProcessGone(before.metadata)) {
    onHostAddressed?.();
  }
  const signal = await run(
    "launchctl",
    ["kill", "TERM", `${guiDomain()}/${label.id}`],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs: LAUNCHCTL_CALL_TIMEOUT_MS,
      tolerateNonZeroExit: true,
    },
  );
  // Tolerated, and the wait below still runs: a host whose supervisor is
  // already gone may be on its way out. But a refused signal is not a sent
  // one, so what follows reports the job it asked and what launchd answered.
  const signalOutcome = describeStopSignal(label.id, signal);
  // Nothing was published, so there is no exit to confirm and no host this
  // stop could have failed to take effect on.
  if (before.kind === "absent") return;
  if (before.kind === "unreadable") {
    // No pid to poll, so the ordinary wait cannot run - but ignorance is not
    // confirmation, and returning here is what reported the unconfirmed stop.
    // Serve the SAME grace the pid wait would have, then ask the record once
    // more.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, STOP_EXIT_TIMEOUT_MS);
    });
    const after = await readHostPidMetadataEvidence(label.environment);
    // GONE is the only answer that confirms. The host removes its `pid.json`
    // on exit, so an absent record after the grace is the same evidence the
    // branch above already trusts.
    //
    // A record that now READS is deliberately NOT accepted: it cannot be bound
    // to the instance we signalled - launchd is armed and may already have
    // started a replacement - and confirming a stop against a replacement's
    // pid is the exact confusion the `before` snapshot exists to prevent.
    if (after.kind === "absent") return;
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `host pid metadata at ${hostPidMetadataPath(label.environment)} could not be read (${before.cause}), so the host's exit could not be confirmed within ${STOP_EXIT_TIMEOUT_MS}ms ${signalOutcome.summary}; stop-not-confirmed. Re-run the command; if it persists and the host is still serving, re-run with --force to escalate to SIGKILL.`,
      details: {
        label: label.id,
        record: hostPidMetadataPath(label.environment),
        cause: before.cause,
        timeoutMs: STOP_EXIT_TIMEOUT_MS,
        signalDelivered: signalOutcome.delivered,
      },
      exitCode: 1,
    });
  }
  const exited = await waitForPidExit(
    before.metadata.pid,
    STOP_EXIT_TIMEOUT_MS,
    STOP_EXIT_POLL_MS,
  );
  // The whole point of waiting is that `host stop`/`restart` only take effect
  // once the old process is gone (a `start` kickstart no-ops while launchd
  // still sees the job running). A timeout means the host is still serving,
  // so surface it as a failure instead of reporting success on a no-op stop.
  if (!exited) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `host (pid=${before.metadata.pid}) did not exit within ${STOP_EXIT_TIMEOUT_MS}ms ${signalOutcome.summary}; stop did not take effect. Re-run with --force to escalate to SIGKILL.`,
      details: {
        label: label.id,
        pid: before.metadata.pid,
        timeoutMs: STOP_EXIT_TIMEOUT_MS,
        signalDelivered: signalOutcome.delivered,
      },
      exitCode: 1,
    });
  }
}

// What became of a `launchctl kill`. A positive exit is launchctl's own
// refusal. The runner reports -1 when launchctl was killed or never ran, which
// says nothing about whether the signal landed, so `delivered` is null there.
function describeStopSignal(
  labelId: string,
  result: RunResult,
): { readonly delivered: boolean | null; readonly summary: string } {
  if (result.exitCode === 0) {
    return { delivered: true, summary: `of SIGTERM to job '${labelId}'` };
  }
  if (result.exitCode < 0) {
    return {
      delivered: null,
      summary: `of asking launchd to signal job '${labelId}', which gave no answer, so whether SIGTERM was sent is unknown`,
    };
  }
  const answer = result.stderr.trim() || result.stdout.trim();
  const refusal =
    answer.length > 0
      ? `exit ${result.exitCode}: ${answer}`
      : `exit ${result.exitCode}`;
  return {
    delivered: false,
    summary: `of asking launchd to signal job '${labelId}', which it refused (${refusal}), so no SIGTERM was sent`,
  };
}

// Outcome mapping for the CLI-owned force escalation. Mirrors
// `forceStopDesktopManagedHost` - same engine, same terminal outcomes - with
// CLI-owned remediation in the messages (this machine has no Desktop-owned
// registration to relaunch; the wedge escape is service uninstall/install).
async function forceStopCliOwnedHost(
  label: ServiceLabel,
  operation: "stop" | "restart",
  onHostAddressed: (() => void) | null,
): Promise<void> {
  const outcome = await forceStopHostProcessReporting(
    label.environment,
    operation,
    onHostAddressed,
  );
  switch (outcome.kind) {
    case "stopped":
    case "no-host":
      return;
    case "no-metadata":
      // A restart's stop half. Nothing is published, so there is nothing to
      // kill - and the caller relaunches by RECYCLING the job (`kickstart
      // -k`, see `stopServiceForRestart`), which acts on the process launchd
      // tracks and never on a pid.json pid, so it is correct whether a host
      // is mid-boot, already gone, or was never there. The Desktop-managed
      // path reads the same outcome the same way (`standDownDesktopManagedHost`
      // reports `forcedRecycle`). Throwing here instead turned `host restart
      // --force` on a machine whose host had already exited into a refusal
      // that named no working command (the 2026-09-27 staging outage).
      if (operation === "restart") return;
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: no host endpoint is published for '${label.id}' (pid metadata is missing or unreadable), so there is no process to kill. If the host is starting, retry in a moment. If it is simply not running there is nothing to stop: 'traycer host status' shows its state, and 'traycer host service start' (or 'traycer host update', when an update attempt is parked) starts it. If it is wedged, run 'traycer host service uninstall' and then 'traycer host service install'.`,
        details: { label: label.id },
        exitCode: 1,
      });
    case "identity-unverified":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host ${operation} --force: could not verify that pid=${outcome.pid} is still the host process pid.json describes (the pid may have been recycled), so refusing to signal it. Retry in a moment; if the host is wedged, run 'traycer host service uninstall' and then 'traycer host service install'.`,
        details: { label: label.id, pid: outcome.pid },
        exitCode: 1,
      });
    case "hung":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host ${operation} --force: pid=${outcome.pid} survived SIGKILL through the exit grace; the stop did not take effect.`,
        details: { label: label.id, pid: outcome.pid },
        exitCode: 1,
      });
  }
}

// Poll until `pid` is no longer alive or the deadline passes. Returns `true`
// once the process is observed gone, `false` if it is still alive at the
// deadline (the caller decides whether that is a hard failure). KeepAlive is
// `{SuccessfulExit:false}` so a clean SIGTERM exit is not auto-respawned,
// meaning the pid stays dead once observed.
async function waitForPidExit(
  pid: number,
  timeoutMs: number,
  pollMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, pollMs);
    });
  }
  // Final check: the process may have exited during the last poll sleep, right
  // as the deadline elapsed.
  return !isProcessAlive(pid);
}

async function startService(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  // On a Desktop-managed machine the CLI label has no job; the agent label
  // is the one launchd can start. Kickstart of an already-loaded job
  // mutates no registration, so this is safe on both worlds.
  const desktopAgent = await probeDesktopAgentOwnership(label, run);
  if (desktopAgent !== null) {
    await kickstartJob(desktopAgent.agentLabelId, run);
    return;
  }
  await refuseWhenNeitherLabelIsLoaded(label, "start", run);
  await kickstartJob(label.id, run);
}

// `host restart`'s stop half. On a Desktop-managed machine an unreachable or
// hung host reports `forcedRecycle` instead of throwing, so the command
// reaches its relaunch - that is the whole repair report 2 asked for.
async function stopServiceForRestart(
  label: ServiceLabel,
  run: ProcessRunner,
  options: StopServiceOptions,
): Promise<RestartStop> {
  const desktopAgent = await probeDesktopAgentOwnership(label, run);
  // The relaunch asks this before it acts; asked here, before anything is
  // stopped, a host nothing would start again is never taken down.
  if (desktopAgent === null) {
    await refuseWhenNeitherLabelIsLoaded(label, "restart", run);
  }
  const { force } = options;
  if (!force && options.shutdownMode === "require-cooperative") {
    const supervisor = options.restartForUpdate
      ? await readLaunchdJobPid(
          `${guiDomain()}/${desktopAgent?.agentLabelId ?? label.id}`,
          run,
        )
      : null;
    if (supervisor === "unknown") throw updateShutdownDeferred();
    const stopped = await requireCooperativeShutdown(
      label.environment,
      "restart",
      options,
    );
    return {
      forcedRecycle: false,
      shutdownMode: options.shutdownMode,
      ...(stopped === "stopped" ? { cooperativeExit: true } : {}),
      ...(desktopAgent === null ? { macosRawCooperativeStop: true } : {}),
      ...(stopped === "stopped" && typeof supervisor === "number"
        ? {
            macosSupervisor: {
              pid: supervisor,
              labelId: desktopAgent?.agentLabelId ?? label.id,
            },
          }
        : {}),
    };
  }
  if (desktopAgent !== null) {
    return await standDownDesktopManagedHost(label, desktopAgent, options);
  }
  // CLI-owned. This used to report no recycle, on the reasoning that
  // "`stopService` signals and then waits for the process to really exit, so a
  // plain kickstart is enough afterwards". It waits for the wrong process.
  //
  // `stopService` waits on the pid from `pid.json`, which the HOST publishes.
  // The launchd job is the SUPERVISOR, and it outlives its child by the whole
  // post-mortem - the stderr end wait, the tee flush, and on a fatal signal the
  // crash-report scan. A grandchild holding the inherited stderr descriptor
  // open stretches that to the full deadline. So there is a window where the
  // host pid is gone, `stopService` has returned, and launchd still considers
  // this job running - and a plain kickstart against a running job is a silent
  // no-op, which is the hazard `forcedRecycle` exists to name.
  //
  // That window used to be survivable by accident: the supervisor exited with
  // its signalled child's code, `KeepAlive{SuccessfulExit:false}` read the
  // nonzero exit as a crash, and launchd started a replacement. The swallowed
  // kickstart was covered by a respawn nobody asked for - the same respawn that
  // made `host stop` come back, which is the bug this branch fixes. Now that a
  // deliberate stop exits 0, nothing recovers it and the machine stays hostless.
  //
  // `-k` unconditionally rather than probing first: whether the supervisor has
  // retired is a question whose answer can change between the probe and the
  // kickstart, and `kickstart -k` is correct either way - it recycles a running
  // job and starts a stopped one. All it costs is the tail of a deliberate
  // stop's diagnostics, which describe a shutdown nobody is debugging.
  if (force) {
    await stopService(label, run, true, "restart", null, undefined);
    return { forcedRecycle: true };
  }
  if (await tryCooperativeServiceStop(label.environment, "restart", null)) {
    await waitForLaunchAgentToExit(label.id, run);
    return { forcedRecycle: false, macosRawCooperativeStop: true };
  }
  const currentDesktopAgent = await probeDesktopAgentOwnership(label, run);
  if (currentDesktopAgent !== null) {
    await stopDesktopManagedHost(
      label,
      currentDesktopAgent,
      false,
      null,
      undefined,
    );
  } else {
    await stopRawServiceBySignal(label, run, null);
  }
  return { forcedRecycle: true };
}

async function waitForLaunchAgentToExit(
  labelId: string,
  run: ProcessRunner,
): Promise<void> {
  // The claim waits for the host child. A plain kickstart also needs the
  // supervisor's job to have exited, or launchd can silently ignore it.
  const target = `${guiDomain()}/${labelId}`;
  const deadline = performance.now() + LAUNCHCTL_RECYCLE_TIMEOUT_MS;
  for (;;) {
    const remainingMs = Math.ceil(deadline - performance.now());
    if (remainingMs <= 0) {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          "The host's background service did not finish stopping before the restart.",
        details: { label: labelId },
        exitCode: 1,
      });
    }
    if (!(await launchdJobMayRespawn(target, run, remainingMs))) return;
    await sleep(Math.min(BOOTOUT_JOB_POLL_MS, remainingMs));
  }
}

/**
 * launchd ignores a plain kickstart while the old supervisor still finishes,
 * and one from before 1.3.0 exits 0 and owes no start. So wait until launchd
 * shows no process for the job, or the next one. At the limit the kickstart
 * goes ahead: it is harmless, and the caller checks that a host comes up.
 */
async function waitForSupervisorToLeave(
  serviceTarget: string,
  supervisorPid: number,
  run: ProcessRunner,
): Promise<void> {
  const deadline = performance.now() + LAUNCHCTL_RECYCLE_TIMEOUT_MS;
  while (performance.now() < deadline) {
    const current = await readLaunchdJobPid(serviceTarget, run);
    if (current !== "unknown" && current !== supervisorPid) return;
    await sleep(BOOTOUT_JOB_POLL_MS);
  }
}

async function relaunchServiceAfterRestart(
  label: ServiceLabel,
  stop: RestartStop,
  run: ProcessRunner,
): Promise<void> {
  const supervisor = stop.macosSupervisor;
  if (supervisor !== undefined) {
    if (
      stop.macosRawCooperativeStop &&
      (await probeDesktopAgentOwnership(label, run)) !== null
    )
      throw updateShutdownDeferred();
    // A failed print cannot transfer a stopped login item to the CLI job.
    // Plain kickstart neither loads a removed job nor replaces a successor.
    await waitForSupervisorToLeave(
      `${guiDomain()}/${supervisor.labelId}`,
      supervisor.pid,
      run,
    );
    await kickstartJob(supervisor.labelId, run);
    return;
  }
  const desktopAgent = await probeDesktopAgentOwnership(label, run);
  if (stop.shutdownMode === "require-cooperative") {
    if (stop.macosRawCooperativeStop === true && desktopAgent !== null) {
      throw updateShutdownDeferred();
    }
    if (desktopAgent === null) {
      await refuseWhenNeitherLabelIsLoaded(label, "restart", run);
    }
    await kickstartJob(desktopAgent?.agentLabelId ?? label.id, run);
    return;
  }
  if (stop.macosRawCooperativeStop === true && desktopAgent !== null) {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message:
        "The host's background service changed during the restart. Retry the command.",
      details: { label: label.id, agentLabel: desktopAgent.agentLabelId },
      exitCode: 1,
    });
  }
  if (desktopAgent !== null) {
    await kickstartDesktopAgent(desktopAgent, stop.forcedRecycle, run);
    return;
  }
  await refuseWhenNeitherLabelIsLoaded(label, "restart", run);
  if (stop.forcedRecycle) {
    await recycleJob(label.id, run);
    return;
  }
  await kickstartJob(label.id, run);
}

async function restartService(
  label: ServiceLabel,
  run: ProcessRunner,
): Promise<void> {
  const desktopAgent = await probeDesktopAgentOwnership(label, run);
  if (desktopAgent !== null) {
    await restartDesktopManagedHost(label, desktopAgent, run);
    return;
  }
  await refuseWhenNeitherLabelIsLoaded(label, "restart", run);
  if (await tryCooperativeServiceStop(label.environment, "restart", null)) {
    await waitForLaunchAgentToExit(label.id, run);
    await relaunchServiceAfterRestart(
      label,
      { forcedRecycle: false, macosRawCooperativeStop: true },
      run,
    );
    return;
  }
  await recycleJob(label.id, run);
}

function guiDomain(): string {
  return `gui/${maintenanceServiceUid.getStore() ?? process.getuid?.() ?? 0}`;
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

interface BuildPlistOptions {
  readonly label: ServiceLabel;
  readonly cli: CliInvocation;
}

// System PATH floor so the host always has the OS basics even if the
// install-time PATH is unusual.
const SYSTEM_PATH_FLOOR =
  "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";
// Keep in lockstep with the in-app SMAppService plist generator in the
// internal repository's scripts/desktop-install-cloud.js.
const HOST_SOFT_FILE_DESCRIPTOR_LIMIT = 8_192;

// `AssociatedBundleIdentifiers` groups this raw LaunchAgent under the
// Traycer app in System Settings → Login Items (macOS 13+; older releases
// ignore the key). Without it, background-task management names the item
// after `ProgramArguments[0]`. The inline shell form can appear as “sh”
// from an unknown developer. The id is the desktop
// app's `appId` for every deploy target; when the app is not installed
// the key is inert.
const DESKTOP_APP_BUNDLE_ID = "ai.traycer.desktop";

/**
 * The PATH to bake into the host's LaunchAgent. launchd would otherwise
 * give the host a bare PATH that can't see provider CLIs installed via
 * nvm/Homebrew/asdf/etc. `host install` is normally invoked from the
 * user's shell (e.g. `make install-desktop-*`, `traycer host install`),
 * so `process.env.PATH` here is the user's real PATH - capture it (in
 * order, so `which`-equivalent resolution works) and append the system
 * floor. This is why a terminal-launched host "just works": it inherits
 * this same PATH.
 */
function hostAgentPath(): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of `${process.env.PATH ?? ""}:${SYSTEM_PATH_FLOOR}`.split(
    ":",
  )) {
    if (dir.length > 0 && !seen.has(dir)) {
      seen.add(dir);
      out.push(dir);
    }
  }
  return out.join(":");
}

function buildPlist(options: BuildPlistOptions): string {
  const home = homedir();
  // `ProgramArguments[0]` is the launcher FILE, not `/bin/sh -c <script>`:
  // macOS background-task management names the login item after the
  // executable, and the inline form surfaced as a bare "sh" from an
  // "Unknown Developer" in System Settings on every CLI-registered
  // install. The launcher carries the same N-1 capability probe; see
  // `buildHostStartLauncherScript`. `installService` writes the file
  // before this plist is bootstrapped.
  const programArgs = [
    serviceLauncherScriptPath(options.label),
    options.cli.command,
    ...options.cli.args,
  ];
  const programArgsXml = programArgs
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(options.label.id)}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${DESKTOP_APP_BUNDLE_ID}</string>
  </array>
  <key>ProgramArguments</key>
  <array>
${programArgsXml}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
    <key>Crashed</key>
    <true/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>${LAUNCHD_THROTTLE_INTERVAL_SECONDS}</integer>
  <key>ExitTimeOut</key>
  <integer>${LAUNCHD_EXIT_TIMEOUT_SECONDS}</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>SoftResourceLimits</key>
  <dict>
    <key>NumberOfFiles</key>
    <integer>${HOST_SOFT_FILE_DESCRIPTOR_LIMIT}</integer>
  </dict>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(home)}</string>
    <key>PATH</key>
    <string>${escapeXml(hostAgentPath())}</string>
    <key>NODE_OPTIONS</key>
    <string>${escapeXml(HOST_V8_FLAGS)}</string>
  </dict>
</dict>
</plist>
`;
}

/**
 * Read the CLI invocation the currently registered macOS LaunchAgent plist
 * points at, or `null` when there is no readable/parsable manifest or its
 * command no longer exists on disk.
 *
 * Used by `host update`'s existing-registration re-register: the update
 * regenerates the plist to apply definition changes (SoftResourceLimits,
 * env), but it must not silently REPOINT `ProgramArguments` at whatever
 * `resolveServiceCliInvocation` currently prefers - a brew/manual user who
 * once ran Desktop's setup has a stale staged `~/.traycer/cli` binary that
 * would win resolution over the brew binary their plist actually invokes.
 * Preserving the registered command keeps `host update`'s historical "never
 * repoints the service" contract while still refreshing the definition.
 *
 * Only ever parses a plist this module's `buildPlist` wrote, so the shape is
 * closed at exactly three members: the current `<launcher-file> <cli>
 * <args...>` vector - matched by exact equality against
 * `serviceLauncherScriptPath(label)`, this label's own deterministic
 * launcher path, not merely a `traycer-host-start` basename suffix, since a
 * basename-only match would treat an attacker-writable plist pointing at
 * ANY same-named file as this label's registration and preserve whatever
 * command it named across the next `host update` - the prior inline
 * `/bin/sh -c <compat-script> <cli> <args...>` vector still on disk
 * wherever the definition has not been rewritten since, and the legacy
 * vector that ends at `host start`. There is deliberately no fourth branch
 * for a plist whose ProgramArguments end in `--service-label <label>` - no
 * version of `buildPlist` has ever emitted that shape, and a speculative
 * parse arm on a closed set is a liability, not tolerance.
 */
const PROGRAM_ARGUMENTS_PATTERN =
  /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/;

const EXIT_TIMEOUT_PATTERN =
  /<key>ExitTimeOut<\/key>\s*<integer>(\d+)<\/integer>/;

async function readRegisteredCliInvocation(
  label: ServiceLabel,
): Promise<CliInvocation | null> {
  let xml: string;
  try {
    xml = await readFile(serviceManifestPath(label), "utf8");
  } catch {
    return null;
  }
  const arrayMatch = xml.match(PROGRAM_ARGUMENTS_PATTERN);
  if (arrayMatch === null) return null;
  const body = arrayMatch[1];
  if (body === undefined) return null;
  const args = [...body.matchAll(/<string>([\s\S]*?)<\/string>/g)]
    .map((m) => m[1])
    .filter((value): value is string => value !== undefined)
    .map(unescapeXml);
  if (args.length >= 2 && args[0] === serviceLauncherScriptPath(label)) {
    const command = args[1];
    if (command === undefined || !(await fileExists(command))) return null;
    return { command, args: args.slice(2) };
  }
  if (
    args.length >= 4 &&
    args[0] === "/bin/sh" &&
    args[1] === "-c" &&
    args[2]?.startsWith(COMPATIBLE_HOST_START_SCRIPT_PREFIX)
  ) {
    const command = args[3];
    if (command === undefined || !(await fileExists(command))) return null;
    return { command, args: args.slice(4) };
  }
  if (args.length < 3) return null;
  if (args[args.length - 2] !== "host" || args[args.length - 1] !== "start") {
    return null;
  }
  const command = args[0];
  if (command === undefined || !(await fileExists(command))) return null;
  return { command, args: args.slice(1, args.length - 2) };
}

// ---- Definition refresh (see ../service-definition.ts) ----------------------
//
// CLI-owned LaunchAgents only, and with ZERO `launchctl` calls: `bootout`
// kills the running job and `bootstrap` (RunAtLoad) would start a host, and
// neither is a definition-only write. A Desktop-owned registration is never
// touched - its SMAppService plist and launcher ship inside the app bundle,
// where they are always the current form for that app, and the CLI label's
// `~/Library/LaunchAgents` manifest does not exist beside it.

type MacosDefinitionPlan =
  | Exclude<ServiceDefinitionState, { readonly kind: "stale" }>
  | {
      readonly kind: "stale";
      readonly form: ServiceDefinitionForm;
      readonly appliesAt: ServiceDefinitionAppliesAt;
      /** Whether the launcher file is rewritten. */
      readonly writeLauncher: boolean;
      /** The patched plist, or `null` when only the launcher file changes. */
      readonly plistText: string | null;
    };

function launchAgentProgramArguments(xml: string): readonly string[] | null {
  const body = xml.match(PROGRAM_ARGUMENTS_PATTERN)?.[1];
  if (body === undefined) return null;
  return [...body.matchAll(/<string>([\s\S]*?)<\/string>/g)]
    .map((m) => m[1])
    .filter((value): value is string => value !== undefined)
    .map(unescapeXml);
}

/**
 * The CLI invocation a plist's `ProgramArguments` runs, and its form. Same
 * three members as {@link readRegisteredCliInvocation}, with two deliberate
 * differences: the inline form is matched by the `"$0" "$@" host ` shape
 * every Traycer wrapper shares (the retired grep probe included), and the
 * command is not required to exist - a refresh carries the invocation over
 * unchanged, it does not judge it.
 */
function registeredLaunchAgentInvocation(
  args: readonly string[],
  label: ServiceLabel,
): {
  readonly cli: CliInvocation;
  readonly form: ServiceDefinitionForm;
} | null {
  const first = args[1];
  if (
    args[0] === serviceLauncherScriptPath(label) &&
    first !== undefined &&
    first.length > 0
  ) {
    return {
      cli: { command: first, args: args.slice(2) },
      form: "launcher-file",
    };
  }
  const script = args[2];
  const command = args[3];
  if (
    args[0] === "/bin/sh" &&
    args[1] === "-c" &&
    script !== undefined &&
    script.includes('"$0" "$@" host ') &&
    command !== undefined &&
    command.length > 0
  ) {
    return {
      cli: { command, args: args.slice(4) },
      form: "inline-script",
    };
  }
  const direct = directHostStartInvocation(args, label.id);
  return direct === null ? null : { cli: direct, form: "direct" };
}

/** The launcher file is today's body and executable by its owner. */
async function launcherFileIsCurrent(label: ServiceLabel): Promise<boolean> {
  const launcherPath = serviceLauncherScriptPath(label);
  try {
    const [body, info] = await Promise.all([
      readFile(launcherPath, "utf8"),
      stat(launcherPath),
    ]);
    return (
      body === buildHostStartLauncherScript(label.id) &&
      (info.mode & 0o100) !== 0
    );
  } catch {
    return false;
  }
}

/**
 * The plist with ONLY its `ProgramArguments` replaced, in `buildPlist`'s own
 * layout. The rest of the file is kept byte for byte: `buildPlist` bakes the
 * WRITER's `PATH` into `EnvironmentVariables`, so regenerating the whole plist
 * from the desktop would hand the service Electron's minimal Finder `PATH`.
 */
function patchProgramArguments(
  xml: string,
  programArgs: readonly string[],
): string {
  const programArgsXml = programArgs
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join("\n");
  return xml.replace(
    PROGRAM_ARGUMENTS_PATTERN,
    () =>
      `<key>ProgramArguments</key>\n  <array>\n${programArgsXml}\n  </array>`,
  );
}

/**
 * Whether the plist gives the job at least today's `ExitTimeOut`. A job
 * without one gets launchd's 5 s default, and a stop then SIGKILLs the
 * supervisor while the host it runs is still shutting down.
 */
function exitTimeOutIsCurrent(xml: string): boolean {
  const seconds = xml.match(EXIT_TIMEOUT_PATTERN)?.[1];
  return (
    seconds !== undefined &&
    Number.parseInt(seconds, 10) >= LAUNCHD_EXIT_TIMEOUT_SECONDS
  );
}

/**
 * The plist with today's `ExitTimeOut`: the existing value replaced, or the
 * key added at the end of the top-level dict. The rest is kept byte for
 * byte, as in {@link patchProgramArguments}. `null` when the key holds
 * something other than an integer, or the plist has no closing dict to add
 * it to.
 */
function patchExitTimeOut(xml: string): string | null {
  const entry = `<key>ExitTimeOut</key>\n  <integer>${LAUNCHD_EXIT_TIMEOUT_SECONDS}</integer>`;
  if (EXIT_TIMEOUT_PATTERN.test(xml)) {
    return xml.replace(EXIT_TIMEOUT_PATTERN, () => entry);
  }
  if (xml.includes("<key>ExitTimeOut</key>")) return null;
  const close = xml.lastIndexOf("</dict>");
  if (close === -1) return null;
  return `${xml.slice(0, close)}  ${entry}\n${xml.slice(close)}`;
}

async function planMacosDefinition(
  label: ServiceLabel,
): Promise<MacosDefinitionPlan> {
  let xml: string;
  try {
    xml = await readFile(serviceManifestPath(label), "utf8");
  } catch (cause) {
    if (isErrnoException(cause) && cause.code === "ENOENT") {
      return { kind: "not-registered" };
    }
    return {
      kind: "unrecognized",
      reason: `the LaunchAgent plist cannot be read (${describeCause(cause)})`,
    };
  }
  const args = launchAgentProgramArguments(xml);
  if (args === null) {
    return {
      kind: "unrecognized",
      reason: "the LaunchAgent plist has no ProgramArguments",
    };
  }
  const registered = registeredLaunchAgentInvocation(args, label);
  if (registered === null) {
    return {
      kind: "unrecognized",
      reason: "its ProgramArguments are not a Traycer host start",
    };
  }
  // The loaded job keeps the plist launchd read until it is unloaded (a
  // loaded job whose file is gone keeps running from memory until logout -
  // see `retireCompetingRegistration`), and unloading it is the `bootout`
  // this path must not run. So a plist rewrite waits for the next load.
  const exitTimeOutStale = !exitTimeOutIsCurrent(xml);
  if (registered.form === "launcher-file") {
    // `ProgramArguments` already names the launcher with the registered
    // invocation after it, which is exactly the vector `buildPlist` emits,
    // so the launcher file's body is the rest of the question.
    const launcherStale = !(await launcherFileIsCurrent(label));
    if (!launcherStale && !exitTimeOutStale) return { kind: "current" };
    const plistText = exitTimeOutStale ? patchExitTimeOut(xml) : null;
    if (exitTimeOutStale && plistText === null) return unreadableExitTimeOut;
    return {
      kind: "stale",
      form: launcherStale ? "launcher-file" : "exit-timeout",
      // launchd execs `ProgramArguments[0]` on every spawn, so a rewritten
      // launcher file alone applies from the next one - in-session respawns
      // too.
      appliesAt: exitTimeOutStale ? "next-login" : "next-start",
      writeLauncher: launcherStale,
      plistText,
    };
  }
  const withLauncher = patchProgramArguments(xml, [
    serviceLauncherScriptPath(label),
    registered.cli.command,
    ...registered.cli.args,
  ]);
  const plistText = exitTimeOutStale
    ? patchExitTimeOut(withLauncher)
    : withLauncher;
  if (plistText === null) return unreadableExitTimeOut;
  return {
    kind: "stale",
    form: registered.form,
    appliesAt: "next-login",
    writeLauncher: true,
    plistText,
  };
}

const unreadableExitTimeOut: MacosDefinitionPlan = {
  kind: "unrecognized",
  reason: "its ExitTimeOut is not an integer",
};

/** Read-only: what a refresh would find. No write, no `launchctl`. */
export async function inspectMacosServiceDefinition(
  label: ServiceLabel,
): Promise<ServiceDefinitionState> {
  const plan = await planMacosDefinition(label);
  if (plan.kind !== "stale") return plan;
  return { kind: "stale", form: plan.form, appliesAt: plan.appliesAt };
}

/**
 * Write the current launcher file when it is stale and, for a plist that
 * predates it or gives the job less than today's `ExitTimeOut`, patch the
 * plist - the launcher first, because the plist it is patched into executes
 * it. No `launchctl` at all.
 */
export async function refreshMacosServiceDefinition(
  label: ServiceLabel,
): Promise<ServiceDefinitionRefresh> {
  const plan = await planMacosDefinition(label);
  const subject = `LaunchAgent '${label.id}'`;
  switch (plan.kind) {
    case "not-registered":
    case "current":
      return plan;
    case "unrecognized":
      throw serviceDefinitionRefreshFailed({
        subject,
        reason: plan.reason,
        remedy: SERVICE_REINSTALL_COMMAND,
      });
    case "stale":
      break;
  }
  try {
    await verifyServiceMutationAuthority();
    if (plan.writeLauncher) {
      const launcherPath = serviceLauncherScriptPath(label);
      await mkdir(dirname(launcherPath), { recursive: true });
      await replaceDefinitionFile(
        launcherPath,
        buildHostStartLauncherScript(label.id),
        0o755,
      );
    }
    if (plan.plistText !== null) {
      const manifestPath = serviceManifestPath(label);
      await replaceDefinitionFile(
        manifestPath,
        plan.plistText,
        await existingFileMode(manifestPath),
      );
    }
  } catch (cause) {
    if (isServiceMutationAuthorityError(cause)) throw cause;
    throw serviceDefinitionRefreshFailed({
      subject,
      reason: `the definition could not be rewritten (${describeCause(cause)})`,
      remedy: SERVICE_REFRESH_COMMAND,
    });
  }
  return { kind: "refreshed", form: plan.form, appliesAt: plan.appliesAt };
}

export {
  buildPlist as buildLaunchAgentPlist,
  classifyLaunchdPrintOutput,
  isSmAppServiceLaunchAgentPath,
  readRegisteredCliInvocation,
};
