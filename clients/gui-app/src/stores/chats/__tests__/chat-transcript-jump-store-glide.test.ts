import { beforeEach, describe, expect, it } from "vitest";
import {
  chatTranscriptJumpForTile,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "../chat-transcript-jump-store";

const HOST_ID = "host-glide";
const CHAT_ID = "chat-glide";
const TILE_ID = "tile-glide-1";
const OTHER_TILE_ID = "tile-glide-2";

describe("useChatTranscriptJumpStore glide requests", () => {
  beforeEach(() => {
    useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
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
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ID);

    useChatTranscriptJumpStore
      .getState()
      .requestTileGlideJump(HOST_ID, CHAT_ID, TILE_ID, {
        target: firstTarget,
        view: "conversation",
      });
    const first = useChatTranscriptJumpStore.getState().requestsByChatId[key];

    expect(first).toMatchObject({
      target: firstTarget,
      tileInstanceId: TILE_ID,
      glide: "conversation",
    });
    expect(typeof first?.requestId).toBe("number");
    expect(chatTranscriptJumpForTile(first, TILE_ID)).toEqual(first);
    expect(chatTranscriptJumpForTile(first, OTHER_TILE_ID)).toBeUndefined();

    useChatTranscriptJumpStore
      .getState()
      .requestTileGlideJump(HOST_ID, CHAT_ID, TILE_ID, {
        target: secondTarget,
        view: "conversation",
      });
    const second = useChatTranscriptJumpStore.getState().requestsByChatId[key];

    expect(second).toMatchObject({
      target: secondTarget,
      tileInstanceId: TILE_ID,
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

    useChatTranscriptJumpStore
      .getState()
      .requestTileJump(HOST_ID, CHAT_ID, TILE_ID, target);
    const tileRequest =
      useChatTranscriptJumpStore.getState().requestsByChatId[key];

    expect(tileRequest).toMatchObject({
      target,
      tileInstanceId: TILE_ID,
    });
    expect(tileRequest?.glide).toBeUndefined();
    expect("glide" in (tileRequest ?? {})).toBe(false);

    useChatTranscriptJumpStore.getState().requestJump(HOST_ID, CHAT_ID, target);
    const chatRequest =
      useChatTranscriptJumpStore.getState().requestsByChatId[key];

    expect(chatRequest).toMatchObject({
      target,
      tileInstanceId: null,
    });
    expect(chatRequest?.glide).toBeUndefined();
    expect("glide" in (chatRequest ?? {})).toBe(false);
    expect(chatRequest?.requestId).toBeGreaterThan(tileRequest?.requestId ?? 0);
  });
});
