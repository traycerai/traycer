import type {
  A2aReviewReadResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";

/** Rows one queue page asks for. */
export const A2A_REVIEW_QUEUE_PAGE_LIMIT = 50;

/**
 * The pending rows of every loaded page, in page order, each review once.
 *
 * Each page starts after the last row of the page before it, but a page
 * refreshed after rows before its end were decided reaches into the next
 * page's range until that page is read again. The first copy of a row wins.
 */
export function mergeA2aReviewPages(
  pages: ReadonlyArray<ReadonlyArray<A2aReviewSummary>>,
): readonly A2aReviewSummary[] {
  const seen = new Set<string>();
  const rows: A2aReviewSummary[] = [];
  for (const page of pages) {
    for (const row of page) {
      if (seen.has(row.reviewId)) continue;
      seen.add(row.reviewId);
      rows.push(row);
    }
  }
  return rows;
}

/** The `afterReviewId` of the page after `rows`, or `null` when none is shown. */
export function nextA2aReviewPageCursor(
  rows: ReadonlyArray<A2aReviewSummary>,
): string | null {
  return rows.at(-1)?.reviewId ?? null;
}

const REVIEW_REASON_LABEL: Readonly<
  Record<NonNullable<A2aReviewSummary["reviewReason"]>, string>
> = {
  review_required: "Review required",
  judge_unavailable: "Couldn't be screened",
  judge_escalated: "Flagged in screening",
  judge_timeout: "Screening timed out",
  policy_changed: "Policy changed",
};

/** A row's short reason label; `null` while nothing names one. */
export function a2aReviewReasonLabel(
  reason: A2aReviewSummary["reviewReason"],
): string | null {
  return reason === null ? null : REVIEW_REASON_LABEL[reason];
}

/** "Person" or "Team", for the kind of account that sent a message. */
export function a2aReviewPrincipalLabel(
  kind: A2aReviewSummary["sender"]["principal"]["kind"],
): string {
  return kind === "user" ? "Person" : "Team";
}

/** What an expanded row shows of its message. */
export type A2aReviewBodyState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  /** The read answered without this message: it left the queue. */
  | { readonly kind: "gone" }
  /** The queue draws its refused state instead of any row. */
  | { readonly kind: "refused" }
  | { readonly kind: "body"; readonly text: string };

/** An expanded row's message, from its read's latest answer. */
export function a2aReviewBodyState(
  reviewId: string,
  read: A2aReviewReadResponse | undefined,
  readFailed: boolean,
): A2aReviewBodyState {
  if (read === undefined)
    return readFailed ? { kind: "error" } : { kind: "loading" };
  if (read.status === "refused") return { kind: "refused" };
  const review = read.reviews.find((entry) => entry.reviewId === reviewId);
  return review === undefined
    ? { kind: "gone" }
    : { kind: "body", text: review.body };
}

/**
 * The person's own environments' labels by id, from the environment list the
 * app already reads for them. An environment they are not in has no entry, so
 * its row keeps the short id.
 */
export function a2aReviewEnvironmentLabels(
  environments:
    | ReadonlyArray<{ readonly environmentId: string; readonly label: string }>
    | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    (environments ?? [])
      .filter((environment) => environment.label.trim().length > 0)
      .map((environment) => [environment.environmentId, environment.label]),
  );
}
