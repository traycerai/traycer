import { persistKey, STORE_KEYS } from "@/lib/persist";

const SAVED_CALL_LENGTH_KEY = persistKey(STORE_KEYS.savedCallLength);
/**
 * What a crash of the window can cost of a call's length. One of the whole app
 * can cost about as much again: Chromium writes to disk in its own time, and
 * at most about once a minute when kept busy, so saving more often gains
 * little and would hold up what other stores save.
 */
const SAVE_EVERY_MS = 60_000;

export interface SavedCallLength {
  readonly seconds: number;
  /** When it was saved, on the wall clock. */
  readonly at: number;
}

export type ReportSavedCall = (saved: SavedCallLength) => void;

export interface CallLengthKeeper {
  /**
   * Saves the length a last time and leaves it for the next start. False when
   * nothing could be saved, so the caller still has to report it.
   */
  readonly leave: () => boolean;
  /** The call's end is reported: nothing is left behind. */
  readonly discard: () => void;
}

// The lock is held for as long as a window's call may still report its own
// length. The browser lets go of it with the window, however that went.
function lockManager(): LockManager | undefined {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks;
}

function parseSaved(raw: string): SavedCallLength | null {
  const value: unknown = JSON.parse(raw);
  return typeof value === "object" &&
    value !== null &&
    "seconds" in value &&
    typeof value.seconds === "number" &&
    "at" in value &&
    typeof value.at === "number"
    ? { seconds: value.seconds, at: value.at }
    : null;
}

/** Only under the lock: what is saved then belongs to a call that is gone. */
function takeSaved(report: ReportSavedCall): void {
  try {
    const raw = localStorage.getItem(SAVED_CALL_LENGTH_KEY);
    if (raw === null) return;
    localStorage.removeItem(SAVED_CALL_LENGTH_KEY);
    const saved = parseSaved(raw);
    if (saved !== null) report(saved);
  } catch {
    // Blocked storage or an unreadable record: there is no length to report.
  }
}

/** Reports the call a quit, a reload or a crash cut off, if there is one. */
export function reportSavedCall(report: ReportSavedCall): void {
  void lockManager()
    ?.request(SAVED_CALL_LENGTH_KEY, () => takeSaved(report))
    .catch(() => undefined);
}

/** Keeps a live call's length saved until it is left or discarded. */
export function keepCallLength(
  seconds: () => number,
  report: ReportSavedCall,
): CallLengthKeeper {
  const over = Promise.withResolvers<void>();
  let finished = false;
  let timer: number | null = null;
  const save = (): boolean => {
    try {
      localStorage.setItem(
        SAVED_CALL_LENGTH_KEY,
        JSON.stringify({ seconds: seconds(), at: Date.now() }),
      );
      return true;
    } catch {
      return false;
    }
  };
  /** Whether this call held the lock, so the saved length is its own. */
  const finish = (): boolean => {
    finished = true;
    over.resolve();
    if (timer === null) return false;
    window.clearInterval(timer);
    timer = null;
    return true;
  };
  void lockManager()
    ?.request(SAVED_CALL_LENGTH_KEY, () => {
      if (finished) return;
      takeSaved(report);
      save();
      timer = window.setInterval(save, SAVE_EVERY_MS);
      return over.promise;
    })
    .catch(() => undefined);
  return {
    leave: () => finish() && save(),
    discard: () => {
      if (!finish()) return;
      try {
        localStorage.removeItem(SAVED_CALL_LENGTH_KEY);
      } catch {
        // Blocked storage saved nothing either.
      }
    },
  };
}
