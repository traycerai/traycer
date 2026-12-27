import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  beginChatLiveMove,
  chatMoveOfTab,
  clearChatLiveMove,
  completeChatLiveMoveRequest,
  finishedChatMove,
  resetChatLiveMovesForTests,
  useChatMoveOfTab,
} from "@/lib/chats/chat-live-move-state";
import {
  noteKnownChatTileOwnersChanged,
  readShownChatTileOwnerWith,
} from "@/lib/chats/known-chat-tile-owner";

const CHAT = { epicId: "epic-1", chatId: "chat-1" };
/** A tab of the chat on the computer it leaves, which names no owner. */
const TAB = {
  ...CHAT,
  hostId: "host-source",
  instanceId: "tab-1",
  ownerUserId: undefined,
};

function press(operationId: string): void {
  beginChatLiveMove({
    ...CHAT,
    ownerUserId: "owner-a",
    operationId,
    sourceHostId: "host-source",
    targetHostId: "host-target",
    targetLabel: null,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: null,
  });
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
    press("first");
    const { result } = renderHook(() => useChatMoveOfTab(TAB));
    expect(result.current?.operationId).toBe("first");

    act(() => {
      shown = "owner-b";
      noteKnownChatTileOwnersChanged();
    });

    expect(result.current).toBeNull();
  });

  it("takes nothing from the answer of a press that a second one has replaced", () => {
    press("first");
    press("second");
    const second = chatMoveOfTab(TAB);

    completeChatLiveMoveRequest({
      ...CHAT,
      ownerUserId: "owner-a",
      sourceTransfer: 0,
      operationId: "first",
      sourceHostId: "host-source",
      ownerHostId: "host-target",
      targetLabel: null,
    });

    expect(chatMoveOfTab(TAB)).toBe(second);
    expect(finishedChatMove({ ...CHAT, ownerUserId: "owner-a" })).toBeNull();
  });

  it("keeps the second press's move when the first one's is cleared", () => {
    press("first");
    const first = chatMoveOfTab(TAB);
    if (first === null) throw new Error("expected the move");
    press("second");

    clearChatLiveMove(first);

    expect(chatMoveOfTab(TAB)?.operationId).toBe("second");
  });
});
