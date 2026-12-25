/**
 * Whether two copies of a segment say the same. The live turn is rebuilt on
 * every delta, so its finished steps arrive as new objects with old values.
 */
export function sameSegment<Segment extends object>(
  before: { readonly segment: Segment },
  after: { readonly segment: Segment },
): boolean {
  return same(before.segment, after.segment);
}

function same(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true;
  if (
    typeof before !== "object" ||
    typeof after !== "object" ||
    before === null ||
    after === null ||
    Array.isArray(before) !== Array.isArray(after)
  )
    return false;
  const entries = Object.entries(before);
  if (entries.length !== Object.keys(after).length) return false;
  return entries.every(
    ([key, value]) =>
      Object.hasOwn(after, key) && same(value, Reflect.get(after, key)),
  );
}
