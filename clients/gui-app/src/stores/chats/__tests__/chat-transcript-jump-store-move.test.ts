import { beforeEach, describe, expect, it } from "vitest";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatJumpTile,
} from "../chat-transcript-jump-store";

const TAB: ChatJumpTile = {
  hostId: "host-owner",
  chatId: "chat-move",
  tileInstanceId: "tab",
};
const COPY: ChatJumpTile = {
  hostId: "host-reader",
  chatId: "chat-move",
  tileInstanceId: "copy",
};
const TAB_KEY = chatTranscriptJumpKey(TAB.hostId, TAB.chatId);
const COPY_KEY = chatTranscriptJumpKey(COPY.hostId, COPY.chatId);

function store() {
  return useChatTranscriptJumpStore.getState();
}

/** A jump with everything a request can carry, parked for `tile`. */
function park(tile: ChatJumpTile, blockId: string): void {
  store().requestPressedBlock(tile.hostId, tile.chatId, tile.tileInstanceId, {
    blockId,
    card: "tool",
  });
}

describe("moving a parked jump to another tile", () => {
  beforeEach(() => {
    useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  });

  it.each([
    {
      carries: "its card",
      request: () => {
        park(TAB, "block-1");
      },
    },
    {
      carries: "its glide",
      request: () => {
        store().requestTileGlideJump(
          TAB.hostId,
          TAB.chatId,
          TAB.tileInstanceId,
          {
            target: { kind: "message", messageId: "message-1" },
            view: "conversation",
          },
        );
      },
    },
  ])("hands a request on with $carries", ({ request }) => {
    request();
    const parked = store().requestsByChatId[TAB_KEY];

    store().moveTileJump(TAB, COPY);

    expect(store().requestsByChatId).toEqual({
      [COPY_KEY]: { ...parked, tileInstanceId: COPY.tileInstanceId },
    });
  });

  it.each([
    { waits: "another tile", tileInstanceId: "other-tab" },
    { waits: "the whole chat", tileInstanceId: null },
  ])("leaves a request for $waits where it is", ({ tileInstanceId }) => {
    const target = { kind: "message", messageId: "message-1" } as const;
    if (tileInstanceId === null) {
      store().requestJump(TAB.hostId, TAB.chatId, target);
    } else {
      store().requestTileJump(TAB.hostId, TAB.chatId, tileInstanceId, target);
    }
    const before = store().requestsByChatId;

    store().moveTileJump(TAB, COPY);

    expect(store().requestsByChatId).toBe(before);
  });

  it("drops the request it moves for a newer one that waits at the destination", () => {
    park(TAB, "older");
    park(COPY, "newer");
    const newer = store().requestsByChatId[COPY_KEY];

    store().moveTileJump(TAB, COPY);

    expect(store().requestsByChatId).toEqual({ [COPY_KEY]: newer });
  });

  it("takes the place of an older request that waits at the destination", () => {
    park(COPY, "older");
    park(TAB, "newer");
    const newer = store().requestsByChatId[TAB_KEY];

    store().moveTileJump(TAB, COPY);

    expect(store().requestsByChatId).toEqual({
      [COPY_KEY]: { ...newer, tileInstanceId: COPY.tileInstanceId },
    });
  });
});
