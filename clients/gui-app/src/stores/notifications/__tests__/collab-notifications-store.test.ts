import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createHostReconnectEngine,
  HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { CollabNotificationsStreamClient } from "@traycer-clients/shared/host-transport/collab-notifications-stream-client";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS,
  notificationsCollabSubscribeClientFrameSchema,
} from "@traycer/protocol/host/notifications/collab-subscribe";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
} from "@traycer/protocol/notifications/notification-entry";
import {
  __resetNotificationsStoreForTests,
  openCollabNotificationsStream,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";

function commentEntry(
  id: string,
  createdAt: number,
  readAt: number | null,
): NotificationEntry {
  return {
    id,
    createdAt,
    readAt,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
      epicId: "epic-1",
      artifactType: "spec",
      artifactId: "spec-1",
      threadId: "thread-1",
      actorName: "Bob",
    },
  };
}

function invitedEntry(
  id: string,
  createdAt: number,
  readAt: number | null,
): NotificationEntry {
  return {
    id,
    createdAt,
    readAt,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.INVITED,
      epicId: "epic-1",
      actorName: "Alice",
    },
  };
}

describe("collab notifications store stream", () => {
  beforeEach(() => {
    __resetNotificationsStoreForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetNotificationsStoreForTests();
  });

  it("populates entries from snapshot frames without mutating the Y.Doc and forwards read/clear mutations", () => {
    const streamClient = new FakeStreamClient(true);
    const reconnectEngine = createHostReconnectEngine();
    const dispose = openCollabNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new CollabNotificationsStreamClient({
          wsStreamClient: streamClient,
          callbacks,
        }),
      null,
    );

    expect(streamClient.subscribes).toEqual([
      { method: "notifications.collab.subscribe", params: {} },
    ]);
    const session = streamClient.sessions[0];
    expect(streamClient.sessions).toHaveLength(1);

    session.emit(
      {
        kind: "snapshot",
        entries: [
          invitedEntry("n-old", 1000, null),
          commentEntry("n-new", 2000, null),
          commentEntry("n-mid", 1500, 1600),
        ],
        hasBinaryPayload: false,
      },
      null,
    );

    const afterSnapshot = useNotificationsStore.getState();
    expect(afterSnapshot.entryIds).toEqual(["n-new", "n-mid", "n-old"]);
    // Invitations are listed and unread but excluded from unreadCount.
    expect(afterSnapshot.unreadCount).toBe(1);
    expect(Y.encodeStateAsUpdate(afterSnapshot.doc).length).toBe(2);

    // Mark one notification read: optimistic update + JSON frame on the wire.
    useNotificationsStore.getState().markAsRead("n-new");
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
    expect(session.sentFrames).toEqual([
      {
        kind: "markAsRead",
        notificationId: "n-new",
        hasBinaryPayload: false,
      },
    ]);

    // Authoritative snapshot from host reconciles exact readAt (or rolls back if rejected).
    session.emit(
      {
        kind: "snapshot",
        entries: [
          invitedEntry("n-old", 1000, null),
          commentEntry("n-new", 2000, null),
        ],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(useNotificationsStore.getState().unreadCount).toBe(1);

    // Mark all read (scoped to click-time unread ids).
    useNotificationsStore.getState().markAllAsRead();
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
    expect(session.sentFrames[1]).toEqual({
      kind: "markAllAsRead",
      notificationIds: ["n-new", "n-old"],
      hasBinaryPayload: false,
    });

    // Clear all (scoped to click-time visible ids).
    useNotificationsStore.getState().clearAll();
    expect(useNotificationsStore.getState().entries).toEqual([]);
    expect(session.sentFrames[2]).toEqual({
      kind: "clearAll",
      notificationIds: ["n-new", "n-old"],
      hasBinaryPayload: false,
    });

    dispose();
    expect(session.closed).toBe(true);
  });

  it("reopens after a reopenable close, ignores stale generations, and notifies on UNAUTHORIZED", () => {
    vi.useFakeTimers();
    const streamClient = new FakeStreamClient(true);
    const reconnectEngine = createHostReconnectEngine();
    const onAuthError = vi.fn();
    const dispose = openCollabNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new CollabNotificationsStreamClient({
          wsStreamClient: streamClient,
          callbacks,
        }),
      onAuthError,
    );

    const firstSession = streamClient.sessions[0];
    expect(streamClient.sessions).toHaveLength(1);

    firstSession.emitFatalWithCode("INTERNAL", "transient");
    expect(useNotificationsStore.getState().connectionStatus).toBe("closed");

    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(streamClient.sessions).toHaveLength(2);
    const secondSession = streamClient.sessions[1];

    // Late snapshot on superseded session is ignored.
    firstSession.emit(
      {
        kind: "snapshot",
        entries: [commentEntry("stale", 1000, null)],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(useNotificationsStore.getState().entries).toEqual([]);

    // Active session snapshot populates the store.
    secondSession.emit(
      {
        kind: "snapshot",
        entries: [commentEntry("fresh", 3000, null)],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(useNotificationsStore.getState().entryIds).toEqual(["fresh"]);

    secondSession.emitFatal("token expired");
    expect(onAuthError).toHaveBeenCalledTimes(1);

    dispose();
  });

  it("queues read and clear mutations across reconnecting and reopen and replays them on the replacement snapshot", () => {
    vi.useFakeTimers();
    const streamClient = new FakeStreamClient(true);
    const reconnectEngine = createHostReconnectEngine();
    const dispose = openCollabNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new CollabNotificationsStreamClient({
          wsStreamClient: streamClient,
          callbacks,
        }),
      null,
    );

    const firstSession = streamClient.sessions[0];
    expect(streamClient.sessions).toHaveLength(1);
    firstSession.emit(
      {
        kind: "snapshot",
        entries: [
          commentEntry("n-1", 1000, null),
          commentEntry("n-2", 2000, null),
        ],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(useNotificationsStore.getState().unreadCount).toBe(2);

    // 1. Mid-reconnect markAsRead is queued (not dropped) and replayed on next snapshot without flicker.
    firstSession.emitStatus("reconnecting");
    useNotificationsStore.getState().markAsRead("n-1");
    expect(useNotificationsStore.getState().unreadCount).toBe(1);
    expect(firstSession.sentFrames).toEqual([]);

    firstSession.emitStatus("open");
    firstSession.emit(
      {
        kind: "snapshot",
        entries: [
          commentEntry("n-1", 1000, null),
          commentEntry("n-2", 2000, null),
          commentEntry("n-3", 3000, null),
        ],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(firstSession.sentFrames).toEqual([
      {
        kind: "markAsRead",
        notificationId: "n-1",
        hasBinaryPayload: false,
      },
    ]);
    // n-1 stays optimistically read while newly arrived n-3 is unread.
    expect(useNotificationsStore.getState().unreadCount).toBe(2);
    expect(
      useNotificationsStore
        .getState()
        .entries.find((entry) => entry.id === "n-1")?.readAt,
    ).not.toBeNull();

    // 2. markAllAsRead while closed is scoped to click-time unread ids (n-2, n-3)
    //    and leaves a newly arrived notification (n-4) unread on reconnect.
    firstSession.emitFatalWithCode("INTERNAL", "transient");
    useNotificationsStore.getState().markAllAsRead();
    expect(useNotificationsStore.getState().unreadCount).toBe(0);

    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(streamClient.sessions).toHaveLength(2);
    const secondSession = streamClient.sessions[1];
    secondSession.emit(
      {
        kind: "snapshot",
        entries: [
          commentEntry("n-1", 1000, 1500),
          commentEntry("n-2", 2000, null),
          commentEntry("n-3", 3000, null),
          commentEntry("n-4", 4000, null),
        ],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(secondSession.sentFrames).toEqual([
      {
        kind: "markAllAsRead",
        notificationIds: ["n-2", "n-3"],
        hasBinaryPayload: false,
      },
    ]);
    // Only n-4 (created after click) remains unread.
    expect(useNotificationsStore.getState().unreadCount).toBe(1);
    expect(
      useNotificationsStore
        .getState()
        .entries.find((entry) => entry.id === "n-4")?.readAt,
    ).toBeNull();

    // 3. clearAll while reconnecting only clears click-time visible ids (n-1..n-4)
    //    and preserves a post-click notification (n-5) on reconnect.
    secondSession.emitStatus("reconnecting");
    useNotificationsStore.getState().clearAll();
    expect(useNotificationsStore.getState().entries).toEqual([]);
    expect(secondSession.sentFrames).toHaveLength(1);

    secondSession.emitStatus("open");
    secondSession.emit(
      {
        kind: "snapshot",
        entries: [
          commentEntry("n-1", 1000, 1500),
          commentEntry("n-2", 2000, 2500),
          commentEntry("n-5", 5000, null),
        ],
        hasBinaryPayload: false,
      },
      null,
    );
    expect(secondSession.sentFrames).toEqual([
      {
        kind: "markAllAsRead",
        notificationIds: ["n-2", "n-3"],
        hasBinaryPayload: false,
      },
      {
        kind: "clearAll",
        notificationIds: ["n-1", "n-2"],
        hasBinaryPayload: false,
      },
    ]);
    expect(useNotificationsStore.getState().entryIds).toEqual(["n-5"]);
    expect(useNotificationsStore.getState().unreadCount).toBe(1);

    dispose();
  });

  it("chunks bulk markAllAsRead, clearAll, and reconnect replay frames to the protocol max batch size", () => {
    const streamClient = new FakeStreamClient(true);
    const reconnectEngine = createHostReconnectEngine();
    const dispose = openCollabNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new CollabNotificationsStreamClient({
          wsStreamClient: streamClient,
          callbacks,
        }),
      null,
    );

    const session = streamClient.sessions[0];
    const total = COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS + 1;
    const entries = Array.from({ length: total }, (_, index) =>
      commentEntry(`n-${String(index)}`, 1000 + index, null),
    );
    const expectedIdsDesc = [...entries].reverse().map((entry) => entry.id);

    session.emit({ kind: "snapshot", entries, hasBinaryPayload: false }, null);

    // 1. Immediate markAllAsRead splits 201 IDs into [200, 1] valid frames.
    useNotificationsStore.getState().markAllAsRead();
    expect(session.sentFrames).toHaveLength(2);
    const readIdsSent: string[] = [];
    for (const rawFrame of session.sentFrames) {
      const parsed =
        notificationsCollabSubscribeClientFrameSchema.parse(rawFrame);
      expect(parsed.kind).toBe("markAllAsRead");
      if (parsed.kind === "markAllAsRead") {
        expect(parsed.notificationIds.length).toBeLessThanOrEqual(
          COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS,
        );
        readIdsSent.push(...parsed.notificationIds);
      }
    }
    expect(readIdsSent).toEqual(expectedIdsDesc);

    // 2. Immediate clearAll splits 201 IDs into [200, 1] valid frames.
    const clearStart = session.sentFrames.length;
    useNotificationsStore.getState().clearAll();
    const clearFrames = session.sentFrames.slice(clearStart);
    expect(clearFrames).toHaveLength(2);
    const clearIdsSent: string[] = [];
    for (const rawFrame of clearFrames) {
      const parsed =
        notificationsCollabSubscribeClientFrameSchema.parse(rawFrame);
      expect(parsed.kind).toBe("clearAll");
      if (parsed.kind === "clearAll") {
        expect(parsed.notificationIds.length).toBeLessThanOrEqual(
          COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS,
        );
        clearIdsSent.push(...parsed.notificationIds);
      }
    }
    expect(clearIdsSent).toEqual(expectedIdsDesc);

    // 3. Reconnect replay of 201 queued single reads also chunks into [200, 1] valid frames.
    session.emit({ kind: "snapshot", entries, hasBinaryPayload: false }, null);
    session.emitStatus("reconnecting");
    for (const entry of entries) {
      useNotificationsStore.getState().markAsRead(entry.id);
    }
    const replayStart = session.sentFrames.length;
    session.emitStatus("open");
    session.emit({ kind: "snapshot", entries, hasBinaryPayload: false }, null);
    const replayFrames = session.sentFrames.slice(replayStart);
    expect(replayFrames).toHaveLength(2);
    const replayReadIds: string[] = [];
    for (const rawFrame of replayFrames) {
      const parsed =
        notificationsCollabSubscribeClientFrameSchema.parse(rawFrame);
      expect(parsed.kind).toBe("markAllAsRead");
      if (parsed.kind === "markAllAsRead") {
        expect(parsed.notificationIds.length).toBeLessThanOrEqual(
          COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS,
        );
        replayReadIds.push(...parsed.notificationIds);
      }
    }
    expect(replayReadIds).toEqual(entries.map((entry) => entry.id));

    dispose();
  });
});
