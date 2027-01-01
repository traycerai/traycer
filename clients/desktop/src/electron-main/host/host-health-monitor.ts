import { log } from "../app/logger";
import {
  HostRecoveryDeferredError,
  HostRecoveryNotServiceRunError,
  HostRecoveryTaskNotOwnedError,
} from "../startup/host-health-respawn";
import {
  canReachHostWebsocketUrl,
  readPidMetadata,
  readPidMetadataState,
} from "./host-lifecycle";
import { isPublishedHostEndpointReachable } from "./host-endpoint-reachability";
import { readPublishedHostProcessLiveness } from "./host-process-liveness";
import { probeProcessExistenceWithoutSpawn } from "./process-identity";
import type {
  HostProcessLiveness,
  HostRecoveryGovernor,
} from "./host-recovery-governor";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type { IpcHostLifecycle } from "../ipc/runner-ipc-bridge";
import type {
  DesktopLocalHostSnapshot,
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
} from "../../ipc-contracts/host-types";

/**
 * Steady-state watchdog for the CLI-owned host on all desktop platforms.
 * On Windows the VBS launcher waits and the CLI stays attached to relay
 * stderr. Task Scheduler can see the host fail without restarting it.
 *
 * The supervisor can relaunch a crashed child even while Desktop is closed,
 * subject to MAX_CONSECUTIVE_RELAUNCHES. A later tick can discover that
 * replacement. A monitor-initiated restart announces stop intent to suppress
 * a competing supervisor relaunch.
 *
 * `HostLifecycle`'s steady state is pid.json-watcher driven plus a
 * retry-until-reachable ladder for metadata whose endpoint doesn't answer.
 * That still leaves a blind spot: a host that dies WITHOUT running its
 * teardown (Task Manager End Task, crash, OOM kill) never rewrites
 * pid.json, so no watcher event fires, the cached snapshot stays
 * "reachable", and the renderer retries a dead WebSocket forever.
 *
 * After repeated probe failures, check liveness for the same published host
 * before reloading. A supervisor may already have replaced it on a new port.
 * If reload finds no host, re-read metadata to catch a stop during reload.
 * Missing metadata prevents recovery so we respect stops and uninstalls.
 * With metadata present, recovery still requires governor approval.
 *
 * With a null snapshot, retry recovery if recoveryPending retains ownership.
 * Otherwise only reload from disk on each tick. A missed watcher event may
 * never recur.
 *
 * ### Unreachable is not dead
 *
 * A large epic's `Y.applyUpdate` can block the host for tens of seconds.
 * Check liveness before reload because demoting the snapshot would lock
 * the renderer's session even if we prevented a restart. Hold a live host
 * through the stall and let the renderer retry its WebSocket.
 *
 * Prolonged silence warrants a warning, never automatic termination. The
 * renderer can offer a force restart when we know the host's start identity.
 * Users can also restart from Settings.
 */

const HEALTH_POLL_INTERVAL_MS = 15_000;
// Two consecutive failed probes before acting, so one transiently refused
// connect (host mid-GC, socket backlog blip) doesn't trigger a restart.
const CONFIRMED_DOWN_AFTER_FAILURES = 2;
/**
 * How long the endpoint may stay continuously unreachable - with the process
 * demonstrably alive - before this monitor says so at WARN.
 *
 * Ten minutes of silence can indicate deadlock beyond a typical epic-open
 * stall. Warn once and leave the restart decision to the user.
 */
const UNREACHABLE_WARN_MS = 600_000;

/**
 * How long to wait before asking the OS again about a host that is
 * demonstrably ALIVE and not answering.
 *
 * Liveness probes can spawn children (`ps` on POSIX, `tasklist` and
 * PowerShell on Windows). A busy hold has no expiry, so probing every
 * other tick could keep spawning processes indefinitely.
 *
 * Two paths share the interval: the `alive` respawn denial, and the busy
 * shield's own liveness re-read. Only those two wait - a lock-deferred or
 * failed respawn still retries on the very next tick, because those outcomes
 * CAN change on their own, and any reachable observation clears the throttle
 * so a fresh outage is judged on fresh evidence.
 *
 * The wait never outlives the process it is about: both paths first ask,
 * without a spawn, whether the pid still exists
 * (`probeProcessExistenceWithoutSpawn`), and a host that has died since is
 * judged on the next tick rather than at the end of the window - the same
 * rule, and the same defect, as the lifecycle's cached identity verdict.
 *
 * Nor does it outlive a clock that stepped backward: see
 * `isInsideAliveRecheckWindow`.
 */
const ALIVE_RECHECK_INTERVAL_MS = 120_000;

/**
 * Whether `now` still falls inside an `ALIVE_RECHECK_INTERVAL_MS` wait that
 * ends at `deadline`.
 *
 * The deadlines are wall-clock (`Date.now()` plus the interval), so a clock
 * stepped backward after one was set (an NTP correction, a resumed VM) would
 * stretch the wait by the size of the step. Existence is not identity, so for
 * all of that time a pid the OS reissued to another process would keep the
 * shield coasting `busy` or keep recovery suppressed. A wait with more than a
 * whole interval left began after `now`, which a forward-running clock cannot
 * produce, so it reads as expired - the negative-age rule `HostLifecycle`'s
 * cached identity verdict applies (`readIdentityVerdict`). A smaller step,
 * one that leaves `now` after the instant the wait began, still stretches it,
 * but by less than the time already waited, so no wait outlasts two intervals.
 */
function isInsideAliveRecheckWindow(deadline: number, now: number): boolean {
  return now < deadline && deadline - now <= ALIVE_RECHECK_INTERVAL_MS;
}

export interface HostHealthMonitorDeps {
  readonly host: IpcHostLifecycle;
  /** Test seams; production callers pass undefined. */
  readonly intervalMs: number | undefined;
  readonly probe: ((websocketUrl: string) => Promise<boolean>) | undefined;
  readonly readMetadata:
    | ((path: string) => Promise<DesktopLocalHostSnapshot | null>)
    | undefined;
  /**
   * The platform-correct recovery entry point - production callers pass
   * `HostController.recoverIfDown()` wrapped to this monitor's void/throw
   * contract (see `desktop-startup.ts`). No default: `HostController` is a
   * process singleton constructed by the caller, not something this module
   * can stand up itself.
   */
  readonly respawn: () => Promise<void>;
  /**
   * Whether the host lifecycle has suspended automatic starts - production
   * passes `HostController.automaticIntentsSuspended`. Read BEFORE the
   * governor is asked: a suspended controller answers every respawn with
   * `suppressed`, the grant is handed back, and the next tick would ask again,
   * so without this gate a dead `pid.json` left behind a committed `none` (or
   * a host mid-stop under a hold) logs the "auto-respawning" WARN once per
   * tick for as long as it lasts.
   */
  readonly automaticRecoverySuspended: () => boolean;
  /**
   * The single authority for automatic respawns: owns the busy gate and the
   * attempt budget. This monitor asks; it does not decide.
   */
  readonly governor: HostRecoveryGovernor;
  /**
   * Does the published host process still exist? Test seam; production callers
   * pass undefined. Used here only to decide what the USER should see (busy vs
   * unavailable) - the kill decision is the governor's, which checks again
   * itself.
   */
  readonly readLiveness:
    | ((pidMetadataFile: string) => Promise<HostProcessLiveness>)
    | undefined;
  /**
   * The live supervisor's pid when its record's start identity checks out
   * (`HostLifecyclePolicyStore.readIdentifiedSupervisorPid`), or `null`.
   * After a recovery the CLI refused because the host is a person's `traycer
   * host start` in a terminal, the monitor latches this pid and asks for no
   * recovery while it still answers the same.
   */
  readonly readLiveSupervisorPid: () => Promise<number | null>;
  /**
   * Whether the terminal run a hold latched, by its supervisor's pid, may
   * still be running (`HostLifecyclePolicyStore.terminalRunHolds`): ended on
   * a proven absence, another supervisor or none, or that pid provably dead;
   * held while the record cannot be read and the pid may live.
   */
  readonly terminalRunHolds: (heldPid: number) => Promise<boolean>;
  /**
   * Told once a live host has stayed unreachable past `UNREACHABLE_WARN_MS`,
   * with its pid, a new offer id and how long it has been silent, and told
   * `null` when that ends (it answers again, or dies). Production publishes it
   * to the renderer, which offers the person a force restart. The monitor
   * itself still kills nothing.
   */
  readonly onHostUnresponsive: (state: LocalHostUnresponsive | null) => void;
}

export interface HostHealthMonitor {
  dispose(): void;
  /**
   * Whether this offer is still the one out, and the host it was made for -
   * the pid, endpoint and start identity recorded when the offer was made,
   * never whatever is published now - is still the published one and still
   * unanswered on a fresh probe: that host's pid and start identity when so,
   * `null` otherwise. The offer's action asks this before restarting, so a
   * host that answered, or replaced the offered one (even under the same
   * pid), is not restarted from under its work, and the restart carries the
   * answer to the step that stops the host.
   */
  stillUnresponsive(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<RestartTargetHost | null>;
}

/**
 * The host a force-restart offer was made for, recorded when it was made. The
 * offer's action is held to this, not to whatever is published by then.
 */
interface OfferedHost {
  readonly offerId: number;
  readonly pid: number;
  readonly websocketUrl: string;
  // Never null: a host that published no start identity gets no offer, since
  // a replacement reusing its pid and endpoint would be indistinguishable.
  readonly startIdentity: ProcessStartIdentity;
}

// Process-wide, so an offer id never repeats even across monitors (the
// startup path can start a new one after disposing the last).
let lastOfferId = 0;

interface PublishedHealthMetadata {
  readonly snapshot: DesktopLocalHostSnapshot;
  readonly startIdentity: ProcessStartIdentity | null;
}

function isCurrentPublishedSnapshot(
  current: DesktopLocalHostSnapshot,
  published: DesktopLocalHostSnapshot,
): boolean {
  return (
    current.pid === published.pid &&
    current.websocketUrl === published.websocketUrl
  );
}

export function startHostHealthMonitor(
  deps: HostHealthMonitorDeps,
): HostHealthMonitor {
  const probe = deps.probe ?? canReachHostWebsocketUrl;
  const readMetadata = deps.readMetadata ?? readPidMetadata;
  // Production reads the published start identity. Structural test readers
  // supply no identity, so an inconclusive comparison defers to the probe.
  const readPublishedMetadata = async (
    path: string,
  ): Promise<PublishedHealthMetadata | null> => {
    if (deps.readMetadata !== undefined) {
      const snapshot = await readMetadata(path);
      return snapshot === null ? null : { snapshot, startIdentity: null };
    }
    const state = await readPidMetadataState(path);
    return state.kind === "parsed"
      ? { snapshot: state.snapshot, startIdentity: state.startIdentity }
      : null;
  };
  const respawn = deps.respawn;
  const governor = deps.governor;
  const readLiveness = deps.readLiveness ?? readPublishedHostProcessLiveness;
  let consecutiveFailures = 0;
  let recoveryPending = false;
  let ticking = false;
  let disposed = false;
  // Rate-limits the "busy" log to once per stall rather than once per tick, so
  // a long epic open leaves one line instead of dozens.
  let busyLogged = false;
  // The busy holds the once-per-stall line above stood for, counted rather
  // than dropped: the episode's end says how many there were and how long it
  // lasted (`noteBusyEpisodeEnded`).
  let busyHolds = 0;
  // The pid the episode's once-per-stall line named: the end line names the
  // same host, whatever host ended it.
  let busyPid: number | null = null;
  // Same once-per-stall rate limit as `busyLogged`, for the long-stall WARN.
  let longStallLogged = false;
  // Whether `onHostUnresponsive` was last told a state rather than `null`, so
  // the end of a stall is announced once and a healthy host announces nothing.
  let unresponsiveReported = false;
  // The host the force-restart offer out now was made for, or `null` when no
  // offer is out.
  let offeredHost: OfferedHost | null = null;
  // Every busy episode leaves one line when it ends, so a report can tell a
  // 30 s hold from a 30 min one: the once-per-stall INFO says only that it
  // began. It names the host the episode was about and how it ended - the
  // host answered, another host replaced it, it died, or its snapshot was
  // withdrawn (a stop, an uninstall, a respawn in progress) - and carries
  // the holds the once-per-stall line stood for. Called before the episode's
  // clock (`unreachableSince`) is reset; it closes the episode itself, so a
  // second call for the same episode logs nothing.
  const noteBusyEpisodeEnded = (
    outcome: "answered" | "replaced" | "died" | "withdrawn",
    now: number,
  ): void => {
    if (busyLogged) {
      log.info("[host-health] busy episode ended", {
        pid: busyPid,
        outcome,
        busyHolds,
        unreachableForMs:
          unreachableSince === null ? null : now - unreachableSince,
      });
    }
    busyLogged = false;
    busyHolds = 0;
    busyPid = null;
  };
  const clearUnresponsive = (): void => {
    offeredHost = null;
    if (!unresponsiveReported) return;
    unresponsiveReported = false;
    deps.onHostUnresponsive(null);
  };
  // When the endpoint first became unreachable in the CURRENT outage. Reset by
  // any reachable observation, so only a continuously unreachable host reaches
  // the warning threshold.
  let unreachableSince: number | null = null;
  // The host the current outage is about: the published snapshot's pid and
  // endpoint (the two `isCurrentPublishedSnapshot` compares) and the start
  // identity pid.json published for that same host. Another host, even one
  // that reuses the pid and the endpoint, gets its own outage: the clock, the
  // once-per-stall latches and any force-restart offer describe the old one,
  // so they start over. A tick whose pid.json read does not name the
  // snapshot's host (unreadable, mid-write, or another host) learns no
  // identity, and keeps the one already known rather than starting over.
  let outageHost: {
    readonly endpointKey: string;
    readonly startIdentity: ProcessStartIdentity | null;
  } | null = null;
  // Earliest tick that may ask the governor again after an `alive` denial. See
  // ALIVE_RECHECK_INTERVAL_MS: this throttles the ONE path that would otherwise
  // re-probe a demoted-but-living host forever.
  let nextRecoveryAttemptAt = 0;
  // Earliest tick that may re-ask the OS whether a held-busy host still
  // exists. See ALIVE_RECHECK_INTERVAL_MS: the hold is now unbounded in time,
  // so without this the shield would spawn a `ps` (or `tasklist` +
  // `powershell`) every other tick for as long as the stall lasts.
  let nextLivenessCheckAt = 0;
  // The supervisor of a terminal-started run a recovery was refused over
  // (`HostRecoveryNotServiceRunError`), or `null`. While `terminalRunHolds`
  // says that run may still be running, it is present and not this app's: no
  // recovery is asked for - no governor grant, no CLI, no retry ladder. Once
  // it has ended - another supervisor or none named, or its pid provably
  // dead - recovery owns the host again.
  let terminalRunSupervisorPid: number | null = null;
  // Set once a recovery was refused because the host's Scheduled Task is not
  // this account's - another Windows user's, or one whose owner could not be
  // confirmed (`HostRecoveryTaskNotOwnedError`). Nothing this process can do
  // makes it this account's, so no recovery is asked for again
  // - no governor grant, no CLI - until the app is relaunched.
  let recoveryRetiredTaskNotOwned = false;

  const isDisposed = (): boolean => disposed || deps.host.isDisposed;

  /** Whether the terminal run a recovery was refused over still runs. */
  const terminalRunHolds = async (): Promise<boolean> => {
    const held = terminalRunSupervisorPid;
    if (held === null) return false;
    // A read that throws is not evidence the run ended.
    if (await deps.terminalRunHolds(held).catch(() => true)) return true;
    terminalRunSupervisorPid = null;
    log.info("[host-health] terminal host run ended - resuming recovery", {
      supervisorPid: held,
    });
    return false;
  };

  const reloadRecoverySnapshot = async (): Promise<boolean> => {
    const surfaced = await deps.host.reloadSnapshotFromDisk();
    if (isDisposed()) return false;
    if (surfaced === null) {
      recoveryPending = true;
      return false;
    }
    recoveryPending = false;
    log.info(
      "[host-health] recovery converged onto a reachable host snapshot",
      { pid: surfaced.pid },
    );
    return true;
  };

  const attemptRecovery = async (
    metadata: DesktopLocalHostSnapshot,
  ): Promise<void> => {
    if (recoveryRetiredTaskNotOwned) {
      recoveryPending = false;
      return;
    }
    if (deps.automaticRecoverySuspended()) {
      // Nothing may start a host right now, so there is nothing to ask the
      // governor for and nothing to log. Keep recovery ownership: a hold that
      // is released (a refused stop, a cancelled quit) resumes on the next
      // tick, and a quiesced process just keeps answering here, silently.
      recoveryPending = true;
      return;
    }
    // Present, and not ours: the terminal run a recovery was refused over.
    if (await terminalRunHolds()) {
      recoveryPending = true;
      return;
    }
    if (isDisposed()) return;
    // The governor owns both the liveness gate and the budget; it re-reads
    // pid.json itself so this is a real decision point, not a formality.
    const decision = await governor.requestRespawn("health-monitor");
    if (isDisposed()) return;
    if (decision.kind === "denied") {
      if (decision.reason === "alive") {
        log.info(
          "[host-health] endpoint unresponsive but the host process exists - not respawning",
          { pid: metadata.pid },
        );
        // Stay in recovery ownership: the stall will end, and a later tick's
        // reload converges the snapshot back onto the live host. Nothing this
        // monitor does can shorten the wait, so stop asking at tick cadence -
        // the answer is the user's to change.
        recoveryPending = true;
        nextRecoveryAttemptAt = Date.now() + ALIVE_RECHECK_INTERVAL_MS;
        return;
      }
      if (decision.reason === "backoff") {
        log.info("[host-health] respawn deferred by backoff", {
          pid: metadata.pid,
          retryInMs: decision.retryInMs,
        });
        recoveryPending = true;
        return;
      }
      log.warn(
        "[host-health] endpoint down but auto-respawn budget exhausted - leaving recovery to the renderer",
        { pid: metadata.pid },
      );
      return;
    }
    // The prior reload demoted the lifecycle snapshot. Retain ownership
    // through this attempt (including a generic failure) until a subsequent
    // reload proves that a host is actually published again.
    recoveryPending = true;
    log.warn(
      "[host-health] endpoint down with live pid metadata - auto-respawning",
      { pid: metadata.pid },
    );
    await respawn();
    if (isDisposed()) return;
    await reloadRecoverySnapshot();
  };

  /**
   * Decides what an unreachable endpoint MEANS, before anything is demoted or
   * restarted. Returns true when the tick should stop here because the host
   * process is alive and merely unresponsive.
   */
  const isBusyRatherThanDown = async (
    snapshot: DesktopLocalHostSnapshot,
    startIdentity: ProcessStartIdentity | null,
    now: number,
  ): Promise<boolean> => {
    const unreachableForMs =
      unreachableSince === null ? 0 : now - unreachableSince;
    // Check each confirmed failure promptly since a short stall may be
    // a death. After the warning threshold, limit costly liveness probes
    // while the PID still exists.
    const longStall = unreachableForMs >= UNREACHABLE_WARN_MS;
    if (
      longStall &&
      isInsideAliveRecheckWindow(nextLivenessCheckAt, now) &&
      probeProcessExistenceWithoutSpawn(snapshot.pid) === "exists"
    ) {
      return true;
    }
    const liveness = await readLiveness(deps.host.pidMetadataFile);
    if (isDisposed()) return false;
    if (liveness === "dead") {
      nextLivenessCheckAt = 0;
      // The process is gone - or its pid was recycled onto something else -
      // so fall through to the existing dead-host handling.
      noteBusyEpisodeEnded("died", Date.now());
      longStallLogged = false;
      clearUnresponsive();
      return false;
    }
    if (longStall) {
      nextLivenessCheckAt = now + ALIVE_RECHECK_INTERVAL_MS;
    }
    if (longStall && !longStallLogged) {
      // Warn once per long stall and keep holding the snapshot. Inconclusive
      // liveness checks also take this path.
      longStallLogged = true;
      log.warn(
        "[host-health] host process alive but unreachable for a long time - holding it busy, not dead",
        { pid: snapshot.pid, unreachableForMs },
      );
      // The hold stays; what changes is that the person is told, and offered
      // the force restart that only they may choose. The offer records the
      // host it is about, so its action can reach only that host - which
      // takes a start identity. Without one the person is told, and offered
      // nothing.
      let offerId: number | null = null;
      if (startIdentity !== null) {
        lastOfferId += 1;
        offerId = lastOfferId;
        offeredHost = {
          offerId,
          pid: snapshot.pid,
          websocketUrl: snapshot.websocketUrl,
          startIdentity,
        };
      }
      unresponsiveReported = true;
      deps.onHostUnresponsive({
        pid: snapshot.pid,
        offerId,
        unreachableForMs,
      });
    }
    busyHolds += 1;
    if (!busyLogged) {
      busyLogged = true;
      busyPid = snapshot.pid;
      log.info(
        "[host-health] endpoint unresponsive but the host process exists - busy, holding the snapshot",
        { pid: snapshot.pid },
      );
    }
    return true;
  };

  const tick = async (): Promise<void> => {
    // A tick that outlives its interval (slow probe + slow respawn) must
    // not stack a second concurrent tick on top.
    if (ticking || disposed || deps.host.isDisposed) return;
    ticking = true;
    try {
      const snapshot = deps.host.getSnapshot();
      if (snapshot === null) {
        // No host is published, so an offer to force-restart one describes
        // nothing - whatever took the snapshot away (a stop, an uninstall, a
        // respawn in progress). The next published host starts a new outage,
        // even one that comes back under the same pid.
        noteBusyEpisodeEnded("withdrawn", Date.now());
        outageHost = null;
        clearUnresponsive();
        // A deferred recovery intentionally demotes the snapshot before the
        // foreign lock holder finishes. Keep ownership across that null
        // state; otherwise every later tick returns here and the dead host
        // is never retried.
        if (!recoveryPending) {
          consecutiveFailures = 0;
          unreachableSince = null;
          // A running host may never rewrite pid.json after a missed watcher
          // event. Recheck at tick cadence without taking over recovery.
          const surfaced = await deps.host.reloadSnapshotFromDisk();
          if (surfaced !== null) {
            // A discovery, not proof of a lost watcher edge: a superseded
            // reload, a late watcher event or a respawn's null snapshot also
            // land here. Debug-only, an upper bound on lost edges in field logs.
            log.debug(
              "[host-health] null-snapshot backstop found a host on disk",
              { pid: surfaced.pid },
            );
          }
          return;
        }
        const metadata = await readMetadata(deps.host.pidMetadataFile);
        if (isDisposed()) return;
        if (metadata === null) {
          recoveryPending = false;
          return;
        }
        // Throttled only after an `alive` denial (see
        // ALIVE_RECHECK_INTERVAL_MS), and only while the process that denial
        // was about still exists. Lock-deferred and failed respawns leave
        // this at 0 and so still retry on the next tick.
        if (
          isInsideAliveRecheckWindow(nextRecoveryAttemptAt, Date.now()) &&
          probeProcessExistenceWithoutSpawn(metadata.pid) === "exists"
        ) {
          return;
        }
        await attemptRecovery(metadata);
        return;
      }
      const published = await readPublishedMetadata(deps.host.pidMetadataFile);
      if (isDisposed()) return;
      const endpointKey = `${String(snapshot.pid)} ${snapshot.websocketUrl}`;
      const sameEndpoint = outageHost?.endpointKey === endpointKey;
      const startIdentity =
        published !== null &&
        isCurrentPublishedSnapshot(snapshot, published.snapshot)
          ? published.startIdentity
          : sameEndpoint
            ? (outageHost?.startIdentity ?? null)
            : null;
      if (!sameEndpoint || outageHost?.startIdentity !== startIdentity) {
        outageHost = { endpointKey, startIdentity };
        consecutiveFailures = 0;
        // Another host (or this one on a new endpoint) is published: an
        // episode about the old one ended here, not when the new one answers.
        noteBusyEpisodeEnded("replaced", Date.now());
        unreachableSince = null;
        longStallLogged = false;
        nextLivenessCheckAt = 0;
        clearUnresponsive();
      }
      if (
        published !== null &&
        isCurrentPublishedSnapshot(snapshot, published.snapshot) &&
        (await isPublishedHostEndpointReachable(
          published.snapshot.websocketUrl,
          published.snapshot.pid,
          published.startIdentity,
          probe,
        ))
      ) {
        consecutiveFailures = 0;
        noteBusyEpisodeEnded("answered", Date.now());
        longStallLogged = false;
        clearUnresponsive();
        unreachableSince = null;
        // Prompt the lifecycle to recheck a stale busy verdict. It skips the
        // read if already available.
        deps.host.noteEndpointAnswered();
        // A new outage needs fresh recovery and liveness decisions.
        nextRecoveryAttemptAt = 0;
        nextLivenessCheckAt = 0;
        governor.noteHealthy();
        return;
      }
      // Re-check after every await: dispose() landing during a slow probe
      // or metadata read (app quit) must not let this in-flight tick spawn
      // a host the app is tearing down.
      if (isDisposed()) return;
      governor.noteUnhealthy();
      const now = Date.now();
      if (unreachableSince === null) unreachableSince = now;
      consecutiveFailures += 1;
      if (consecutiveFailures < CONFIRMED_DOWN_AFTER_FAILURES) return;
      consecutiveFailures = 0;

      // Is it dead, or just blocked? Asked BEFORE the reload below, because
      // that reload demotes the snapshot and a busy host must not cost the
      // user their session for the duration of an epic open.
      //
      // Only when pid.json still names THIS host. The liveness answer is about
      // whatever pid.json currently holds, so when disk names a DIFFERENT host
      // - a supervisor respawned it on a new port and the watcher edge was
      // coalesced away, the case the reload below exists for - "alive" is about
      // the replacement. Holding the old snapshot busy could leave the renderer
      // on a dead endpoint until another update.
      if (
        published !== null &&
        isCurrentPublishedSnapshot(snapshot, published.snapshot) &&
        (await isBusyRatherThanDown(snapshot, published.startIdentity, now))
      ) {
        return;
      }
      if (isDisposed()) return;
      // No longer holding this host busy - it died, or disk names another - so
      // a force-restart offer made about it no longer describes anything.
      clearUnresponsive();

      // Reload FIRST, then decide. The advertised endpoint is dead, but the
      // disk may already name a healthy replacement (launchd/systemd respawned
      // the host on a new port and the watcher edge was missed) - converge on
      // it instead of restarting a host that is actually alive.
      const surfaced = await deps.host.reloadSnapshotFromDisk();
      if (isDisposed()) return;
      if (surfaced !== null) {
        log.info(
          "[host-health] stale snapshot converged onto a reachable host - no respawn needed",
          { pid: surfaced.pid },
        );
        noteBusyEpisodeEnded(
          surfaced.pid === busyPid ? "answered" : "replaced",
          Date.now(),
        );
        unreachableSince = null;
        // Convergence ends the current stall just as a direct reachable probe
        // does, so the once-per-stall log latches and the liveness-read
        // throttle reset with it. Without this, a host that answers exactly
        // one probe (this reload's) and then stalls again would serve its next
        // long stall silently - the WARN latched by the previous outage never
        // cleared.
        longStallLogged = false;
        clearUnresponsive();
        nextLivenessCheckAt = 0;
        // One reachable observation starts the sustained-health clock; it does
        // not by itself forgive the attempt budget. A freshly spawned host
        // answers exactly one probe before stalling again, and treating that as
        // recovery is what let the original loop re-arm itself forever.
        governor.noteHealthy();
        return;
      }

      // Endpoint dead and the reload demoted the snapshot. Read the pid
      // metadata AFTER the reload so the respawn decision reflects the current
      // disk, not a stale pre-reload read: a host stopped in the window
      // (`traycer host stop`, uninstall) unlinks pid.json, and resurrecting it
      // off a stale "still present" read would fight the user.
      const metadata = await readMetadata(deps.host.pidMetadataFile);
      if (isDisposed()) return;
      if (metadata === null) {
        log.info(
          "[host-health] endpoint down and pid metadata gone - treating as a deliberate stop",
        );
        return;
      }
      await attemptRecovery(metadata);
    } catch (err) {
      if (err instanceof HostRecoveryDeferredError) {
        // Another Traycer process held the lock, so the host was never
        // touched: hand the grant back rather than spending budget on a
        // restart that did not happen.
        governor.releaseGrant();
        recoveryPending = true;
        return;
      }
      if (err instanceof HostRecoveryTaskNotOwnedError) {
        // Refused before anything was touched: the grant goes back, and
        // recovery retires for this process (see the flag).
        governor.releaseGrant();
        recoveryPending = false;
        recoveryRetiredTaskNotOwned = true;
        log.info(
          "[host-health] the host's Scheduled Task is not confirmed as this account's - automatic recovery retired until relaunch",
        );
        return;
      }
      if (err instanceof HostRecoveryNotServiceRunError) {
        // Refused before anything was touched, so the grant goes back as for
        // a lock deferral. The hold is keyed on the supervisor running now;
        // with none identified (it ended in between, or its record carries
        // no start identity - which the CLI's refusal also needs) there is
        // nothing to hold on, and the next recovery asks again.
        governor.releaseGrant();
        recoveryPending = true;
        terminalRunSupervisorPid = await deps
          .readLiveSupervisorPid()
          .catch(() => null);
        log.info(
          "[host-health] host started in a terminal - leaving it alone until it ends",
          { supervisorPid: terminalRunSupervisorPid },
        );
        return;
      }
      // A failed respawn already surfaced through the lifecycle's error
      // event; the monitor only logs and keeps watching.
      log.warn("[host-health] auto-recovery attempt failed", err);
    } finally {
      ticking = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, deps.intervalMs ?? HEALTH_POLL_INTERVAL_MS);
  // The watchdog must never be what keeps the Electron main process alive.
  timer.unref();

  return {
    dispose: () => {
      disposed = true;
      clearInterval(timer);
    },
    stillUnresponsive: async (offer) => {
      // Held to the host recorded when the offer was made, never to the one
      // published now: a host that replaced it before the click, even under
      // the same pid and not answering yet, has had no busy window of its own.
      const offered = offeredHost;
      if (
        offered === null ||
        offered.offerId !== offer.offerId ||
        offered.pid !== offer.pid
      ) {
        return null;
      }
      // Whether the offer is still out and the offered host is the one
      // published right now, in the snapshot and on disk alike. Asked on both
      // sides of the probe: a host swapped in while the probe was out must
      // not inherit the verdict the probe reached about the offered one.
      const offeredIsStillPublished = async (): Promise<boolean> => {
        if (isDisposed() || offeredHost !== offered) return false;
        const snapshot = deps.host.getSnapshot();
        if (
          snapshot === null ||
          snapshot.pid !== offered.pid ||
          snapshot.websocketUrl !== offered.websocketUrl
        ) {
          return false;
        }
        const published = await readPublishedMetadata(
          deps.host.pidMetadataFile,
        );
        return (
          !isDisposed() &&
          offeredHost === offered &&
          published !== null &&
          isCurrentPublishedSnapshot(snapshot, published.snapshot) &&
          // A published host with no identity matches no offer: it could be
          // a replacement on the offered pid and endpoint.
          published.startIdentity !== null &&
          published.startIdentity === offered.startIdentity
        );
      };
      if (!(await offeredIsStillPublished())) return null;
      const answered = await isPublishedHostEndpointReachable(
        offered.websocketUrl,
        offered.pid,
        offered.startIdentity,
        probe,
      );
      if (answered || !(await offeredIsStillPublished())) return null;
      return { pid: offered.pid, startIdentity: offered.startIdentity };
    },
  };
}
