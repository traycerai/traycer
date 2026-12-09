import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/** A running {@link startRateLimitPollSchedule}. */
export interface RateLimitPollSchedule {
  /** Runs a wave now, or once more after the one running. */
  readonly pollNow: () => void;
  readonly dispose: () => void;
}

/**
 * When the app-shell usage poll runs its waves: on `pollNow`, at every
 * `intervalMs` boundary of a phase fixed when the schedule starts, and on each
 * hide-to-show edge. The timer exists only while `isDocumentVisible()` (Page
 * Visibility AND the desktop shell's on-screen bit) is true.
 *
 * A show runs a wave and re-arms on the SAME phase: being hidden neither
 * moves the next boundary nor adds one, so how often a person uncovers the
 * window does not change when the periodic waves land.
 *
 * One wave at a time. A wave asked for while one runs (a show, a boundary, a
 * new account) runs once when it ends, and works out what is due then; any
 * number of asks in between fold into that one.
 */
export function startRateLimitPollSchedule(input: {
  readonly wave: () => Promise<void>;
  readonly intervalMs: number;
}): RateLimitPollSchedule {
  const anchor = Date.now();
  let timer: number | null = null;
  let visible = isDocumentVisible();
  let running = false;
  let owed = false;
  let disposed = false;

  const runWave = (): void => {
    if (disposed) return;
    if (running) {
      owed = true;
      return;
    }
    running = true;
    const settled = (): void => {
      running = false;
      if (!owed) return;
      owed = false;
      runWave();
    };
    input.wave().then(settled, settled);
  };

  const arm = (): void => {
    if (disposed || timer !== null || !visible) return;
    const into =
      (((Date.now() - anchor) % input.intervalMs) + input.intervalMs) %
      input.intervalMs;
    timer = window.setTimeout(() => {
      timer = null;
      runWave();
      arm();
    }, input.intervalMs - into);
  };

  const disarm = (): void => {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
  };

  const unsubscribe = subscribeDocumentVisibility(() => {
    const nowVisible = isDocumentVisible();
    if (nowVisible === visible) return;
    visible = nowVisible;
    if (!visible) {
      disarm();
      return;
    }
    runWave();
    arm();
  });
  arm();

  return {
    pollNow: runWave,
    dispose: () => {
      disposed = true;
      unsubscribe();
      disarm();
    },
  };
}
