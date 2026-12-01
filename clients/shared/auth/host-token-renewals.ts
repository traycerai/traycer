/**
 * Renews the host-only tokens of hosts with an open connection ahead of their
 * `exp`, so a host never closes a healthy connection for expiry.
 *
 * A host-only token ends on its own clock, not the sign-in's: renewing it
 * only when the sign-in rotates leaves it to expire on an open connection,
 * which the host then closes. Each open host's token is due
 * `DEFAULT_REFRESH_LEAD_MS` before its end, and is renewed then through the
 * same single-flight `obtain` every other ask uses. The source writes it and
 * announces the change, and each open connection's owner pushes it in place;
 * nothing here touches a connection.
 *
 * The due time is the wall-clock `exp` minus the lead, read afresh on every
 * change, so an unrelated change never pushes it back. A host is tried again
 * no sooner than `DEFAULT_REFRESH_MIN_DELAY_MS` after its own last attempt.
 * A token already past its end is left to the reactive recovery: the host has
 * closed its connections, so a renewal here would only retry forever.
 */
import {
  liveRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "../host-transport/remote/active-remote-sessions";
import type { HostTokenSource } from "./host-token-source";
import {
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
} from "./token-refresh-scheduler";

/** `setTimeout` coerces a longer delay to 32 bits and fires at once. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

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
  // Per person and host id, when its last renewal was asked for.
  const attemptedAt = new Map<string, number>();
  const keyOf = (userId: string, hostId: string): string =>
    `${userId}\u0000${hostId}`;
  // Each open host with a live held token, and when it may next be renewed:
  // its due time, held back by the floor after its own last attempt.
  const renewableAt = (userId: string, now: number): Map<string, number> => {
    const hostIds = [...liveRemoteSessionHostIds(userId)];
    const localHostId = deps.localHostId();
    if (localHostId !== null) hostIds.push(localHostId);
    const at = new Map<string, number>();
    for (const hostId of hostIds) {
      const end = tokens.current(userId, hostId)?.expiresAtMs ?? null;
      if (end === null || end <= now) continue;
      const attempted = attemptedAt.get(keyOf(userId, hostId));
      at.set(
        hostId,
        Math.max(
          end - DEFAULT_REFRESH_LEAD_MS,
          attempted === undefined
            ? -Infinity
            : attempted + DEFAULT_REFRESH_MIN_DELAY_MS,
        ),
      );
    }
    return at;
  };
  let cancelTimer: (() => void) | null = null;
  let stopped = false;
  const arm = (): void => {
    cancelTimer?.();
    cancelTimer = null;
    const userId = deps.userId();
    if (stopped || userId === null) return;
    const now = Date.now();
    const next = Math.min(...renewableAt(userId, now).values());
    if (next === Infinity) return;
    const handle = setTimeout(
      renewDue,
      Math.min(Math.max(next - now, 0), MAX_TIMER_DELAY_MS),
    );
    cancelTimer = () => {
      clearTimeout(handle);
    };
  };
  const renewDue = (): void => {
    cancelTimer = null;
    const userId = deps.userId();
    if (stopped || userId === null) return;
    const now = Date.now();
    const due = Array.from(renewableAt(userId, now))
      .filter(([, at]) => at <= now)
      .map(([hostId]) => hostId);
    for (const hostId of due) attemptedAt.set(keyOf(userId, hostId), now);
    // No owner: a renewal is for the person and host id, and joins any mint
    // already running for the pair. A renewed token re-arms through its
    // change; a failed one through the floor set above.
    void Promise.allSettled(
      due.map((hostId) =>
        tokens.obtain(userId, hostId, true, { signal: null, owner: null }),
      ),
    ).then(arm);
    arm();
  };
  const stops = [
    tokens.subscribe(arm),
    deps.onAuthChanged(arm),
    deps.onLocalHostChanged(arm),
    subscribeRemoteSessionReadiness(arm),
    // A sleep froze the timer, not the wall clock: what fell due meanwhile
    // is renewed at once.
    deps.onSystemResumed(arm),
  ];
  arm();
  return () => {
    stopped = true;
    for (const stop of stops) stop();
    cancelTimer?.();
    cancelTimer = null;
  };
}
