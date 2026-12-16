import { tabRefKey } from "./layout";
import type { TabRef } from "./types";

/**
 * The motion the top tab strip plays for the tab changes a person makes.
 *
 * The coordinator marks what it opened, reopened or is about to close, and
 * the strip reads those marks as its items mount or leave. A tab that appears
 * or disappears any other way - hydration, a split pairing, a draft that
 * becomes a task, a reorder - carries no mark, so it never animates. Marking
 * the gesture rather than diffing the layout is what keeps those structural
 * changes still.
 */

/** Reopened tabs open left to right this far apart... */
const REOPEN_STAGGER_MS = 30;
/** ...and all of them have started by this point, however many there are. */
const REOPEN_STAGGER_CAP_MS = 240;
/**
 * A mark the strip has not read by then belongs to a change it never drew:
 * the tabs sit in a side strip.
 */
const MARK_TTL_MS = 1000;

export interface StripEntrance {
  readonly delayMs: number;
}

interface Mark {
  readonly delayMs: number;
  readonly markedAt: number;
}

const entrances = new Map<string, Mark>();
const reopenGlows = new Map<string, number>();
type ClosingListener = (closingKeys: ReadonlyArray<string>) => void;
const closingListeners = new Set<ClosingListener>();

function isFresh(markedAt: number): boolean {
  return performance.now() - markedAt < MARK_TTL_MS;
}

/**
 * Marks for a strip that never drew them (a side strip) would otherwise pile
 * up; each new gesture sweeps the old ones.
 */
function sweepStaleMarks(): void {
  for (const [key, mark] of entrances)
    if (!isFresh(mark.markedAt)) entrances.delete(key);
  for (const [key, markedAt] of reopenGlows)
    if (!isFresh(markedAt)) reopenGlows.delete(key);
}

/** Tabs an ordinary open added to the strip. */
export function markOpenedTabs(refs: ReadonlyArray<TabRef>): void {
  sweepStaleMarks();
  const markedAt = performance.now();
  for (const ref of refs)
    entrances.set(tabRefKey(ref), { delayMs: 0, markedAt });
}

/**
 * The strip items a reopen opened, one ref each, in strip order. `glowRef` is
 * the tab of a single reopen, which earns the join glow once it is selected so
 * the eye finds it.
 */
export function markReopenedTabs(input: {
  readonly refs: ReadonlyArray<TabRef>;
  readonly glowRef: TabRef | null;
}): void {
  sweepStaleMarks();
  const markedAt = performance.now();
  input.refs.forEach((ref, index) => {
    entrances.set(tabRefKey(ref), {
      delayMs: Math.min(index * REOPEN_STAGGER_MS, REOPEN_STAGGER_CAP_MS),
      markedAt,
    });
  });
  if (input.glowRef !== null)
    reopenGlows.set(tabRefKey(input.glowRef), markedAt);
}

/**
 * The entrance marked for any of `keys` (a split carries two refs). Read, not
 * consumed: StrictMode runs a mount effect, cleans it up and runs it again,
 * and the second run must still find the mark. `settleStripEntrance` clears
 * it once the slot has opened, and a mark nobody settles expires.
 */
export function peekStripEntrance(
  keys: ReadonlyArray<string>,
): StripEntrance | null {
  let entrance: StripEntrance | null = null;
  for (const key of keys) {
    const mark = entrances.get(key);
    if (mark === undefined || !isFresh(mark.markedAt)) continue;
    if (entrance === null || mark.delayMs < entrance.delayMs) {
      entrance = { delayMs: mark.delayMs };
    }
  }
  return entrance;
}

export function settleStripEntrance(keys: ReadonlyArray<string>): void {
  for (const key of keys) entrances.delete(key);
}

/** Whether a single reopen of any of `keys` is still owed its glow. */
export function takeReopenGlow(keys: ReadonlyArray<string>): boolean {
  let owed = false;
  for (const key of keys) {
    const markedAt = reopenGlows.get(key);
    if (markedAt === undefined) continue;
    reopenGlows.delete(key);
    if (isFresh(markedAt)) owed = true;
  }
  return owed;
}

/**
 * Called just before the coordinator removes `refs`, tabs the person closed,
 * while the strip still paints them, so the strip can hold their space and
 * let it close up rather than jump.
 */
export function markClosingTabs(refs: ReadonlyArray<TabRef>): void {
  const closingKeys = refs.map(tabRefKey);
  for (const listener of closingListeners) listener(closingKeys);
}

export function subscribeClosingTabs(listener: ClosingListener): () => void {
  closingListeners.add(listener);
  return () => {
    closingListeners.delete(listener);
  };
}

export function resetStripMotionForTesting(): void {
  entrances.clear();
  reopenGlows.clear();
  closingListeners.clear();
}
