/**
 * `next`, or `previous` when it holds the same rows in the same order: a dense
 * ordered array keeps its published reference when a changed input yields it
 * again.
 */
export function retainRows<T>(
  previous: readonly T[],
  next: readonly T[],
): readonly T[] {
  if (previous.length !== next.length) return next;
  for (let i = 0; i < next.length; i++) {
    if (!Object.is(previous[i], next[i])) return next;
  }
  return previous;
}
