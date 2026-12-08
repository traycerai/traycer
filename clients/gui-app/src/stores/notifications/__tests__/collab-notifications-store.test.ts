import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createHostReconnectEngine,
  HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { CollabNotificationsStreamClient } from "@traycer-clients/shared/host-transport/collab-notifications-stream-client";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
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

    // Mark all read.
    useNotificationsStore.getState().markAllAsRead();
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
    expect(session.sentFrames[1]).toEqual({
      kind: "markAllAsRead",
      hasBinaryPayload: false,
    });

    // Clear all.
    useNotificationsStore.getState().clearAll();
    expect(useNotificationsStore.getState().entries).toEqual([]);
    expect(session.sentFrames[2]).toEqual({
      kind: "clearAll",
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
});
