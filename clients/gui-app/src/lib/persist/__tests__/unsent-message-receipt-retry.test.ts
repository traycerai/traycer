import { USER, recordKey, start } from "./durable-undelivered-sends.fixture";
import type { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import { expect, it, onTestFinished, vi } from "vitest";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";

const identity = {
  userId: USER,
  hostId: "host-a",
  snapshotHostId: "host-a",
  epicId: "epic",
  chatId: "chat",
};
const { epicId, chatId } = identity;
const frame = { hasBinaryPayload: false, epicId, chatId } as const;

async function open(main: UndeliveredSendsTestMain | null, windowId: string) {
  vi.resetModules();
  if (main) {
    const port = await import("../undelivered-sends-port");
    port.installDesktopUndeliveredSends(main.bridgeFor(windowId));
  }
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    contextMetadata: { userId: USER, username: "Owner" },
  });
  const { createLegacyChatSessionHarness } =
    await import("@/stores/chats/__tests__/chat-session-test-support");
  const { chatSendConfirmed } =
    await import("@/stores/chats/chat-session-store");
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  const chat = createLegacyChatSessionHarness({
    ...identity,
    supportsSendCheck: true,
  });
  onTestFinished(() => chat.handle.dispose());
  const stream = chat.callbacks();
  const state = chat.handle.store.getState;
  const sends = () => chat.sent.filter((f) => f.kind === "send");
  const snapshot = () => {
    stream.onConnectionStatus("open", null, null, null);
    const f = windowedSnapshotWith(
      identity,
      { role: "owner", canAct: true },
      [],
    );
    stream.onWindowedSnapshot({
      ...f,
      snapshot: {
        ...f.snapshot,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
    });
  };
  snapshot();
  return {
    stream,
    state,
    sends,
    sendFirst: () =>
      state().sendMessage({
        content: sendable(MESSAGE_CONTENT),
        sender: { type: "user", userId: USER },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: MESSAGE_CONTENT, browserAnnotations: [] },
      }),
    readUnsentMessage,
    confirmed: (id: string) => chatSendConfirmed(state(), id),
    close: chat.handle.dispose,
    reconnect: () => {
      stream.onConnectionStatus("reconnecting", null, null, null);
      snapshot();
    },
    retry: (messageId: string) =>
      state().recoverUnsentMessage(messageId, {
        kind: "retry",
        prepare: (dispatch) => dispatch(sendable(MESSAGE_CONTENT)),
      }),
    answer: (status: "unknown" | "accepted") => {
      const check = chat.sent.findLast((f) => f.kind === "checkSend");
      if (!check) throw new Error("expected a send check");
      stream.onSendStatus?.({
        ...frame,
        kind: "sendStatus",
        target: check.target,
        requestId: check.requestId,
        status,
      });
      return check.requestId;
    },
  };
}

for (const storage of ["browser", "desktop"] as const) {
  it(
    storage +
      " keeps a refused row across refresh and idle without a storage handback",
    async () => {
      const main =
        storage === "desktop"
          ? await start(null, nodeUndeliveredSendsFs)
          : null;
      const chat = await open(main, "w1");
      const { useUnsentMessageStore } =
        await import("@/stores/chats/unsent-message-store");
      chat.sendFirst();
      const { messageId } = chat.sends()[0];
      const key = recordKey("traycer-gui-app:unsent-messages", messageId);
      const disk = () => (main ? main.read(key) : localStorage.getItem(key));
      chat.reconnect();
      chat.answer("unknown");
      expect(await chat.retry(messageId)).toBe(true);
      const ack = (index: number, status: "accepted" | "rejected") =>
        chat.stream.onActionAck({
          ...frame,
          kind: "actionAck",
          action: "send",
          clientActionId: chat.sends()[index].clientActionId,
          status,
          reason: status === "rejected" ? "refused" : null,
          code: status === "rejected" ? "SEND_REFUSED" : null,
          backgroundStopTaskIds: [],
          token: null,
        });
      ack(1, "rejected");
      await vi.waitFor(async () =>
        expect(await chat.retry(messageId)).toBe(true),
      );
      ack(2, "accepted");
      const refused = chat.readUnsentMessage(messageId);
      expect(refused?.reason).toBe("refused");
      expect(refused?.offerId).toBeTruthy();
      await useUnsentMessageStore.persist.rehydrate();
      expect(chat.readUnsentMessage(messageId)).toBe(refused);
      const port = await import("../undelivered-sends-port");
      const writes = main
        ? vi.spyOn(port, "writeUndeliveredSends")
        : vi.spyOn(Storage.prototype, "setItem");
      try {
        chat.stream.onTurnStateChanged({
          ...frame,
          kind: "turnStateChanged",
          runStatus: "idle",
          activeTurn: null,
          turnInProgress: false,
          sendWouldQueue: false,
        });
        expect(chat.state().failedSendRestoration).toBeNull();
        expect(writes).not.toHaveBeenCalled();
      } finally {
        writes.mockRestore();
      }
      expect(disk()).toBe(JSON.stringify(refused));
      chat.close();
      const next = await open(main, "w2");
      expect(next.readUnsentMessage(messageId)?.offerId).toBe(refused?.offerId);
      expect(
        await next.state().recoverUnsentMessage(messageId, { kind: "remove" }),
      ).toBe(true);
      expect(next.readUnsentMessage(messageId)).toBeNull();
      expect(next.sends()).toHaveLength(0);
    },
  );

  it.each(["retry", "reload", "accepted"] as const)(
    storage +
      " retains a manually retried send through a frame ack and a second loss before %s",
    async (outcome) => {
      const main =
        storage === "desktop"
          ? await start(null, nodeUndeliveredSendsFs)
          : null;
      const chat = await open(main, "w1");
      chat.sendFirst();
      const { messageId, clientActionId } = chat.sends()[0];
      const key = recordKey("traycer-gui-app:unsent-messages", messageId);
      const disk = () => (main ? main.read(key) : localStorage.getItem(key));
      chat.reconnect();
      const first = chat.answer("unknown");
      const original = chat.readUnsentMessage(messageId);
      expect(original?.content).toEqual(MESSAGE_CONTENT);
      expect(disk()).toBe(JSON.stringify(original));
      expect(await chat.retry(messageId)).toBe(true);
      expect(chat.sends()[1]).toMatchObject({ messageId, clientActionId });
      chat.stream.onActionAck({
        ...frame,
        kind: "actionAck",
        clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
      expect(disk()).toBe(JSON.stringify(original));
      expect(chat.confirmed(messageId)).toBe(false);
      expect(await chat.retry(messageId)).toBe(false);
      chat.reconnect();
      expect(chat.sends()).toHaveLength(2);
      expect(
        chat.answer(outcome === "accepted" ? "accepted" : "unknown"),
      ).not.toBe(first);
      if (outcome === "accepted") {
        await vi.waitFor(() => expect(chat.confirmed(messageId)).toBe(true));
        expect(chat.readUnsentMessage(messageId)).toBeNull();
        expect(disk()).toBe("null");
        expect(chat.sends()).toHaveLength(2);
        return;
      }
      expect(disk()).toBe(JSON.stringify(chat.readUnsentMessage(messageId)));
      if (outcome === "reload") chat.close();
      const next = outcome === "reload" ? await open(main, "w2") : chat;
      expect(next.readUnsentMessage(messageId)?.content).toEqual(
        MESSAGE_CONTENT,
      );
      if (outcome === "reload") {
        expect(next.sends()).toHaveLength(0);
        next.answer("unknown");
      }
      expect(await next.retry(messageId)).toBe(true);
      expect(next.sends()).toHaveLength(outcome === "reload" ? 1 : 3);
      expect(next.sends().at(-1)).toMatchObject({
        messageId,
        clientActionId,
        content: MESSAGE_CONTENT,
      });
    },
  );
}
