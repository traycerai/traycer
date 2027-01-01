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

interface Neighbour {
  readonly key: string;
  readonly rankKey: string;
  readonly middle: number;
}

/** A rank has one destination. Its rows occupy one span in the order
 * a save would draw, even if they were apart before the first move. */
function neighbours(blocks: readonly Block[], grabbed: Block) {
  const groups = new Map<string, { key: string; height: number }>();
  for (const block of blocks) {
    const group = groups.get(block.rankKey);
    if (group) group.height += block.height;
    else
      groups.set(block.rankKey, {
        key: block.rowKeys[0],
        height: block.height,
      });
  }
  const others: Neighbour[] = [];
  let home = 0;
  let rankHeight = 0;
  let cursor = blocks[0].top;
  for (const [rankKey, group] of groups) {
    if (rankKey === grabbed.rankKey) {
      home = others.length;
      rankHeight = group.height;
      continue;
    }
    others.push({ key: group.key, rankKey, middle: cursor + group.height / 2 });
    cursor += group.height;
  }
  return { others, home, rankHeight };
}

/** If the following bot left, keep the gap after the last bot crossed. */
function currentGap(
  others: readonly Neighbour[],
  home: number,
  previous: TaskBotLift | null,
) {
  if (!previous) return home;
  if (previous.beforeRowKey === null) return others.length;
  const next = others.findIndex((n) => n.key === previous.beforeRowKey);
  if (next >= 0) return next;
  const prior = others.findIndex((n) => n.key === previous.afterRowKey);
  return prior < 0 ? home : prior + 1;
}

/** Middles exclude the dragged rank. Only following neighbours need the
 * space occupied by its block. Cross them with the head alone. */
function place(
  others: readonly Neighbour[],
  gap: number,
  height: number,
  lift: { top: number; bottom: number },
) {
  let index = gap;
  while (index < others.length && lift.bottom > others[index].middle + height)
    index++;
  while (index > 0 && lift.top < others[index - 1].middle) index--;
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

interface LiftInput {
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
}

interface Projection {
  readonly slot: number;
  readonly offsets: ReadonlyMap<string, number>;
  readonly entries: readonly string[] | null;
  readonly index: number;
}

function prepare(input: LiftInput) {
  const { layout, rowKey } = input;
  const blocks = measureBlocks(input.blocks, layout);
  const grabbed = blocks?.find((block) => block.rowKeys[0] === rowKey);
  const head = layout.row(rowKey);
  if (!blocks || !grabbed || !head) return null;
  const height = head.bottom - head.top;
  const { others, home, rankHeight } = neighbours(blocks, grabbed);
  const shown = blocks.map((block) => block.rankKey);
  const reorder = input.sorted ? sortedDropBotOrder : movedBotOrder;
  let cached: Projection | null = null;
  const project = (index: number) => {
    if (cached?.index === index) return cached;
    const entries =
      index === home
        ? null
        : reorder({
            entries: input.entries,
            shown,
            moved: grabbed.rankKey,
            before: others.at(index)?.rankKey ?? null,
          });
    cached = { index, entries, ...projectOrder(blocks, grabbed, entries) };
    return cached;
  };
  return (point: LiftInput) => {
    const { y, viewTop, viewBottom, previous } = point;
    if (y < viewTop || y >= viewBottom) return null;
    const top = Math.max(
      0,
      viewTop,
      Math.min(y - point.grab, Math.min(layout.height, viewBottom) - height),
    );
    const gap =
      previous && cached?.offsets === previous.offsets
        ? cached.index
        : currentGap(others, home, previous);
    const index =
      top === grabbed.top && gap === home
        ? home
        : place(others, gap, rankHeight, { top, bottom: top + height });
    const { slot, offsets, entries } = project(index);
    const visible = (edge: number) => edge >= viewTop && edge <= viewBottom;
    return {
      drop: {
        type: "bot" as const,
        rowKey,
        rowKeys: grabbed.rowKeys,
        beforeRowKey: others.at(index)?.key ?? null,
        afterRowKey: index > 0 ? others[index - 1].key : null,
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
  };
}

/** One cache per list. A committed layout replaces the geometry, a pointer
 * within the same gap only moves the head and rechecks the visible edges. */
export function createBotLiftProjector() {
  let previous: LiftInput | null = null;
  let project:
    | ((point: LiftInput) => {
        drop: TaskBotLift;
        translate: number;
        entries: readonly string[] | null;
        moved: string;
      } | null)
    | null = null;
  return (input: LiftInput) => {
    if (
      previous?.layout !== input.layout ||
      previous.blocks !== input.blocks ||
      previous.rowKey !== input.rowKey ||
      previous.entries !== input.entries ||
      previous.sorted !== input.sorted
    ) {
      previous = input;
      project = prepare(input);
    }
    return project?.(input) ?? null;
  };
}
