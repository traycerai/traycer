export interface WholeRows {
  /** The first row shown, at the top of the view. */
  readonly first: number;
  /** The view's height, which ends where a row does. */
  readonly height: number;
}

/**
 * The most whole rows around the row at `shown` that fit in `available`, so a
 * list opens with none cut at either end. `null` where there is nothing to
 * cap: every row fits, or not one does, and the list then takes all the room.
 */
export function wholeRowsAround(
  heights: ReadonlyArray<number>,
  shown: number,
  available: number,
): WholeRows | null {
  const total = heights.reduce((sum, height) => sum + height, 0);
  if (total <= available || heights[shown] > available) return null;
  let first = shown;
  let last = shown;
  let used = heights[shown];
  for (;;) {
    const before = used;
    if (first > 0 && used + heights[first - 1] <= available) {
      first -= 1;
      used += heights[first];
    }
    if (last < heights.length - 1 && used + heights[last + 1] <= available) {
      last += 1;
      used += heights[last];
    }
    if (used === before) return { first, height: used };
  }
}
