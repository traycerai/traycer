import {
  A2A_REVIEW_QUEUE_MAX_BATCH,
  type A2aReviewDecideResponse,
  type A2aReviewDecideResult,
  type A2aReviewRefusal,
  type A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";

/**
 * The selected ids among `rows`, in row order. Against the rows shown it is
 * what a decision sends; written back after an authoritative refresh, it drops
 * a row that left the queue for good, so the row is not selected again if it
 * returns. A row that arrived later is never in it: only a press adds an id.
 */
export function reconcileA2aReviewSelection(
  selected: ReadonlyArray<string>,
  rows: ReadonlyArray<A2aReviewSummary>,
): readonly string[] {
  const chosen = new Set(selected);
  return rows
    .filter((row) => chosen.has(row.reviewId))
    .map((row) => row.reviewId);
}

/** `selected` with `reviewId` added, or removed when it is already there. */
export function toggleA2aReviewSelection(
  selected: ReadonlyArray<string>,
  reviewId: string,
): readonly string[] {
  return selected.includes(reviewId)
    ? selected.filter((id) => id !== reviewId)
    : [...selected, reviewId];
}

/**
 * The explicit "select all shown" press: every shown row selected, or, when
 * every shown row already is, none of them.
 */
export function toggleAllShownA2aReviews(
  selected: ReadonlyArray<string>,
  rows: ReadonlyArray<A2aReviewSummary>,
): readonly string[] {
  const shown = rows.map((row) => row.reviewId);
  const chosen = new Set(selected);
  if (shown.length > 0 && shown.every((id) => chosen.has(id))) {
    const shownSet = new Set(shown);
    return selected.filter((id) => !shownSet.has(id));
  }
  return [...selected, ...shown.filter((id) => !chosen.has(id))];
}

/** `ids` in order, split into calls of at most `size` each. */
export function chunkA2aReviewIds(
  ids: ReadonlyArray<string>,
  size: number,
): readonly (readonly string[])[] {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += size) {
    chunks.push(ids.slice(start, start + size));
  }
  return chunks;
}

/**
 * Where a multi-call decision left every id it named. Each id is in exactly
 * one place: a result, `unconfirmed`, or `unsent`.
 */
export interface A2aReviewDecideRun {
  /** Every result a call confirmed, in call order. */
  readonly results: readonly A2aReviewDecideResult[];
  /**
   * Ids whose call failed, or that a confirmed answer left out: each may or
   * may not have been decided.
   */
  readonly unconfirmed: readonly string[];
  /**
   * Ids no call decided: a refused call's, every later call's, and every call
   * a cancellation kept from going out.
   */
  readonly unsent: readonly string[];
  /** The refusal that stopped the run, or `null`. */
  readonly refusal: A2aReviewRefusal["reason"] | null;
}

/**
 * Decides `reviewIds` in calls of at most {@link A2A_REVIEW_QUEUE_MAX_BATCH},
 * the most one decide call takes, one after another, and
 * stops at the first call that fails or is refused, or once `signal` aborts:
 * nothing after it is sent. A call already out when `signal` aborts still
 * lands. `onConfirmed` receives each confirmed call's results as it lands, so
 * what was decided before a stop is never lost.
 */
export async function runA2aReviewDecideBatches(
  reviewIds: ReadonlyArray<string>,
  send: (chunk: readonly string[]) => Promise<A2aReviewDecideResponse>,
  onConfirmed: (results: readonly A2aReviewDecideResult[]) => void,
  signal: AbortSignal,
): Promise<A2aReviewDecideRun> {
  const chunks = chunkA2aReviewIds(reviewIds, A2A_REVIEW_QUEUE_MAX_BATCH);
  const results: A2aReviewDecideResult[] = [];
  const unconfirmed: string[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const later = chunks.slice(index + 1).flat();
    if (signal.aborted) {
      return {
        results,
        unconfirmed,
        unsent: [...chunk, ...later],
        refusal: null,
      };
    }
    let response: A2aReviewDecideResponse;
    try {
      response = await send(chunk);
    } catch {
      return {
        results,
        unconfirmed: [...unconfirmed, ...chunk],
        unsent: later,
        refusal: null,
      };
    }
    if (response.status === "refused") {
      return {
        results,
        unconfirmed,
        unsent: [...chunk, ...later],
        refusal: response.reason,
      };
    }
    const answered = new Set(response.results.map((result) => result.reviewId));
    results.push(...response.results);
    unconfirmed.push(...chunk.filter((id) => !answered.has(id)));
    onConfirmed(response.results);
  }
  return { results, unconfirmed, unsent: [], refusal: null };
}

/**
 * The ids a finished decision left to decide: those answered `retry`, and
 * every `unconfirmed` and `unsent` id.
 */
export function a2aReviewDecideLeftToDecide(
  run: Pick<A2aReviewDecideRun, "results" | "unconfirmed" | "unsent">,
): readonly string[] {
  return [
    ...run.unconfirmed,
    ...run.unsent,
    ...run.results
      .filter((result) => result.outcome === "retry")
      .map((result) => result.reviewId),
  ];
}

/**
 * The selection a finished decision leaves, from the selection as it stands
 * now: a submitted id stays only while it is still selected and left to
 * decide; every other id is untouched. An id a refresh dropped while the
 * decision ran is never put back, even if its row returned.
 */
export function settleA2aReviewDecide(
  current: ReadonlyArray<string>,
  submitted: ReadonlyArray<string>,
  run: Pick<A2aReviewDecideRun, "results" | "unconfirmed" | "unsent">,
): readonly string[] {
  const sent = new Set(submitted);
  const left = new Set(a2aReviewDecideLeftToDecide(run));
  return current.filter((id) => !sent.has(id) || left.has(id));
}
