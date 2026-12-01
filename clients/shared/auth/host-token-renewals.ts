/**
 * Renews the host-only tokens of hosts with an open connection ahead of their
 * `exp`, so a host never closes a healthy connection for expiry.
 *
 * A host-only token ends on its own clock, not the sign-in's: renewing it
 * only when the sign-in rotates leaves it to expire on an open connection,
 * which the host then closes. This arms off the earliest held token among the
 * open hosts and, `DEFAULT_REFRESH_LEAD_MS` before its end, asks the source
 * for a fresh one through the same single-flight `obtain` every other ask
 * uses. The source writes it and announces the change, and each open
 * connection's owner pushes it in place; nothing here touches a connection.
 *
 * A token already past its end is left to the reactive recovery: the host has
 * closed its connections, so a renewal here would only retry forever.
 */
import {
  liveRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "../host-transport/remote/active-remote-sessions";
import type { HostTokenSource } from "./host-token-source";
import {
  createExpiryRefreshScheduler,
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
} from "./token-refresh-scheduler";

export interface HostTokenRenewalDeps {
  readonly tokens: HostTokenSource;
  /** The signed-in person, or `null` (nothing is renewed). */
  readonly userId: () => string | null;
  /** This computer's host, or `null`. Every relay session is open too. */
  readonly localHostId: () => string | null;
  readonly onAuthChanged: (listener: () => void) => () => void;
  readonly onLocalHostChanged: (listener: () => void) => () => void;
  readonly onSystemResumed: (listener: () => void) => () => void;
}

/** Starts renewing; returns the stop. Every change of who or what is open re-arms. */
export function startHostTokenRenewals(deps: HostTokenRenewalDeps): () => void {
  const { tokens } = deps;
  // Each open host's live held token's end: one already past it is not ours.
  const liveEnds = (userId: string): Map<string, number> => {
    const hostIds = [...liveRemoteSessionHostIds(userId)];
    const localHostId = deps.localHostId();
    if (localHostId !== null) hostIds.push(localHostId);
    const now = Date.now();
    const ends = new Map<string, number>();
    for (const hostId of hostIds) {
      const end = tokens.current(userId, hostId)?.expiresAtMs ?? null;
      if (end !== null && end > now) ends.set(hostId, end);
    }
    return ends;
  };
  const renewals = createExpiryRefreshScheduler({
    expiryMs: () => {
      const userId = deps.userId();
      if (userId === null) return null;
      const ends = Array.from(liveEnds(userId).values());
      return ends.length === 0 ? null : Math.min(...ends);
    },
    refresh: async () => {
      const userId = deps.userId();
      if (userId === null) return;
      const now = Date.now();
      const due = Array.from(liveEnds(userId))
        .filter(([, end]) => end - now <= DEFAULT_REFRESH_LEAD_MS)
        .map(([hostId]) => hostId);
      // No owner: a renewal is for the person and host id, and joins any
      // mint already running for the pair.
      await Promise.allSettled(
        due.map((hostId) =>
          tokens.obtain(userId, hostId, true, { signal: null, owner: null }),
        ),
      );
    },
    now: Date.now,
    setTimer: (handler, ms) => setTimeout(handler, ms),
    clearTimer: (handle) => {
      clearTimeout(handle);
    },
    leadMs: DEFAULT_REFRESH_LEAD_MS,
    minDelayMs: DEFAULT_REFRESH_MIN_DELAY_MS,
    onDiagnostic: null,
  });
  const rearm = (): void => {
    renewals.start();
  };
  const stops = [
    tokens.subscribe(rearm),
    deps.onAuthChanged(rearm),
    deps.onLocalHostChanged(rearm),
    subscribeRemoteSessionReadiness(rearm),
    deps.onSystemResumed(() => {
      renewals.notifyResumed();
    }),
  ];
  renewals.start();
  return () => {
    for (const stop of stops) stop();
    renewals.stop();
  };
}
