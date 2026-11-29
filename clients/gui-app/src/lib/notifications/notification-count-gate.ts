import type {
  HostNotificationKind,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEvent,
} from "@traycer/protocol/notifications/notification-entry";

/**
 * One listed notification, as the count gate reads it: a feed entry (a host
 * row or a cloud row - they share the entry union) or a Notifications-room
 * (collaboration) event.
 */
export type NotificationCountSubject =
  | {
      readonly plane: "feed";
      readonly kind: HostNotificationKind;
      readonly severity: HostNotificationSeverity;
    }
  | { readonly plane: "room"; readonly event: NotificationEvent };

/**
 * Whether a listed notification adds to a count: the bell, the unread count
 * and the app icon all go through here, for every plane. A notification it
 * refuses stays listed, and unread until read, but adds nothing.
 *
 * Invitations are listed, not counted: a room `INVITED` event here, and the
 * feed's own invitation kind once the protocol carries one. A filter on
 * `severity` belongs here too, as a clause on the feed plane.
 *
 * Mark all is not a count: it stays enabled while any listed row is unread,
 * invitations included (`useListedNotificationUnreadCounts`).
 */
export function notificationCountsTowardUnread(
  subject: NotificationCountSubject,
): boolean {
  switch (subject.plane) {
    case "feed":
      return true;
    case "room":
      return subject.event.kind !== NOTIFICATION_EVENT_TYPES.INVITED;
  }
}
