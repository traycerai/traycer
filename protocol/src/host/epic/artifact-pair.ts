/**
 * Where one open task's artifact rows come from, selected per task.
 *
 * Two pairs serve a task's artifacts:
 * - `state1`: `epic.state.subscribe@1`, which carries the whole index;
 * - `state2Index1`: `epic.state.subscribe@2`, which carries no artifact rows,
 *   with `epic.index.subscribe@1` beside it.
 *
 * A connection's manifest says only which pairs the peer can serve at all, so
 * it is the upper bound. Which pair serves one task is the server's answer for
 * that task, on the status lane (`epic.status.subscribe@1.4`,
 * `status-subscribe.ts`): the `snapshot`'s `artifactPair`, or, after a
 * snapshot that says `null`, the `artifactPairSelected` frame. The client's
 * current answer is the pair the latest of these names.
 *
 * ## The selection
 *
 * - **It comes after authorization.** A server selects for an open it has
 *   authorized, and before it allocates a room or starts any lane work.
 * - **It is fixed for one authority epoch.** There is one selection per
 *   session, canonical task and authority epoch, and every open under that
 *   epoch shares it. A server that would select differently, after a
 *   conversion, a source replacement or a history becoming eligible, ends the
 *   epoch first. The client then reopens the state lane and the index lane
 *   together, under the new snapshot's selection.
 * - **`state1` only where it is complete.** A server selects `state1` only
 *   where it can serve a complete v1 view of the task. A task whose records
 *   hold a file only the index carries has no complete v1 view, on the cloud
 *   or on a computer. Which servers still serve `state1` at all is each
 *   server's serving decision. A task that can still need the legacy local
 *   recovery export stays on `state1` while recovery depends on that view.
 *   The server applies this rule when selecting the pair, including for a
 *   task already paused at open.
 * - **Eligibility is not freshness.** A task whose history is eligible for
 *   `state2Index1` keeps that selection while its index catches up. The index
 *   lane's `standing` says `indexConfirmed: false` until the index is
 *   complete, and `true` only then.
 * - **Lag, missing proof, denial, errors and timeouts never select `state1`.**
 *   Only an answer naming `state1` does.
 * - **Not decided is a value, not a delay.** The status lane never holds its
 *   snapshot back. A snapshot sent while the selection is still undecided
 *   says `artifactPair: null`; one sent after it is decided names the pair,
 *   even before the epic is open.
 *   - Only a computer's pre-open snapshot can be undecided, for example
 *     during a major migration, before authorization. It still carries the
 *     real `migration`, so a failed migration reaches the client and its
 *     retry.
 *   - The pool decides before its live snapshot, so every live snapshot it
 *     sends names the pair.
 *   - `null` selects nothing, exactly as a refused open selects nothing. The
 *     client shows the task opening, or the migration the same snapshot
 *     reports, until `artifactPairSelected` names the pair. A `null`
 *     snapshot may precede authorization; `artifactPairSelected` never does.
 *   - A client handles `null` the same from any server, never as an error.
 *
 * ## Opening before the answer
 *
 * A client may open the state lane and the index lane at its manifest's upper
 * bound beside the status lane, before it has an answer.
 * - **The server waits for the selection.** A state or index open that
 *   arrives before the task's selection for this session is decided waits,
 *   unanswered, until the open is authorized and the selection is decided. It
 *   does no artifact or lane work meanwhile: it allocates no room and reads
 *   no records, though the server may read the authorization and the
 *   eligibility facts the selection needs.
 * - **A refusal means a known mismatch.** An authorized open at a pair the
 *   decided selection does not name ends with
 *   {@link EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE}, having reserved nothing. An
 *   open whose authorization fails ends as it does today, never with that
 *   code.
 * - **A refusal ends only the open it answers.** It carries no epoch and says
 *   nothing about the current selection. The client never shows it as an
 *   error and never reads it as `state1`.
 * - **A refused lane is reopened at most once per authority epoch.** Within a
 *   session and canonical task, each attempt to open a lane is made for the
 *   answer of one authority epoch, or for none when it is speculative. The
 *   allowance is keyed to that epoch, not to the frame that carried the
 *   answer.
 *   - If the refused attempt was speculative, or made for an earlier epoch,
 *     the client makes one attempt for the current epoch's answer when it
 *     names the lane's pair.
 *   - If the refused attempt was made for the current epoch, the selection
 *     has moved on. The client opens that lane again only under a newer
 *     authority epoch. It may resubscribe the status lane to learn of one,
 *     but a snapshot that restates the pair under the same epoch is not a
 *     newer answer and grants no new attempt.
 *   - A refusal of an attempt the client has already replaced is ignored: it
 *     neither ends the replacement nor spends its allowance.
 * - **Ready means matched.** A lane's frames count only once the current
 *   answer names that lane's pair, under the same authority epoch as the
 *   lane's own frames.
 *
 * ## A task no pair serves for this client
 *
 * `needs-newer-app` is a decided refusal, not a selection. A server ends the
 * status lane with it, at the open or after a pre-open snapshot, only when all
 * of these hold:
 * - the task is authorized, and the server could otherwise serve it;
 * - `state2Index1` is the only pair it can offer that task;
 * - the client's manifest stops at `epic.state.subscribe@1`.
 *
 * No pair is selected for such a client. A selection not yet decided is not
 * this verdict: until the server has read the eligibility facts, the lane
 * stays open.
 *
 * The refusal is the existing `EPIC_NOT_FOUND`, non-retryable, which a
 * released app already fences the task on. The reason rides on it only for a
 * client that lists `epic.taskUnavailable/2`; any other client gets the same
 * refusal without it. `taskUnavailableForClient` (`framework/ws-protocol.ts`)
 * gates only that optional field.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const epicArtifactPairSchema = lazySchema(() =>
  z.enum(["state1", "state2Index1"]),
);
export type ReleasedEpicArtifactPair = z.infer<typeof epicArtifactPairSchema>;

/** Status 1.7 can select reads on state 2.1 with epic.index.read 1.0. */
export const epicArtifactPairSchemaV17 = lazySchema(() =>
  z.enum(["state1", "state2Index1", "state2Read1"]),
);
export type EpicArtifactPair = z.infer<typeof epicArtifactPairSchemaV17>;

/**
 * The fatal code that ends an authorized `epic.state.subscribe` or
 * `epic.index.subscribe` open at a pair the task's decided selection does not
 * name. Terminal for that open only. It is never a capability verdict about
 * the peer and never selects a pair.
 */
export const EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE = "PAIR_NOT_SELECTED";

/** Both pairs select a projected state lane and bounded artifact records. */
export function isIndexedArtifactPair(
  pair: EpicArtifactPair | "none" | null | undefined,
): pair is "state2Index1" | "state2Read1" {
  return pair === "state2Index1" || pair === "state2Read1";
}
