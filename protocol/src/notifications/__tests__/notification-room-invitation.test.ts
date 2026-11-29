import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
} from "@traycer/protocol/notifications/notification-entry";
import {
  NOTIFICATIONS_ARRAY_KEY,
  createNotificationRoomEntryMap,
  parseNotificationRoomEntry,
  type NotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";

/**
 * `invitationId` is written only when the server has one. An entry from
 * before that write has no key, and the reader reports null.
 */
function store(entry: NotificationEntry): NotificationRoomEntryMap {
  const doc = new Y.Doc();
  const entries = doc.getArray<NotificationRoomEntryMap>(
    NOTIFICATIONS_ARRAY_KEY,
  );
  doc.transact(() => {
    entries.push([createNotificationRoomEntryMap(entry)]);
  });
  const stored = entries.get(0);
  if (stored === undefined) {
    throw new Error("notification entry was not stored");
  }
  return stored;
}

function invited(invitationId: string | null): NotificationEntry {
  return {
    id: "n1",
    createdAt: 1,
    readAt: null,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.INVITED,
      epicId: "epic-1",
      actorName: "Ada",
      invitationId,
    },
  };
}

function invitedMap(stored: NotificationRoomEntryMap): Y.Map<unknown> {
  const invitedPayload = stored.get(NOTIFICATION_EVENT_TYPES.INVITED);
  expect(invitedPayload).toBeInstanceOf(Y.Map);
  if (!(invitedPayload instanceof Y.Map)) {
    throw new Error("invited payload missing");
  }
  return invitedPayload;
}

describe("notifications room INVITED invitationId", () => {
  it("round-trips a written invitation id", () => {
    const stored = store(invited("x"));
    expect(invitedMap(stored).get("invitationId")).toBe("x");
    expect(parseNotificationRoomEntry(stored)?.event).toEqual({
      kind: NOTIFICATION_EVENT_TYPES.INVITED,
      epicId: "epic-1",
      actorName: "Ada",
      invitationId: "x",
    });
  });

  it("writes no key when the invitation id is null, and reads null", () => {
    const stored = store(invited(null));
    expect(invitedMap(stored).has("invitationId")).toBe(false);
    expect(parseNotificationRoomEntry(stored)?.event).toEqual({
      kind: NOTIFICATION_EVENT_TYPES.INVITED,
      epicId: "epic-1",
      actorName: "Ada",
      invitationId: null,
    });
  });
});
