export const TITLE_GENERATION_PENDING_TIMEOUT_MS = 30_000;
type PendingTitleTimer = number;

export interface PendingTitleEntry {
  readonly expectedTitle: string;
  readonly startedAt: number;
}

export const epicTitleTimers = new Map<string, PendingTitleTimer>();
export const chatTitleTimers = new Map<string, PendingTitleTimer>();

// Normal completion is observed through the title record's `updatedAt`.
// The timer is only a crash/reconnect backstop for a host run that never
// applies a title update.
export function scheduleTitlePendingClear(
  timers: Map<string, PendingTitleTimer>,
  id: string,
  clear: () => void,
): void {
  clearScheduledTitlePending(timers, id);
  timers.set(id, window.setTimeout(clear, TITLE_GENERATION_PENDING_TIMEOUT_MS));
}

export function clearScheduledTitlePending(
  timers: Map<string, PendingTitleTimer>,
  id: string,
): void {
  const timer = timers.get(id);
  if (timer === undefined) return;
  window.clearTimeout(timer);
  timers.delete(id);
}

export function clearAllScheduledTitlePending(
  timers: Map<string, PendingTitleTimer>,
): void {
  timers.forEach((timer) => window.clearTimeout(timer));
  timers.clear();
}

/**
 * The spinner can stay visible for a null title or a matching placeholder
 * until an update at or after the start. The epic title projects as null
 * when both the live title and snapshot fallback are empty.
 */
export function pendingTitleVisible(
  entry: PendingTitleEntry | undefined,
  currentTitle: string | null,
  currentUpdatedAt: number | null,
): boolean {
  if (entry === undefined) return false;
  if (currentUpdatedAt !== null && currentUpdatedAt >= entry.startedAt) {
    return false;
  }
  return currentTitle === null || currentTitle === entry.expectedTitle;
}

/**
 * Like {@link pendingTitleVisible}, but when the projected title/updatedAt
 * have settled the expectation, this also fires `clear()` so the in-memory
 * pending entry and its 30s backstop timer get released immediately rather
 * than waiting for the timer to fire as a no-op.
 *
 * `clear()` MUST be idempotent: this runs on every render of the consuming
 * selector hook, so a second call after the entry is gone is a no-op by
 * design.
 */
export function pendingTitleVisibleAutoPurge(
  entry: PendingTitleEntry | undefined,
  currentTitle: string | null,
  currentUpdatedAt: number | null,
  clear: () => void,
): boolean {
  const visible = pendingTitleVisible(entry, currentTitle, currentUpdatedAt);
  if (!visible && entry !== undefined) {
    // Defer to a microtask: triggering a Zustand `set` from inside a
    // selector callback breaks React's rules-of-rendering (the
    // subscription would re-fire during the render that just observed
    // the old value). The microtask lands before paint and well before
    // the 30s timer.
    queueMicrotask(clear);
  }
  return visible;
}
