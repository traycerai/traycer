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

/** Every second tick (12.5 Hz): slow pulses - ping rings, bouncing dots. */
export const STATUS_ANIMATION_PULSE_CADENCE_MS = STATUS_ANIMATION_TICK_MS * 2;

/** 20 Hz grid for the side-strip agent meter's 1.6 s breathing pulse (32 steps, 50 ms each). */
const STATUS_ANIMATION_METER_TICK_MS = 50;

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

interface ClockGrid {
  readonly tickMs: number;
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

function createClockGrid(tickMs: number): ClockGrid {
  return {
    tickMs,
    writers: new Map(),
    writersByElement: new Map(),
    onScreenWriters: 0,
    running: false,
    timerHandle: null,
    timerDueMs: 0,
    elapsedMs: 0,
    gridWallMs: 0,
  };
}

const defaultGrid = createClockGrid(STATUS_ANIMATION_TICK_MS);
const meterGrid = createClockGrid(STATUS_ANIMATION_METER_TICK_MS);
const grids: readonly ClockGrid[] = [defaultGrid, meterGrid];
const observedElementCounts = new Map<Element, number>();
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
function nextDueMs(afterMs: number, cadenceMs: number, tickMs: number): number {
  const boundary = (Math.floor(afterMs / cadenceMs) + 1) * cadenceMs;
  return Math.ceil(boundary / tickMs) * tickMs;
}

/**
 * The logical time now: the last tick that ran, advanced over the skipped
 * ticks the wall clock has since passed, but never onto a due tick that has
 * not run yet.
 */
function currentElapsedMs(grid: ClockGrid): number {
  if (!grid.running) return grid.elapsedMs;
  const passedTicks = Math.floor(
    (performance.now() - grid.gridWallMs) / grid.tickMs,
  );
  const gridMs = grid.elapsedMs + passedTicks * grid.tickMs;
  const ceilingMs =
    grid.timerHandle === null ? gridMs : grid.timerDueMs - grid.tickMs;
  return Math.max(grid.elapsedMs, Math.min(gridMs, ceilingMs));
}

function tick(grid: ClockGrid): void {
  grid.timerHandle = null;
  const scheduledWallMs = grid.gridWallMs + (grid.timerDueMs - grid.elapsedMs);
  const lateTicks = Math.max(
    0,
    Math.floor((performance.now() - scheduledWallMs) / grid.tickMs),
  );
  grid.gridWallMs = scheduledWallMs + lateTicks * grid.tickMs;
  grid.elapsedMs = grid.timerDueMs;
  try {
    for (const [writer, registration] of grid.writers) {
      if (!registration.onScreen || registration.dueMs > grid.elapsedMs)
        continue;
      registration.dueMs = nextDueMs(
        grid.elapsedMs,
        registration.cadenceMs,
        grid.tickMs,
      );
      writer(grid.elapsedMs);
    }
  } finally {
    schedule(grid);
  }
}

/** Arms the timer for the earliest due on-screen writer, keeping one that is already armed for it. */
function schedule(grid: ClockGrid): void {
  if (!grid.running) return;
  let earliestDueMs = Number.POSITIVE_INFINITY;
  for (const registration of grid.writers.values()) {
    if (registration.onScreen && registration.dueMs < earliestDueMs)
      earliestDueMs = registration.dueMs;
  }
  if (earliestDueMs === Number.POSITIVE_INFINITY) return;
  if (grid.timerHandle !== null) {
    if (grid.timerDueMs === earliestDueMs) return;
    window.clearTimeout(grid.timerHandle);
  }
  grid.timerDueMs = earliestDueMs;
  const delayMs =
    grid.gridWallMs + (earliestDueMs - grid.elapsedMs) - performance.now();
  grid.timerHandle = window.setTimeout(() => tick(grid), Math.max(0, delayMs));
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
    for (const grid of grids) {
      const subscribed = grid.writersByElement.get(entry.target);
      if (subscribed === undefined) continue;
      for (const writer of Array.from(subscribed)) {
        const registration = grid.writers.get(writer);
        if (registration === undefined) continue;
        setWriterOnScreen(grid, writer, registration, entry.isIntersecting);
      }
    }
  }
}

function observeWriter(
  grid: ClockGrid,
  writer: StatusAnimationWriter,
  element: Element | null,
): void {
  const observer = element === null ? null : sharedIntersectionObserver();
  if (element === null || observer === null) return;
  const subscribed = grid.writersByElement.get(element);
  if (subscribed !== undefined) {
    subscribed.add(writer);
    return;
  }
  grid.writersByElement.set(element, new Set([writer]));
  const previousCount = observedElementCounts.get(element) ?? 0;
  observedElementCounts.set(element, previousCount + 1);
  if (previousCount === 0) observer.observe(element);
}

function unobserveWriter(
  grid: ClockGrid,
  writer: StatusAnimationWriter,
  element: Element | null,
): void {
  if (element === null) return;
  const subscribed = grid.writersByElement.get(element);
  if (subscribed === undefined) return;
  subscribed.delete(writer);
  if (subscribed.size > 0) return;
  grid.writersByElement.delete(element);
  const remaining = (observedElementCounts.get(element) ?? 1) - 1;
  if (remaining > 0) {
    observedElementCounts.set(element, remaining);
    return;
  }
  observedElementCounts.delete(element);
  intersectionObserver?.unobserve(element);
}

/**
 * A writer coming back on screen is written at once at the SHARED logical
 * time, so it resumes in phase with every other indicator instead of showing
 * the frame it was left at; the clock starts with the first on-screen writer
 * and stops with the last.
 */
function setWriterOnScreen(
  grid: ClockGrid,
  writer: StatusAnimationWriter,
  registration: WriterRegistration,
  onScreen: boolean,
): void {
  if (registration.onScreen === onScreen) return;
  registration.onScreen = onScreen;
  if (!onScreen) {
    grid.onScreenWriters -= 1;
    if (grid.onScreenWriters === 0) stop(grid);
    else schedule(grid);
    return;
  }
  grid.onScreenWriters += 1;
  const nowMs = currentElapsedMs(grid);
  registration.dueMs = nextDueMs(nowMs, registration.cadenceMs, grid.tickMs);
  writer(nowMs);
  start(grid);
}

/**
 * Runs the clock while a writer is on screen, the document is visible and
 * reduced motion is off; a running clock re-arms for its earliest due writer.
 * A start lays the grid from now, as a fresh repeating timer would, and moves
 * every writer whose due tick passed while stopped to its next one.
 */
function start(grid: ClockGrid): void {
  if (grid.onScreenWriters === 0 || documentHidden() || prefersReducedMotion())
    return;
  if (!grid.running) {
    grid.running = true;
    grid.gridWallMs = performance.now();
    for (const registration of grid.writers.values()) {
      if (registration.dueMs <= grid.elapsedMs) {
        registration.dueMs = nextDueMs(
          grid.elapsedMs,
          registration.cadenceMs,
          grid.tickMs,
        );
      }
    }
  }
  schedule(grid);
}

function stop(grid: ClockGrid): void {
  if (!grid.running) return;
  grid.elapsedMs = currentElapsedMs(grid);
  grid.running = false;
  if (grid.timerHandle === null) return;
  window.clearTimeout(grid.timerHandle);
  grid.timerHandle = null;
}

function handleVisibilityChange(): void {
  for (const grid of grids) {
    if (documentHidden()) stop(grid);
    else start(grid);
  }
}

function handleReducedMotionChange(): void {
  for (const grid of grids) {
    if (prefersReducedMotion()) stop(grid);
    else start(grid);
  }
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
  return currentElapsedMs(defaultGrid);
}

function subscribeGridWriter(
  grid: ClockGrid,
  writer: StatusAnimationWriter,
  cadenceMs: number,
  element: Element | null,
): () => void {
  const previous = grid.writers.get(writer);
  if (previous !== undefined) removeWriter(grid, writer, previous);
  // A cadence that is not a positive number of milliseconds (0, negative,
  // NaN) has no multiples to be due at: the writer runs every tick.
  const cadence = cadenceMs > 0 ? cadenceMs : grid.tickMs;
  const registration: WriterRegistration = {
    cadenceMs: cadence,
    element,
    onScreen: true,
    dueMs: nextDueMs(currentElapsedMs(grid), cadence, grid.tickMs),
  };
  grid.writers.set(writer, registration);
  grid.onScreenWriters += 1;
  observeWriter(grid, writer, element);
  attachListenersOnce();
  start(grid);
  return () => {
    if (grid.writers.get(writer) === registration)
      removeWriter(grid, writer, registration);
  };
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
  return subscribeGridWriter(defaultGrid, writer, cadenceMs, element);
}

function removeWriter(
  grid: ClockGrid,
  writer: StatusAnimationWriter,
  registration: WriterRegistration,
): void {
  grid.writers.delete(writer);
  unobserveWriter(grid, writer, registration.element);
  if (registration.onScreen) grid.onScreenWriters -= 1;
  if (grid.onScreenWriters === 0) stop(grid);
  else schedule(grid);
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
function useGridStatusAnimation<T extends HTMLElement | SVGElement>(
  grid: ClockGrid,
  write: (element: T, elapsedMs: number) => void,
  clear: (element: T) => void,
  cadenceMs: number,
): (element: T | null) => (() => void) | undefined {
  const reducedMotion = useReducedMotion();
  const bodyVisible = useTileBodyVisible();
  return useCallback(
    (element: T | null) => {
      if (element === null || reducedMotion || !bodyVisible) return undefined;
      write(element, currentElapsedMs(grid));
      const unsubscribe = subscribeGridWriter(
        grid,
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
    [grid, write, clear, cadenceMs, reducedMotion, bodyVisible],
  );
}

export function useStatusAnimation<T extends HTMLElement | SVGElement>(
  write: (element: T, elapsedMs: number) => void,
  clear: (element: T) => void,
  cadenceMs: number,
): (element: T | null) => (() => void) | undefined {
  return useGridStatusAnimation(defaultGrid, write, clear, cadenceMs);
}

/** Drives a side-strip meter pip on the shared 20 Hz (`50 ms`) logical grid. */
export function useMeterStatusAnimation<T extends HTMLElement | SVGElement>(
  write: (element: T, elapsedMs: number) => void,
  clear: (element: T) => void,
): (element: T | null) => (() => void) | undefined {
  return useGridStatusAnimation(
    meterGrid,
    write,
    clear,
    STATUS_ANIMATION_METER_TICK_MS,
  );
}

function resetClockGrid(grid: ClockGrid): void {
  grid.writers.clear();
  grid.writersByElement.clear();
  grid.onScreenWriters = 0;
  stop(grid);
  grid.elapsedMs = 0;
  grid.gridWallMs = 0;
  grid.timerDueMs = 0;
}

/** Test seam: drops every writer and listener, stops the clock and rewinds it. */
export function resetStatusAnimationClockForTests(): void {
  for (const grid of grids) resetClockGrid(grid);
  observedElementCounts.clear();
  intersectionObserver?.disconnect();
  intersectionObserver = null;
  reducedMotionSubscribers.clear();
  detachListeners();
}
