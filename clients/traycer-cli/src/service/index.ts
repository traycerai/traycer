import { assertTeamCustodyFloor } from "../host/team-custody-floor";
import { withDataRootPaths } from "@traycer/protocol/config/data-root";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import { platform as osPlatform } from "node:os";
import { config } from "../config";
import { decideUnattendedStart } from "../host/lifecycle-admission";
import {
  effectiveModeOf,
  probeDesktopPresenceLiveness,
  readDesktopPresence,
  readHostLifecyclePolicy,
} from "../host/lifecycle-files";
import { createCliLogger } from "../logger";
import {
  verifyServiceMutationAuthority,
  withServiceMutationAuthority,
} from "./mutation-authority";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { CliInvocation } from "./cli-binary";
import type { ServiceLabel } from "./label";
import { serviceLabelFor } from "./label";
import type { Environment } from "../runner/environment";
import {
  createLinuxController,
  linuxRemovalState,
  linuxServiceMayRespawn,
  linuxSystemdManagerAbsent,
  linuxUserManagerUnreachable,
} from "./platforms/linux";
import {
  createMacosController,
  macRemovalSlotEmpty,
  macosServiceMayRespawn,
} from "./platforms/macos";
import {
  createWindowsController,
  windowsRemovalSlotEmpty,
  windowsCrashAncestryKnown,
  epochMicrosNow,
  type WindowsServiceController,
} from "./platforms/windows";
import { removalRecordsClear } from "../host/windows-restart-incumbent";
import { assertNotInsideHostUnit } from "../host/cgroup-relocation";
import {
  OS_HOME_PROBE,
  runsAnotherHome,
  serviceManagerRunsThisHome,
  stopForAnotherHome,
} from "./home-binding";
import {
  clearStopIntent,
  isSameStopIntent,
  readStopIntent,
  stopIntentIdentity,
  writeStopIntent,
  type StopIntent,
  type StopIntentIdentity,
} from "../host/stop-intent";
import { findLiveIncumbentHost } from "../host/incumbent-check";
import {
  captureSpawnEvidenceBaseline,
  collectSpawnEvidence,
  type SpawnEvidenceBaseline,
} from "../host/spawn-evidence";
import type { ForegroundHostRun } from "../host/foreground-host-run";
import { hostHomeDir } from "../store/paths";
import { guardedHostStop } from "./guarded-host-stop";
import {
  CLI_INVOCATION_TXN_POLL_MS,
  CLI_INVOCATION_TXN_WAIT_MS,
  runServiceRegistrationWithInvocationRecord,
  runServiceRemovalWithInvocationRecord,
  runServiceUninstallWithInvocationRecord,
} from "./cli-invocation-record";

export type { ServiceLabel } from "./label";
export { serviceLabelFor, serviceManifestPath, windowsTaskName } from "./label";
export type { CliInvocation } from "./cli-binary";
export { resolveServiceCliInvocation } from "./cli-binary";

// `externally-managed` (macOS only): the label is loaded in launchd from an
// SMAppService in-bundle plist - Traycer Desktop owns the registration, not
// the CLI. A registration EXISTS (so auto-bootstrap must not select "service
// repair" and doctor must not render a not-registered error), but every CLI
// service mutation (bootstrap/bootout/manifest rewrite) must leave it alone;
// `installService` refuses it outright. Run-state is deliberately not folded
// in: liveness checks key off pid metadata (`busy-check.ts`), never off this.
export type ServiceState =
  | "running"
  | "stopped"
  | "not-installed"
  | "externally-managed";

export type RelaunchRegistration =
  | { readonly kind: "registered" }
  | { readonly kind: "none" };

export interface ServiceStatus {
  readonly state: ServiceState;
  readonly version: string | null;
  readonly listenUrl: string | null;
  readonly pid: number | null;
}

export interface InstallServiceOptions {
  readonly label: ServiceLabel;
  // Resolved CLI invocation the manifest will reference. The supervisor
  // is always `<cli.command> <cli.args...> host start` (no slot flag -
  // the CLI build bakes the slot via `config.environment`).
  readonly cli: CliInvocation;
  // Whether to attempt `loginctl enable-linger $USER` on Linux so the
  // host survives logout. Silent failure (logged as a doctor issue
  // later) is acceptable per Flow 1.
  readonly enableLinger: boolean;
  /** A Windows boot registration's run level. Null keeps the current mode. */
  readonly windowsBootRunLevel: "LeastPrivilege" | "HighestAvailable" | null;
  /** The host install already asked this Windows task to stop. */
  readonly windowsStartAfterStop?: true;
}

export interface UninstallServiceOptions {
  readonly label: ServiceLabel;
  /** The removal claim already stopped the host. A second stop could hit a successor. */
  readonly removalStopped?: true;
  /** Called immediately before the first change to the registration. */
  readonly onRemovalStarted?: () => void;
  /** An explicit forced uninstall must still refuse an unrelated successor. */
  readonly force?: true;
  /**
   * A host a person started in a terminal, found live under the caller's lock
   * (`findForegroundHostRun`). The uninstall removes the registration beside
   * it and leaves it running: no stop intent, no kill, and its `pid.json`
   * kept - they are that host's, not the service's. No service host can be
   * live beside it in one slot (a start declines to a live incumbent), so
   * there is nothing of the service's left to take down.
   *
   * `null` when the caller read none. Host removal first stops the
   * identified host, then refuses a successor before deregistration.
   */
  readonly leaveForegroundRun: ForegroundHostRun | null;
}

// Outcome of `ServiceController.retireCompetingRegistration`.
//
//   - `not-applicable` - there is nothing to repair, either because the
//     platform has no SMAppService at all (Linux/Windows) or because
//     Desktop does not own registration on this machine. Also the answer
//     when the CLI label ITSELF is SMAppService-owned: that is Desktop's
//     own registration on a pre-label-split machine, not a competitor, and
//     the CLI must never bootout/delete it.
//   - `retired` - Desktop owns registration under the agent label AND a
//     competing CLI-label registration existed; it has now been booted out
//     and/or its manifest removed. `bootedOut` / `manifestRemoved` say
//     which halves actually applied, and `agentStartRequested` whether the
//     surviving agent job was asked to start after an eviction. "Requested",
//     not "started": `launchctl kickstart` returns once launchd accepts the
//     request, so a job that is registered but unspawnable (e.g. wedged by a
//     stale BTM code requirement) still reports success here.
//   - `nothing-to-retire` - Desktop owns registration and the CLI label is
//     already clean. The healthy post-split steady state.
//   - `retire-failed` - there WAS something to retire and an operation on it
//     failed hard. Distinct from `nothing-to-retire` on purpose: a loaded job
//     whose manifest is already gone (now a normal steady state, since
//     Desktop's launch repair removes manifests without booting out) plus a
//     failed bootout would otherwise be indistinguishable from a clean
//     machine.
export type CompetingRegistrationRetirement =
  | { readonly kind: "not-applicable" }
  // Desktop owns registration, but its agent is loaded and (possibly)
  // unspawnable - so the competing CLI registration may be the only host
  // this machine can run and is deliberately KEPT. Distinct from
  // `not-applicable` on purpose: that means "nothing here to repair", this
  // means "there was, and repairing it would have been the damage".
  // `probe` carries which arm fired, since an unreadable probe and positive
  // wedge markers are different machines with the same safe answer.
  | {
      readonly kind: "kept-agent-possibly-wedged";
      readonly probe: "wedged" | "unknown";
    }
  | { readonly kind: "nothing-to-retire" }
  | {
      readonly kind: "retired";
      readonly bootedOut: boolean;
      readonly manifestRemoved: boolean;
      readonly agentStartRequested: boolean;
    }
  // The competing registration was booted out, but the host it ran may still
  // be running (it outlived the wait for it, or its `pid.json` could not be
  // read, so it could not be waited on), so Desktop's agent was NOT
  // started (its host would have declined beside the old one and stayed
  // down). Desktop brings its host up once the old one is gone: its own
  // ensure while it runs, its next launch, or the next login.
  | {
      readonly kind: "removed-host-still-exiting";
      readonly manifestRemoved: boolean;
    }
  // A failed repair still reports what it DID: `bootedOut` / `manifestRemoved`
  // are the halves that succeeded before or beside the one that failed, and
  // together with `bootoutIndeterminate` they decide whether the
  // registration may have been touched at all. `bootoutFailed` alone cannot:
  // it is also set when no bootout was attempted (an owner that could not be
  // read), and when one WAS attempted and failed, "not confirmed" is not
  // "did not happen" - a `bootout --wait` timeout kills the waiter after
  // launchd may already have accepted the eviction. So a bootout that was
  // attempted and did not confirm is `bootoutIndeterminate`, and counts as
  // a possible removal; one never attempted, beside a manifest that was
  // already absent, provably removed nothing. `retiredHostStillExiting` is
  // the `removed-host-still-exiting` fact beside a failed manifest removal:
  // the bootout succeeded, so nothing may start the host yet either.
  | {
      readonly kind: "retire-failed";
      readonly bootoutFailed: boolean;
      readonly manifestRemovalFailed: boolean;
      readonly bootedOut: boolean;
      readonly bootoutIndeterminate: boolean;
      readonly manifestRemoved: boolean;
      readonly retiredHostStillExiting: boolean;
    };

// Outcome of `ServiceController.takeoverDesktopRegistration`.
export type DesktopRegistrationTakeover =
  | {
      readonly kind: "took-over";
      readonly agentLabelId: string;
      // How the running host was handled: "stopped" through its own
      // lifecycle RPCs; "no-host" when nothing was running to ask (the
      // claim answered `no-host` or `no-metadata` with the agent idle - no
      // process under the label, so there was nothing to interrupt whatever
      // the metadata said - or the process seen under the CLI label at the
      // probe had exited before its stand-down could ask it); "skipped-unreachable" when the host could not be asked
      // (it is the broken part - the takeover IS the recovery) and the job
      // was booted out underneath it. A running agent process that could
      // not be asked is refused, never proceeded past.
      readonly cooperativeStop: "stopped" | "no-host" | "skipped-unreachable";
    }
  // No Desktop agent to retire, but the CLI label itself was loaded - a job
  // this install's own reload would otherwise bootout with no cooperative
  // claim (a KeepAlive respawn that started after the caller's probe, or an
  // idle job launchd could start while the install writes its files). The
  // takeover unloaded it under its own lock first, and waited for it.
  // "stopped": a live process stood down through its own lifecycle RPCs;
  // "skipped-unreachable": a published endpoint could not be asked (the
  // job was booted out underneath it); "no-host": launchd reported no
  // process under the job, so no claim was made (the `took-over` arm's
  // "no-host" is the claim's own answer - metadata naming a host that has
  // exited; here nothing was there to name one). A process with no live
  // endpoint is refused, never proceeded past.
  | {
      readonly kind: "cli-host-stopped";
      readonly cooperativeStop: "stopped" | "skipped-unreachable" | "no-host";
    }
  | { readonly kind: "not-applicable" };

// Carried from `stopForRestart` to `relaunchAfterRestart` so the relaunch
// knows whether the old process was actually asked to exit.
export interface RestartStop {
  readonly cooperativeExit?: true;
  readonly windowsPredecessorTaskInstances?: readonly string[];
  readonly windowsRestartBaseline?: SpawnEvidenceBaseline;
  readonly shutdownMode?: HostShutdownMode;
  readonly stopIntent?: StopIntentIdentity;
  readonly macosRawCooperativeStop?: true;
  /** launchd's process for the job before the stop: the old supervisor. */
  readonly macosSupervisor?: { readonly pid: number; readonly labelId: string };
  // True when the host could not be asked to stand down - its RPC endpoint
  // was unreachable, or it acknowledged the claim and then outlived its own
  // force-exit watchdog. The old process may still be running, so the
  // relaunch has to RECYCLE the job rather than kickstart it: launchd treats
  // a kickstart of an already-running job as satisfied and no-ops, which
  // would leave the host up on the old bytes after a "successful" restart.
  readonly forcedRecycle: boolean;
}

// How a stop route treats a host with work in progress. `force: false` is
// cooperative-or-nothing (a busy host denies and the denial surfaces as
// E_HOST_BUSY); `force: true` kills the host process outright - the user
// explicitly accepted losing running sessions and in-flight agent work, so
// no busy gate runs. Explicit at every call site on purpose: which stops in
// this codebase can destroy live work should be answerable by grep.
export type HostShutdownMode = "require-cooperative";

export type BeforeCooperativeCommit = () => Promise<
  (() => Promise<void>) | undefined
>;

export interface UpdateShutdownOptions {
  /** The replacement may already have a successor, which must not be recycled. */
  readonly restartForUpdate?: true;
  readonly shutdownMode?: HostShutdownMode;
  readonly expectedShutdownHost?: RestartTargetHost;
}

export interface StopServiceOptions extends UpdateShutdownOptions {
  /** Whether the stop precedes a swap from the staged host. */
  readonly stagedUpdate: boolean;
  readonly force: boolean;
  /** Announces a granted strict stop immediately before commit. */
  readonly onBeforeCooperativeCommit?: BeforeCooperativeCommit;
  /**
   * Fired by the route, at most once, when ITS OWN pid read finds a live
   * published host it is about to address - before the signal, the claim or
   * the kill, so it fires whether the stop then resolves or degrades.
   *
   * The one consumer is the install lifecycle's restore after a refused swap,
   * which owes the machine a host only if this stop took one down. Nothing
   * else can tell it that: `externally-managed` carries no pid, a `void`
   * resolution covers both `stopped` and `no-host` (a record naming a process
   * already dead), and a separate read taken before the stop misses a host
   * that publishes in the gap. Optional because every other stop has no
   * restore to inform.
   */
  readonly onHostAddressed?: () => void;
}

export interface ServiceController {
  install(options: InstallServiceOptions): Promise<void>;
  uninstall(options: UninstallServiceOptions): Promise<void>;
  status(label: ServiceLabel): Promise<ServiceStatus>;
  stop(label: ServiceLabel, options: StopServiceOptions): Promise<void>;
  /** Windows uses dataRoot to recognize the task and verify the start. */
  start(label: ServiceLabel, dataRoot: string): Promise<void>;
  restart(label: ServiceLabel): Promise<void>;
  /**
   * The identity that the OS service manager will actually launch for this
   * start edge.  It is deliberately distinct from `ServiceLabel.id`: on a
   * Desktop-managed Mac the CLI owns `ai.traycer.host`, while launchd starts
   * the bundle-owned `ai.traycer.host.agent` job.  An adoption grant is a
   * one-shot capability for the latter process, so publishing it for the
   * logical CLI label would make the real supervisor refuse it.
   */
  hostStartAdoptionLabel(label: ServiceLabel): Promise<string>;
  // The two halves of a restart, for the one caller that needs to do work
  // between them: `host restart` finalises a pending CLI upgrade while the
  // supervisor's lock on the binary is released, which only happens after
  // the stop and before the relaunch.
  //
  // This exists because that command may NOT be spelled `stop()` then
  // `start()`. On a Desktop-managed machine `stop()` treats a host that
  // cannot be asked to stand down as a terminal error, so the command would
  // exit before ever relaunching - which is precisely the broken-host state
  // an explicit `host restart` is supposed to repair. `restart()` handles it
  // (by recycling the job) but leaves no window in the middle. So the halves
  // are named, and the recycle decision stays inside the platform.
  //
  // `stopForRestart` still throws on a busy host unless `force` is set: an
  // explicit restart never escalates over live work on its own - only the
  // user's own `--force` does.
  stopForRestart(
    label: ServiceLabel,
    options: StopServiceOptions,
  ): Promise<RestartStop>;
  relaunchAfterRestart(label: ServiceLabel, stop: RestartStop): Promise<void>;
  /**
   * Whether the OS service manager holds a registration that would start this
   * host again: the fact `relaunchAfterRestart` checks before it acts. A stop
   * for a restart asks it before stopping anything, and every caller that
   * decides before a stop whether a relaunch can follow asks it rather than
   * `status`, so the decision and the relaunch cannot disagree. `status`
   * reads the registration file on disk, which the manager may still hold
   * loaded after the file is gone. A probe that cannot answer is
   * `registered`, as the relaunch itself proceeds on it.
   */
  relaunchRegistration(label: ServiceLabel): Promise<RelaunchRegistration>;
  // Explicit-consent counterpart to `install`'s SMAppService refusal
  // (macOS): move host management from the Desktop app to the CLI. Stops
  // the Desktop-managed host cooperatively first (a busy denial throws
  // E_HOST_BUSY - never a takeover over live work), boots out the agent
  // registration with a verify-after re-probe, and leaves the machine
  // ready for a plain `install`. Resolves `not-applicable` on platforms
  // without SMAppService and on machines where Desktop does not own an
  // agent registration. Throws E_SERVICE_INSTALL_FAILED on
  // pre-label-split machines where the CLI label IS Desktop's own
  // registration (bootout there corrupts the BTM state the app manages;
  // `service uninstall` is the intended route).
  takeoverDesktopRegistration(
    label: ServiceLabel,
  ): Promise<DesktopRegistrationTakeover>;
  // Repair, not refusal: remove a CLI-label registration that would run a
  // SECOND host beside Desktop's SMAppService agent. The v1.1.7 label split
  // let both coexist, and until v1.1.8 the ownership probe was blind to the
  // current `launchctl print` format - so machines in the field carry a
  // dual registration that nothing else removes (`installService` now
  // refuses to CREATE one, but a refusal cannot clean up what already
  // exists, and Desktop's `retireLegacyLabelRegistrations` only runs inside
  // a full SMAppService register cycle).
  //
  // Backend repair is best effort. If the Desktop agent ownership probe
  // fails, skip repair. The surrounding removal transaction can still throw.
  retireCompetingRegistration(
    label: ServiceLabel,
  ): Promise<CompetingRegistrationRetirement>;
}

/**
 * The job a command's closing line names: the one the service manager runs
 * for this label, which on a Desktop-managed Mac is Desktop's agent, not the
 * CLI label. Best effort: read after the action and before its lock is
 * released, so no other CLI command can have moved the job, though Desktop
 * registers outside that lock. A read that fails names the label rather than
 * failing an action that already happened.
 */
export async function serviceJobIdFor(
  controller: Pick<ServiceController, "hostStartAdoptionLabel">,
  label: ServiceLabel,
): Promise<string> {
  try {
    return await controller.hostStartAdoptionLabel(label);
  } catch {
    return label.id;
  }
}

// After a swap, the host bytes can be installed even if service startup fails.
export function formatServiceLifecycleWarning(
  action: "restart" | "start" | "install" | "none",
  error: string,
): string {
  return `warning: service ${action} failed: ${error} - run 'traycer host doctor'`;
}

/**
 * Announce a deliberate stop before it happens, and withdraw the announcement
 * only when the host turns out to have SURVIVED it.
 *
 * Wrapped HERE, at the single production factory, rather than inside each
 * platform backend: every stop route in the CLI (`host stop`, `host restart`,
 * the install swap's `beforeSwap`, `host uninstall`) resolves its controller
 * through `createServiceController`, so one decorator covers all of them and no
 * future stop path can be added that silently skips it.
 *
 * The supervisor relaunches a child that dies abnormally; without this it would
 * undo every one of those stops. See `host/stop-intent.ts` for why the signal
 * has to be an explicit file rather than an inference from the child's exit.
 *
 * Applied on every platform even though only Windows strictly needs it - there
 * the supervisor survives `schtasks /End` as an orphan, while launchd and
 * systemd kill it outright. Uniform is cheaper than conditional, and it keeps
 * the mechanism exercisable on any developer's machine.
 */
// What a refused operation leaves behind, said accurately per reason - the
// message is the only thing telling the caller whether the host is still up.
const FAILED_STOP_CONSEQUENCE: Readonly<
  Record<"stop" | "restart" | "uninstall", string>
> = {
  stop: "The host has NOT been stopped.",
  restart:
    "The host has NOT been restarted, and restarting without the record risks leaving two hosts running.",
  uninstall: "The host has NOT been uninstalled.",
};

/**
 * Record the intent, and refuse the stop if the record did not land AND this
 * platform depends on it.
 *
 * On POSIX the sentinel is belt-and-braces: launchd and systemd signal the
 * supervisor directly, so it latches `shuttingDown` and never relaunches. A
 * failed write there costs nothing.
 *
 * On win32 it is the ONLY channel - `schtasks /End` never signals the
 * orphaned supervisor. Proceeding with an unwritten intent means the kill
 * lands, the supervisor reads a nonzero exit as a crash, and it relaunches a
 * host the user asked to stop, while `host stop` reports success. Failing
 * loudly is the honest outcome: the stop genuinely could not be guaranteed,
 * and it is retryable.
 *
 * Every route that kills the host goes through here, INCLUDING `restart`. A
 * restart's kill is just as unattributable to the orphaned supervisor as a
 * stop's, and it is followed immediately by a start: the supervisor relaunching
 * on its own schedule while `/Run` brings up another host is how one restart
 * becomes two hosts. "It comes back anyway" is not a reason to skip the record.
 */
async function announceStop(
  environment: ServiceLabel["environment"],
  reason: "stop" | "restart" | "uninstall",
  // A FORCED stop makes the record load-bearing on every platform, not just
  // win32. The POSIX "proceed on a failed write" rationale is that launchd/
  // systemd signal the supervisor directly - but the force path kills only
  // the host CHILD, so the supervisor is never signalled and the file is the
  // only thing telling it the death was asked for. Proceeding without it
  // means the kill lands, the supervisor reads a crash, and the host comes
  // back while `--force` reports success - the win32 failure mode, imported.
  mode: "ordinary" | "force" | "cooperative-restart" | "removal",
): Promise<StopIntent | null> {
  const persisted = await writeStopIntent(environment, reason);
  if (persisted) return persisted;
  if (mode === "ordinary" && osPlatform() !== "win32") return null;
  if (mode === "cooperative-restart") {
    // The manager may start the successor before the grant is published.
    // Its launcher needs this intent to find the update that owns the grant.
    throw cliError({
      code: CLI_ERROR_CODES.HOST_STOP_INTENT_UNWRITABLE,
      message:
        "Could not record the host restart request. Check that the Traycer host directory is writable, then try again.",
      details: { environment, reason },
      exitCode: 1,
    });
  }
  if (mode === "removal") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_STOP_INTENT_UNWRITABLE,
      message:
        "Could not record the removal request. Check that the Traycer host directory is writable, then try again.",
      details: { environment, reason },
      exitCode: 1,
    });
  }
  const why =
    mode === "force"
      ? "a forced stop kills only the host process, so that record is the only thing that stops the supervisor bringing it back"
      : "on Windows that record is the only thing that stops the supervisor bringing the host back";
  throw cliError({
    code: CLI_ERROR_CODES.HOST_STOP_INTENT_UNWRITABLE,
    message: `could not record the stop request, and ${why}. ${FAILED_STOP_CONSEQUENCE[reason]} Check that the Traycer host directory is writable, then try again.`,
    details: { environment, reason },
    exitCode: 1,
  });
}

export async function canRequestCrashExit(
  environment: Environment,
  supervisor: number,
): Promise<boolean> {
  return (
    process.platform !== "win32" ||
    windowsCrashAncestryKnown(serviceLabelFor(environment), supervisor)
  );
}

export async function removalSlotEmpty(
  environment: Environment,
  recovery: {
    explain: (message: string) => void;
    macScheduled: string;
  } | null,
): Promise<boolean> {
  const explain = recovery?.explain ?? null;
  if (!removalRecordsClear(environment)) return false;
  if (process.platform === "win32")
    return windowsRemovalSlotEmpty(serviceLabelFor(environment), explain);
  if (process.platform === "darwin")
    return macRemovalSlotEmpty(serviceLabelFor(environment), () =>
      recovery?.explain(recovery.macScheduled),
    );
  return (
    process.platform === "linux" &&
    (await linuxRemovalState(serviceLabelFor(environment), null, explain)) !==
      null
  );
}

export async function announceRemoval(
  environment: ServiceLabel["environment"],
): Promise<(() => Promise<void>) | undefined> {
  return undoUncommittedStop(
    environment,
    await announceStop(environment, "uninstall", "removal"),
  );
}

function undoUncommittedStop(
  environment: ServiceLabel["environment"],
  intent: StopIntent | null,
): (() => Promise<void>) | undefined {
  if (intent === null) return undefined;
  const identity = stopIntentIdentity(intent);
  return async () => {
    const current = await readStopIntent(environment);
    if (current !== null && isSameStopIntent(current, identity)) {
      await clearStopIntent(environment);
    }
  };
}

/**
 * Withdraw the announcement, but ONLY if the host is still serving.
 *
 * The question a failed stop has to answer is "did the kill land?", and the
 * honest instrument for that is the same one the supervisor itself uses: is
 * something actually answering the recorded endpoint. Not the error type - a
 * `HOST_BUSY` refusal happens before anything is touched, but `stopService`
 * throwing because the pid outlived its exit wait happens strictly AFTER the
 * kill, and both arrive here as an exception.
 *
 * Live host: the operation did not remove it, so the record must go - otherwise
 * a refused stop would suppress that live host's own crash recovery for the
 * whole freshness window, and a machine left hostless is the failure this
 * ticket exists to end.
 *
 * Nothing live: the kill landed and only the cleanup failed. The record is now
 * the only evidence that the child's death was asked for, and clearing it would
 * let the orphaned supervisor read a deliberate kill as a crash and bring the
 * host back - after a `host uninstall`, possibly with its task already deleted.
 *
 * An unreachable probe reads as "nothing live" and therefore KEEPS the record,
 * which is the safe half here: the cost is a bounded recovery pause, against
 * resurrecting a host the user explicitly asked to remove.
 */
async function retireIntentIfHostSurvived(
  environment: ServiceLabel["environment"],
): Promise<void> {
  if ((await findLiveIncumbentHost(environment)) === null) return;
  await clearStopIntent(environment);
}

/**
 * Persist the exact structured CLI invocation used for registration, and
 * remove it only after a confirmed matching uninstall. Wrapped HERE, at the
 * production factory, so Linux/macOS/Windows emitters stay unchanged and no
 * future install/uninstall path can skip the transaction.
 */
export function withCliInvocationRecord(
  controller: ServiceController,
): ServiceController {
  return {
    ...controller,
    install: async (options) => {
      // The Linux self-protection guard runs BEFORE the record transaction
      // here too, for the mirror image of the `uninstall` reason below: a
      // throw from `register` is treated as an OS registration that may be
      // half-done and marks the live record stale, and a refusal that touched
      // nothing must not do that to an intact registration. The guard is on
      // `install` at all because the Linux install's failure path is a stop:
      // `installService` rolls a failed `enable --now` back with
      // `disable --now` on the unit, which stops the live host - and the CLI
      // with it, if the relocation silently left it inside the unit.
      await assertNotInsideHostUnit();
      return runServiceRegistrationWithInvocationRecord({
        environment: options.label.environment,
        hostHomeDir: hostHomeDir(options.label.environment),
        serviceLabel: options.label.id,
        cli: options.cli,
        register: () => controller.install(options),
        waitMs: CLI_INVOCATION_TXN_WAIT_MS,
        pollIntervalMs: CLI_INVOCATION_TXN_POLL_MS,
      });
    },
    uninstall: async (options) => {
      // The Linux self-protection guard runs BEFORE the record transaction,
      // not only inside `withStopIntent` beneath it. Inside the transaction a
      // refusal is indistinguishable from an OS uninstall that threw, and
      // `runServiceRemovalWithInvocationRecord` rightly treats that as "the
      // service may be half-gone" and marks the live record stale - for a
      // preflight that touched nothing, that would send every later host read
      // through OS recovery for an intact registration. The inner guard stays:
      // it is `withStopIntent`'s own contract for any composition that lacks
      // this decorator, and a second cgroup read costs nothing.
      await assertNotInsideHostUnit();
      const begin = options.onRemovalStarted;
      return runServiceUninstallWithInvocationRecord({
        environment: options.label.environment,
        hostHomeDir: hostHomeDir(options.label.environment),
        serviceLabel: options.label.id,
        uninstall: async () => {
          if (begin === undefined) return controller.uninstall(options);
          // A preflight refusal inside the transaction leaves the live
          // registration intact. Only a started teardown can make it stale.
          let started = false;
          try {
            await controller.uninstall({
              ...options,
              onRemovalStarted: () => {
                started = true;
                begin();
              },
            });
            return;
          } catch (cause) {
            if (started) throw cause;
            return { refused: cause };
          }
        },
        waitMs: CLI_INVOCATION_TXN_WAIT_MS,
        pollIntervalMs: CLI_INVOCATION_TXN_POLL_MS,
      });
    },
    // The competing-registration repair removes THIS label's registration -
    // the one a live record describes - on macOS when Desktop owns host
    // registration, so it runs inside the same transaction as an uninstall.
    // `removed` is decided from what the result says HAPPENED or MAY have
    // happened, not from its kind alone: `retired` always took the
    // registration away, and a `retire-failed` did so when one of its
    // halves succeeded (a half-retired registration is as gone for the
    // record's purposes as a deleted one) or when the eviction was attempted
    // and never confirmed - the record must not outlive a bootout launchd
    // may have accepted. Only a repair that provably touched nothing (no
    // bootout attempted, manifest already absent) leaves the record alone,
    // since invalidating a valid record for it would send every later
    // maintenance run through OS recovery for an intact service. Every
    // other outcome touched nothing and leaves the record alone. Desktop's
    // own `<label>.agent` registration is never what the host recovers or
    // records, so `takeoverDesktopRegistration` stays outside.
    retireCompetingRegistration: (label) =>
      runServiceRemovalWithInvocationRecord<CompetingRegistrationRetirement>({
        environment: label.environment,
        hostHomeDir: hostHomeDir(label.environment),
        serviceLabel: label.id,
        operation: "retired",
        remove: () => controller.retireCompetingRegistration(label),
        removed: (result) =>
          result.kind === "retired" ||
          result.kind === "removed-host-still-exiting" ||
          (result.kind === "retire-failed" &&
            (result.bootedOut ||
              result.bootoutIndeterminate ||
              result.manifestRemoved)),
        waitMs: CLI_INVOCATION_TXN_WAIT_MS,
        pollIntervalMs: CLI_INVOCATION_TXN_POLL_MS,
      }),
  };
}

export function withStopIntent(
  controller: ServiceController,
): ServiceController {
  return {
    ...controller,
    // Intent is written BEFORE the operation - that ordering is the contract,
    // since the supervisor has to be able to see it before anything is killed.
    //
    // Nothing withdraws it on the ordinary path, and that is not an oversight.
    // `hasActionableStopIntent` filters by the READER's invocation time, so the
    // record already answers each supervisor differently: the one that predates
    // it (the process being retired) is silenced, and the one started after it
    // treats it as served and spawns normally. It then expires on its own.
    //
    // On Windows the old supervisor can survive as an orphan. A restart
    // can return after the replacement writes its starting marker but before
    // it publishes pid.json. Clearing intent in that gap lets the orphan
    // see no incumbent and launch a second host.
    //
    // Each route also carries the Linux self-protection guard, BEFORE its
    // announcement so a refusal leaves no record of a stop that never happened.
    // This is the second line behind the relocation in `withRunner`
    // (host/cgroup-relocation.ts): it re-reads the cgroup, so a machine with no
    // `systemd-run`, no user manager, or a scope that failed to move us is
    // refused here instead of killing the process issuing the stop. `restart`
    // is included because it is a real actuator - `systemctl --user restart`
    // goes through it, not through `stop` - and leaving it out would leave one
    // allowlisted command with no second line. `install` carries the guard for
    // the same reason and nothing else: it is not a stop and announces no
    // intent, but the Linux `installService` rolls a failed `enable --now`
    // back with `disable --now` on the unit, and that rollback stops the live
    // host. Every route into it - `host service install`, and the
    // registration inside `host install` / `ensure` / `apply` / `update` -
    // reaches this decorator through the production factory.
    install: async (options) => {
      await assertNotInsideHostUnit();
      return controller.install(options);
    },
    stop: async (label, options) => {
      await assertNotInsideHostUnit();
      if (!options.force && options.shutdownMode === "require-cooperative") {
        return controller.stop(label, {
          ...options,
          onBeforeCooperativeCommit: async () =>
            undoUncommittedStop(
              label.environment,
              await announceStop(label.environment, "stop", "ordinary"),
            ),
        });
      }
      const gate = guardedHostStop();
      let announced = false;
      const announce = async (): Promise<void> => {
        await announceStop(
          label.environment,
          "stop",
          options.force ? "force" : "ordinary",
        );
        announced = true;
      };
      if (gate !== undefined && !gate.authorized) {
        // The stop intent can silence the supervisor. Publish it only after
        // this claim's own connection proves it uses guarded dispatch.
        gate.announce = announce;
      } else {
        await announce();
      }
      try {
        return await controller.stop(label, options);
      } catch (error) {
        if (announced) await retireIntentIfHostSurvived(label.environment);
        throw error;
      }
    },
    stopForRestart: async (label, options) => {
      await assertNotInsideHostUnit();
      if (!options.force && options.shutdownMode === "require-cooperative") {
        let strictIntent: StopIntent | null = null;
        const stopped = await controller.stopForRestart(label, {
          ...options,
          onBeforeCooperativeCommit: async () => {
            strictIntent = await announceStop(
              label.environment,
              "restart",
              "cooperative-restart",
            );
            return undoUncommittedStop(label.environment, strictIntent);
          },
        });
        return strictIntent === null || osPlatform() !== "win32"
          ? stopped
          : { ...stopped, stopIntent: stopIntentIdentity(strictIntent) };
      }
      const intent = await announceStop(
        label.environment,
        "restart",
        options.force ? "force" : "ordinary",
      );
      try {
        const stopped = await controller.stopForRestart(label, options);
        return intent === null || osPlatform() !== "win32"
          ? stopped
          : { ...stopped, stopIntent: stopIntentIdentity(intent) };
      } catch (error) {
        await retireIntentIfHostSurvived(label.environment);
        throw error;
      }
    },
    uninstall: async (options) => {
      await assertNotInsideHostUnit();
      // Nothing is stopped, so nothing is announced - and an intent left
      // behind would tell that host's own supervisor its child's next exit
      // was asked for. Nor is any existing intent retired on a failure: it
      // is not this uninstall's.
      if (options.leaveForegroundRun !== null || options.removalStopped) {
        return controller.uninstall(options);
      }
      await announceStop(options.label.environment, "uninstall", "ordinary");
      try {
        return await controller.uninstall(options);
      } catch (error) {
        await retireIntentIfHostSurvived(options.label.environment);
        throw error;
      }
    },
    restart: async (label) => {
      await assertNotInsideHostUnit();
      await announceStop(label.environment, "restart", "ordinary");
      try {
        return await controller.restart(label);
      } catch (error) {
        await retireIntentIfHostSurvived(label.environment);
        throw error;
      }
    },
  };
}

/**
 * Outermost: the routes that write, remove, replace or launch through the
 * service, refused (or, for a removal, skipped) for a home the service does
 * not run before anything is written - no invocation record, no stop intent,
 * no registration.
 *
 * A launch (`start`, `restart`, the restart halves) would start or restart the
 * other home's host, and stopping this home's host for a restart that cannot
 * relaunch it would leave it down; so they are refused with the same sentence
 * as a registration. `retireCompetingRegistration` returns `not-applicable`
 * because this home has no registration of its own to repair.
 *
 * `relaunchRegistration` answers the backend's registration for this home
 * too. Its callers ask it before a launch, or after a launch went through,
 * and the launch is what this decorator refuses, so a second home's update,
 * provision or restart ends in that refusal. Answering `none` would end it
 * instead in the callers' own answers for a missing registration ("restart
 * required", or a yielded provision), which tell this home to repair a
 * registration that is not its own.
 */
function withHomeBoundRegistration(
  controller: ServiceController,
  runsThisHome: () => boolean,
): ServiceController {
  return {
    ...controller,
    install: async (options) => {
      if (!runsThisHome())
        throw runsAnotherHome("service install", options.label);
      return controller.install(options);
    },
    takeoverDesktopRegistration: async (label) => {
      if (!runsThisHome()) {
        throw runsAnotherHome("service install --takeover", label);
      }
      return controller.takeoverDesktopRegistration(label);
    },
    // Nothing to remove: the registration under the label is the other
    // home's. Skipped here, before the stop intent and the record
    // transaction, so a removal that touches nothing writes nothing either.
    uninstall: async (options) => {
      if (runsThisHome()) return controller.uninstall(options);
    },
    retireCompetingRegistration: async (label) => {
      if (!runsThisHome()) return { kind: "not-applicable" };
      return controller.retireCompetingRegistration(label);
    },
    start: async (label, dataRoot) => {
      if (!runsThisHome()) throw runsAnotherHome("service start", label);
      return controller.start(label, dataRoot);
    },
    restart: async (label) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.restart(label);
    },
    stopForRestart: async (label, options) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.stopForRestart(label, options);
    },
    relaunchAfterRestart: async (label, stop) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.relaunchAfterRestart(label, stop);
    },
  };
}

/**
 * Innermost, beneath the stop intent: a stop for a home the service does not
 * run never reaches the service manager (`stopForAnotherHome`).
 */
function withHomeBoundStop(
  controller: ServiceController,
  runsThisHome: () => boolean,
): ServiceController {
  return {
    ...controller,
    stop: async (label, options) => {
      if (runsThisHome()) return controller.stop(label, options);
      return stopForAnotherHome(label, options);
    },
  };
}

/**
 * The production stack around a platform backend. The home binding sits at
 * both ends: outermost, so a registration, removal or launch from a home the
 * service does not run is refused or skipped before any record or stop intent
 * is written; and innermost, so a stop from such a home still announces the
 * intent its own supervisor reads but never reaches the service manager. See
 * `home-binding.ts`.
 */
export function withServiceHomeBinding(
  backend: ServiceController,
  runsThisHome: () => boolean,
): ServiceController {
  return withHomeBoundRegistration(
    withCliInvocationRecord(
      withStopIntent(withHomeBoundStop(backend, runsThisHome)),
    ),
    runsThisHome,
  );
}

/**
 * Select the platform backend once per controller.
 *
 * Decorator order is load-bearing: the invocation-record decorator is the
 * OUTER one. Its uninstall first validates the state directory and acquires
 * the record transaction, and either can fail before the OS backend is ever
 * called. Were the stop-intent decorator outside it, that failure would
 * happen with a stop intent already published - and `retireIntentIfHostSurvived`
 * deliberately keeps the intent when the host cannot be reached, so a
 * supervisor would sit silenced for the intent's lifetime with no uninstall
 * having occurred. Inside the transaction, the intent is announced only once
 * the backend uninstall is actually about to run.
 *
 * The one thing that runs before BOTH is the Linux cgroup guard: the outer
 * decorator's uninstall re-runs it ahead of acquiring the transaction, so a
 * refusal neither publishes an intent nor invalidates the record.
 */
export function createServiceController():
  | ServiceController
  | WindowsServiceController {
  const platform = osPlatform();
  const runsThisHome = (): boolean => serviceManagerRunsThisHome(OS_HOME_PROBE);
  const logger = createCliLogger(config.environment);
  logger.debug("Service controller resolving platform backend", {
    environment: config.environment,
    platform,
  });
  if (platform === "darwin") {
    logger.debug("Service controller selected macOS backend", {
      environment: config.environment,
    });
    return withServiceHomeBinding(createMacosController(null), runsThisHome);
  }
  if (platform === "linux") {
    logger.debug("Service controller selected Linux backend", {
      environment: config.environment,
    });
    return withServiceHomeBinding(createLinuxController(null), runsThisHome);
  }
  if (platform === "win32") {
    logger.debug("Service controller selected Windows backend", {
      environment: config.environment,
    });
    const windows = createWindowsController(null, { now: epochMicrosNow });
    // The two Windows-only routes write, run or start the same Scheduled
    // Task, so a home the task does not run is refused before either touches
    // it, as `withHomeBoundRegistration` refuses a restart or a start.
    return {
      ...withServiceHomeBinding(windows, runsThisHome),
      prepareUnattendedHostSwap: async (label) => {
        if (!runsThisHome()) throw runsAnotherHome("service restart", label);
        return windows.prepareUnattendedHostSwap(label);
      },
      startForWindowsRecovery: async (label, canRun) => {
        if (!runsThisHome()) throw runsAnotherHome("service start", label);
        return windows.startForWindowsRecovery(label, canRun);
      },
    };
  }
  logger.error(
    "Service controller unsupported platform",
    {
      environment: config.environment,
      platform,
    },
    null,
  );
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `service controller: unsupported platform '${platform}' (expected darwin|linux|win32)`,
    details: { platform },
    exitCode: 1,
  });
}

/** Demand an unattended start while the migration owns the verified data location. */
export async function startRelocatedHost(
  label: ServiceLabel,
  dataRoot: string,
  verify: () => void,
): Promise<boolean> {
  return withDataRootPaths(dataRoot, () =>
    withServiceMutationAuthority(
      () => {
        verify();
        return Promise.resolve();
      },
      async () => {
        const controller = createServiceController();
        const status = await controller.status(label).catch(() => null);
        await verifyServiceMutationAuthority();
        if (status?.state === "running") return true;
        const mode = effectiveModeOf(
          await readHostLifecyclePolicy(label.environment),
        );
        const presence =
          mode === "background"
            ? null
            : await readDesktopPresence(label.environment);
        const liveness =
          presence?.kind === "valid"
            ? await probeDesktopPresenceLiveness(presence.record)
            : null;
        if (decideUnattendedStart(mode, liveness) === "park") {
          await verifyServiceMutationAuthority();
          return false;
        }
        const baseline =
          osPlatform() === "win32"
            ? await captureSpawnEvidenceBaseline(label.environment)
            : null;
        await assertTeamCustodyFloor(
          hostHomeDir(label.environment),
          "installed",
        );
        await controller.start(label, dataRoot);
        const started = await controller.status(label).catch(() => null);
        if (started === null) return false;
        if (started.state === "running") return true;
        const evidence =
          baseline === null
            ? null
            : await collectSpawnEvidence(baseline, label.environment).catch(
                () => null,
              );
        if (evidence?.kind === "terminal-marker")
          throw new Error("The relocated host failed to start");
        return false;
      },
    ),
  );
}

/**
 * Whether the platform's service manager could start a host for this
 * environment on its own - the question the store-format floor's post-stop
 * quiescence check asks once no host process can be found. Lives behind this
 * facade, like every other platform actuator, so the floor never reaches into
 * `platforms/` directly.
 *
 * Windows is deliberately absent rather than forgotten: its registration is a
 * Scheduled Task whose `/Run` IS the recovery launch, with no crash-restart
 * policy configured (no `RestartCount`/`RestartInterval`), so nothing there
 * brings a dead host back on its own.
 *
 * `timeoutMs` bounds each subprocess the probe spawns. The floor asks this in
 * a bounded settle loop, and a probe allowed to outlive that loop's remaining
 * budget would stretch the wait past the bound it promises.
 */
export async function serviceManagerMayRespawn(
  environment: Environment,
  timeoutMs: number,
): Promise<boolean> {
  return await serviceLabelMayRespawn(serviceLabelFor(environment), timeoutMs);
}

/**
 * The same probe against an EXPLICIT label.
 *
 * Split out because {@link serviceLabelFor} can only describe this process -
 * it reads `DEV_DESKTOP_SLOT` from the environment - while the store-format
 * floor has to ask about every dev run slot it enumerated. A job that can
 * START a writer of the surveyed stores disqualifies the swap exactly as a
 * running writer does, whichever slot owns it.
 */
export async function serviceLabelMayRespawn(
  label: ServiceLabel,
  timeoutMs: number,
): Promise<boolean> {
  if (process.platform === "darwin")
    return await macosServiceMayRespawn(label, null, timeoutMs);
  if (process.platform === "linux")
    return await linuxServiceMayRespawn(label, null, timeoutMs);
  return false;
}

export async function serviceManagerAbsent(): Promise<boolean> {
  return process.platform === "linux" && (await linuxSystemdManagerAbsent());
}

/**
 * Whether this process positively failed to reach the service manager the
 * respawn probe asks, for the refusal to name. Only Linux has a manager this
 * process can fail to reach from its environment - launchd is addressed by
 * uid, and Windows has no respawn probe - so every other platform answers
 * false. It never clears anything; the caller has already refused.
 */
export async function serviceManagerUnreachable(
  timeoutMs: number,
): Promise<boolean> {
  if (process.platform === "linux")
    return await linuxUserManagerUnreachable(null, timeoutMs);
  return false;
}
