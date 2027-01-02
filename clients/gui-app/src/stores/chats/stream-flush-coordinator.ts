/**
 * Global coalescing scheduler for streaming chat store flushes.
 *
 * Every chat session store buffers its `blockDelta` frames locally and folds
 * them into one `set()` per flush (see `chat-session-store.ts`). This module
 * decides WHEN those flushes run. One coordinator serves every store in the
 * renderer, so N concurrently-streaming chats cost O(1) scheduler callbacks
 * per frame instead of N independent `requestAnimationFrame` registrations.
 *
 * Tick sources - one frame request and one timer, whichever fires first runs
 * the tick and cancels the other:
 *
 * - `requestAnimationFrame`: the cadence while the window is visible and a
 *   visible store is due. The flush lands on a frame boundary.
 * - the fallback `setTimeout` (`FRAME_TIMEOUT_FALLBACK_MS`), armed with every
 *   frame: rAF does not fire while the window is hidden/minimized, which
 *   previously let buffered deltas accumulate for the whole duration of a long
 *   uninterrupted stream. The fallback keeps draining buffers at a slow
 *   cadence with no `visibilitychange` listeners.
 * - a deadline `setTimeout` at the next due time, when every pending store is
 *   inside its interval (a hidden store's slow tier, or a visible store's
 *   floor). For a visible store the deadline only hands off to a frame plus
 *   its fallback - it never flushes the store itself - so a starved rAF keeps
 *   a visible store at the fallback cadence instead of a timer cadence. The
 *   fallback's due time survives those hand-offs: hidden-store deadlines
 *   firing first re-arm the frame but never push the fallback later.
 *
 * Visibility tiers - each registration carries a visibility flag reported
 * from the React layer (chat is visible when ANY surface rendering it is
 * visible; default visible so an unreported store never starves):
 *
 * - visible: flushes on the next frame, then no more often than
 *   `VISIBLE_FLUSH_MIN_INTERVAL_MS`. Every flush is a React commit of the
 *   streaming row plus a style/layout/paint pass, and each of those allocates
 *   Blink-heap garbage; on a 120 Hz display an uncapped rAF cadence cost
 *   ~1 MB/s of that per streaming chat. ~30 flushes/s is well past what a
 *   reader can perceive at token cadence and a quarter of the work. Where one
 *   flush takes longer than half of that to draw (a slow computer, a heavy
 *   row), the next rests as long as it took, at most
 *   `VISIBLE_FLUSH_MAX_REST_MS`, which leaves input and scrolling their turn.
 * - hidden (`display:none` keep-alive tab, backgrounded pane), or visible
 *   with only undrawn buffered work (`!pendingIsDrawn()`): flushes only
 *   when `HIDDEN_FLUSH_INTERVAL_MS` has elapsed since its last flush (or its
 *   registration, before the first). Passive consumers (epic-sidebar
 *   progress, notification triggers) stay live at the slow cadence while the
 *   per-token render work for invisible streams drops to ~2 writes/second.
 */

/** Fallback tick delay while rAF is starved (hidden/minimized window). */
export const FRAME_TIMEOUT_FALLBACK_MS = 500;

/** Minimum interval between flushes for stores with no visible surface. */
export const HIDDEN_FLUSH_INTERVAL_MS = 500;

/** Minimum interval between two flushes of a visible store (~30 Hz). */
export const VISIBLE_FLUSH_MIN_INTERVAL_MS = 32;

/** The longest the next flush rests after a slow one: text still visibly flows. */
export const VISIBLE_FLUSH_MAX_REST_MS = 150;

/**
 * Timer seam. Production uses rAF + window timeouts (see
 * `BROWSER_STREAM_FLUSH_TIMERS`); tests inject fake timers.
 */
export interface StreamFlushTimers {
  readonly now: () => number;
  readonly requestFrame: (run: () => void) => number;
  readonly cancelFrame: (handle: number) => void;
  readonly setTimer: (run: () => void, delayMs: number) => number;
  readonly clearTimer: (handle: number) => void;
  /** Runs once the frame being made is on its way to the screen. */
  readonly afterDrawing: (run: () => void) => void;
}

/** What a chat session store exposes to the coordinator. */
export interface StreamFlushRegistrationInput {
  /** Applies the buffered deltas in one `set()`. Identity-stable on no-op. */
  readonly flush: () => void;
  /** Whether the store currently has buffered, unapplied deltas. */
  readonly hasPending: () => boolean;
  /** Whether a visible surface draws anything that is buffered. */
  readonly pendingIsDrawn: () => boolean;
}

/** Per-store handle returned by `register`. */
export interface StreamFlushLease {
  /** Arms the next tick. Called once per buffered delta; cheap when armed. */
  readonly requestFlush: () => void;
  /** Reports the rolled-up surface visibility for this store. */
  readonly setVisible: (visible: boolean) => void;
  /** Drops the registration; pending buffers are the store's to discard. */
  readonly unregister: () => void;
}

export interface StreamFlushCoordinator {
  readonly register: (input: StreamFlushRegistrationInput) => StreamFlushLease;
}

/**
 * Flushes synchronously inside `requestFlush` for same-tick assertions.
 */
export const IMMEDIATE_STREAM_FLUSH_COORDINATOR: StreamFlushCoordinator = {
  register: (input) => ({
    requestFlush: () => {
      input.flush();
    },
    setVisible: () => {},
    unregister: () => {},
  }),
};

interface RegistrationState {
  readonly flush: () => void;
  readonly hasPending: () => boolean;
  readonly pendingIsDrawn: () => boolean;
  visible: boolean;
  /** When the store registered; the hidden tier counts from here before the first flush. */
  readonly registeredAt: number;
  /** `null` until the first flush: a visible store's first flush is never held back. */
  lastFlushAt: number | null;
  active: boolean;
}

/**
 * What woke the tick. A `deadline` timer hands visible stores off to a frame
 * (see the module comment); `frame` and `fallback` flush everything due.
 */
type TickSource = "frame" | "fallback" | "deadline";

export function createStreamFlushCoordinator(
  timers: StreamFlushTimers,
): StreamFlushCoordinator {
  // Insertion order doubles as deterministic flush order.
  const entries = new Set<RegistrationState>();
  let frameHandle: number | null = null;
  let timerHandle: number | null = null;
  let timerDueAt: number | null = null;
  /**
   * When the fallback for the pending frame is due; non-null exactly while a
   * frame is pending. Preserved across a deadline tick (which cancels and
   * re-arms the frame) so a starved rAF beside a stream of earlier
   * hidden-store deadlines still flushes the visible store at the ORIGINAL
   * fallback time, instead of pushing it out by 500 ms every time a deadline
   * fires first. Dropped with the frame everywhere else.
   */
  let fallbackDueAt: number | null = null;
  /**
   * When the rest after the last drawn flush ends. Replaced once the last store
   * is gone, so a drawing still under way then sets no rest for the next one.
   */
  let rest = { until: Number.NEGATIVE_INFINITY };

  /**
   * Rests after a flush for as long as its drawing took. A rest already longer
   * stands: stores with text have their timers set to it.
   */
  function restAfterDrawing(current: typeof rest, startedAt: number): void {
    timers.afterDrawing(() => {
      const now = timers.now();
      current.until = Math.max(
        current.until,
        now + Math.min(now - startedAt, VISIBLE_FLUSH_MAX_REST_MS),
      );
    });
  }

  function disarm(): void {
    if (frameHandle !== null) {
      timers.cancelFrame(frameHandle);
      frameHandle = null;
    }
    fallbackDueAt = null;
    if (timerHandle !== null) {
      timers.clearTimer(timerHandle);
      timerHandle = null;
      timerDueAt = null;
    }
  }

  function isDrawn(entry: RegistrationState): boolean {
    return entry.visible && entry.pendingIsDrawn();
  }

  /** Earliest time this entry may flush again; `-Infinity` for a drawn store that never has. */
  function dueAt(entry: RegistrationState): number {
    if (isDrawn(entry)) {
      return entry.lastFlushAt === null
        ? Number.NEGATIVE_INFINITY
        : Math.max(
            entry.lastFlushAt + VISIBLE_FLUSH_MIN_INTERVAL_MS,
            rest.until,
          );
    }
    // A hidden store that never flushed waits out a full interval from
    // registration, so a hidden stream never fans out on its first delta.
    return (entry.lastFlushAt ?? entry.registeredAt) + HIDDEN_FLUSH_INTERVAL_MS;
  }

  function isEntryDue(entry: RegistrationState, now: number): boolean {
    if (!entry.hasPending()) return false;
    return now >= dueAt(entry);
  }

  /**
   * One timer at a time, always the earliest deadline asked for: an earlier
   * armed timer is kept (every timer's tick re-arms whatever it did not
   * cover), a later one is replaced.
   */
  function armTimer(source: "fallback" | "deadline", dueTime: number): void {
    const now = timers.now();
    const due = Math.max(dueTime, now);
    if (timerHandle !== null) {
      if (timerDueAt !== null && timerDueAt <= due) return;
      timers.clearTimer(timerHandle);
      timerHandle = null;
    }
    timerDueAt = due;
    timerHandle = timers.setTimer(() => tick(source), due - now);
  }

  /** A frame, paired with the fallback that stands in for it while rAF is starved. */
  function armFrame(): void {
    if (frameHandle === null) {
      frameHandle = timers.requestFrame(() => tick("frame"));
    }
    if (fallbackDueAt === null) {
      fallbackDueAt = timers.now() + FRAME_TIMEOUT_FALLBACK_MS;
    }
    armTimer("fallback", fallbackDueAt);
  }

  /** Arms for one entry: a frame if it is due now, else a deadline at its due time. */
  function armFor(entry: RegistrationState, now: number): void {
    const due = dueAt(entry);
    if (due <= now && isDrawn(entry)) {
      armFrame();
      return;
    }
    armTimer("deadline", due);
  }

  function rearm(): void {
    const now = timers.now();
    let frameNeeded = false;
    let earliestDeadline: number | null = null;
    for (const entry of entries) {
      if (!entry.hasPending()) continue;
      const due = dueAt(entry);
      if (isDrawn(entry) && due <= now) {
        frameNeeded = true;
        continue;
      }
      earliestDeadline =
        earliestDeadline === null ? due : Math.min(earliestDeadline, due);
    }
    if (frameNeeded) armFrame();
    else fallbackDueAt = null; // no frame to stand in for
    // Armed even beside a frame: a hidden store's deadline must not wait for
    // a frame that a throttled rAF may never deliver.
    if (earliestDeadline !== null) armTimer("deadline", earliestDeadline);
  }

  function tick(source: TickSource): void {
    // A deadline tick stands in for neither the frame nor its fallback: the
    // frame is re-requested in `rearm` and the fallback keeps its due time.
    const preservedFallbackDueAt = source === "deadline" ? fallbackDueAt : null;
    disarm();
    fallbackDueAt = preservedFallbackDueAt;
    const now = timers.now();
    const current = rest; // a flush can close the last store
    let drew = false;
    for (const entry of entries) {
      if (!isEntryDue(entry, now)) continue;
      // A visible store flushes on a frame (or the fallback standing in for
      // one); its floor deadline only re-arms that pairing, in `rearm`.
      if (source === "deadline" && isDrawn(entry)) continue;
      drew ||= isDrawn(entry);
      entry.lastFlushAt = now;
      entry.flush();
    }
    if (drew && source === "frame") restAfterDrawing(current, now);
    rearm();
  }

  return {
    register: (input) => {
      const entry: RegistrationState = {
        flush: input.flush,
        hasPending: input.hasPending,
        pendingIsDrawn: input.pendingIsDrawn,
        visible: true,
        registeredAt: timers.now(),
        lastFlushAt: null,
        active: true,
      };
      entries.add(entry);
      return {
        requestFlush: () => {
          if (!entry.active || !entry.hasPending()) return;
          armFor(entry, timers.now());
        },
        setVisible: (visible) => {
          if (!entry.active || entry.visible === visible) return;
          entry.visible = visible;
          // Re-arm for the new tier: a newly-visible store with a buffered
          // tail paints on the next frame (or as soon as its floor allows)
          // instead of waiting out the hidden interval, and a newly-hidden one
          // gets its own deadline instead of riding the frame's fallback.
          if (entry.hasPending()) armFor(entry, timers.now());
        },
        unregister: () => {
          if (!entry.active) return;
          entry.active = false;
          entries.delete(entry);
          if (entries.size === 0) {
            disarm();
            rest = { until: Number.NEGATIVE_INFINITY };
          }
        },
      };
    },
  };
}

/** Production timers: rAF cadence with a real-time timeout fallback. */
export const BROWSER_STREAM_FLUSH_TIMERS: StreamFlushTimers = {
  now: () => performance.now(),
  requestFrame: (run) => requestAnimationFrame(() => run()),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  setTimer: (run, delayMs) => window.setTimeout(run, delayMs),
  clearTimer: (handle) => window.clearTimeout(handle),
  // A timer's turn comes after the style, layout and paint of this frame.
  afterDrawing: (run) => {
    window.setTimeout(run, 0);
  },
};
