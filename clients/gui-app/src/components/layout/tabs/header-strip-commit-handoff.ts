import { animate, type MotionValue, type Transition } from "motion/react";
import { appLogger } from "@/lib/logger";
import type { StripAxis } from "@/components/epic-canvas/dnd/strip-axis";
import { HEADER_STRIP_SCROLL_TEST_ID } from "./header-strip-geometry";

/**
 * Rendered-position continuity across the drop commit.
 *
 * THE DEFECT THIS EXISTS FOR. A header tab's rendered position is two terms:
 * its layout slot plus the displacement transform the drag model springs. At
 * the commit those terms change on the SAME frame and in OPPOSITE directions -
 * the DOM reorder moves the slot instantly, while the spring keeps decaying the
 * transform it was already running. The offset is expressed against a baseline
 * that just moved, so the composite lands somewhere neither term intended:
 *
 *   before   slot 613.75 + transform -400.45  =  rendered  213.30  (settled)
 *   commit   slot 213.30 + transform -351.50  =  rendered -138.20  (off-strip)
 *
 * A 351px jump in one frame, then a spring back. Nothing keyed on the TRANSFORM
 * can see it: the transform trace shows an ordinary decay to zero either way.
 * Only rendered position - the quantity the eye tracks - separates the two.
 *
 * THE RULE. At the commit, every item whose baseline moved jumps its transform
 * to whatever preserves its rendered position, then springs to its target. One
 * rule covers both gestures:
 *
 *   commit  the slot moves, so the jump absorbs the move and the tab does not
 *           visibly travel - it was already where it belongs.
 *   cancel  the slot does NOT move, so there is nothing to re-base and the
 *           spring-back is untouched.
 *
 * WHY THIS IS A REGISTRY AND NOT A PER-ITEM EFFECT. It was a per-item effect
 * first, and that reached exactly ONE tab per commit: `TabItem` is memoized, so
 * an item whose props did not change never re-rendered, never ran its effect,
 * and never re-based - while its baseline moved anyway. Whether an item is
 * corrected has to depend on whether its BASELINE MOVED, never on whether React
 * happened to re-render it. So the pass is driven from the strip container's
 * layout boundary, which runs after every child's, and it walks every
 * registered item rather than relying on each to correct itself.
 *
 * That is also why nothing here tests opacity or drag direction. The hidden
 * dragged tab is corrected on the same terms as a visible neighbour; a
 * direction is just a sign; unequal widths are just different deltas. A branch
 * on any of those would be a check whose outcome differs across cases that are
 * the same case.
 *
 * Baselines are measured with the axis's layout offset (`offsetLeft` or
 * `offsetTop`), never `getBoundingClientRect()`. A layout offset excludes
 * transforms by definition, so it reads the slot without
 * having to subtract the very transform being corrected, and it is immune to a
 * scroll landing on the same frame.
 */

/**
 * One strip item's participation in the pass.
 *
 * `target` and `transition` are re-published by the item on every layout pass
 * so the re-base can restart the spring toward the CURRENT target: `jump`
 * cancels the animation in flight, so a jump without a restart would park the
 * item at the re-based value instead of settling it.
 */
interface HeaderStripItemEntry {
  readonly value: MotionValue<number>;
  node: HTMLElement | null;
  target: number;
  transition: Transition;
  lastBaseline: number | null;
}

/**
 * Keyed by the item's MotionValue, which is stable for the life of the item -
 * NOT by its DOM node, which is not. Keying by node captured once at mount left
 * a recreated element stranded under a detached key, where its layout offset
 * reads 0 forever and the item is silently exempt from every commit.
 *
 * The mutable bookkeeping lives here rather than on an object the component
 * owns: a component cannot hold a mutable handle without either reading a ref
 * during render or mutating state, both of which the hook rules forbid.
 */
const entries = new Map<MotionValue<number>, HeaderStripItemEntry>();

export function registerHeaderStripItem(
  value: MotionValue<number>,
): () => void {
  // The node and target are published by the item's own effect, which runs
  // immediately after this one and again on every later render.
  entries.set(value, {
    value,
    node: null,
    target: value.get(),
    transition: { duration: 0 },
    lastBaseline: null,
  });
  return () => {
    entries.delete(value);
  };
}

/**
 * Re-publish an item's element and settle target.
 *
 * Called on EVERY render, because both can change: React can recreate the
 * element, and `jump` cancels the animation in flight so the re-base has to
 * restart one toward the CURRENT target.
 */
export function syncHeaderStripItem(input: {
  readonly value: MotionValue<number>;
  readonly node: HTMLElement | null;
  readonly target: number;
  readonly transition: Transition;
}): void {
  const entry = entries.get(input.value);
  if (entry === undefined) return;
  entry.node = input.node;
  entry.target = input.target;
  entry.transition = input.transition;
}

/**
 * Whether a strip commit is mid-flight.
 *
 * The correction is armed by the commit rather than run on every render: a
 * baseline can move for reasons that are not a drop (a tab closes, the window
 * resizes) and those keep their existing behaviour.
 */
let armed = false;

/** The axis of the strip the passes run on; an arm measures along it. */
let stripAxis: StripAxis | null = null;

/**
 * Arm the next pass, recording every item's slot as drawn NOW. Every caller
 * arms before the move is written, so these are the baselines the commit
 * re-bases against, and a pass that is not armed has to measure nothing.
 */
export function armHeaderStripCommitHandoff(): void {
  armed = true;
  const axis = stripAxis;
  if (axis === null) return;
  for (const entry of entries.values()) {
    entry.lastBaseline =
      entry.node === null ? null : layoutBaselineOf(entry.node, axis);
  }
}

export function isHeaderStripCommitHandoffArmed(): boolean {
  return armed;
}

export function disarmHeaderStripCommitHandoff(): void {
  armed = false;
  seededStarts.clear();
}

/**
 * Where a commit's NEW item starts, by its id: a split pair a drop forms takes
 * the place its target row was drawn at, and moves from there to its own slot
 * as the rows around it do, rather than appearing at its slot while they are
 * still moving.
 */
const seededStarts = new Map<string, number>();

/**
 * Before a commit that replaces `fromItemId` with a new `itemId`, record where
 * `fromItemId` is drawn along `axis` (its slot plus the displacement it shows),
 * so the new item starts there. Nothing is recorded for an item not drawn.
 */
export function seedHeaderStripItemFrom(
  itemId: string,
  fromItemId: string,
  axis: StripAxis,
): void {
  const node = [
    ...document.querySelectorAll<HTMLElement>(
      `[data-testid="${HEADER_STRIP_SCROLL_TEST_ID}"] [data-strip-item-id]`,
    ),
  ].find((candidate) => candidate.dataset.stripItemId === fromItemId);
  if (node === undefined) return;
  const entry = [...entries.values()].find((e) => e.node === node);
  seededStarts.set(
    itemId,
    layoutBaselineOf(node, axis) + (entry?.value.get() ?? 0),
  );
}

/**
 * The transform that leaves rendered position unchanged across a baseline move.
 *
 * `previousBaseline + appliedTransform` is where the item is rendered right
 * now; subtracting the new baseline gives the transform that reproduces that
 * exact position from the new slot.
 */
export function handoffTransformFor(input: {
  readonly previousBaseline: number;
  readonly nextBaseline: number;
  readonly appliedTransform: number;
}): number {
  return input.previousBaseline + input.appliedTransform - input.nextBaseline;
}

/**
 * What one commit pass did, and - more importantly - what it could not do.
 *
 * `uncorrected` is the audit. A strip item that is in the DOM but not in the
 * registry cannot be re-based, and the first version of this mechanism let that
 * pass in silence: `SplitTabItem` renders its own frame and had not been
 * migrated, so a split group - the widest item in the strip - was exempt from
 * every commit in every direction while the tabs around it were corrected.
 * Reporting it is what turns that from an invisible visual defect into a
 * failing assertion.
 */
export interface HeaderStripHandoffReport {
  readonly rebased: readonly string[];
  readonly moved: readonly string[];
  readonly uncorrected: readonly string[];
}

/**
 * An item's slot along `axis`, measured from the same origin for every item:
 * its own layout offset plus those of the positioned ancestors it is measured
 * against in turn. A tab in a group's block is offset within the block, which
 * is itself offset in the strip, and a commit that moves the block moves the
 * tab though its own offset does not change.
 */
function layoutBaselineOf(node: HTMLElement, axis: StripAxis): number {
  let baseline = axis.layoutOffset(node);
  let parent = node.offsetParent;
  while (parent instanceof HTMLElement) {
    baseline += axis.layoutOffset(parent);
    parent = parent.offsetParent;
  }
  return baseline;
}

/**
 * An item the arm did not measure: it mounted in the commit, so there is no
 * slot to preserve a position against. A new item a commit put in another's
 * place (`seededStarts`) starts where that one was and settles into its slot.
 * Otherwise an item that joined late is reported - but not when it carries no
 * displacement: a tab dropped into or out of a group, or the tabs of a group
 * block it re-keyed, mount anew, and a frame that was never drawn at an old
 * position and has no transform to unwind is already at its place.
 */
function firstLayoutOf(
  entry: HeaderStripItemEntry,
  id: string,
  nextBaseline: number,
): "rebased" | "uncorrected" | "placed" {
  const seeded = seededStarts.get(id);
  if (seeded !== undefined) {
    entry.value.jump(seeded - nextBaseline);
    animate(entry.value, entry.target, entry.transition);
    return "rebased";
  }
  return entry.value.get() !== 0 || entry.target !== 0
    ? "uncorrected"
    : "placed";
}

const NOTHING_TO_HAND_OFF: HeaderStripHandoffReport = {
  rebased: [],
  moved: [],
  uncorrected: [],
};

/**
 * Re-base every item whose baseline moved since the arm, then release it.
 *
 * Driven from the strip container's layout effect on every strip layout pass.
 * A pass that is not armed only notes the strip's axis and reads no layout, so
 * a commit no drop caused costs the same however long the strip is. Walking the
 * DOM rather than the registry is deliberate - it is the only way to notice an
 * item that is on screen and NOT registered. Baselines are read along `axis`,
 * the strip's main axis.
 */
export function runHeaderStripCommitHandoff(
  axis: StripAxis,
): HeaderStripHandoffReport {
  stripAxis = axis;
  if (!armed) return NOTHING_TO_HAND_OFF;
  const byNode = new Map<HTMLElement, HeaderStripItemEntry>();
  for (const entry of entries.values()) {
    if (entry.node !== null) byNode.set(entry.node, entry);
  }
  const rebased: string[] = [];
  const moved: string[] = [];
  const uncorrected: string[] = [];
  const nodes = document.querySelectorAll(
    `[data-testid="${HEADER_STRIP_SCROLL_TEST_ID}"] [data-strip-item-id]`,
  );
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    const id = node.getAttribute("data-strip-item-id");
    if (id === null) continue;
    const entry = byNode.get(node);
    if (entry === undefined) {
      // On screen, not participating. Never skip this quietly - that silence is
      // exactly what hid the split group.
      uncorrected.push(id);
      continue;
    }
    const previousBaseline = entry.lastBaseline;
    const nextBaseline = layoutBaselineOf(node, axis);
    entry.lastBaseline = nextBaseline;
    if (previousBaseline === null) {
      const first = firstLayoutOf(entry, id, nextBaseline);
      if (first === "rebased") rebased.push(id);
      if (first === "uncorrected") uncorrected.push(id);
      continue;
    }
    if (previousBaseline === nextBaseline) continue;
    moved.push(id);
    entry.value.jump(
      handoffTransformFor({
        previousBaseline,
        nextBaseline,
        appliedTransform: entry.value.get(),
      }),
    );
    // `jump` cancels the in-flight animation, so the settle has to be restarted
    // explicitly or the item parks at the re-based value.
    animate(entry.value, entry.target, entry.transition);
    rebased.push(id);
  }
  if (uncorrected.length > 0) {
    appLogger.warn(
      "[header-strip] commit reached items that cannot be re-based",
      { uncorrected },
    );
  }
  disarmHeaderStripCommitHandoff();
  return { rebased, moved, uncorrected };
}
