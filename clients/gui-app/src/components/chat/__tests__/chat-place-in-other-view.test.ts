import { describe, expect, it } from "vitest";
import { placeInOtherView } from "@/components/chat/chat-reader-anchor";
import type {
  SavedChatReaderAnchorReading,
  SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";

/** Where one view of a bot's chat opens, from the place saved in the other. */

function placeAt(rowKey: string, offset: number): SavedChatTabScrollState {
  return {
    mode: "free-scrolling",
    anchorMessageId: rowKey,
    anchorIndex: 0,
    offset,
  };
}

function readingOf(
  key: string,
  blockId: string,
  offsetInRow: number,
): SavedChatReaderAnchorReading {
  return {
    key,
    blockId,
    tagName: "P",
    headFingerprint: "fingerprint",
    occurrence: 0,
    offsetInRow,
    rowWidth: 640,
  };
}

function textSegment(id: string): MessageSegment {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

/** Two text blocks, which the full transcript draws as two parts. */
const LONG_TURN: ChatMessage = {
  ...makeMessageAt(1, "assistant", 1),
  segments: [textSegment("working"), textSegment("bubble")],
};

function standIns(rowKeys: readonly string[], anchor: string): unknown {
  return placeInOtherView(placeAt(anchor, 0), rowKeys, [], [])
    .readerAnchorFallbacks;
}

describe("a reading place carried to the chat's other view", () => {
  it("stays as it is for a reader at the end", () => {
    const atEnd: SavedChatTabScrollState = {
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    };

    expect(placeInOtherView(atEnd, ["a", "b"], [], [])).toBe(atEnd);
  });

  it("lets the rows above stand in, nearest first, and then the rows below", () => {
    expect(standIns(["a", "b", "c", "d", "e"], "c")).toEqual(
      ["b", "a", "d", "e"].map((key) => ({ key, offset: 0 })),
    );
  });

  it("takes at most 50 stand-ins from each side", () => {
    const rowKeys = Array.from({ length: 121 }, (_unused, index) =>
      String(index),
    );
    const above = Array.from({ length: 50 }, (_unused, step) => 59 - step);
    const below = Array.from({ length: 50 }, (_unused, step) => 61 + step);

    expect(standIns(rowKeys, "60")).toEqual(
      [...above, ...below].map((index) => ({ key: String(index), offset: 0 })),
    );
  });

  it.each([
    { where: "above the top", offset: -300, placed: 0, offsetInRow: 120 },
    { where: "below the top", offset: 28, placed: 28, offsetInRow: 420 },
  ])(
    "keeps the paragraph on screen for a row that began $where",
    ({ offset, placed, offsetInRow }) => {
      const place = {
        ...placeAt("a", offset),
        readerAnchorReading: readingOf("a", "block", 420),
      };

      const other = placeInOtherView(place, ["a"], [], []);

      expect(other.offset).toBe(placed);
      expect(other.readerAnchorReading?.offsetInRow).toBe(offsetInRow);
    },
  );

  it("names the part of a long turn that draws the paragraph being read", () => {
    const place = {
      ...placeAt(LONG_TURN.id, 0),
      readerAnchorReading: readingOf(LONG_TURN.id, "bubble", 40),
    };

    const other = placeInOtherView(
      place,
      [LONG_TURN.id],
      [LONG_TURN],
      [LONG_TURN],
    );

    expect(other.anchorMessageId).toBe(`${LONG_TURN.id}#bubble`);
    expect(other.readerAnchorReading?.key).toBe(`${LONG_TURN.id}#bubble`);
    expect(other.anchorRowKey).toBe(LONG_TURN.id);
  });

  it("names the part of a long turn that draws the first block this view showed", () => {
    const shownHere = {
      ...LONG_TURN,
      segments: [textSegment("bubble")],
    };

    const other = placeInOtherView(
      placeAt(LONG_TURN.id, 0),
      [LONG_TURN.id],
      [shownHere],
      [LONG_TURN],
    );

    expect(other.anchorMessageId).toBe(`${LONG_TURN.id}#bubble`);
    expect(other.anchorRowKey).toBe(LONG_TURN.id);
  });
});
