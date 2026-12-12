/**
 * Which edge reported that a host became available again, and so how much of
 * what the client cached for that host a recovery sweep re-asks.
 *
 * - `"reconnect"`: a session opened again after it dropped, or a remote
 *   session reached a ready boundary. The host may have restarted while the
 *   connection was down, so a read that already settled may describe a
 *   process that is gone.
 * - `"unrelated-stream-reconnect"`: a reconnect on a stream that carries
 *   no task context updates. Only presentation answers with independent
 *   evidence of an uninterrupted unary session may stand.
 * - `"stall"`: the socket survived. The host answered a ping late (its event
 *   loop stalled), or answered a wake probe after the device slept. The same
 *   process is on the other end, so what it already answered still stands,
 *   and only the reads that failed during the gap are stranded.
 *
 * No kind re-issues a read whose current attempt is still in flight and
 * has not failed. That rule, and what each kind re-asks, live in gui-app's
 * `createHostQueryInvalidator`.
 */
export type AvailabilityRecoveryKind =
  | "reconnect"
  | "unrelated-stream-reconnect"
  | "stall";

/**
 * The widest report wins, including when deferred by either cooldown. `held` is
 * `null` while nothing is held yet.
 */
export function mergeAvailabilityRecoveryKinds(
  held: AvailabilityRecoveryKind | null,
  next: AvailabilityRecoveryKind,
): AvailabilityRecoveryKind {
  if (held === "reconnect" || next === "reconnect") return "reconnect";
  if (held === "unrelated-stream-reconnect") return held;
  return next;
}
