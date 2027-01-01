/**
 * Whether each kind of notification interrupts the person: the in-app
 * toast while the app is in front, the OS notification while it is not, and
 * the chime that goes with them. One switch governs all three. It never
 * decides whether a notification is RECORDED - a kind that is off still lists
 * in the bell and counts as unread.
 *
 * Kept by this app, not by a host, and it follows the person's account to
 * every app they sign in to (`lib/account-settings/settings-table.ts`).
 */
export {
  DEFAULT_NOTIFICATION_NOTIFY,
  resolvePersistedNotificationNotify,
  type NotificationNotifyByEvent,
} from "@traycer-clients/shared/notification-notify";
