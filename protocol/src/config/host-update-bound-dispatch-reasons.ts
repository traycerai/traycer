import { baseDispatchAckReason } from "./host-update-ack-reason";

/**
 * The reason vocabularies of the two BOUND update dispatches,
 * `host.update.activate` and `host.update.continue` — **one tuple per wire
 * field**, because a single list keyed by "who minted it" cannot be
 * partitioned by any consumer's arm.
 *
 * The bound response has two arms that carry a `reason`, and their domains are
 * not the same set and not even the same KIND of set: `cli-failed.reason` is
 * closed and host-minted, while `dispatch-indeterminate.reason` is open,
 * because one of its producers GENERATES values. A consumer must know which
 * field it is reading before it can know whether an exhaustive branch over the
 * values is honest.
 *
 * Nothing here validates a wire value. Both `reason` fields are
 * `z.string().min(1)` (`../host/maintenance/schemas.ts`) and the ACK's is a
 * kebab PATTERN, not an enum (`./host-update-ack.ts`) — all deliberately open,
 * so a host can always report a reason a client predates. These tuples exist so
 * the host, the CLI and the renderer name the same values, so a consumer that
 * CAN close a branch does, and so one that cannot is told here rather than
 * discovering it in production.
 *
 * Dependency-free apart from the sibling ACK-grammar leaf: no zod, no `node:*`.
 * The renderer imports this module directly, the same way it imports
 * `./log-level`.
 */

/**
 * Every literal a producer puts on `dispatch-indeterminate.reason` **by name**.
 *
 * # THIS FIELD IS OPEN. A `default`-less switch over this tuple is a lie.
 *
 * `refusedAckReason` prefixes the lowercased CLI error code with `refused-`
 * and replaces characters outside [a-z0-9-] with hyphens. Non-CliError
 * values and results over 64 characters yield `refused-unexpected`.
 * For dispatch-indeterminate, `projectDispatchDecisionForPeer` forwards
 * the reason verbatim. Generated and named reasons can carry the closure
 * suffix. See {@link narrowKnownIndeterminateDispatchReason}.
 *
 * So a consumer needs THREE branches, not two: a known reason, the recognised
 * generated family ({@link isGeneratedCliErrorRefusal}), and a genuine
 * fallback that renders the raw string. `refused-install-changed` is an
 * instance of the second and is deliberately absent below — no producer mints
 * that literal, and listing it would misrepresent a generated value as an
 * enumerated one.
 *
 * # Two facts a reader will otherwise "fix"
 *
 * `refused-unverifiable` is ONE STRING WITH TWO MEANINGS. The host mints it
 * when the record cannot be decoded at all; the CLI mints it at three CONSENT
 * failures in `selectBoundResume`: a claim-less activation park; a claim-less
 * park that is not an upgrade over the live install; or a claimed work park
 * without downgrade consent whose target is neither a strict upgrade nor a
 * valid release replacing an incomparable installed version. The CLI's
 * undecodable case is `record-fail-closed`, not this one.
 *
 * `nothing-to-do` belongs to install. Bound intents reach `selectBoundResume`
 * first. Renderers serving both paths must still handle this reason.
 */
export const HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS = [
  /** Updates are supervised outside the CLI's canonical service label. Host. */
  "externally-managed",
  /** The record is absent, terminal, or a DIFFERENT attempt. Host and CLI. */
  "refused-attempt-gone",
  /**
   * The record IS that attempt, at a position the caller did not authorize: it
   * advanced and parked again between the observation the user confirmed and
   * this dispatch.
   *
   * Deliberately not folded into `refused-attempt-gone`. That one says "there
   * is nothing here to act on"; this one says "what is here is not what you
   * were shown", and only the second has a correct next action.
   */
  "refused-attempt-moved",
  /** Undecodable (host) or a consent failure (CLI) — see the note above. */
  "refused-unverifiable",
  /** The CLI could not decode the record at all. */
  "record-fail-closed",
  /**
   * After recovery terminalizes the attempt and reselection declines,
   * `afterTerminalizingRecovery` replaces the decline with the recovery result.
   */
  "recovered-complete",
  "recovered-failed",
  // The host dispatcher supplies these wait and projection outcomes in
  // update-dispatch-ack.ts independently of the child’s reasons.
  /** The bounded wait elapsed with no ACK naming this dispatch. */
  "ack-timeout",
  /** The child ended before its claim was durable. */
  "child-exited-before-ack",
  /** An ACK was present and could not be read. */
  "attempt-record-invalid",
  /** An ACK named a reason outside the grammar, so the host will not repeat it. */
  "refused-unprintable",
  /** A projection said `accepted` for a bound method without an attempt id. */
  "unnamed-attempt",
] as const;

export type HostUpdateKnownIndeterminateDispatchReason =
  (typeof HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS)[number];

/**
 * Every literal a producer puts on `cli-failed.reason`. **Closed**: all four
 * are host-minted, none is generated, and no ACK reason reaches this arm — so
 * an exhaustive switch over this one IS honest, and no suffix strip applies.
 *
 * All four sites are in the host's bound dispatch resolver: `cli-unavailable`
 * when no CLI invocation resolves and when the spawn fails with a missing
 * executable, `cli-too-old` from both the preflight and the authoritative
 * parser-rejection check after the wait, `spawn-failed` for any other spawn
 * failure, and `setup-not-finished` when a continue needs a fresh download
 * while the sandbox's setup is still running or has failed. That refusal
 * starts nothing; a continue that resumes bytes already on disk is not
 * refused. `host.update.install` sends the same literal on its own open
 * `cli-failed.reason` for the same condition.
 */
export const HOST_UPDATE_CLI_FAILED_REASONS = [
  "cli-unavailable",
  "cli-too-old",
  "spawn-failed",
  "setup-not-finished",
] as const;

export type HostUpdateCliFailedReason =
  (typeof HOST_UPDATE_CLI_FAILED_REASONS)[number];

/**
 * The prefix `refusedAckReason` builds its values with.
 *
 * Exported so a consumer can recognise the generated FAMILY without
 * enumerating it — which is impossible, because the family grows with
 * `CLI_ERROR_CODES` in another package and another repository's release
 * cadence.
 */
export const GENERATED_CLI_ERROR_REFUSAL_PREFIX = "refused-e-";

/**
 * Whether a reason is one the CLI generated from an error code.
 *
 * `refused-e-` because every `CLI_ERROR_CODES` value is `E_`-prefixed, so the
 * generated family starts with `refused-e-`. This prefix test cannot
 * confirm membership in the set of CLI error codes.
 *
 * Pass a base reason: this does not strip, and a generated reason can carry
 * the closure suffix like any other.
 */
export function isGeneratedCliErrorRefusal(value: string): boolean {
  return value.startsWith(GENERATED_CLI_ERROR_REFUSAL_PREFIX);
}

/**
 * Narrows a `dispatch-indeterminate.reason` to the known vocabulary, stripping
 * the closure decoration first.
 *
 * The strip is not optional. `staleAttemptClosedReason` appends
 * `-stale-attempt-closed` when the same run also closed a stranded attempt, so
 * `refused-attempt-gone-stale-attempt-closed` is a legitimate value naming a
 * reason in the tuple; a consumer matching raw values with `===` or a `switch`
 * silently misses that case. Strip with {@link baseDispatchAckReason}.
 *
 * Returns the narrowed BASE reason, or `null` when it is not one this build
 * knows. `null` is not an error: it is the open field doing what it is for.
 * Ask {@link isGeneratedCliErrorRefusal} next, and render the raw string after
 * that — never drop it, because it is the only thing the host managed to say.
 */
export function narrowKnownIndeterminateDispatchReason(
  value: string,
): HostUpdateKnownIndeterminateDispatchReason | null {
  const base = baseDispatchAckReason(value);
  return (
    HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS as readonly string[]
  ).includes(base)
    ? (base as HostUpdateKnownIndeterminateDispatchReason)
    : null;
}

/**
 * Narrows a `cli-failed.reason`. No strip: these are minted by the host as
 * its own answer and are never echoed from an ACK, so the closure
 * decoration — an ACK-base phenomenon — cannot reach them.
 */
export function isHostUpdateCliFailedReason(
  value: string,
): value is HostUpdateCliFailedReason {
  return (HOST_UPDATE_CLI_FAILED_REASONS as readonly string[]).includes(value);
}
