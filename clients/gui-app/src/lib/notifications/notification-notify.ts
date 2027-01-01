/**
 * Whether each kind of notification interrupts on this computer: the in-app
 * toast while the app is in front, the OS notification while it is not, and
 * the chime that goes with them. One switch governs all three. It never
 * decides whether a notification is RECORDED - a kind that is off still lists
 * in the bell and counts as unread.
 *
 * Kept by this app, not by a host: which kinds interrupt is a fact about the
 * screen in front of the person, and every host they use reaches the same one.
 */
export {
  DEFAULT_NOTIFICATION_NOTIFY,
  resolvePersistedNotificationNotify,
  type NotificationNotifyByEvent,
} from "@traycer-clients/shared/notification-notify";
