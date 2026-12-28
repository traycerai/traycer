import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { RemoteSessionEvidence } from "@traycer/protocol/host-transport/remote/session";
import { RESTART_INTENT_EPISODE_MS } from "../../host-selection/selection-authority-engine";
import type { TransportEvidenceReporter } from "../../host-selection/transport-evidence";
import type { HostDoorObserver } from "../host-door-state";
import type { TimerHandle } from "../timer-handle";
import {
  liveRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "./active-remote-sessions";

/**
 * The evidence sink for sessions to the server pool. The pool is not a host
 * the authority may choose and holds no lease there, so no dial evidence
 * leaves here. What does - a pool session opening or closing, and a drain the
 * pool announced - goes on to the window's selection reporter once one is
 * bound ({@link bindReporter}): it is what the authority derives the serving
 * peer from.
 *
 * Whether the pool is reachable is read from the session cache, as for any
 * remote session (`hasReadyRemoteSession`). What this adds is the one fact
 * that cache cannot hold: a drain the pool ANNOUNCED. A pool instance going
 * away on purpose sends `HOST_RESTARTING` with a restart intent before its
 * socket closes; the session reports the intent first and the loss second,
 * and this turns the intent into a bounded hold, so the loss that follows
 * reads as a restart rather than an outage.
 *
 * The hold follows the authority's episode rule for a host's tombstone: the
 * FIRST receipt of a tombstone opens one fixed episode of
 * {@link RESTART_INTENT_EPISODE_MS}, a repeat of the same tombstone never
 * extends it, and the peer's own `expiresAt` is its clock, so it is not read.
 * A session that opens again ends the hold early.
 *
 * It also keeps the pool's refusal of THIS APP's version ({@link versionDoor}),
 * which the authority never hears: the pool is not a host it may choose, so
 * nothing there can turn the refusal into "update this app".
 */
export class PoolSessionPresence implements RemoteSessionEvidence<"pool-direct"> {
  private readonly now: () => number;
  private readonly holds = new Map<
    string,
    { readonly until: number; readonly timer: TimerHandle }
  >();
  private readonly seenTombstoneIds = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private reporter: TransportEvidenceReporter | null = null;
  /** Pool host id to the user whose session the pool refused. */
  private readonly versionRefusals = new Map<string, string>();
  private stopWatchingSessions: (() => void) | null = null;

  constructor(now: () => number) {
    this.now = now;
  }

  /**
   * Forwards pool session evidence to `reporter`, replacing any earlier one.
   * The window's composition root binds its relay, whose lifetime is the
   * session cache's, so a pooled pool session keeps reporting across a
   * runtime remount.
   */
  bindReporter(reporter: TransportEvidenceReporter): void {
    this.reporter = reporter;
  }

  /** Whether `hostId`'s pool announced a drain whose hold has not lapsed. */
  isRestartExpected(hostId: string): boolean {
    const hold = this.holds.get(hostId);
    return hold !== undefined && this.now() < hold.until;
  }

  /** Whether `hostId`'s pool refused this app's version and has not admitted it since. */
  refusesAppVersion(hostId: string): boolean {
    return this.versionRefusals.has(hostId);
  }

  /**
   * The door a pool session to `hostId` for `userId` reports its `open`
   * answers to. A refusal is kept only when the pool names this app as the
   * side to update; one that names the pool, or any other fatal, keeps
   * nothing, so it reads as today's unreachable pool.
   *
   * Kept until the pool admits this app, or until no current session to the
   * pool remains for that user: sign-out, an account change and the session's
   * teardown all retire it. A session rebuilt after the fatal keeps it, so
   * the card does not flicker while the next dial is answered.
   */
  versionDoor(hostId: string, userId: string): HostDoorObserver {
    return {
      refused: (details) => {
        if (!namesThisAppOutdated(details)) {
          return;
        }
        this.versionRefusals.set(hostId, userId);
        this.watchSessions();
        this.notify();
      },
      admitted: () => {
        this.forgetVersionRefusal(hostId);
        return () => {};
      },
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  sessionEstablished(hostId: string, sessionId: string): void {
    this.endHold(hostId);
    this.reporter?.sessionEstablished(
      hostId,
      sessionId,
      "pool-direct",
      undefined,
    );
  }

  sessionLost(hostId: string, sessionId: string): void {
    // The loss reaches readers through the session cache's readiness edge; a
    // hold, if one is open, already covers it.
    this.reporter?.sessionLost(hostId, sessionId, "pool-direct");
  }

  reportDialSuccess(hostId: string): void {
    this.endHold(hostId);
  }

  reportDialRefusal(): void {
    // A refused redial does not end an announced drain: the episode bound
    // does.
  }

  reportDialHostAbsent(): void {
    // A refusal like any other here: the episode bound ends a drain.
  }

  reportHostAbsenceEnded(): void {
    // Nothing here acted on the absence.
  }

  reportDialIndeterminate(): void {
    // Says nothing about the pool.
  }

  reportFinalStop(): void {
    // Direct pool sessions do not advertise the computer final-stop capability.
  }

  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void {
    this.reporter?.reportRestartIntent(hostId, tombstoneId, expiresAt);
    const seen = this.seenTombstoneIds.get(hostId) ?? new Set<string>();
    if (seen.has(tombstoneId)) {
      return;
    }
    seen.add(tombstoneId);
    this.seenTombstoneIds.set(hostId, seen);
    this.clearHoldTimer(hostId);
    const timer = setTimeout(() => {
      this.holds.delete(hostId);
      this.notify();
    }, RESTART_INTENT_EPISODE_MS);
    this.holds.set(hostId, {
      until: this.now() + RESTART_INTENT_EPISODE_MS,
      timer,
    });
    this.notify();
  }

  private watchSessions(): void {
    if (this.stopWatchingSessions !== null) {
      return;
    }
    this.stopWatchingSessions = subscribeRemoteSessionReadiness(() => {
      for (const [hostId, userId] of [...this.versionRefusals]) {
        if (!liveRemoteSessionHostIds(userId, "presence").includes(hostId)) {
          this.forgetVersionRefusal(hostId);
        }
      }
    });
  }

  private forgetVersionRefusal(hostId: string): void {
    if (!this.versionRefusals.delete(hostId)) {
      return;
    }
    if (this.versionRefusals.size === 0) {
      this.stopWatchingSessions?.();
      this.stopWatchingSessions = null;
    }
    this.notify();
  }

  private endHold(hostId: string): void {
    if (!this.holds.has(hostId)) {
      return;
    }
    this.clearHoldTimer(hostId);
    this.holds.delete(hostId);
    this.notify();
  }

  private clearHoldTimer(hostId: string): void {
    const hold = this.holds.get(hostId);
    if (hold !== undefined) {
      clearTimeout(hold.timer);
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function namesThisAppOutdated(details: FatalErrorDetails): boolean {
  return (
    details.code === "INCOMPATIBLE" &&
    details.upgradeGuidance?.clientShouldUpgrade === true
  );
}

/** The app's one pool evidence sink. */
export const poolSessionPresence = new PoolSessionPresence(() => Date.now());
