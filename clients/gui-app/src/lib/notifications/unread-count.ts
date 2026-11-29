import type {
  HostNotificationKind,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import { notificationCountsTowardUnread } from "@/lib/notifications/notification-count-gate";

/** Above this a count reads `99+`, as the bell's badge caps it. */
const UNREAD_COUNT_CAP = 99;

/** A count as an unread badge prints it. */
export function formatUnreadCount(count: number): string {
  return count > UNREAD_COUNT_CAP ? `${UNREAD_COUNT_CAP}+` : String(count);
}

/**
 * An accessible name with how many of its notifications are unread, when
 * there are any: "Tracy, 3 unread".
 */
export function labelWithUnreadCount(
  label: string,
  unreadCount: number | null,
): string {
  return unreadCount === null || unreadCount <= 0
    ? label
    : `${label}, ${formatUnreadCount(unreadCount)} unread`;
}

/**
 * Whether reading a row's entity marks it read: unread, and of a severity a
 * visit acknowledges. An informational row is never marked.
 */
export function isMarkedByEntityRead(entry: {
  readonly severity: string;
  readonly readAt: number | null;
}): boolean {
  return (
    entry.readAt === null &&
    (entry.severity === "needs_action" ||
      entry.severity === "done" ||
      entry.severity === "failure")
  );
}

/**
 * Whether a row counts toward its entity's unread count: one that reading the
 * entity marks, so looking at it always clears the count, and that the count
 * gate admits (`notificationCountsTowardUnread`).
 */
export function countsTowardEntityUnread(entry: {
  readonly kind: HostNotificationKind;
  readonly severity: HostNotificationSeverity;
  readonly readAt: number | null;
}): boolean {
  return (
    isMarkedByEntityRead(entry) &&
    notificationCountsTowardUnread({
      plane: "feed",
      kind: entry.kind,
      severity: entry.severity,
    })
  );
}
