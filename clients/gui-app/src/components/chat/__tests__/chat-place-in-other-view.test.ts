import { describe, expect, it } from "vitest";
import { placeInOtherView } from "@/components/chat/chat-reader-anchor";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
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

/** A transcript held whole, with no index of its rows. */
const NO_INDEX = { index: [], held: [] };

function textSegment(id: string): MessageSegment {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

/** An answer of text blocks, which the full transcript draws as one part each. */
function turnOf(index: number, blockIds: readonly string[]): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", index),
    segments: blockIds.map(textSegment),
  };
}

const LONG_TURN = turnOf(1, ["plan", "work", "report", "wrap-up"]);

/** The part of `LONG_TURN` a view that draws `drawn` of it opens at. */
function partFor(
  place: SavedChatTabScrollState,
  drawn: readonly string[],
): string | null | undefined {
  return placeInOtherView(place, [LONG_TURN], [turnOf(1, drawn)], NO_INDEX)
    ?.anchorMessageId;
}

function readingIn(blockId: string): SavedChatTabScrollState {
  return {
    ...placeAt(LONG_TURN.id, 0),
    readerAnchorReading: readingOf(LONG_TURN.id, blockId, 40),
  };
}

describe("a reading place carried to the chat's other view", () => {
  it("stays as it is for a reader at the end", () => {
    const atEnd: SavedChatTabScrollState = {
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    };

    expect(placeInOtherView(atEnd, [LONG_TURN], [LONG_TURN], NO_INDEX)).toBe(
      atEnd,
    );
  });

  it("hands nothing over for a free scroll that names no row", () => {
    const unnamed: SavedChatTabScrollState = {
      mode: "free-scrolling",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    };

    expect(
      placeInOtherView(unnamed, [LONG_TURN], [LONG_TURN], NO_INDEX),
    ).toBeNull();
  });

  it("keeps the place in a message that is not loaded", () => {
    const place = placeAt("unloaded", 12);

    expect(placeInOtherView(place, [LONG_TURN], [LONG_TURN], NO_INDEX)).toEqual(
      {
        ...place,
        standIns: [],
      },
    );
  });

  it("names the other view's part that holds the block being read", () => {
    const other = placeInOtherView(
      readingIn("report"),
      [LONG_TURN],
      [turnOf(1, ["work", "report"])],
      NO_INDEX,
    );

    expect(other?.anchorMessageId).toBe(`${LONG_TURN.id}#report`);
    expect(other?.anchorRowKey).toBe(LONG_TURN.id);
    expect(other?.readerAnchorReading?.key).toBe(`${LONG_TURN.id}#report`);
  });

  it("reads the block from the row key when no paragraph was noted", () => {
    const place = {
      ...placeAt(`${LONG_TURN.id}#report`, 0),
      anchorRowKey: LONG_TURN.id,
    };

    expect(partFor(place, ["plan", "work", "report", "wrap-up"])).toBe(
      `${LONG_TURN.id}#report`,
    );
  });

  it("takes the nearest block above for one the other view does not draw", () => {
    expect(partFor(readingIn("report"), ["plan", "work", "wrap-up"])).toBe(
      `${LONG_TURN.id}#work`,
    );
  });

  it("takes the turn's first drawn block when none above is drawn", () => {
    expect(partFor(readingIn("plan"), ["report", "wrap-up"])).toBe(
      `${LONG_TURN.id}#report`,
    );
  });

  it("opens at the end of the nearest message above one that is not drawn", () => {
    const above = turnOf(0, ["asked", "answered"]);
    const below = makeMessageAt(2, "user", 2);

    const other = placeInOtherView(
      readingIn("report"),
      [above, LONG_TURN, below],
      [above, below],
      NO_INDEX,
    );

    expect(other?.anchorMessageId).toBe(`${above.id}#answered`);
    expect(other?.anchorRowKey).toBe(above.id);
  });

  it("opens at the start of the message below when none above is drawn", () => {
    const above = makeMessageAt(0, "user", 0);
    const below = turnOf(2, ["asked", "answered"]);

    const other = placeInOtherView(
      readingIn("report"),
      [above, LONG_TURN, below],
      [below],
      NO_INDEX,
    );

    expect(other?.anchorMessageId).toBe(`${below.id}#asked`);
  });

  it("lets at most 50 messages above stand in, nearest first", () => {
    const messages = Array.from({ length: 61 }, (_unused, index) =>
      makeMessageAt(index, "user", index),
    );
    const nearestFifty = messages.slice(10, 60).reverse();
    const inView = [{ key: messages[59].id, offset: -40 }];

    const other = placeInOtherView(
      {
        ...placeAt(messages[60].id, 0),
        readerAnchorFallbacks: inView,
      },
      messages,
      messages,
      NO_INDEX,
    );

    expect(other?.standIns).toEqual(nearestFifty.map(({ id }) => id));
    // The rows this view shows around the message can be others in that one.
    expect(other?.readerAnchorFallbacks).toBeUndefined();
  });

  it("names the rows above an unloaded one as far as a message the person wrote", () => {
    const answer = requestAnswerMessageId("approval");
    const index: RowSkeletonEntry[] = [
      skeletonEntry("older"),
      { ...skeletonEntry("asked"), role: "user" },
      skeletonEntry("report"),
      { ...skeletonEntry("from-agent"), role: "user", sentByAgent: true },
      { ...skeletonEntry("reaction"), role: "user", personReaction: true },
      { ...skeletonEntry(answer), role: "user" },
      skeletonEntry("read"),
      skeletonEntry("newer"),
    ];

    const other = placeInOtherView(placeAt("read", 0), [], [], {
      index,
      held: [],
    });

    expect(other?.standIns).toEqual([
      answer,
      "reaction",
      "from-agent",
      "report",
      "asked",
    ]);
  });

  it("names a person's message by its row alone, with no block to look for", () => {
    const asked: ChatMessage = {
      ...makeMessageAt(0, "user", 0),
      segments: [textSegment("words")],
    };

    const other = placeInOtherView(
      placeAt(asked.id, 0),
      [asked],
      [asked],
      NO_INDEX,
    );

    expect(other?.anchorMessageId).toBe(asked.id);
    // No message stands above it, and the place is still a handed-over one.
    expect(other?.standIns).toEqual([]);
  });

  it("keeps the paragraph at its height for a row that began above the top", () => {
    const place = {
      ...placeAt(LONG_TURN.id, -300),
      readerAnchorReading: readingOf(LONG_TURN.id, "plan", 420),
    };

    const other = placeInOtherView(place, [LONG_TURN], [LONG_TURN], NO_INDEX);

    expect(other?.offset).toBe(0);
    expect(other?.readerAnchorReading?.offsetInRow).toBe(120);
    // No row is 0 wide, so the other view looks for the paragraph again.
    expect(other?.readerAnchorReading?.rowWidth).toBe(0);
  });
});
