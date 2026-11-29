import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
  type NotificationEvent,
} from "@traycer/protocol/notifications/notification-entry";

/**
 * The severity of a Notifications-room (collaboration) event. Being given a
 * task is the one collaboration event the person has to act on, as its
 * `task.invited` cloud row is. Every other collaboration event is news about a
 * task they already have, and stays informational.
 */
export function severityForGlobalEvent(
  event: NotificationEvent,
): HostNotificationSeverity {
  return event.kind === NOTIFICATION_EVENT_TYPES.INVITED
    ? "needs_action"
    : "info";
}

/** Whether a room entry the count gate admits counts toward attention. */
export function isUnreadGlobalAttention(entry: NotificationEntry): boolean {
  return (
    entry.readAt === null &&
    severityForGlobalEvent(entry.event) === "needs_action"
  );
}
