/**
 * Renews the host-only tokens of hosts with an open connection ahead of their
 * `exp`, so a host never closes a healthy connection for expiry.
 *
 * A host-only token ends on its own clock, not the sign-in's: renewing it
 * only when the sign-in rotates leaves it to expire on an open connection,
 * which the host then closes. Each open host's token is due
 * `DEFAULT_REFRESH_LEAD_MS` before its end, and is renewed then through the
 * same single-flight `obtain` every other ask uses, unless the sign-in ends
 * with it: then the sign-in's own rotation renews it. The source writes it and
 * announces the change, and each open connection's owner pushes it in place;
 * nothing here touches a connection.
 *
 * The due time is the wall-clock `exp` minus the lead, read afresh on every
 * change, so an unrelated change never pushes back a host the sign-in
 * outlives; one held back for the sign-in is due a floor after each look,
 * until the sign-in moves. A host is tried again
 * no sooner than `DEFAULT_REFRESH_MIN_DELAY_MS` after its own last attempt,
 * counted by a timer (elapsed time), so a wall clock set back does not
 * stretch it, and for as long as the token's end has not moved, whatever
 * bearer authn answered.
 * A token already past its end is left to the reactive recovery: the host has
 * closed its connections, so a renewal here would only retry forever.
 */
import {
  liveRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "../host-transport/remote/active-remote-sessions";
import {
  signInOutlivesHostToken,
  type HostTokenSource,
} from "./host-token-source";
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
  // Per person and host id, after an attempt: the end of the token it was to
  // replace, and the cancel of its cooldown. A host cools while its held
  // token, whatever its bearer, ends no later: authn may answer a new bearer
  // with the same end (capped by the sign-in's), which is no renewal. One
  // that ends later is due by its own end.
  const cooling = new Map<
    string,
    { readonly end: number; readonly cancel: () => void }
  >();
  const keyOf = (userId: string, hostId: string): string =>
    `${userId}\u0000${hostId}`;
  // Each open host with a live held token that is not cooling down, and its
  // due time. A held token the sign-in does not outlive
  // ({@link signInOutlivesHostToken}) is renewed by the rotation's renewal,
  // once, with the next sign-in: due meanwhile, it is looked at again a floor
  // later, and no attempt is made, so nothing cools.
  const renewableAt = (userId: string, now: number): Map<string, number> => {
    const hostIds = [...liveRemoteSessionHostIds(userId, "host-token-renewal")];
    const localHostId = deps.localHostId();
    if (localHostId !== null) hostIds.push(localHostId);
    const at = new Map<string, number>();
    let signInEndsAt: number | null | undefined;
    for (const hostId of hostIds) {
      const held = tokens.current(userId, hostId);
      if (
        held === null ||
        held.expiresAtMs <= now ||
        held.expiresAtMs <= (cooling.get(keyOf(userId, hostId))?.end ?? -1)
      )
        continue;
      const due = held.expiresAtMs - DEFAULT_REFRESH_LEAD_MS;
      // Both branches below pick the same time outside the minimum
      // delay. Ask main only if its answer can change a due time, once
      // for this calculation, including when the answer is null.
      if (due >= now + DEFAULT_REFRESH_MIN_DELAY_MS) {
        at.set(hostId, due);
        continue;
      }
      if (signInEndsAt === undefined)
        signInEndsAt = tokens.signInEndsAt(userId);
      at.set(
        hostId,
        signInOutlivesHostToken(
          signInEndsAt,
          held,
          DEFAULT_REFRESH_MIN_DELAY_MS,
        )
          ? due
          : Math.max(due, now + DEFAULT_REFRESH_MIN_DELAY_MS),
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
    for (const hostId of due) {
      const key = keyOf(userId, hostId);
      const end = tokens.current(userId, hostId)?.expiresAtMs;
      if (end === undefined) continue;
      cooling.get(key)?.cancel();
      const handle = setTimeout(() => {
        cooling.delete(key);
        arm();
      }, DEFAULT_REFRESH_MIN_DELAY_MS);
      cooling.set(key, {
        end,
        cancel: () => {
          clearTimeout(handle);
        },
      });
    }
    // No owner: a renewal is for the person and host id, and joins any mint
    // already running for the pair. A renewed token re-arms through its
    // change; a failed one when its cooldown ends.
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
    for (const { cancel } of cooling.values()) cancel();
    cooling.clear();
  };
}
