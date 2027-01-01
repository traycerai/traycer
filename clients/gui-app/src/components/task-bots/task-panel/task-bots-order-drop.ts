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
): Projection {
  // Different teammates can share one rank. Draw the order a save would
  // produce, but leave the hole on the exact row the person grabbed.
  const offsets = new Map<string, number>();
  let slot = grabbed.top;
  const drawn = inBotOrder(blocks, (item) => item, entries);
  if (entries !== null) {
    let cursor = blocks[0].top;
    for (const block of drawn) {
      if (block === grabbed) slot = cursor;
      const shift = cursor - block.top;
      if (shift !== 0) for (const key of block.rowKeys) offsets.set(key, shift);
      cursor += block.height;
    }
  }
  return { slot, offsets, entries, drawn, index: drawn.indexOf(grabbed) };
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
  readonly drawn: readonly Block[];
  readonly slot: number;
  readonly offsets: ReadonlyMap<string, number>;
  readonly entries: readonly string[] | null;
  readonly index: number;
}

/** Clamp the head to the visible rows, both at pointer capture and on layout. */
export function liftedHeadTop(
  top: number,
  height: number,
  view: Pick<LiftInput, "layout" | "viewTop" | "viewBottom">,
) {
  const bottom = Math.min(view.layout.height, view.viewBottom);
  return Math.max(0, view.viewTop, Math.min(top, bottom - height));
}

function prepare(input: LiftInput) {
  const { layout, rowKey } = input;
  const blocks = measureBlocks(input.blocks, layout);
  const grabbed = blocks?.find((block) => block.rowKeys[0] === rowKey);
  const head = layout.row(rowKey);
  if (!blocks || !grabbed || !head) return null;
  const height = head.bottom - head.top;
  const shown = [...new Set(blocks.map((block) => block.rankKey))];
  const moved = grabbed.rankKey;
  const others = shown.filter((key) => key !== moved);
  const reorder = input.sorted ? sortedDropBotOrder : movedBotOrder;
  const home = projectOrder(blocks, grabbed, null);
  const putBefore = (before: string | null) => {
    const entries = reorder({ entries: input.entries, shown, moved, before });
    return entries ? projectOrder(blocks, grabbed, entries) : home;
  };
  // A live list can gain or lose rows while the pointer is still. Reapply
  // the saved move to the live order so a move that now does nothing is home.
  const carry = (order: TaskBotLift["order"]) => {
    if (order === "home") return home;
    const drawn = inBotOrder(blocks, (block) => block, order);
    const following = drawn
      .slice(drawn.indexOf(grabbed) + 1)
      .find((block) => block.rankKey !== moved);
    return putBefore(following?.rankKey ?? null);
  };
  const advance = (
    from: Projection,
    direction: number,
    top: number,
    bottom: number,
  ) => {
    let picture = from;
    // A projection can bring separated occurrences of one rank together.
    // Walk the newly drawn neighbours after each step, never reversing
    // direction or crossing back on a stationary release.
    if (!direction) return picture;
    let i = picture.index + direction;
    while (i >= 0 && i < picture.drawn.length) {
      const neighbour = picture.drawn[i];
      const middle =
        neighbour.top +
        (picture.offsets.get(neighbour.rowKeys[0]) ?? 0) +
        neighbour.height / 2;
      if (direction > 0 ? bottom <= middle : top >= middle) break;
      i += direction;
      if (neighbour.rankKey === moved) continue;
      const before =
        direction > 0
          ? (others.at(others.indexOf(neighbour.rankKey) + 1) ?? null)
          : neighbour.rankKey;
      const next = putBefore(before);
      // A crossed occurrence can already have this rank's only position.
      // Keep scanning the same picture until a step advances the slot.
      if ((next.slot - picture.slot) * direction <= 0) continue;
      picture = next;
      i = picture.index + direction;
    }
    return picture;
  };
  let cached = home;
  let lastTop = grabbed.top;
  return (point: LiftInput) => {
    const { y, viewTop, viewBottom, previous } = point;
    if (y < viewTop || y >= viewBottom) return null;
    const top = liftedHeadTop(y - point.grab, height, point);
    const continuing = previous && previous.offsets === cached.offsets;
    const picture = continuing ? cached : carry(previous?.order ?? "home");
    const delta = top - (continuing ? lastTop : picture.slot);
    const direction = Math.sign(delta);
    cached = advance(picture, direction, top, top + height);
    lastTop = top;
    const { slot, offsets, entries } = cached;
    const visible = (edge: number) => edge >= viewTop && edge <= viewBottom;
    return {
      drop: {
        type: "bot" as const,
        rowKey,
        rowKeys: grabbed.rowKeys,
        order: entries ?? ("home" as const),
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
