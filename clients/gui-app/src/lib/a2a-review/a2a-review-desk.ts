import type {
  A2aReviewDecideResult,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  describeA2aReviewDecideResult,
  describeA2aReviewRowMark,
  type A2aReviewOutcomeView,
  type A2aReviewRowMark,
} from "@/lib/a2a-review/a2a-review-outcomes";
import { a2aReviewReasonLabel } from "@/lib/a2a-review/a2a-review-rows";
import type { A2aReviewDecideRun } from "@/lib/a2a-review/a2a-review-selection";

type ReviewReason = A2aReviewSummary["reviewReason"];

/** How a reason is drawn: screening flagged it, could not check it, or other. */
export type A2aReviewReasonKind = "flagged" | "unchecked" | "other";

/** A reason worth a reviewer's eye, as the list and reader draw it. */
export interface A2aReviewReason {
  readonly label: string;
  readonly kind: A2aReviewReasonKind;
}

const REASON_KIND: Readonly<
  Record<NonNullable<ReviewReason>, A2aReviewReasonKind>
> = {
  review_required: "other",
  judge_unavailable: "unchecked",
  judge_escalated: "flagged",
  judge_timeout: "unchecked",
  policy_changed: "other",
};

/** A row's reason as the reader states it; `null` while none is named. */
export function a2aReviewReason(reason: ReviewReason): A2aReviewReason | null {
  const label = a2aReviewReasonLabel(reason);
  return reason === null || label === null
    ? null
    : { label, kind: REASON_KIND[reason] };
}

/**
 * A row's reason as the list shows it: only one that tells a reviewer
 * something. Every held message needs review, so "Review required" is left
 * out there.
 */
export function a2aReviewNotableReason(
  reason: ReviewReason,
): A2aReviewReason | null {
  return reason === "review_required" ? null : a2aReviewReason(reason);
}

/** Whether screening could not check the message. */
function a2aReviewUnchecked(reason: ReviewReason): boolean {
  return reason !== null && REASON_KIND[reason] === "unchecked";
}

/** One message this session decided, or tried to. */
export interface A2aReviewSessionEntry {
  readonly reviewId: string;
  /** The row as it was when the decision was sent. */
  readonly review: A2aReviewSummary | undefined;
  readonly outcome: A2aReviewOutcomeView;
  /** It left the queue: decided, now or earlier, or gone. */
  readonly settled: boolean;
  /**
   * It was decided, by this person or earlier. One that was already gone
   * (`not_found`) left the queue undecided, and is not counted as decided.
   */
  readonly decided: boolean;
  /** Why it may still be waiting; `null` for an answer. */
  readonly mark: A2aReviewRowMark | null;
}

const UNSETTLED: ReadonlySet<A2aReviewDecideResult["outcome"]> = new Set([
  "retry",
]);

/** Outcomes that are a decision: every settled one but a message already gone. */
const DECIDED: ReadonlySet<A2aReviewDecideResult["outcome"]> = new Set([
  "approved",
  "rejected",
  "withheld",
  "already_reviewed",
]);

/**
 * `log` with what `run` did, newest first. Each message has one entry, its
 * latest: a message retried after "Not confirmed" is listed once, as it ended.
 */
export function recordA2aReviewRun(
  log: ReadonlyArray<A2aReviewSessionEntry>,
  run: Pick<A2aReviewDecideRun, "results" | "unconfirmed" | "unsent">,
  rowsById: ReadonlyMap<string, A2aReviewSummary>,
): readonly A2aReviewSessionEntry[] {
  const marked = (
    ids: readonly string[],
    mark: A2aReviewRowMark,
  ): A2aReviewSessionEntry[] =>
    ids.map((reviewId) => ({
      reviewId,
      review: rowsById.get(reviewId),
      outcome: describeA2aReviewRowMark(reviewId, mark),
      settled: false,
      decided: false,
      mark,
    }));
  const entries: A2aReviewSessionEntry[] = [
    ...run.results.map((result) => ({
      reviewId: result.reviewId,
      review: rowsById.get(result.reviewId),
      outcome: describeA2aReviewDecideResult(result),
      settled: !UNSETTLED.has(result.outcome),
      decided: DECIDED.has(result.outcome),
      mark: null,
    })),
    ...marked(run.unconfirmed, "unconfirmed"),
    ...marked(run.unsent, "unsent"),
  ];
  const named = new Set(entries.map((entry) => entry.reviewId));
  return [...entries, ...log.filter((entry) => !named.has(entry.reviewId))];
}

/** The messages this session settled: no longer waiting, whatever the list says. */
export function a2aReviewSettledIds(
  log: ReadonlyArray<A2aReviewSessionEntry>,
): ReadonlySet<string> {
  return new Set(
    log.filter((entry) => entry.settled).map((entry) => entry.reviewId),
  );
}

/** How many messages this session decided; one already gone is not one. */
export function a2aReviewDecidedCount(
  log: ReadonlyArray<A2aReviewSessionEntry>,
): number {
  return log.filter((entry) => entry.decided).length;
}

/** Each message the session's latest try could not settle, and why. */
export function a2aReviewMarks(
  log: ReadonlyArray<A2aReviewSessionEntry>,
): ReadonlyMap<string, A2aReviewRowMark> {
  const marks = new Map<string, A2aReviewRowMark>();
  for (const entry of log) {
    if (entry.mark !== null) marks.set(entry.reviewId, entry.mark);
  }
  return marks;
}

/** The line the reader shows after a decision. */
export interface A2aReviewReceipt {
  readonly text: string;
  /** `warning` when something is left to try again. */
  readonly tone: "success" | "warning";
}

/** The decided part of a receipt: one outcome, or a count of several. */
function decidedPart(
  decided: ReadonlyArray<A2aReviewDecideResult>,
): string | null {
  const titles = new Set(
    decided.map((result) => describeA2aReviewDecideResult(result).title),
  );
  const title = [...titles].at(0);
  if (title === undefined) return null;
  if (decided.length === 1) return title;
  return titles.size === 1
    ? `${decided.length} messages · ${title}`
    : `${decided.length} messages decided`;
}

/**
 * What a decision did, in one line: its outcome, or for several messages a
 * count of those it decided; then those already gone, which left the queue
 * undecided and are not counted as decided; then what is still waiting.
 * `null` when it named nothing.
 */
export function a2aReviewRunReceipt(
  run: Pick<A2aReviewDecideRun, "results" | "unconfirmed" | "unsent">,
): A2aReviewReceipt | null {
  const decided = run.results.filter((result) => DECIDED.has(result.outcome));
  const gone = run.results.filter(
    (result) => result.outcome === "not_found",
  ).length;
  const waiting = [
    [
      run.results.filter((result) => UNSETTLED.has(result.outcome)).length,
      "still pending",
    ],
    [run.unconfirmed.length, "not confirmed"],
    [run.unsent.length, "not sent"],
  ] as const;
  const goneOnly = gone === 1 && run.results.length === 1;
  const parts = [
    decidedPart(decided),
    gone > 0 && !goneOnly ? `${gone} no longer in this queue` : null,
    goneOnly ? "No longer in this queue" : null,
    ...waiting.map(([count, words]) =>
      count > 0 ? `${count} ${words}` : null,
    ),
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  const tone = waiting.some(([count]) => count > 0) ? "warning" : "success";
  return { text: parts.join(" · "), tone };
}

/**
 * The comment draft for one decision target: one message read on its own, or
 * an exact set of selected messages. A draft never follows the person to
 * another target. The key is structural, `[kind, ids]` as JSON, so no review
 * id can be mistaken for a separator.
 */
export function a2aReviewDraftKey(
  targets: ReadonlyArray<string>,
  selection: boolean,
): string {
  return JSON.stringify(
    selection ? ["selection", [...targets].sort()] : ["message", [...targets]],
  );
}

/** The ids a draft key names; none for a key `a2aReviewDraftKey` did not make. */
function draftKeyIds(key: string): readonly string[] {
  const parsed: unknown = JSON.parse(key);
  if (!Array.isArray(parsed)) return [];
  const ids: unknown = parsed[1];
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === "string");
}

/**
 * The drafts after a decision: its own is gone, and so is every draft for a
 * target it settled. What it left to decide keeps its comment, under the key
 * of the target that is left (`carryKey`), unless that exact key already has
 * an entry, an emptied one included. A retry of the very same target
 * (`carryKey === sentKey`) leaves that target's entry exactly as it was, an
 * emptied one included, and makes none where there was none.
 */
export function settleA2aReviewDrafts(
  drafts: ReadonlyMap<string, string>,
  sentKey: string,
  carryKey: string | null,
  settledIds: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const comment = drafts.get(sentKey) ?? "";
  const sameTarget = carryKey === sentKey;
  const next = new Map(
    [...drafts].filter(([key]) =>
      key === sentKey
        ? sameTarget
        : !draftKeyIds(key).some((id) => settledIds.has(id)),
    ),
  );
  // A target left to decide keeps the comment only when it has none of its
  // own: a draft written for it is never overwritten.
  if (
    carryKey !== null &&
    !sameTarget &&
    comment.length > 0 &&
    !next.has(carryKey)
  ) {
    next.set(carryKey, comment);
  }
  return next;
}

/** What a selection holds that its reviewer may not have looked at. */
export function a2aReviewSelectionHint(
  targets: ReadonlyArray<A2aReviewSummary>,
  opened: ReadonlySet<string>,
): string {
  const unopened = targets.filter((row) => !opened.has(row.reviewId)).length;
  const unchecked = targets.filter((row) =>
    a2aReviewUnchecked(row.reviewReason),
  ).length;
  const lead =
    unopened > 0 ? `${unopened} unopened.` : "All selected messages opened.";
  return unchecked > 0 ? `${lead} ${unchecked} couldn't be screened.` : lead;
}

/** Lines a screening note shows before "Show more". */
const NOTE_LINES = 3;
/** Characters a screening note shows before "Show more". */
const NOTE_CHARACTERS = 240;

/**
 * Whether a screening note is long enough to push the message down: more
 * than three lines, or more than 240 characters. Decided from the text, not
 * from layout, so the same note is long everywhere.
 */
export function a2aReviewNoteIsLong(note: string): boolean {
  return note.length > NOTE_CHARACTERS || note.split("\n").length > NOTE_LINES;
}
