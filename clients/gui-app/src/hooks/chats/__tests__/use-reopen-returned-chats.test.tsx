import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { useReopenReturnedChats } from "@/hooks/chats/use-reopen-returned-chats";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-returned";
const HOST_ID = "host-1";
const CHAT_ID = "chat-shared";

const row = {
  ...listedChatRecord({
    chatId: CHAT_ID,
    title: "Shared",
    parentChatId: null,
    ownerUserId: "owner-1",
    originHostId: HOST_ID,
    docResident: false,
  }),
  publicId: null,
};

const opened: OpenedStoreForTest[] = [];

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  for (const task of opened.splice(0)) task.dispose();
});

function openTask(): OpenedStoreForTest {
  const task = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  opened.push(task);
  renderHook(() => useReopenReturnedChats(EPIC_ID, task.store));
  return task;
}

/** A chat whose tile has gone, with the session the window keeps for it. */
function leaveChat(chatId: string) {
  const streams: ChatStreamCallbacks[] = [];
  const registry = getChatSessionRegistry();
  const handle = registry.acquire(
    { epicId: EPIC_ID, chatId, hostId: HOST_ID, scopeKey: "scope" },
    (epicId, id) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
        servingHostId: HOST_ID,
        epicId,
        chatId: id,
        userId: null,
        streamClientFactory: (_epicId, _chatId, callbacks) => {
          streams.push(callbacks);
          return {
            sendAction: () => undefined,
            close: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
          };
        },
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
      }),
  );
  registry.releaseHandle(EPIC_ID, chatId, HOST_ID, handle);
  return {
    streams,
    closeCode: () => handle.store.getState().fatalClose?.code ?? null,
    close: (code: string) => {
      streams.at(-1)?.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code,
            reason: code,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
          signInVerdict: null,
        },
        null,
        null,
      );
    },
  };
}

function remove(task: OpenedStoreForTest, reason: "revoked" | "deleted"): void {
  task.store.getState().applyChatRecordDeltas([
    {
      kind: "remove",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: row.ownerUserId,
      originHostId: HOST_ID,
      ownerEpoch: 0,
      reason,
    },
  ]);
}

function listAgain(task: OpenedStoreForTest): void {
  const state = task.store.getState();
  state.applyChatRecords([row], state.peekChatIngestSeq());
}

describe("useReopenReturnedChats", () => {
  it("opens the closed session again once the chat is listed again", () => {
    const task = openTask();
    listAgain(task);
    const chat = leaveChat(CHAT_ID);
    const other = leaveChat("chat-other");
    remove(task, "revoked");
    chat.close("CHAT_NOT_VISIBLE");
    other.close("CHAT_NOT_VISIBLE");
    expect(chat.closeCode()).toBe("CHAT_NOT_VISIBLE");
    expect(chat.streams).toHaveLength(1);

    listAgain(task);

    expect(chat.closeCode()).toBeNull();
    expect(chat.streams).toHaveLength(2);
    expect(other.closeCode()).toBe("CHAT_NOT_VISIBLE");
    expect(other.streams).toHaveLength(1);
  });

  it("leaves a session alone that is open, or closed for another reason", () => {
    const task = openTask();
    listAgain(task);
    const chat = leaveChat(CHAT_ID);
    remove(task, "revoked");
    listAgain(task);
    expect(chat.streams).toHaveLength(1);

    remove(task, "revoked");
    chat.close("INCOMPATIBLE");
    listAgain(task);
    expect(chat.streams).toHaveLength(1);
  });

  it("leaves it closed when the chat turns out to be deleted", () => {
    const task = openTask();
    listAgain(task);
    const chat = leaveChat(CHAT_ID);
    remove(task, "revoked");
    chat.close("CHAT_NOT_VISIBLE");

    remove(task, "deleted");
    listAgain(task);

    expect(chat.closeCode()).toBe("CHAT_NOT_VISIBLE");
    expect(chat.streams).toHaveLength(1);
  });
});
