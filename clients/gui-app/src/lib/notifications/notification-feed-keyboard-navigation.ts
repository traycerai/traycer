import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";

const ROW_SELECTOR = "[data-notification-id]";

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

/** The feed id of the focused row, or null when focus is not on one. */
function activeNotificationFeedId(shell: HTMLElement): string | null {
  const active = shell.ownerDocument.activeElement;
  if (!(active instanceof HTMLElement) || !shell.contains(active)) return null;
  const row = active.closest(ROW_SELECTOR);
  if (!(row instanceof HTMLElement) || !shell.contains(row)) return null;
  const feedId = row.dataset.notificationId;
  if (feedId === undefined || feedId.length === 0) return null;
  return feedId;
}

/**
 * The id Up/Down/Home/End should land on, walking `orderedIds` rather than
 * the rows currently mounted. `null` when the feed has no rows.
 */
function notificationFeedTargetId(
  orderedIds: readonly string[],
  activeId: string | null,
  key: FeedNavigationKey,
): string | null {
  const count = orderedIds.length;
  if (count === 0) return null;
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
  // The last match wins: an on-screen row that just moved to Recent is still
  // exiting in Attention, and the live row is the later one.
  const rows = shell.querySelectorAll<HTMLElement>(
    `[data-notification-id="${CSS.escape(feedId)}"]`,
  );
  if (rows.length === 0) return false;
  const row = rows.item(rows.length - 1);
  row.focus();
  row.scrollIntoView({ block: "nearest" });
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
  const target = notificationFeedTargetId(
    orderedIds,
    activeNotificationFeedId(shell),
    key,
  );
  if (target === null) return;
  // Claims the key from the scrollport, which would otherwise scroll under
  // the row we just moved focus to.
  event.preventDefault();
  focusFeedId(target);
}
