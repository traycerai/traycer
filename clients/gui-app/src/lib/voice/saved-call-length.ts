import { persistKey, STORE_KEYS } from "@/lib/persist";

/** Each call has a record and a lock of its own, both under this name. */
const RECORD_PREFIX = `${persistKey(STORE_KEYS.savedCallLength)}:`;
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
  /** Whom the call's other reports went to, as the analytics know them. */
  readonly reporter: string;
}

export interface CallLengthKeeper {
  /**
   * Saves the length a last time and leaves it for the next start. False when
   * it could not be saved, so the caller still has to report it.
   */
  readonly leave: () => boolean;
  /** The call's end is reported: nothing is left behind. */
  readonly discard: () => void;
}

// A call's lock is held for as long as its window may still report the length
// itself. The browser lets go of it with the window, however that went.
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
    typeof value.at === "number" &&
    !Number.isNaN(new Date(value.at).getTime()) &&
    "reporter" in value &&
    typeof value.reporter === "string"
    ? { seconds: value.seconds, at: value.at, reporter: value.reporter }
    : null;
}

/** Only under the record's lock: its call is gone then. */
function takeSaved(
  record: string,
  report: (saved: SavedCallLength) => void,
): void {
  const raw = localStorage.getItem(record);
  if (raw === null) return;
  localStorage.removeItem(record);
  const saved = parseSaved(raw);
  if (saved !== null) report(saved);
}

/**
 * Reports the calls a quit, a reload or a crash cut off. A call that still
 * runs in another window is left to it, now and when that window goes.
 */
export function reportSavedCalls(
  report: (saved: SavedCallLength) => void,
): void {
  const locks = lockManager();
  if (locks === undefined) return;
  for (const record of savedRecords())
    void locks
      .request(record, { ifAvailable: true }, (lock) => {
        if (lock !== null) takeSaved(record, report);
      })
      // Blocked storage or an unreadable record: there is no length to report.
      .catch(() => undefined);
}

function savedRecords(): string[] {
  try {
    return Object.keys(localStorage).filter((key) =>
      key.startsWith(RECORD_PREFIX),
    );
  } catch {
    return [];
  }
}

/** Keeps a live call's length saved until it is left or discarded. */
export function keepCallLength(
  reporter: string,
  seconds: () => number,
): CallLengthKeeper {
  const record = `${RECORD_PREFIX}${crypto.randomUUID()}`;
  const over = Promise.withResolvers<void>();
  let finished = false;
  let timer: number | null = null;
  const save = (): boolean => {
    try {
      const saved: SavedCallLength = {
        seconds: seconds(),
        at: Date.now(),
        reporter,
      };
      localStorage.setItem(record, JSON.stringify(saved));
      return true;
    } catch {
      return false;
    }
  };
  const finish = (): void => {
    finished = true;
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    over.resolve();
  };
  void lockManager()
    ?.request(record, () => {
      if (finished) return;
      save();
      timer = window.setInterval(save, SAVE_EVERY_MS);
      return over.promise;
    })
    .catch(() => undefined);
  return {
    leave: () => {
      if (timer === null || !save()) return false;
      finish();
      return true;
    },
    discard: () => {
      finish();
      try {
        localStorage.removeItem(record);
      } catch {
        // Blocked storage saved nothing either.
      }
    },
  };
}
