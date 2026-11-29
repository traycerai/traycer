import {
  isCountedHostNotification,
  type HostNotificationKind,
  type HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEvent,
} from "@traycer/protocol/notifications/notification-entry";

/** A host or cloud feed entry, or a Notifications-room event. */
export type NotificationCountSubject =
  | {
      readonly plane: "feed";
      readonly kind: HostNotificationKind;
      readonly severity: HostNotificationSeverity;
    }
  | { readonly plane: "room"; readonly event: NotificationEvent };

/**
 * Whether an entry counts toward the unread and attention numbers: the bell,
 * the unread count and Attention. One that does not is still listed, unread
 * until read. An invitation to a task does not, in either copy: the room's
 * INVITED event and the feed's `task.invited` row.
 */
export function notificationCountsTowardUnread(
  subject: NotificationCountSubject,
): boolean {
  return subject.plane === "room"
    ? subject.event.kind !== NOTIFICATION_EVENT_TYPES.INVITED
    : isCountedHostNotification({ kind: subject.kind });
}
