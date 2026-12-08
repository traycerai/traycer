import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { NOTIFICATION_EVENT_TYPES } from "@traycer/protocol/notifications/notification-entry";
import {
  NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD,
  notificationsCollabSubscribeClientFrameSchemaV10,
  notificationsCollabSubscribeServerFrameSchemaV10,
  notificationsCollabSubscribeV10,
} from "@traycer/protocol/host/notifications/collab-subscribe";

describe("notifications.collab.subscribe@1.0 contract", () => {
  it("registers notifications.collab.subscribe@1.0 in hostStreamRpcRegistry", () => {
    const entry = hostStreamRpcRegistry[NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD];
    expect(entry[1].latestMinor).toBe(0);
    expect(entry[1].versions[0].contract).toBe(notificationsCollabSubscribeV10);
  });

  it("accepts an empty open request", () => {
    expect(notificationsCollabSubscribeV10.openRequestSchema.parse({})).toEqual(
      {},
    );
  });

  it("parses snapshot frames with every collaboration notification event kind", () => {
    const entries = [
      {
        id: "n-1",
        createdAt: 1000,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.INVITED,
          epicId: "epic-1",
          actorName: "Alice",
        },
      },
      {
        id: "n-2",
        createdAt: 1001,
        readAt: 1500,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.ROLE_CHANGED,
          epicId: "epic-1",
          actorName: "Alice",
          newRole: "editor",
        },
      },
      {
        id: "n-3",
        createdAt: 1002,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.REVOKED,
          epicId: "epic-1",
          actorName: "Alice",
        },
      },
      {
        id: "n-4",
        createdAt: 1003,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.THREAD_CREATED,
          epicId: "epic-1",
          artifactType: "spec",
          artifactId: "art-1",
          threadId: "t-1",
          actorName: "Bob",
        },
      },
      {
        id: "n-5",
        createdAt: 1004,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
          epicId: "epic-1",
          artifactType: "ticket",
          artifactId: "art-2",
          threadId: "t-2",
          actorName: "Bob",
        },
      },
      {
        id: "n-6",
        createdAt: 1005,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.THREAD_RESOLVED,
          epicId: "epic-1",
          artifactType: "story",
          artifactId: "art-3",
          threadId: "t-3",
          actorName: "Bob",
        },
      },
      {
        id: "n-7",
        createdAt: 1006,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.THREAD_DELETED,
          epicId: "epic-1",
          artifactType: "review",
          artifactId: "art-4",
          threadId: "t-4",
          actorName: "Bob",
        },
      },
    ] as const;

    const parsed = notificationsCollabSubscribeServerFrameSchemaV10.parse({
      kind: "snapshot",
      entries,
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("snapshot");
    if (parsed.kind === "snapshot") {
      expect(parsed.entries).toEqual(entries);
      expect(parsed.hasBinaryPayload).toBe(false);
    }
  });

  it("parses pong server frames and rejects binary claims", () => {
    expect(
      notificationsCollabSubscribeServerFrameSchemaV10.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "pong", hasBinaryPayload: false });

    expect(() =>
      notificationsCollabSubscribeServerFrameSchemaV10.parse({
        kind: "snapshot",
        entries: [],
        hasBinaryPayload: true,
      }),
    ).toThrow();

    expect(() =>
      notificationsCollabSubscribeServerFrameSchemaV10.parse({
        kind: "pong",
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });

  it("parses every client frame and rejects malformed payloads", () => {
    expect(
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "markAsRead",
        notificationId: "n-1",
        hasBinaryPayload: false,
      }),
    ).toEqual({
      kind: "markAsRead",
      notificationId: "n-1",
      hasBinaryPayload: false,
    });

    expect(
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "markAllAsRead",
        notificationIds: ["n-1", "n-2"],
        hasBinaryPayload: false,
      }),
    ).toEqual({
      kind: "markAllAsRead",
      notificationIds: ["n-1", "n-2"],
      hasBinaryPayload: false,
    });

    expect(
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "clearAll",
        notificationIds: ["n-1", "n-2"],
        hasBinaryPayload: false,
      }),
    ).toEqual({
      kind: "clearAll",
      notificationIds: ["n-1", "n-2"],
      hasBinaryPayload: false,
    });

    expect(
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "ping",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "ping", hasBinaryPayload: false });

    expect(() =>
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "markAsRead",
        notificationId: "",
        hasBinaryPayload: false,
      }),
    ).toThrow();

    expect(() =>
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "markAllAsRead",
        notificationIds: [],
        hasBinaryPayload: false,
      }),
    ).toThrow();

    expect(() =>
      notificationsCollabSubscribeClientFrameSchemaV10.parse({
        kind: "clearAll",
        notificationIds: ["n-1"],
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });
});
