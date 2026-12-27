import { describe, expect, it, onTestFinished, vi } from "vitest";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/remote-stream-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  openRequestSession,
  OWNER_ACCESS,
  REQUEST_IDS,
  windowedSnapshotWith,
} from "@/stores/chats/__tests__/request-test-support";
import {
  openCloudNotificationsStream,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";

describe("remote stream handler recovery", () => {
  it("restores a loaded chat and then the bell without interrupting the other stream", async () => {
    const relay = new FakeRelayHost();
    relay.streamManifest = {
      "chat.subscribe": { major: 1, minor: 8 },
      "host.notifications.cloudFeed.subscribe": { major: 1, minor: 16 },
    };
    const session = new RemoteSession({
      hostId: "host-a",
      showsNobodySignedIn: false,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "test-grant", expiresInSeconds: 300 },
        }),
      releasedSignOn: null,
      hostToken: () => "test-token",
      auth: null,
      door: null,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: relay.factory,
      requestId: () => "request",
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = new RemoteStreamClient(session);
    const chat = openRequestSession(true);
    const callbacks = chat.callbacks();
    const onChat = vi.fn(callbacks.onWindowedSnapshot);
    const chatClient = new ChatStreamClient({
      wsStreamClient: client,
      epicId: REQUEST_IDS.epicId,
      chatId: REQUEST_IDS.chatId,
      callbacks: { ...callbacks, onWindowedSnapshot: onChat },
    });
    const onBell = vi.fn();
    const closeBell = openCloudNotificationsStream(
      createHostReconnectEngine(),
      client,
      REQUEST_IDS.userId,
      null,
      onBell,
    );
    onTestFinished(() => {
      closeBell();
      chatClient.close();
      chat.handle.dispose();
      session.close();
      useCloudNotificationsStore.getState().reset();
      log.mockRestore();
    });
    const frame = windowedSnapshotWith(REQUEST_IDS, OWNER_ACCESS, []);
    const sendChat = (id: number, title: string) =>
      relay.sendStreamFrame(
        id,
        {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, title },
          },
        },
        null,
        QosClass.INTERACTIVE,
      );
    const sendBell = (id: number, version: number) =>
      relay.sendStreamFrame(
        id,
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        },
        null,
        QosClass.INTERACTIVE,
      );
    const wait = { timeout: 5000 };
    const ids = relay.subscribeStreamIds;
    await vi.waitFor(() => expect(ids).toHaveLength(2), wait);
    await sendChat(ids[0], "Before");
    await sendBell(ids[1], 1);
    const state = chat.handle.store.getState;
    const bell = useCloudNotificationsStore.getState;
    await vi.waitFor(() => {
      expect(state().snapshotLoaded).toBe(true);
      expect(bell().connectionState).toBe("connected");
    }, wait);

    onChat.mockImplementationOnce(() => {
      throw new Error("chat update");
    });
    await sendChat(ids[0], "After");
    await vi.waitFor(() => expect(ids).toHaveLength(3), wait);
    expect(state().snapshotLoaded).toBe(true);
    expect(state().connectionStatus).toBe("reconnecting");
    expect(state().fatalClose).toBeNull();
    expect(state().chat?.title).toBe("Before");
    expect(bell().connectionState).toBe("connected");
    await sendChat(ids[2], "After");
    await vi.waitFor(() => expect(onChat).toHaveBeenCalledTimes(3), wait);
    expect(state().connectionStatus).toBe("open");
    expect(state().chat?.title).toBe("After");

    onBell.mockImplementationOnce(() => {
      throw new Error("bell update");
    });
    await sendBell(ids[1], 2);
    await vi.waitFor(() => expect(ids).toHaveLength(4), wait);
    expect(bell().connectionState).toBe("reconnecting");
    expect(state().connectionStatus).toBe("open");
    await sendBell(ids[3], 3);
    await vi.waitFor(() => expect(onBell).toHaveBeenCalledTimes(3), wait);
    expect(bell().connectionState).toBe("connected");
    expect(bell().version).toBe(3);
    expect(log).toHaveBeenCalledTimes(2);
    expect(new Set(ids).size).toBe(4);
    expect(relay.closesSent).toEqual(ids.slice(0, 2));
    expect(relay.openBearers).toHaveLength(1);
    expect(relay.errors).toEqual([]);
  }, 15000);
});
