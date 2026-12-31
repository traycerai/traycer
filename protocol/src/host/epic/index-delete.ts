/**
 * `epic.index.deleteSubtree@1.0` - delete an artifact and exactly the subtree
 * the person confirmed, or nothing.
 *
 * On a peer that serves checked delete, the app shows the counts from
 * `epic.index.summarizeSubtrees` (`index-questions.ts`) and, once the person
 * confirms, sends one delete per
 * outermost subtree with its `subtreeToken`. The serving computer
 * compares the live subtree with the token in the same write that deletes it,
 * under that write's lock, and answers `deleted` only once that write has
 * committed. Nothing is removed before the check, and nothing is deleted
 * without it.
 *
 * ## A method of its own
 *
 * `epic.deleteArtifact` deletes with no precondition, and a field added to it
 * would be dropped by a peer that predates the field, which would then delete
 * unchecked. Checked delete is separately negotiated. When the task's peer
 * serves the index lane without checked delete, the app confirms the
 * selection from `epic.index.summarizeSubtrees`, then calls
 * `epic.deleteArtifact` for each summarized outermost root under the same
 * confirmed task authority. The app passes no token to that write. It uses
 * the method's ordinary unchecked semantics: the writer deletes the
 * subtree it finds under that id. A checked attempt is never retried
 * through the unchecked method.
 *
 * ## One action, one answer
 *
 * `actionId` names one confirmed delete. The serving computer keeps a receipt
 * for it, scoped to the caller and the task and bound to this method, the
 * `artifactId` and the `subtreeToken`:
 *
 * - It checks the caller's right to delete before it consults a receipt, and
 *   consults the receipt before it reads whether the artifact is live.
 * - A request whose action has a terminal answer (every outcome but
 *   `pending`) gets that answer again, and nothing is done again.
 * - A request that reuses an `actionId` with another `artifactId` or
 *   `subtreeToken` is refused with `E_INVALID_ARGUMENT`. Nothing is done, and
 *   the first request's answer is not disclosed.
 * - `pending` is not terminal. The app asks again with the same request until
 *   the answer is terminal.
 * - A receipt is kept while its action is pending and at least
 *   {@link EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS} after its terminal answer.
 *   The app sends an action again only within that time of first sending it.
 *
 * The retention buys a faithful answer, not safety. A request sent again after
 * its receipt is gone is checked afresh against the token, which binds the
 * history and each artifact's lifetime, so it can delete nothing the person
 * did not confirm: a subtree already deleted answers `notLive`, and a changed
 * one `changed`. What it loses is the first answer. Past that time the app
 * does not send the action again: it says it could not learn whether the
 * delete happened, and the tree shows what is live. Confirming again (after
 * `changed`, or then) takes a new summary and a new `actionId`.
 *
 * ## An unknown outcome is not `changed`
 *
 * A timeout, an offline computer, a dropped connection and `pending` leave the
 * outcome unknown, and the app says so. It asks again only through this
 * method with the same request, never through `epic.deleteArtifact` and never
 * without the token. Where the task is now served by another backend and the
 * first one's disposition cannot be established, the app does not send the
 * action there afresh: it asks that backend for a new summary, which shows
 * what is live, and the person confirms again. `E_HOST_UNSUPPORTED` is known:
 * that peer deleted nothing, and the app does not delete there.
 *
 * ## Bulk
 *
 * Deleting several selected artifacts is one request per summarized subtree
 * in the summary, each with its own token and `actionId` on the checked
 * path. The
 * requests are not one transaction: some can be `deleted` while others are
 * refused, and the app reports each.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import { epicIndexSubtreeTokenSchema } from "@traycer/protocol/host/epic/index-questions";

/**
 * The least time a serving computer keeps a terminal delete receipt: one day.
 * A product limit on how long an app keeps asking after one delete, not a
 * safety bound (see "One action, one answer").
 */
export const EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;

const epicArtifactKindSchema = getRecordSchema(
  commonRecordRegistry,
  "epic-artifact-kind",
  "latest",
);

export const epicIndexDeleteSubtreeRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    /**
     * The selected artifact's token from the summary the person confirmed.
     * Required: a leaf can gain a child, so no delete skips the check.
     */
    subtreeToken: epicIndexSubtreeTokenSchema,
    /**
     * The app's id for this one confirmed delete, kept across its retries.
     * Bounded as the index lane's request ids are (`index-subscribe.ts`).
     */
    actionId: z.string().min(1).max(64),
  }),
);
export type EpicIndexDeleteSubtreeRequest = z.infer<
  typeof epicIndexDeleteSubtreeRequestSchema
>;

/**
 * `changed`, `notLive` and `withheld` delete nothing: no artifact, tombstone or
 * cleanup effect. The receipt that records the refusal is the one thing kept.
 * `pending` leaves the effects unknown until the action's terminal answer.
 *
 * - `deleted` - the artifact and its subtree, as the token states it, are
 *   deleted. `descendantsByKind` counts the descendants deleted, every kind
 *   present, the artifact itself not counted.
 * - `changed` - the token no longer matches (`index-questions.ts`): an
 *   artifact added, removed, replaced, restored or moved within the subtree,
 *   the artifact itself moved, the task's records converted, or the token
 *   minted at another history or encoding. Whatever the cause, the app
 *   asks for a new summary and shows the confirmation again, so the person
 *   sees the same thing.
 * - `notLive` - the artifact is not live.
 * - `withheld` - this serving computer cannot compare and delete the whole
 *   subtree as one writer: a task whose delete cascade mixes root and records
 *   entries, or one other writers change concurrently. Never an answer for a
 *   loss of access or an unknown dispatch.
 * - `pending` - the serving computer took the action and cannot say yet how it
 *   ended.
 */
export const epicIndexDeleteSubtreeResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("deleted"),
      descendantsByKind: z.record(
        epicArtifactKindSchema,
        z.number().int().nonnegative(),
      ),
    }),
    z.object({ outcome: z.literal("changed") }),
    z.object({ outcome: z.literal("notLive") }),
    z.object({ outcome: z.literal("withheld") }),
    z.object({ outcome: z.literal("pending") }),
  ]),
);
export type EpicIndexDeleteSubtreeResponse = z.infer<
  typeof epicIndexDeleteSubtreeResponseSchema
>;
