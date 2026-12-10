import type {
  HostNotificationKind,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEvent,
} from "@traycer/protocol/notifications/notification-entry";
import { severityForGlobalEvent } from "@/lib/notifications/global-notification-severity";

/** Per kind of notification: whether its unread rows count. */
export type CountedNotificationSeverities = Readonly<
  Record<HostNotificationSeverity, boolean>
>;

/** Every kind counts: what the list's own counts pass (the unread count,
 * the Mark-all gate, the summaries' bookkeeping), which do not follow the
 * Settings → Alerts switches. The marks pass the device's switches
 * (`useCountedNotificationSeverities`). */
export const EVERY_SEVERITY_COUNTED: CountedNotificationSeverities = {
  needs_action: true,
  failure: true,
  done: true,
  info: true,
};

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
 * Invitations are listed, not counted, whether they arrive as a room `INVITED`
 * event or as a cloud-feed `collab.invited` row. A kind `counted` leaves out
 * (switched off in Settings → Alerts, for
 * the marks) is not counted either, on either plane; a room event's kind is
 * `severityForGlobalEvent`'s.
 *
 * Mark all is not a count: it stays enabled while any listed row is unread,
 * invitations included (`useListedNotificationUnreadCounts`).
 */
export function notificationCountsTowardUnread(
  subject: NotificationCountSubject,
  counted: CountedNotificationSeverities,
): boolean {
  switch (subject.plane) {
    case "feed":
      return subject.kind !== "collab.invited" && counted[subject.severity];
    case "room":
      return (
        subject.event.kind !== NOTIFICATION_EVENT_TYPES.INVITED &&
        counted[severityForGlobalEvent(subject.event)]
      );
  }
}
