import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { NotificationsStreamClient } from "@traycer-clients/shared/host-transport/notifications-stream-client";
import { NOTIFICATIONS_ARRAY_KEY } from "@traycer/protocol/notifications/notification-room";
import { pushInvitedRoomEntry } from "./notification-room-entry-fixture";

it("keeps the first live document out of Zustand's initial state across reset", async () => {
  // Resetting the store before the first update would hide a retained document.
  vi.resetModules();
  const { openNotificationsStream, useNotificationsStore } =
    await import("@/stores/notifications/notifications-store");
  const firstDoc = useNotificationsStore.getState().doc;
  const reconnectEngine = createHostReconnectEngine();
  const { factory, sockets } = makeStubSocketFactory();
  const transport = makeStubSocketStreamClient(factory);

  function deliverRemoteEntry(id: string): void {
    const host = new Y.Doc();
    try {
      openNotificationsStream(
        reconnectEngine,
        (callbacks) =>
          new NotificationsStreamClient({
            wsStreamClient: transport,
            callbacks,
          }),
        null,
      );
      const socket = sockets[sockets.length - 1];
      completeHandshakeServing(socket, "notifications.subscribe", {
        major: 1,
        minor: 2,
      });
      socket.fireText({
        kind: "snapshot",
        meta: { schemaVersion: "1.0.0" },
        hasBinaryPayload: true,
      });
      socket.fireBinary(Y.encodeStateAsUpdate(host));
      pushInvitedRoomEntry(host, id, "host");
      socket.fireText({ kind: "update", hasBinaryPayload: true });
      socket.fireBinary(Y.encodeStateAsUpdate(host));
    } finally {
      host.destroy();
    }
  }

  try {
    deliverRemoteEntry("before-reset");
    expect(useNotificationsStore.getState().entryIds).toEqual(["before-reset"]);
    expect(
      useNotificationsStore
        .getInitialState()
        .doc.getArray(NOTIFICATIONS_ARRAY_KEY),
    ).toHaveLength(0);

    useNotificationsStore.getState().reset();
    expect(useNotificationsStore.getState().entryIds).toEqual([]);

    deliverRemoteEntry("after-reset");
    expect(useNotificationsStore.getState().entryIds).toEqual(["after-reset"]);
    const initialDoc = useNotificationsStore.getInitialState().doc;
    expect(initialDoc).not.toBe(firstDoc);
    expect(initialDoc.getArray(NOTIFICATIONS_ARRAY_KEY)).toHaveLength(0);
  } finally {
    useNotificationsStore.getState().reset();
    transport.close("test-complete");
    reconnectEngine.dispose();
  }
});
