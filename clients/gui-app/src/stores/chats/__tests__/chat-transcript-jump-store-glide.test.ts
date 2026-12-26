import { beforeEach, describe, expect, it } from "vitest";
import {
  chatTranscriptJumpForTab,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatJumpTab,
  type ChatTranscriptJumpTarget,
} from "../chat-transcript-jump-store";

const HOST_ID = "host-glide";
const CHAT_ID = "chat-glide";
const TILE_ID = "tile-glide-1";
const OTHER_TILE_ID = "tile-glide-2";

function tabOf(tabInstanceId: string): ChatJumpTab {
  return { hostId: HOST_ID, chatId: CHAT_ID, tabInstanceId };
}

describe("useChatTranscriptJumpStore glide requests", () => {
  beforeEach(() => {
    useChatTranscriptJumpStore.setState(
      useChatTranscriptJumpStore.getInitialState(),
      true,
    );
  });

  it("requestTileGlideJump parks a tile-scoped request with the view it was pressed in and an advancing requestId", () => {
    const firstTarget: ChatTranscriptJumpTarget = {
      kind: "block",
      blockId: "send-1",
    };
    const secondTarget: ChatTranscriptJumpTarget = {
      kind: "message",
      messageId: "message-2",
    };
    useChatTranscriptJumpStore.getState().requestTileGlideJump(TILE_ID, {
      target: firstTarget,
      view: "conversation",
    });
    const first = useChatTranscriptJumpStore.getState().requestsByTab[TILE_ID];

    expect(first).toMatchObject({
      target: firstTarget,
      glide: "conversation",
    });
    expect(typeof first?.requestId).toBe("number");
    const parked = useChatTranscriptJumpStore.getState();
    expect(chatTranscriptJumpForTab(parked, tabOf(TILE_ID))).toBe(first);
    expect(
      chatTranscriptJumpForTab(parked, tabOf(OTHER_TILE_ID)),
    ).toBeUndefined();

    useChatTranscriptJumpStore.getState().requestTileGlideJump(TILE_ID, {
      target: secondTarget,
      view: "conversation",
    });
    const second = useChatTranscriptJumpStore.getState().requestsByTab[TILE_ID];

    expect(second).toMatchObject({
      target: secondTarget,
      glide: "conversation",
    });
    expect(second?.requestId).toBeGreaterThan(first?.requestId ?? 0);
  });

  it("requestTileJump and requestJump park requests without glide", () => {
    const target: ChatTranscriptJumpTarget = {
      kind: "message",
      messageId: "message-4",
    };
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ID);

    useChatTranscriptJumpStore.getState().requestTileJump(TILE_ID, target);
    const tileRequest =
      useChatTranscriptJumpStore.getState().requestsByTab[TILE_ID];

    expect(tileRequest).toMatchObject({
      target,
    });
    expect(tileRequest?.glide).toBeUndefined();
    expect("glide" in (tileRequest ?? {})).toBe(false);

    useChatTranscriptJumpStore.getState().requestJump(HOST_ID, CHAT_ID, target);
    const chatRequest =
      useChatTranscriptJumpStore.getState().requestsByChatId[key];

    expect(chatRequest).toMatchObject({
      target,
    });
    expect(chatRequest?.glide).toBeUndefined();
    expect("glide" in (chatRequest ?? {})).toBe(false);
    expect(chatRequest?.requestId).toBeGreaterThan(tileRequest?.requestId ?? 0);
  });
});
