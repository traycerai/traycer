/** Where a strip drop's insertion line is drawn: on one drawn row's edge. */
export interface StripDropLine {
  readonly index: number;
  readonly side: "before" | "after";
}

/**
 * Where the insertion line of a drop at `dropIndex` (before the drawn row at
 * that index, or after the last) is drawn, given how many rows are drawn and
 * the row being dragged, which leaves its own slot: the drop sits between the
 * rows on either side of it, not against the dragged row. Null when no row can
 * carry it.
 */
export function stripDropLine(
  rowCount: number,
  dropIndex: number | null,
  sourceIndex: number | null,
): StripDropLine | null {
  if (dropIndex === null) return null;
  const at = (index: number): number | null =>
    index >= 0 && index < rowCount ? index : null;
  const before = at(
    dropIndex - 1 === sourceIndex ? dropIndex - 2 : dropIndex - 1,
  );
  const after = at(dropIndex === sourceIndex ? dropIndex + 1 : dropIndex);
  if (after !== null) return { index: after, side: "before" };
  return before === null ? null : { index: before, side: "after" };
}

/** The line's side on the row at `index`, null when it is drawn elsewhere. */
export function rowDropSide(
  line: StripDropLine | null,
  index: number,
): "before" | "after" | null {
  return line?.index === index ? line.side : null;
}
