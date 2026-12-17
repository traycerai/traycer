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
 * keypress.
 *
 * So the eviction is DECIDED exactly where it always was, by the same recency
 * rule, and only the unmount waits: both keep-alive layers - `TopLevelTabHost`
 * and the hosted chat membership (`tile-surface-membership.ts`) - keep a held
 * tab mounted exactly as it already was, hidden, until a task posted from the
 * next animation frame releases it. That task runs after the frame is
 * committed.
 *
 * Nothing may come out differently because of when the release happens.
 * Anything that would observe the held tab completes its unmount first,
 * synchronously:
 *
 * - the tab is retained again (activated): it becomes RELEASING. Both layers
 *   leave it out until `TopLevelTabHost` has committed a render without it,
 *   then mount it fresh - the two commits an already-evicted tab gets;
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
   * Held tabs that were retained again. Left out of both layers until the
   * tab host has committed without them, so they mount fresh after.
   */
  readonly releasing: ReadonlySet<string>;
}

const EMPTY_HOLD: EvictedSurfaceHold = {
  held: new Set(),
  releasing: new Set(),
};

let hold: EvictedSurfaceHold = EMPTY_HOLD;
// Bumped whenever the held set is replaced or emptied, so a frame or task
// scheduled for an earlier hold can never release a later one.
let holdGeneration = 0;
let scheduledFrame: number | null = null;
let scheduledTask: number | null = null;
let lifecycleListenersAttached = false;
// How many mounted tab hosts leave releasing tabs out and acknowledge it.
// With none, nothing is mounted to leave, so no tab is left releasing.
let renderers = 0;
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
 * Holds the unmount of `refKeys`, just evicted by the cap, until the first
 * frame after this update is committed. Replaces any earlier hold: that one's
 * tabs unmount in this same update. With the document hidden no hold is
 * taken, and the eviction unmounts now.
 */
export function holdEvictedSurfaces(refKeys: ReadonlyArray<string>): void {
  if (refKeys.length === 0) return;
  if (!canWaitForNextFrame()) {
    releaseEvictedSurfaces(hold.held);
    return;
  }
  cancelScheduledRelease();
  holdGeneration += 1;
  publish({ held: new Set(refKeys), releasing: hold.releasing });
  scheduleRelease(holdGeneration);
  attachLifecycleListeners();
}

/** Releases the held tabs among `refKeys` now: they unmount in this update. */
export function releaseEvictedSurfaces(refKeys: Iterable<string>): void {
  const released = new Set(
    Array.from(refKeys).filter((key) => hold.held.has(key)),
  );
  if (released.size === 0) return;
  publishHeld(
    new Set(Array.from(hold.held).filter((key) => !released.has(key))),
    hold.releasing,
  );
}

/**
 * The held tabs among `refKeys` were retained again. They leave both layers
 * until the tab host acknowledges a commit without them, then mount fresh.
 */
export function remountEvictedSurfaces(refKeys: Iterable<string>): void {
  const retainedAgain = new Set(
    Array.from(refKeys).filter((key) => hold.held.has(key)),
  );
  if (retainedAgain.size === 0) return;
  publishHeld(
    new Set(Array.from(hold.held).filter((key) => !retainedAgain.has(key))),
    renderers === 0
      ? hold.releasing
      : new Set([...hold.releasing, ...retainedAgain]),
  );
}

/** The tab host has committed a render without `refKeys`. */
export function acknowledgeEvictedSurfacesLeft(
  refKeys: ReadonlyArray<string>,
): void {
  const left = new Set(refKeys);
  const releasing = new Set(
    Array.from(hold.releasing).filter((key) => !left.has(key)),
  );
  if (releasing.size === hold.releasing.size) return;
  publish({ held: hold.held, releasing });
}

/**
 * Registers a mounted tab host, which leaves releasing tabs out and
 * acknowledges each commit without them.
 */
export function registerEvictedSurfaceRenderer(): () => void {
  renderers += 1;
  return () => {
    renderers -= 1;
    if (renderers === 0 && hold.releasing.size > 0) {
      publish({ held: hold.held, releasing: new Set() });
    }
  };
}

export function resetEvictedSurfaceHoldForTesting(): void {
  cancelScheduledRelease();
  holdGeneration += 1;
  detachLifecycleListeners();
  hold = EMPTY_HOLD;
}

function publishHeld(
  held: ReadonlySet<string>,
  releasing: ReadonlySet<string>,
): void {
  if (held.size === 0) {
    cancelScheduledRelease();
    holdGeneration += 1;
    detachLifecycleListeners();
  }
  publish({ held, releasing });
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
  // A task posted from the next animation frame runs once that frame is
  // committed.
  scheduledFrame = requestAnimationFrame(() => {
    scheduledFrame = null;
    if (generation !== holdGeneration) return;
    scheduledTask = window.setTimeout(() => {
      scheduledTask = null;
      if (generation !== holdGeneration) return;
      releaseEvictedSurfaces(hold.held);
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
    releaseEvictedSurfaces(hold.held);
  }
}

function releaseBeforePageGoes(): void {
  // The page is on its way out: the teardown has to commit before it does.
  flushSync(() => releaseEvictedSurfaces(hold.held));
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
