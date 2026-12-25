/** `last` while `next` holds the same items in the same order. */
export function keepItems<T>(
  last: readonly T[],
  next: readonly T[],
): readonly T[] {
  return next.length === last.length &&
    next.every((item, index) => Object.is(item, last[index]))
    ? last
    : next;
}
