import type { TaskBotLift } from "@/components/epic-canvas/dnd/dnd";
import {
  inBotOrder,
  movedBotOrder,
  sortedDropBotOrder,
  type BotRank,
} from "@/lib/bots-in-tasks/bot-order";

/** The first row is the bot itself. Its threads, workers and controls travel with it. */
export interface BotOrderListBlock extends BotRank {
  readonly rowKeys: readonly string[];
}

/** Home coordinates relative to the start of the virtual rows, including unmounted rows. */
export interface BotOrderLayout {
  readonly height: number;
  readonly row: (key: string) => { top: number; bottom: number } | undefined;
}

interface Block extends BotOrderListBlock {
  readonly top: number;
  readonly height: number;
}

/**
 * Cross neighbours from the current gap. After removing the grabbed block
 * the preceding middles are already in place, the following ones still
 * need the gap's height. Only the lifted head crosses a middle.
 */
function place(
  others: readonly Block[],
  grabbed: Block,
  home: number,
  lift: { top: number; bottom: number; previous: TaskBotLift | null },
): number {
  const middle = (block: Block) =>
    block.top +
    block.height / 2 -
    (block.top > grabbed.top ? grabbed.height : 0);
  const { top, bottom, previous } = lift;
  let index = home;
  if (previous) {
    const next =
      previous.beforeRowKey === null
        ? others.length
        : others.findIndex(
            (block) => block.rowKeys[0] === previous.beforeRowKey,
          );
    if (next >= 0) index = next;
  }
  while (
    index < others.length &&
    bottom > middle(others[index]) + grabbed.height
  )
    index++;
  while (index > 0 && top < middle(others[index - 1])) index--;
  return index;
}

function measureBlocks(
  rows: readonly BotOrderListBlock[],
  layout: BotOrderLayout,
): Block[] | null {
  const blocks: Block[] = [];
  for (const block of rows) {
    const first = layout.row(block.rowKeys[0]);
    const last = layout.row(block.rowKeys[block.rowKeys.length - 1]);
    if (!first || !last) return null;
    blocks.push({ ...block, top: first.top, height: last.bottom - first.top });
  }
  return blocks;
}

function projectOrder(
  blocks: readonly Block[],
  grabbed: Block,
  entries: readonly string[] | null,
) {
  // Different teammates can share one rank. Draw the order a save would
  // produce, but leave the hole on the exact row the person grabbed.
  const offsets = new Map<string, number>();
  let slot = grabbed.top;
  if (entries !== null) {
    let cursor = blocks[0].top;
    for (const block of inBotOrder(blocks, (item) => item, entries)) {
      if (block === grabbed) slot = cursor;
      const shift = cursor - block.top;
      if (shift !== 0) for (const key of block.rowKeys) offsets.set(key, shift);
      cursor += block.height;
    }
  }
  return { slot, offsets };
}

export function projectBotLift(input: {
  readonly blocks: readonly BotOrderListBlock[];
  readonly layout: BotOrderLayout;
  readonly rowKey: string;
  readonly grab: number;
  readonly y: number;
  readonly viewTop: number;
  readonly viewBottom: number;
  readonly previous: TaskBotLift | null;
  readonly entries: readonly string[];
  readonly sorted: boolean;
}): {
  readonly drop: TaskBotLift;
  readonly translate: number;
  readonly entries: readonly string[] | null;
  readonly moved: string;
} | null {
  const { layout, rowKey, y, viewTop, viewBottom, previous } = input;
  const head = layout.row(rowKey);
  if (!head || y < viewTop || y >= viewBottom) return null;
  const blocks = measureBlocks(input.blocks, layout);
  if (!blocks) return null;
  const home = blocks.findIndex((block) => block.rowKeys[0] === rowKey);
  if (home < 0) return null;
  const grabbed = blocks[home];
  const others = blocks.filter((block) => block !== grabbed);
  const height = head.bottom - head.top;
  const top = Math.max(
    0,
    viewTop,
    Math.min(y - input.grab, Math.min(layout.height, viewBottom) - height),
  );
  const index = place(others, grabbed, home, {
    top,
    bottom: top + height,
    previous,
  });
  const move = {
    entries: input.entries,
    shown: blocks.map((block) => block.rankKey),
    moved: grabbed.rankKey,
    before: others.at(index)?.rankKey ?? null,
  };
  const reorder = input.sorted ? sortedDropBotOrder : movedBotOrder;
  const entries = index === home ? null : reorder(move);
  const { slot, offsets } = projectOrder(blocks, grabbed, entries);
  const visible = (edge: number) => edge >= viewTop && edge <= viewBottom;
  return {
    drop: {
      type: "bot",
      rowKey,
      rowKeys: grabbed.rowKeys,
      beforeRowKey: others.at(index)?.rowKeys[0] ?? null,
      offsets,
      canSave:
        entries !== null &&
        y >= 0 &&
        (visible(slot) || visible(slot + grabbed.height)),
    },
    translate: top - slot,
    entries,
    moved: grabbed.rankKey,
  };
}
