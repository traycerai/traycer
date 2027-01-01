// Arrow keys and desk focus moves locate reading buttons by row index or id.
const ROW_OPEN_ATTRIBUTE = "data-a2a-review-row-open";

export function a2aReviewRowOpenAt(index: number): string {
  return `[${ROW_OPEN_ATTRIBUTE}="${index}"]`;
}

export function a2aReviewRowOpenSelector(reviewId: string): string {
  return `[data-review-id="${CSS.escape(reviewId)}"] [${ROW_OPEN_ATTRIBUTE}]`;
}
