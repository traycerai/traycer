import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * The paragraphs of a body in document order, each with the containers it
 * stands in. A list item, a table cell and a plain paragraph are each one
 * unit, so a change to one of them is told apart from a change to the next.
 */
function unitsOf(body: ProseMirrorNode): readonly string[] {
  const units: string[] = [];
  const visit = (node: ProseMirrorNode, containers: readonly unknown[]) => {
    if (node.isTextblock || node.isAtom || node.childCount === 0) {
      units.push(JSON.stringify([containers, node.toJSON()]));
      return;
    }
    const within = [...containers, node.type.name, node.attrs];
    node.forEach((child) => {
      visit(child, within);
    });
  };
  body.forEach((child) => {
    visit(child, []);
  });
  return units;
}

interface ChangedSpan {
  /** The first changed unit, at the same index in both texts. */
  readonly from: number;
  readonly added: readonly string[];
}

function changedSpan(
  before: readonly string[],
  after: readonly string[],
): ChangedSpan | null {
  const limit = Math.min(before.length, after.length);
  let from = 0;
  while (from < limit && before[from] === after[from]) from += 1;
  if (from === before.length && from === after.length) return null;
  let tail = 0;
  while (tail < limit - from && before.at(-1 - tail) === after.at(-1 - tail))
    tail += 1;
  return {
    from,
    added: after.slice(from, after.length - tail),
  };
}

function countOf(units: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const unit of units) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  return counts;
}

/**
 * Every paragraph the change wrote is in the copy, and none it replaced or
 * deleted is left there.
 */
function holdsOutcome(
  before: readonly string[],
  after: readonly string[],
  copy: readonly string[],
): boolean {
  const [was, is, has] = [before, after, copy].map(countOf);
  return [...new Set([...before, ...after])].every((unit) => {
    const [old, wanted, found] = [was, is, has].map(
      (counts) => counts.get(unit) ?? 0,
    );
    if (wanted === old) return true;
    return wanted > old ? found >= wanted : found <= wanted;
  });
}

/**
 * The changed paragraphs stand at the same index, where nobody else added or
 * removed one.
 */
function sameIndex(
  before: readonly string[],
  after: readonly string[],
  copy: readonly string[],
  { from, added }: ChangedSpan,
): boolean {
  if (copy.length !== after.length) return false;
  return added.every(
    (unit, offset) =>
      (before.length === after.length && before[from + offset] === unit) ||
      copy[from + offset] === unit,
  );
}

/**
 * The changed paragraphs stand next to a paragraph they stood next to in the
 * window: both of them for a deletion, which has nothing else to show where it
 * was, and either one otherwise. An end of the document counts as a neighbour.
 */
function sameNeighbour(
  after: readonly string[],
  copy: readonly string[],
  { from, added }: ChangedSpan,
): boolean {
  const left = after.at(from - 1);
  const right = after.at(from + added.length);
  const isLeft = (index: number) =>
    from === 0 ? index === 0 : index > 0 && copy[index - 1] === left;
  const isRight = (index: number) =>
    right === undefined ? index === copy.length : copy[index] === right;
  for (let at = 0; at + added.length <= copy.length; at += 1) {
    if (!added.every((unit, offset) => copy[at + offset] === unit)) continue;
    const onLeft = isLeft(at);
    const onRight = isRight(at + added.length);
    if (added.length === 0 ? onLeft && onRight : onLeft || onRight) return true;
  }
  return false;
}

/**
 * Whether `copy` already holds the change from `before` to `after`: the same
 * content, marks included, at the same place. A comparison only. Somebody
 * else's change to another paragraph does not matter, one in the same
 * paragraph makes the answer false, and a word elsewhere in the document is
 * never taken for it.
 *
 * A wrong "false" places the change again, which a person can see. A wrong
 * "true" would drop it, so every doubt is answered with false.
 */
export function copyHoldsChange(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  copy: ProseMirrorNode,
): boolean {
  const [was, is, has] = [before, after, copy].map(unitsOf);
  const change = changedSpan(was, is);
  if (change === null) return true;
  return (
    holdsOutcome(was, is, has) &&
    (sameIndex(was, is, has, change) || sameNeighbour(is, has, change))
  );
}
