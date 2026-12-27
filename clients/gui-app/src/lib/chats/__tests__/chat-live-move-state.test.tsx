import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  beginChatLiveMove,
  chatMoveOfTab,
  clearChatLiveMove,
  completeChatLiveMoveRequest,
  finishedChatMove,
  noteRecordsOfFinishedMoves,
  resetChatLiveMovesForTests,
  settleChatMovePress,
  useChatMoveOfTab,
} from "@/lib/chats/chat-live-move-state";
import {
  noteKnownChatTileOwnersChanged,
  readShownChatTileOwnerWith,
} from "@/lib/chats/known-chat-tile-owner";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";

const CHAT = { epicId: "epic-1", chatId: "chat-1" };
/** A tab of the chat on the computer it leaves, which names no owner. */
const TAB = {
  ...CHAT,
  hostId: "host-source",
  instanceId: "tab-1",
  ownerUserId: undefined,
};

function press(ownerUserId: string, operationId: string): void {
  beginChatLiveMove({
    ...CHAT,
    ownerUserId,
    operationId,
    sourceHostId: "host-source",
    targetHostId: "host-target",
    targetLabel: null,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: null,
  });
}

function record(hostId: string, ownerEpoch: number): ChatRecordRef {
  return {
    chatId: CHAT.chatId,
    ownerUserId: "owner-a",
    hostId,
    ownerEpoch,
    title: "Agent",
    publicId: null,
    pendingMove: false,
    listedHarnessId: null,
    runSettingsSummary: null,
    deltaSeq: null,
  };
}

afterEach(() => {
  cleanup();
  resetChatLiveMovesForTests();
  readShownChatTileOwnerWith(() => null);
});

describe("a chat's live move", () => {
  it("leaves a tab as soon as the tab is known to show another owner's chat", () => {
    let shown: string | null = null;
    readShownChatTileOwnerWith(() => shown);
    press("owner-a", "first");
    const { result } = renderHook(() => useChatMoveOfTab(TAB));
    expect(result.current?.operationId).toBe("first");

    act(() => {
      shown = "owner-b";
      noteKnownChatTileOwnersChanged();
    });

    expect(result.current).toBeNull();
  });

  it("counts only the latest press of a chat, also once that press's entry is gone", () => {
    const chat = { ...CHAT, ownerUserId: "owner-a" };
    press("owner-a", "first");
    press("owner-a", "second");
    const second = chatMoveOfTab(TAB);
    if (second === null) throw new Error("expected the move");

    expect(settleChatMovePress(chat, "second")).toBe(true);
    clearChatLiveMove(second);
    expect(settleChatMovePress(chat, "first")).toBe(false);

    press("owner-a", "third");
    expect(settleChatMovePress(chat, "third")).toBe(true);
  });

  it("counts the latest press where an earlier one is answered first", () => {
    const chat = { ...CHAT, ownerUserId: "owner-a" };
    press("owner-a", "first");
    press("owner-a", "second");

    expect([
      settleChatMovePress(chat, "first"),
      settleChatMovePress(chat, "second"),
    ]).toEqual([false, true]);
  });

  it("has a move made elsewhere from records beside one that has no transfer number", () => {
    const chat = { ...CHAT, ownerUserId: "owner-a" };
    press("owner-a", "first");
    completeChatLiveMoveRequest({
      ...chat,
      sourceHostId: "host-source",
      ownerHostId: "host-target",
      targetLabel: null,
    });
    noteRecordsOfFinishedMoves(CHAT.epicId, {
      there: record("host-target", 5),
    });

    noteRecordsOfFinishedMoves(CHAT.epicId, {
      since: record("host-elsewhere", 7),
      unnumbered: record("host-source", 0),
    });

    expect(finishedChatMove(chat)?.hostId).toBe("host-elsewhere");
  });

  it("counts the press of each of two owners whose chats have the same id", () => {
    press("owner-a", "first");
    press("owner-b", "second");

    expect([
      settleChatMovePress({ ...CHAT, ownerUserId: "owner-a" }, "first"),
      settleChatMovePress({ ...CHAT, ownerUserId: "owner-b" }, "second"),
    ]).toEqual([true, true]);
  });

  it("keeps the second press's move when the first one's is cleared", () => {
    press("owner-a", "first");
    const first = chatMoveOfTab(TAB);
    if (first === null) throw new Error("expected the move");
    press("owner-a", "second");

    clearChatLiveMove(first);

    expect(chatMoveOfTab(TAB)?.operationId).toBe("second");
  });
});
