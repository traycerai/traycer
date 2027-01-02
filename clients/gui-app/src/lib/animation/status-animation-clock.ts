import { useCallback, useSyncExternalStore } from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/**
 * One shared 25 Hz clock for every long-lived status animation: the run
 * indicator's shimmer and dots, live pulses, braille spinners.
 *
 * Why these are not CSS animations. Blink samples every running CSS / WAAPI
 * animation on the main thread once per display frame and marks its element
 * for style recalc - whether or not the animation is composited, and `steps()`
 * timing does not change that. Each recalc against this app's stylesheet
 * allocates a few KB of Blink (Oilpan) garbage, so a single always-on run
 * indicator at 120 Hz measured ~2.5 MB/s of C++ heap churn, four running
 * chats ~10 MB/s. Oilpan only collects every ~300 MB, keeps the freed pages
 * pooled, and V8's memory reducer never runs while the allocation rate stays
 * that high - the renderer ratcheted to 1.5 GB and stayed there.
 *
 * Writing inline styles from one timer keeps the visuals, costs a fraction of
 * the recalcs, batches every indicator on screen into ONE style/layout/paint
 * pass per tick instead of one per indicator, and stops while the document is
 * hidden.
 *
 * Ticks fall on a 25 Hz grid, and each writer picks its cadence: it is due at
 * the first tick at or after every multiple of its cadence. A sweeping
 * highlight band is motion the eye tracks continuously, and at 12.5 Hz it
 * visibly steps (~7% of a title per frame); its writes measured in the noise,
 * so it runs every tick. A 1 s ping ring or a 1.4 s dot bounce reads fine at
 * 12.5 Hz, and the rings were the one writer with a measurable cost, so they
 * take every second tick. A spinner's cadence is its frame length, so it is
 * due exactly at the ticks where its glyph changes.
 *
 * Every indicator belongs on this one clock. Each tick that writes makes the
 * window draw a whole frame, so writers due at the same tick share its cost,
 * and a second grid with its own tick length would add its frames on top.
 *
 * The clock wakes only at a tick where some on-screen writer is due: a lone
 * 80 ms spinner costs 12.5 wakeups a second, not 25. A skipped tick is one
 * where every writer would have written nothing, so each write lands on the
 * tick it always did. The grid is anchored the way a repeating timer is: a
 * tick that runs late moves the anchor to the grid slot it ran in and never
 * catches up with a burst.
 *
 * Reduced motion is honoured live: the clock does not tick while
 * `prefers-reduced-motion` matches, and `useStatusAnimation` clears its
 * element's inline styles the moment the preference turns on, so the
 * stylesheet's static reduced-motion rules stand; when it turns off again the
 * animations resume.
 *
 * `elapsedMs` is a logical clock (ticks x tick length), not wall time: it
 * freezes while hidden - like a CSS animation would - and is deterministic
 * under fake timers. A skipped tick still counts: between wakeups the clock
 * reads the grid slot the wall clock has reached.
 */
export const STATUS_ANIMATION_TICK_MS = 40;

/** Every tick (25 Hz): motion the eye follows, like a sweeping highlight band. */
export const STATUS_ANIMATION_SMOOTH_CADENCE_MS = STATUS_ANIMATION_TICK_MS;

/** Every second tick (12.5 Hz): slow pulses - ping rings, bouncing dots, the agent meter. */
export const STATUS_ANIMATION_PULSE_CADENCE_MS = STATUS_ANIMATION_TICK_MS * 2;

export type StatusAnimationWriter = (elapsedMs: number) => void;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * One subscribed writer. `element` is the node it animates; `null` means the
 * writer is not tied to a node and always ticks. `onScreen` is the shared
 * IntersectionObserver's last answer for that node, `true` until the first one
 * arrives so a writer already on screen never waits a frame.
 */
interface WriterRegistration {
  readonly cadenceMs: number;
  readonly element: Element | null;
  onScreen: boolean;
  /** The logical time of the next tick at which this writer is due. */
  dueMs: number;
}

interface StatusAnimationClock {
  readonly writers: Map<StatusAnimationWriter, WriterRegistration>;
  readonly writersByElement: Map<Element, Set<StatusAnimationWriter>>;
  /** Writers whose element is on screen (or untracked): the grid runs only while this is > 0. */
  onScreenWriters: number;
  running: boolean;
  timerHandle: number | null;
  /** The logical time the pending timer stands for. */
  timerDueMs: number;
  /** The logical time of the last tick that ran, or the frozen time while stopped. */
  elapsedMs: number;
  /** The wall-clock instant (`performance.now()`) of the grid slot `elapsedMs` names, while running. */
  gridWallMs: number;
}

const clock: StatusAnimationClock = {
  writers: new Map(),
  writersByElement: new Map(),
  onScreenWriters: 0,
  running: false,
  timerHandle: null,
  timerDueMs: 0,
  elapsedMs: 0,
  gridWallMs: 0,
};
let intersectionObserver: IntersectionObserver | null = null;
const reducedMotionSubscribers = new Set<() => void>();
let listenersAttached = false;
let stopVisibility: (() => void) | null = null;
let reducedMotionList: MediaQueryList | null = null;

function queryReducedMotion(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return null;
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

export function prefersReducedMotion(): boolean {
  const list = reducedMotionList ?? queryReducedMotion();
  return list?.matches ?? false;
}

function documentHidden(): boolean {
  return !isDocumentVisible();
}

/** The first tick at which a writer with `cadenceMs` is due after `afterMs`. */
function nextDueMs(afterMs: number, cadenceMs: number): number {
  const boundary = (Math.floor(afterMs / cadenceMs) + 1) * cadenceMs;
  return (
    Math.ceil(boundary / STATUS_ANIMATION_TICK_MS) * STATUS_ANIMATION_TICK_MS
  );
}

/**
 * The logical time now: the last tick that ran, advanced over the skipped
 * ticks the wall clock has since passed, but never onto a due tick that has
 * not run yet.
 */
function currentElapsedMs(): number {
  if (!clock.running) return clock.elapsedMs;
  const passedTicks = Math.floor(
    (performance.now() - clock.gridWallMs) / STATUS_ANIMATION_TICK_MS,
  );
  const gridMs = clock.elapsedMs + passedTicks * STATUS_ANIMATION_TICK_MS;
  const ceilingMs =
    clock.timerHandle === null
      ? gridMs
      : clock.timerDueMs - STATUS_ANIMATION_TICK_MS;
  return Math.max(clock.elapsedMs, Math.min(gridMs, ceilingMs));
}

function tick(): void {
  clock.timerHandle = null;
  const scheduledWallMs =
    clock.gridWallMs + (clock.timerDueMs - clock.elapsedMs);
  const lateTicks = Math.max(
    0,
    Math.floor(
      (performance.now() - scheduledWallMs) / STATUS_ANIMATION_TICK_MS,
    ),
  );
  clock.gridWallMs = scheduledWallMs + lateTicks * STATUS_ANIMATION_TICK_MS;
  clock.elapsedMs = clock.timerDueMs;
  try {
    for (const [writer, registration] of clock.writers) {
      if (!registration.onScreen || registration.dueMs > clock.elapsedMs)
        continue;
      registration.dueMs = nextDueMs(clock.elapsedMs, registration.cadenceMs);
      writer(clock.elapsedMs);
    }
  } finally {
    schedule();
  }
}

/** Arms the timer for the earliest due on-screen writer, keeping one that is already armed for it. */
function schedule(): void {
  if (!clock.running) return;
  let earliestDueMs = Number.POSITIVE_INFINITY;
  for (const registration of clock.writers.values()) {
    if (registration.onScreen && registration.dueMs < earliestDueMs)
      earliestDueMs = registration.dueMs;
  }
  if (earliestDueMs === Number.POSITIVE_INFINITY) return;
  if (clock.timerHandle !== null) {
    if (clock.timerDueMs === earliestDueMs) return;
    window.clearTimeout(clock.timerHandle);
  }
  clock.timerDueMs = earliestDueMs;
  const delayMs =
    clock.gridWallMs + (earliestDueMs - clock.elapsedMs) - performance.now();
  clock.timerHandle = window.setTimeout(tick, Math.max(0, delayMs));
}

function sharedIntersectionObserver(): IntersectionObserver | null {
  if (intersectionObserver !== null) return intersectionObserver;
  if (typeof IntersectionObserver !== "function") return null;
  intersectionObserver = new IntersectionObserver(handleIntersections);
  return intersectionObserver;
}

/**
 * Off screen means what the eye cannot see, decided off the main thread's
 * critical path: the IntersectionObserver reports a node scrolled out of its
 * scroller, clipped away, or outside the viewport, with no layout read in the
 * tick. Concealed keep-alive tab bodies are gated earlier, in the hooks
 * (`useTileBodyVisible`), because `visibility:hidden` still intersects. A
 * hidden chat that rests does not, and counts as off screen here too.
 */
function handleIntersections(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    const subscribed = clock.writersByElement.get(entry.target);
    if (subscribed === undefined) continue;
    for (const writer of Array.from(subscribed)) {
      const registration = clock.writers.get(writer);
      if (registration === undefined) continue;
      setWriterOnScreen(writer, registration, entry.isIntersecting);
    }
  }
}

function observeWriter(
  writer: StatusAnimationWriter,
  element: Element | null,
): void {
  const observer = element === null ? null : sharedIntersectionObserver();
  if (element === null || observer === null) return;
  const subscribed = clock.writersByElement.get(element);
  if (subscribed !== undefined) {
    subscribed.add(writer);
    return;
  }
  clock.writersByElement.set(element, new Set([writer]));
  observer.observe(element);
}

function unobserveWriter(
  writer: StatusAnimationWriter,
  element: Element | null,
): void {
  if (element === null) return;
  const subscribed = clock.writersByElement.get(element);
  if (subscribed === undefined) return;
  subscribed.delete(writer);
  if (subscribed.size > 0) return;
  clock.writersByElement.delete(element);
  intersectionObserver?.unobserve(element);
}

/**
 * A writer coming back on screen is written at once at the SHARED logical
 * time, so it resumes in phase with every other indicator instead of showing
 * the frame it was left at; the clock starts with the first on-screen writer
 * and stops with the last.
 */
function setWriterOnScreen(
  writer: StatusAnimationWriter,
  registration: WriterRegistration,
  onScreen: boolean,
): void {
  if (registration.onScreen === onScreen) return;
  registration.onScreen = onScreen;
  if (!onScreen) {
    clock.onScreenWriters -= 1;
    if (clock.onScreenWriters === 0) stop();
    else schedule();
    return;
  }
  clock.onScreenWriters += 1;
  const nowMs = currentElapsedMs();
  registration.dueMs = nextDueMs(nowMs, registration.cadenceMs);
  writer(nowMs);
  start();
}

/**
 * Runs the clock while a writer is on screen, the document is visible and
 * reduced motion is off; a running clock re-arms for its earliest due writer.
 * A start lays the grid from now, as a fresh repeating timer would, and moves
 * every writer whose due tick passed while stopped to its next one.
 */
function start(): void {
  if (clock.onScreenWriters === 0 || documentHidden() || prefersReducedMotion())
    return;
  if (!clock.running) {
    clock.running = true;
    clock.gridWallMs = performance.now();
    for (const registration of clock.writers.values()) {
      if (registration.dueMs <= clock.elapsedMs) {
        registration.dueMs = nextDueMs(clock.elapsedMs, registration.cadenceMs);
      }
    }
  }
  schedule();
}

function stop(): void {
  if (!clock.running) return;
  clock.elapsedMs = currentElapsedMs();
  clock.running = false;
  if (clock.timerHandle === null) return;
  window.clearTimeout(clock.timerHandle);
  clock.timerHandle = null;
}

function handleVisibilityChange(): void {
  if (documentHidden()) stop();
  else start();
}

function handleReducedMotionChange(): void {
  if (prefersReducedMotion()) stop();
  else start();
  for (const notify of reducedMotionSubscribers) notify();
}

function attachListenersOnce(): void {
  if (listenersAttached || typeof document === "undefined") return;
  listenersAttached = true;
  stopVisibility = subscribeDocumentVisibility(handleVisibilityChange);
  reducedMotionList = queryReducedMotion();
  reducedMotionList?.addEventListener("change", handleReducedMotionChange);
}

function detachListeners(): void {
  if (!listenersAttached) return;
  listenersAttached = false;
  stopVisibility?.();
  stopVisibility = null;
  reducedMotionList?.removeEventListener("change", handleReducedMotionChange);
  reducedMotionList = null;
}

/** The clock's current logical elapsed time, for a first frame drawn before the next tick. */
export function statusAnimationElapsedMs(): number {
  return currentElapsedMs();
}

/**
 * Subscribes a writer to the shared clock at `cadenceMs`; returns the
 * unsubscribe. The writer is ticked at the first tick at or after every
 * multiple of `cadenceMs` on the logical clock. `element` is the node the
 * writer animates: the writer is ticked only while that node is on screen
 * (`null` for a writer tied to no node, which always ticks). A writer whose
 * node is replaced resubscribes with the new one. The clock runs only while
 * at least one subscribed writer is on screen, the document is visible and
 * reduced motion is off; a writer subscribed under reduced motion is simply
 * never ticked until the preference turns off.
 */
export function subscribeStatusAnimation(
  writer: StatusAnimationWriter,
  cadenceMs: number,
  element: Element | null,
): () => void {
  const previous = clock.writers.get(writer);
  if (previous !== undefined) removeWriter(writer, previous);
  // A cadence that is not a positive number of milliseconds (0, negative,
  // NaN) has no multiples to be due at: the writer runs every tick.
  const cadence = cadenceMs > 0 ? cadenceMs : STATUS_ANIMATION_TICK_MS;
  const registration: WriterRegistration = {
    cadenceMs: cadence,
    element,
    onScreen: true,
    dueMs: nextDueMs(currentElapsedMs(), cadence),
  };
  clock.writers.set(writer, registration);
  clock.onScreenWriters += 1;
  observeWriter(writer, element);
  attachListenersOnce();
  start();
  return () => {
    if (clock.writers.get(writer) === registration)
      removeWriter(writer, registration);
  };
}

function removeWriter(
  writer: StatusAnimationWriter,
  registration: WriterRegistration,
): void {
  clock.writers.delete(writer);
  unobserveWriter(writer, registration.element);
  if (registration.onScreen) clock.onScreenWriters -= 1;
  if (clock.onScreenWriters === 0) stop();
  else schedule();
}

function subscribeReducedMotion(notify: () => void): () => void {
  reducedMotionSubscribers.add(notify);
  attachListenersOnce();
  return () => {
    reducedMotionSubscribers.delete(notify);
  };
}

function serverPrefersReducedMotion(): boolean {
  return false;
}

/** Whether `prefers-reduced-motion: reduce` matches, re-rendering when it changes. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    prefersReducedMotion,
    serverPrefersReducedMotion,
  );
}

/**
 * Drives one element from the shared clock; returns the callback ref to put on
 * that element. On attach `write` runs once synchronously (in the commit, so
 * the first frame is already in place before paint) and then on every tick
 * while the element is on screen; `clear` removes what `write` set, and runs
 * when the subscription ends - detach, a host element swapped by a
 * polymorphic `as` (React detaches the old node and attaches the new one), a
 * `write` identity change, or reduced motion turning on - so the stylesheet's
 * static rules take over. Keep `write` and `clear` referentially stable
 * (`useCallback`): the ref changes, and so resubscribes, when either does.
 * Under reduced motion neither runs and nothing subscribes.
 *
 * The target may be an HTML or an SVG element - both carry the inline `style`
 * a writer writes, and a glyph animated in place (a chip's lucide icon) is an
 * `<svg>`, not a wrapper around one. `cadenceMs` is one of the
 * `STATUS_ANIMATION_*_CADENCE_MS` constants.
 *
 * Only an indicator someone can see is ticked. A body that cannot paint
 * unsubscribes: a hidden keep-alive pane (`TopLevelTabHost` keeps inactive
 * tabs under `display:none`) and an unselected tab body kept mounted (retained
 * chats, every terminal tab), both read through
 * `useTileBodyVisible` (`true` outside a pane or tab) - the same gate the
 * stream flush coordinator's hidden tier follows. An element that is mounted
 * and shown but scrolled out or outside the viewport stays subscribed and is
 * simply not ticked until the clock's IntersectionObserver sees it again.
 */
export function useStatusAnimation<T extends HTMLElement | SVGElement>(
  write: (element: T, elapsedMs: number) => void,
  clear: (element: T) => void,
  cadenceMs: number,
): (element: T | null) => (() => void) | undefined {
  const reducedMotion = useReducedMotion();
  const bodyVisible = useTileBodyVisible();
  return useCallback(
    (element: T | null) => {
      if (element === null || reducedMotion || !bodyVisible) return undefined;
      write(element, currentElapsedMs());
      const unsubscribe = subscribeStatusAnimation(
        (elapsed) => {
          write(element, elapsed);
        },
        cadenceMs,
        element,
      );
      return () => {
        unsubscribe();
        clear(element);
      };
    },
    [write, clear, cadenceMs, reducedMotion, bodyVisible],
  );
}

/** Test seam: drops every writer and listener, stops the clock and rewinds it. */
export function resetStatusAnimationClockForTests(): void {
  clock.writers.clear();
  clock.writersByElement.clear();
  clock.onScreenWriters = 0;
  stop();
  clock.elapsedMs = 0;
  clock.gridWallMs = 0;
  clock.timerDueMs = 0;
  intersectionObserver?.disconnect();
  intersectionObserver = null;
  reducedMotionSubscribers.clear();
  detachListeners();
}
