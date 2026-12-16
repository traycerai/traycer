/**
 * The attribute each waiting row's reading button carries, valued with the
 * row's place in the list: what the arrow keys and the desk's focus moves
 * look for.
 */
const ROW_OPEN_ATTRIBUTE = "data-a2a-review-row-open";

/** The reading button of the row at `index`. */
export function a2aReviewRowOpenAt(index: number): string {
  return `[${ROW_OPEN_ATTRIBUTE}="${index}"]`;
}

/** The reading button of the row of `reviewId`, for moving focus to it. */
export function a2aReviewRowOpenSelector(reviewId: string): string {
  return `[data-review-id="${CSS.escape(reviewId)}"] [${ROW_OPEN_ATTRIBUTE}]`;
}
