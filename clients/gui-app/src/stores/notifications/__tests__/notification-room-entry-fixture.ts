import type * as Y from "yjs";
import { NOTIFICATION_EVENT_TYPES } from "@traycer/protocol/notifications/notification-entry";
import {
  NOTIFICATIONS_ARRAY_KEY,
  createNotificationRoomEntryMap,
  type NotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";

/** Appends one unread invitation entry to a notifications room doc. */
export function pushInvitedRoomEntry(
  doc: Y.Doc,
  id: string,
  origin: string,
): void {
  doc.transact(() => {
    doc.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY).push([
      createNotificationRoomEntryMap({
        id,
        createdAt: 1,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.INVITED,
          epicId: "epic-1",
          actorName: "Alice",
        },
      }),
    ]);
  }, origin);
}
