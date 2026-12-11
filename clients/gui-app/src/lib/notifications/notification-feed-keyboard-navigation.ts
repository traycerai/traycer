import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";

const ROW_SELECTOR = "[data-notification-id]";
/** Set on an Attention row that is fading out after it left the list. */
const DEPARTING_ATTRIBUTE = "data-notification-departing";

type FeedNavigationKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

function navigationKey(key: string): FeedNavigationKey | null {
  if (key === "ArrowDown" || key === "ArrowUp") return key;
  if (key === "Home" || key === "End") return key;
  return null;
}

function nextRowIndex(
  key: FeedNavigationKey,
  currentIndex: number,
  count: number,
): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  // Wraps at both ends, so holding one arrow cycles the whole feed rather
  // than dead-ending. `currentIndex === -1` means focus is somewhere in the
  // surface that isn't a row (the heading a keyboard open lands on, a header
  // control): Down enters at the top, Up enters at the bottom.
  if (key === "ArrowDown") {
    return currentIndex === -1 ? 0 : (currentIndex + 1) % count;
  }
  return currentIndex === -1 ? count - 1 : (currentIndex - 1 + count) % count;
}

function feedIdOf(row: HTMLElement): string | null {
  const feedId = row.dataset.notificationId;
  if (feedId === undefined || feedId.length === 0) return null;
  return feedId;
}

/** The focused row element, or null when focus is not on one. */
function focusedFeedRow(shell: HTMLElement): HTMLElement | null {
  const active = shell.ownerDocument.activeElement;
  if (!(active instanceof HTMLElement) || !shell.contains(active)) return null;
  const row = active.closest(ROW_SELECTOR);
  if (!(row instanceof HTMLElement) || !shell.contains(row)) return null;
  return row;
}

/**
 * Where arrows go when focus is still on a row that has left the list and is
 * fading in its old slot. That id already sits in Recent, so indexing it in
 * `orderedIds` would skip the Attention rows between the old slot and Recent.
 * Up and Down instead step to the live row on either side of the fading one.
 */
function neighborOfDepartingRow(
  shell: HTMLElement,
  departing: HTMLElement,
  key: FeedNavigationKey,
  orderedIds: readonly string[],
): string | null {
  const count = orderedIds.length;
  if (key === "Home") return orderedIds[0];
  if (key === "End") return orderedIds[count - 1];
  const rows = shell.querySelectorAll<HTMLElement>(ROW_SELECTOR);
  let before: string | null = null;
  let after: string | null = null;
  let seenDeparting = false;
  for (const row of rows) {
    if (row === departing) {
      seenDeparting = true;
      continue;
    }
    if (row.hasAttribute(DEPARTING_ATTRIBUTE)) continue;
    const feedId = feedIdOf(row);
    if (feedId === null) continue;
    if (!seenDeparting) {
      before = feedId;
      continue;
    }
    after = feedId;
    break;
  }
  if (key === "ArrowDown") {
    if (after !== null) return after;
    return orderedIds[0];
  }
  if (before !== null) return before;
  return orderedIds[count - 1];
}

/**
 * The id Up/Down/Home/End should land on, walking `orderedIds` rather than
 * the rows currently mounted. `null` when the feed has no rows.
 */
function notificationFeedTargetId(
  shell: HTMLElement,
  orderedIds: readonly string[],
  key: FeedNavigationKey,
): string | null {
  const count = orderedIds.length;
  if (count === 0) return null;
  const focused = focusedFeedRow(shell);
  if (focused !== null && focused.hasAttribute(DEPARTING_ATTRIBUTE)) {
    return neighborOfDepartingRow(shell, focused, key, orderedIds);
  }
  const activeId = focused === null ? null : feedIdOf(focused);
  const currentIndex = activeId === null ? -1 : orderedIds.indexOf(activeId);
  return orderedIds[nextRowIndex(key, currentIndex, count)];
}

/**
 * Focuses a row that is already mounted and brings it into view. Returns
 * false when the row is not in the document yet, so the caller can scroll
 * the window that owns it and focus on the next layout.
 */
export function focusMountedNotificationFeedRow(
  shell: HTMLElement,
  feedId: string,
): boolean {
  // The last live match wins. An exiting Attention copy of the same id is
  // not a place to land: when the Recent copy is not mounted yet, the caller
  // scrolls that window instead of focusing the ghost.
  const rows = shell.querySelectorAll<HTMLElement>(
    `[data-notification-id="${CSS.escape(feedId)}"]`,
  );
  let live: HTMLElement | null = null;
  for (const row of rows) {
    if (row.hasAttribute(DEPARTING_ATTRIBUTE)) continue;
    live = row;
  }
  if (live === null) return false;
  live.focus();
  live.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Up/Down/Home/End traversal of the notification feed. Bound to the center's
 * shell (see `useNotificationFeedKeyboardNavigation`) so it works from
 * anywhere inside the surface, including the heading a keyboard open focuses.
 *
 * The target comes from the full feed order (Needs you, then Attention, then
 * Recent), not from the rows the window has mounted. A mounted target is
 * focused here; a target that is not mounted yet is handed to `focusFeedId`,
 * which scrolls it into the window and focuses it once it is drawn.
 *
 * Bare keys only, plus the macOS Ctrl+N/P/J/K list aliases. A modified arrow
 * belongs to whatever else claims it (the global keybinding map runs in the
 * capture phase and never reaches here).
 */
export function handleNotificationFeedKeyboardNavigation(
  shell: HTMLElement,
  event: KeyboardEvent,
  orderedIds: readonly string[],
  focusFeedId: (feedId: string) => void,
): void {
  const listKey = listNavigationKey(event);
  const isListAlias = listKey !== event.key;
  if (
    !isListAlias &&
    (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
  ) {
    return;
  }
  const key = navigationKey(listKey);
  if (key === null) return;
  const target = notificationFeedTargetId(shell, orderedIds, key);
  if (target === null) return;
  // Claims the key from the scrollport, which would otherwise scroll under
  // the row we just moved focus to.
  event.preventDefault();
  focusFeedId(target);
}
