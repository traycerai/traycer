import type { TaskBotOrderDrop } from "@/components/epic-canvas/dnd/dnd";

/**
 * One bot of a Bots list that a dragged bot can be put before or after: its
 * rank key in the person's order, and its rows in list order, its own row
 * first, then those listed under it.
 */
export interface BotOrderListBlock {
  readonly rankKey: string;
  readonly rowKeys: ReadonlyArray<string>;
}

/** A row the list has mounted, where it is on screen. */
export interface MeasuredListRow {
  readonly key: string;
  readonly top: number;
  readonly bottom: number;
}

/**
 * Where a release at height `y` lands in a Bots list whose placeable bots are
 * `blocks`, in list order, and whose rows, theirs and those around them (a
 * bot still opening above, the Archived group below), are `rowKeys`.
 *
 * The upper half of a bot row places the drop before it. Its lower half and
 * its thread rows place it after the block. Worker rows and paging controls
 * extend the block but refuse drops. A row above the bots goes before the
 * first, a row or space below them after the last. A mounted row counts by
 * its key even when its bot's own row has scrolled away.
 *
 * The line is drawn on the top of the next bot's own row, or on the bottom of
 * the last bot's last row, and the drop counts only where that edge is in
 * view (`viewTop` to `viewBottom`): `null` otherwise, and outside the view.
 */
export function botOrderDropAt(input: {
  readonly blocks: ReadonlyArray<BotOrderListBlock>;
  readonly rowKeys: ReadonlyArray<string>;
  readonly mounted: ReadonlyArray<MeasuredListRow>;
  readonly viewTop: number;
  readonly viewBottom: number;
  readonly y: number;
}): TaskBotOrderDrop | null {
  const { blocks, mounted, viewTop, viewBottom, y } = input;
  const first = blocks.at(0);
  const last = blocks.at(-1);
  if (first === undefined || last === undefined) return null;
  if (y < viewTop || y >= viewBottom) return null;
  const boxes = new Map(mounted.map((row) => [row.key, row]));
  const inView = (edge: number): boolean =>
    edge >= viewTop && edge <= viewBottom;
  const beforeBlock = (index: number): TaskBotOrderDrop | null => {
    const head = boxes.get(blocks[index].rowKeys[0]);
    return head !== undefined && inView(head.top)
      ? { before: blocks[index].rankKey, lineRowKey: head.key, lineEdge: "top" }
      : null;
  };
  const atEnd = (): TaskBotOrderDrop | null => {
    const tail = boxes.get(last.rowKeys.at(-1) ?? "");
    return tail !== undefined && inView(tail.bottom)
      ? { before: null, lineRowKey: tail.key, lineEdge: "bottom" }
      : null;
  };
  const afterBlock = (index: number): TaskBotOrderDrop | null =>
    index + 1 < blocks.length ? beforeBlock(index + 1) : atEnd();
  const row = mounted.find((box) => box.top <= y && y < box.bottom);
  if (row === undefined) {
    const lowest = Math.max(...mounted.map((box) => box.bottom));
    return mounted.length > 0 && y >= lowest ? atEnd() : null;
  }
  if (row.key.startsWith("worker:") || row.key.startsWith("worker-more:"))
    return null;
  const blockIndex = blocks.findIndex((block) =>
    block.rowKeys.includes(row.key),
  );
  if (blockIndex !== -1) {
    const ownRow = blocks[blockIndex].rowKeys[0] === row.key;
    return ownRow && y < (row.top + row.bottom) / 2
      ? beforeBlock(blockIndex)
      : afterBlock(blockIndex);
  }
  return input.rowKeys.indexOf(row.key) <
    input.rowKeys.indexOf(first.rowKeys[0])
    ? beforeBlock(0)
    : atEnd();
}
