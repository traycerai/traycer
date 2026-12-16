import type {
  A2aReviewDecideResult,
  A2aReviewRefusal,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";

type WithheldReason = NonNullable<A2aReviewSummary["withheldReason"]>;

/** How an outcome line is drawn: one of the app's status roles, or quiet. */
export type A2aReviewOutcomeTone = "success" | "warning" | "muted";

/** One decided message's outcome, as the queue states it. */
export interface A2aReviewOutcomeView {
  readonly reviewId: string;
  readonly tone: A2aReviewOutcomeTone;
  readonly title: string;
  /** The settlement or reason under the title; `null` when the title says it all. */
  readonly detail: string | null;
}

const WITHHELD_REASON: Readonly<Record<WithheldReason, string>> = {
  sender_access: "The sender lost access",
  destination: "The bot can no longer be reached",
};

function notReleasedDetail(reason: WithheldReason | null): string {
  return reason === null
    ? "Not released"
    : `Not released: ${WITHHELD_REASON[reason].toLowerCase()}`;
}

/**
 * What became of the message an earlier decision settled. A rejection's
 * settlement is the rejection itself, so it adds nothing to "Already rejected".
 */
function settlementDetail(
  result: Extract<A2aReviewDecideResult, { outcome: "already_reviewed" }>,
): string | null {
  switch (result.state) {
    case "releasing":
      return "Release queued";
    case "approved":
      return "Released for delivery";
    case "rejected":
      return result.decision.decision === "reject" ? null : "Rejected";
    case "withheld":
      return notReleasedDetail(result.withheldReason);
  }
}

/** Who made an earlier decision; nobody is named for one made automatically. */
function earlierDeciderSuffix(
  decision: Extract<
    A2aReviewDecideResult,
    { outcome: "already_reviewed" }
  >["decision"],
): string {
  if (decision.byCaller) return " by you";
  return decision.source === "admin" ? " by another admin" : "";
}

/**
 * One decide result as the queue shows it. An earlier decision's comment is
 * never shown here.
 */
export function describeA2aReviewDecideResult(
  result: A2aReviewDecideResult,
): A2aReviewOutcomeView {
  const { reviewId } = result;
  switch (result.outcome) {
    case "approved":
      return {
        reviewId,
        tone: "success",
        // Approved now and queued; only a settled approval reads as released.
        title: "Approved and queued for delivery",
        detail: null,
      };
    case "rejected":
      return { reviewId, tone: "muted", title: "Rejected", detail: null };
    case "withheld":
      return {
        reviewId,
        tone: "warning",
        title: "Approved, but not released",
        detail: WITHHELD_REASON[result.withheldReason],
      };
    case "already_reviewed": {
      const verb =
        result.decision.decision === "approve"
          ? "Already approved"
          : "Already rejected";
      return {
        reviewId,
        tone: "muted",
        title: `${verb}${earlierDeciderSuffix(result.decision)}`,
        detail: settlementDetail(result),
      };
    }
    case "retry":
      return {
        reviewId,
        tone: "warning",
        title: "Couldn't check access in time; still pending",
        detail: null,
      };
    case "not_found":
      return {
        reviewId,
        tone: "muted",
        title: "No longer in this queue",
        detail: null,
      };
  }
}

/**
 * The decisions this person completed while the queue was open, by outcome:
 * counts only, so they can be shown after access ends.
 */
export interface A2aReviewSessionCounts {
  readonly approved: number;
  readonly rejected: number;
  /** Approved, but not released. */
  readonly withheld: number;
}

export const EMPTY_A2A_REVIEW_SESSION_COUNTS: A2aReviewSessionCounts = {
  approved: 0,
  rejected: 0,
  withheld: 0,
};

/**
 * `counts` with `results` added. Only this person's own completed decisions
 * count: an earlier decision, a retry and a missing message change nothing.
 */
export function addA2aReviewSessionCounts(
  counts: A2aReviewSessionCounts,
  results: ReadonlyArray<A2aReviewDecideResult>,
): A2aReviewSessionCounts {
  const outcomes = results.map((result) => result.outcome);
  const count = (outcome: A2aReviewDecideResult["outcome"]): number =>
    outcomes.filter((entry) => entry === outcome).length;
  return {
    approved: counts.approved + count("approved"),
    rejected: counts.rejected + count("rejected"),
    withheld: counts.withheld + count("withheld"),
  };
}

/**
 * The one line the queue keeps once it stops answering for this person: what
 * they completed, as counts. `null` when they completed nothing.
 */
export function a2aReviewSessionSummary(
  counts: A2aReviewSessionCounts,
  reason: A2aReviewRefusal["reason"],
): string | null {
  const parts = [
    counts.approved > 0 ? `${counts.approved} approved` : null,
    counts.rejected > 0 ? `${counts.rejected} rejected` : null,
    counts.withheld > 0 ? `${counts.withheld} approved but not released` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  const lead =
    reason === "not_admin" ? "Before access ended" : "Done this session";
  return `${lead}: ${parts.join(", ")}.`;
}

/** Why a row the latest decision named is still waiting. */
export type A2aReviewRowMark = "unconfirmed" | "unsent";

/** The marker on a row the latest decision could not settle. */
export const A2A_REVIEW_ROW_MARK_LABEL: Readonly<
  Record<A2aReviewRowMark, string>
> = {
  unconfirmed: "Not confirmed",
  unsent: "Not sent",
};

/**
 * A message the latest decision could not settle, as an outcome line: shown
 * there only once its row is gone, so the marker is not lost with it.
 */
export function describeA2aReviewRowMark(
  reviewId: string,
  mark: A2aReviewRowMark,
): A2aReviewOutcomeView {
  return {
    reviewId,
    tone: "warning",
    title: A2A_REVIEW_ROW_MARK_LABEL[mark],
    detail: null,
  };
}
