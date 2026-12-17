import { flushSync } from "react-dom";

/**
 * The unmount of a top-level tab the retention cap evicts, held until the
 * first frame after the eviction is committed.
 *
 * When a tab becomes active past `retainedTopLevelSurfaces`, the least
 * recently used hidden tab is evicted. It is already hidden, so nothing the
 * person sees depends on when it unmounts, but its unmount - the hosted chat's
 * teardown, its transcript's scroll capture, its editor - ran inside the
 * keypress that evicted it, and so ahead of the keys queued behind that
 * keypress. Opening a new task with the keyboard on a window with six open
 * tabs paid it every time.
 *
 * So the eviction is DECIDED exactly where it always was, by the same recency
 * rule, and only the unmount waits. Both keep-alive layers - `TopLevelTabHost`
 * and the hosted chat membership (`tile-surface-membership.ts`) - keep a held
 * tab mounted exactly as it already was, hidden, until a task posted from the
 * next animation frame releases it. That frame has already dispatched the
 * input queued behind the evicting keypress, and the task runs after the frame
 * is committed, so the teardown no longer stands between a keypress and the
 * frame that shows what it did.
 *
 * Nothing may come out differently because of when the release happens.
 * Anything that would observe the held tab completes its unmount first,
 * synchronously, in the same update:
 *
 * - the tab is retained again (activated): it is released and its
 *   INCARNATION advances, so both layers mount it fresh under a new key, as
 *   they would mount a tab that had already been evicted - never the held
 *   instance;
 * - a second eviction: the first hold is released in the same update;
 * - its epic is parked, or its tab is closed (`tile-surface-membership.ts`);
 * - the document is hidden - no frame would come - or the page is hidden on
 *   its way out (`pagehide`), which completes the unmount with `flushSync`
 *   before the window goes.
 *
 * A hold is only ever taken while the document is visible; otherwise the
 * eviction unmounts in its own update, as before.
 */
export interface EvictedSurfaceHold {
  /** Tab ref keys (`tabRefKey`) evicted by the cap whose unmount is held. */
  readonly held: ReadonlySet<string>;
  /**
   * How many times each tab ref key was retained again while held. A key
   * absent here is at incarnation 0. Mount keys carry it, so a tab retained
   * again while held mounts fresh instead of reusing the held instance.
   */
  readonly incarnations: ReadonlyMap<string, number>;
}

const EMPTY_HOLD: EvictedSurfaceHold = {
  held: new Set(),
  incarnations: new Map(),
};

let hold: EvictedSurfaceHold = EMPTY_HOLD;
// Bumped whenever the held set is replaced or released, so a frame or task
// scheduled for an earlier hold can never release a later one.
let holdGeneration = 0;
let scheduledFrame: number | null = null;
let scheduledTask: number | null = null;
let lifecycleListenersAttached = false;
const listeners = new Set<() => void>();

export function getEvictedSurfaceHold(): EvictedSurfaceHold {
  return hold;
}

export function subscribeEvictedSurfaceHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The React key of what is mounted for `key` (a tab ref key, or a hosted
 * record's instance id) at its incarnation in `incarnations`.
 */
export function evictedSurfaceMountKey(
  key: string,
  incarnations: ReadonlyMap<string, number>,
): string {
  const incarnation = incarnations.get(key) ?? 0;
  return incarnation === 0 ? key : `${key}#${incarnation}`;
}

/**
 * Holds the unmount of `refKeys`, just evicted by the cap, until the first
 * frame after this update is committed. Replaces any earlier hold: that one's
 * tabs unmount in this same update. With the document hidden no hold is
 * taken, and the eviction unmounts now.
 */
export function holdEvictedSurfaces(refKeys: ReadonlyArray<string>): void {
  if (refKeys.length === 0) return;
  if (!canWaitForNextFrame()) {
    releaseEvictedSurfaces(hold.held, false);
    return;
  }
  cancelScheduledRelease();
  holdGeneration += 1;
  publish({ held: new Set(refKeys), incarnations: hold.incarnations });
  scheduleRelease(holdGeneration);
  attachLifecycleListeners();
}

/**
 * Releases the held tabs among `refKeys` now. With `reincarnate`, each
 * released key's incarnation advances, so a tab retained again while held
 * mounts fresh.
 */
export function releaseEvictedSurfaces(
  refKeys: Iterable<string>,
  reincarnate: boolean,
): void {
  const releasing = new Set(
    Array.from(refKeys).filter((key) => hold.held.has(key)),
  );
  if (releasing.size === 0) return;
  const held = new Set(
    Array.from(hold.held).filter((key) => !releasing.has(key)),
  );
  let incarnations = hold.incarnations;
  if (reincarnate) {
    const next = new Map(incarnations);
    for (const key of releasing) next.set(key, (next.get(key) ?? 0) + 1);
    incarnations = next;
  }
  if (held.size === 0) {
    cancelScheduledRelease();
    holdGeneration += 1;
    detachLifecycleListeners();
  }
  publish({ held, incarnations });
}

/**
 * Drops the incarnation of every key not in `liveRefKeys`. A closed tab has no
 * instance left to tell apart from, so its key can go back to incarnation 0.
 */
export function forgetEvictedSurfaceIncarnations(
  liveRefKeys: ReadonlySet<string>,
): void {
  if (hold.incarnations.size === 0) return;
  const kept = new Map(
    Array.from(hold.incarnations).filter(([key]) => liveRefKeys.has(key)),
  );
  if (kept.size === hold.incarnations.size) return;
  publish({ held: hold.held, incarnations: kept });
}

export function resetEvictedSurfaceHoldForTesting(): void {
  cancelScheduledRelease();
  holdGeneration += 1;
  detachLifecycleListeners();
  hold = EMPTY_HOLD;
}

function publish(next: EvictedSurfaceHold): void {
  hold = next;
  listeners.forEach((listener) => listener());
}

function canWaitForNextFrame(): boolean {
  return (
    typeof document !== "undefined" &&
    document.visibilityState === "visible" &&
    typeof requestAnimationFrame === "function"
  );
}

function scheduleRelease(generation: number): void {
  // The animation frame after this update runs after the input queued behind
  // the evicting keypress has been dispatched; a task posted from it runs once
  // that frame is committed.
  scheduledFrame = requestAnimationFrame(() => {
    scheduledFrame = null;
    if (generation !== holdGeneration) return;
    scheduledTask = window.setTimeout(() => {
      scheduledTask = null;
      if (generation !== holdGeneration) return;
      releaseEvictedSurfaces(hold.held, false);
    }, 0);
  });
}

function cancelScheduledRelease(): void {
  if (scheduledFrame !== null) {
    cancelAnimationFrame(scheduledFrame);
    scheduledFrame = null;
  }
  if (scheduledTask !== null) {
    window.clearTimeout(scheduledTask);
    scheduledTask = null;
  }
}

function releaseOnHiddenDocument(): void {
  if (document.visibilityState !== "visible") {
    releaseEvictedSurfaces(hold.held, false);
  }
}

function releaseBeforePageGoes(): void {
  // The page is on its way out: the teardown has to commit before it does.
  flushSync(() => releaseEvictedSurfaces(hold.held, false));
}

function attachLifecycleListeners(): void {
  if (lifecycleListenersAttached) return;
  lifecycleListenersAttached = true;
  document.addEventListener("visibilitychange", releaseOnHiddenDocument);
  window.addEventListener("pagehide", releaseBeforePageGoes);
}

function detachLifecycleListeners(): void {
  if (!lifecycleListenersAttached) return;
  lifecycleListenersAttached = false;
  document.removeEventListener("visibilitychange", releaseOnHiddenDocument);
  window.removeEventListener("pagehide", releaseBeforePageGoes);
}
