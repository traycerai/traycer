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
  /** Viewport y of the first virtual row. All other y values are list-relative. */
  readonly origin: number;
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
  const after = (key: string) => others.at(others.indexOf(key) + 1) ?? null;
  const reorder = input.sorted ? sortedDropBotOrder : movedBotOrder;
  const home = projectOrder(blocks, grabbed, null);
  const putBefore = (before: string | null) => {
    const entries = reorder({ entries: input.entries, shown, moved, before });
    return entries ? projectOrder(blocks, grabbed, entries) : home;
  };
  // Anchor only to a rank in both pictures. A newly loaded bot can be
  // anywhere in the live order, even when it predates every visible bot.
  const carry = (order: TaskBotLift["order"], last: LiftInput | null) => {
    if (order === "home" || !last) return home;
    const old = new Set(last.blocks.map((block) => block.rankKey));
    const live = new Set(shown);
    const surviving = order.filter((key) => old.has(key) && live.has(key));
    const index = surviving.indexOf(moved);
    if (index < 0) return home;
    if (index === 0) return surviving[1] ? putBefore(surviving[1]) : home;
    return putBefore(after(surviving[index - 1]));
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
        direction > 0 ? after(neighbour.rankKey) : neighbour.rankKey;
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
  return (point: LiftInput, last: LiftInput | null, travel: number | null) => {
    const { y, viewTop, viewBottom, previous } = point;
    if (y < viewTop || y >= viewBottom) return null;
    const top = liftedHeadTop(y - point.grab, height, point);
    const continuing = previous && previous.offsets === cached.offsets;
    const picture = continuing
      ? cached
      : carry(previous?.order ?? "home", last);
    const delta = travel ?? y - point.grab - grabbed.top;
    cached = advance(picture, Math.sign(delta), top, top + height);
    const { slot, offsets, entries } = cached;
    const visible = (edge: number) => edge >= viewTop && edge <= viewBottom;
    return {
      drop: {
        type: "bot" as const,
        rowKey,
        rowKeys: grabbed.rowKeys,
        order: entries ?? ("home" as const),
        offsets,
      },
      canSave:
        entries !== null &&
        y >= 0 &&
        (visible(slot) || visible(slot + grabbed.height)),
      translate: top - slot,
      entries,
      moved: grabbed.rankKey,
    };
  };
}

interface Landing {
  readonly drop: TaskBotLift;
  readonly canSave: boolean;
  readonly translate: number;
  readonly entries: readonly string[] | null;
  readonly moved: string;
}

function sameList(last: LiftInput, input: LiftInput) {
  return (
    last.layout === input.layout &&
    last.blocks === input.blocks &&
    last.rowKey === input.rowKey &&
    last.entries === input.entries &&
    last.sorted === input.sorted
  );
}

/** Only a preview updates the placement baseline. Moving the floating
 * head ahead of the sensor must not consume the last pointer movement. */
export function createBotLiftProjector() {
  let last: LiftInput | null = null;
  let project:
    | ((
        point: LiftInput,
        previous: LiftInput | null,
        travel: number | null,
      ) => Landing | null)
    | null = null;
  return {
    preview: (input: LiftInput): Landing | null => {
      if (!last || !sameList(last, input)) project = prepare(input);
      // Scroll moves the pointer in list coordinates. Resizing a block doesn't.
      const travel = last && input.previous ? input.y - last.y : null;
      const result = project?.(input, last, travel) ?? null;
      last = input;
      return result;
    },
    release: (input: LiftInput): Landing | null => {
      if (
        !last ||
        !project ||
        input.previous?.rowKey !== last.rowKey ||
        input.rowKey !== last.rowKey
      )
        return null;
      // Only the pointer's final travel counts against the pictured neighbours.
      // A scroll tick may already have changed the live boxes before paint.
      const travel = input.origin + input.y - (last.origin + last.y);
      const final = project(
        { ...last, previous: input.previous, y: last.y + travel },
        last,
        travel,
      );
      if (!final) return null;
      // Recheck the resulting slot in the live viewport. A departed neighbour
      // can turn a sorted drop back into a no-op, but cannot cause a crossing.
      const live = sameList(last, input) ? project : prepare(input);
      return live?.({ ...input, previous: final.drop }, last, 0) ?? null;
    },
  };
}
