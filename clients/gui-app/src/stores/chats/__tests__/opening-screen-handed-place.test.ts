import { describe, expect, it } from "vitest";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { placeInOtherView } from "@/components/chat/chat-reader-anchor";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { PLACEHOLDER_MIN_HEIGHT_PX } from "@/components/chat/chat-transcript-placeholder-height";
import type {
  SavedChatReaderAnchorReading,
  SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { openingScreenOrdinals } from "@/stores/chats/opening-screen";
import type {
  TranscriptIndex,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  focused,
  windowFrom,
} from "@/stores/chats/__tests__/background-transcript-fixtures";

/** The rows a view opens on for a saved place. */

const ROWS = Array.from({ length: 200 }, (_unused, at) => ({
  ...makeMessageAt(at, "user", at),
  id: `row-${String(at)}`,
}));

/** Ten rows of Detailed. */
const SCREEN_PX = 800;
/** Ten rows of a Focused window. */
const TEN_LINES_PX = 10 * PLACEHOLDER_MIN_HEIGHT_PX;

/** What a reader at row 120 of one view hands to the other. */
function handedOver(
  offset: number,
  reading: SavedChatReaderAnchorReading | undefined,
): SavedChatTabScrollState {
  const place = placeInOtherView(
    {
      mode: "free-scrolling",
      anchorMessageId: "row-120",
      anchorRowKey: "row-120",
      anchorIndex: 120,
      offset,
      readerAnchorReading: reading,
    },
    ROWS,
    ROWS,
  );
  if (place === null) throw new Error("expected a place");
  return place;
}

const DETAILED = windowFrom({ rowCount: 200, heldFrom: 200, byteLength: 0 });

function opensOn(
  window: TranscriptWindow,
  index: TranscriptIndex,
  savedPlace: SavedChatTabScrollState,
): readonly number[] | null {
  return openingScreenOrdinals({
    window,
    index,
    opening: { savedPlace, oldHistory: null },
    screenHeightPx: index === "detailed" ? SCREEN_PX : TEN_LINES_PX,
    exchangePeers: NO_EXCHANGE_PEERS,
  });
}

function rowsFrom(first: number, last: number): readonly number[] {
  return Array.from({ length: last - first + 1 }, (_unused, at) => first + at);
}

/** `window` with its rows renamed or changed by `change`. */
function withRows(
  window: TranscriptWindow,
  change: (
    entry: NonNullable<TranscriptWindow["skeleton"][number]>,
    ordinal: number,
  ) => TranscriptWindow["skeleton"][number],
): TranscriptWindow {
  return {
    ...window,
    skeleton: window.skeleton.map((entry, ordinal) =>
      entry === undefined ? entry : change(entry, ordinal),
    ),
  };
}

describe("openingScreenOrdinals for a place the other view handed over", () => {
  it("starts Detailed at the row being read", () => {
    expect(opensOn(DETAILED, "detailed", handedOver(0, undefined))).toEqual(
      rowsFrom(120, 129),
    );
  });

  it("starts Focused at the row above, which can take in the line being read", () => {
    expect(
      opensOn(focused(DETAILED), "focused", handedOver(0, undefined)),
    ).toEqual(rowsFrom(119, 129));
  });

  it("fills the space above a row that starts further down the screen", () => {
    expect(opensOn(DETAILED, "detailed", handedOver(200, undefined))).toEqual(
      rowsFrom(117, 127),
    );
  });

  it("fills the space above the paragraph, which the row can start at here", () => {
    const paragraph: SavedChatReaderAnchorReading = {
      key: "row-120",
      blockId: "block",
      tagName: "P",
      headFingerprint: "fingerprint",
      occurrence: 0,
      offsetInRow: 460,
      rowWidth: 640,
    };

    // The row began 300 px above the top, and the paragraph 160 px below it.
    // Its last lines can end the row, so it fills nothing further down.
    expect(opensOn(DETAILED, "detailed", handedOver(-300, paragraph))).toEqual(
      rowsFrom(118, 128),
    );
  });

  it("fills upwards what the end of the chat leaves free", () => {
    const short = windowFrom({ rowCount: 124, heldFrom: 124, byteLength: 0 });

    expect(opensOn(short, "detailed", handedOver(0, undefined))).toEqual(
      rowsFrom(114, 123),
    );
  });

  it("starts at the row of a message that is not loaded, not at the first one in view with it", () => {
    const place = placeInOtherView(
      {
        mode: "free-scrolling",
        anchorMessageId: "row-120",
        anchorIndex: 12,
        offset: 60,
        // Focused leaves out the rows between the two.
        readerAnchorFallbacks: [{ key: "row-100", offset: -20 }],
      },
      [],
      [],
    );
    if (place === null) throw new Error("expected a place");

    expect(opensOn(DETAILED, "detailed", place)).toEqual(rowsFrom(119, 129));
  });

  it("starts at the nearest row above one the index does not have", () => {
    const gone = withRows(DETAILED, (entry, ordinal) =>
      ordinal === 120 || ordinal === 119
        ? { ...entry, rowId: `other-${String(ordinal)}` }
        : entry,
    );
    const place = handedOver(200, undefined);

    expect(opensOn(gone, "detailed", place)).toEqual(rowsFrom(118, 127));
    expect(
      opensOn({ ...gone, skeletonComplete: false }, "detailed", place),
    ).toBeNull();
  });

  it("passes over rows the Focused index lists and the view leaves out", () => {
    const window = withRows(focused(DETAILED), (entry, ordinal) =>
      ordinal === 120 || ordinal === 119
        ? { ...entry, focusedClass: "none" }
        : entry,
    );

    expect(opensOn(window, "focused", handedOver(0, undefined))).toEqual([
      ...rowsFrom(117, 118),
      ...rowsFrom(121, 129),
    ]);
  });

  it("loads the row being read where Focused shows nothing until it is loaded", () => {
    const window = withRows(focused(DETAILED), (entry, ordinal) =>
      ordinal === 120 || ordinal === 125
        ? { ...entry, role: "user", sentByAgent: true }
        : entry,
    );

    expect(opensOn(window, "focused", handedOver(0, undefined))).toEqual([
      ...rowsFrom(119, 124),
      ...rowsFrom(126, 130),
    ]);
  });
});

describe("openingScreenOrdinals for a reader who left off at an agent's message", () => {
  /** The message, with the row above it noted too, as the reader saw both. */
  const place: SavedChatTabScrollState = {
    mode: "free-scrolling",
    anchorMessageId: "row-120",
    anchorRowKey: "row-120",
    anchorIndex: 120,
    offset: 0,
    readerAnchorFallbacks: [{ key: "row-119", offset: -80 }],
  };
  const fromAgent = (focusedClass: "drawn" | "none"): TranscriptWindow =>
    focused(
      withRows(DETAILED, (entry, ordinal) =>
        ordinal === 120
          ? { ...entry, role: "user", sentByAgent: true, focusedClass }
          : entry,
      ),
    );

  it("waits for the message, which Focused draws only once it is loaded", () => {
    expect(opensOn(fromAgent("drawn"), "focused", place)).toEqual(
      rowsFrom(119, 128),
    );
  });

  it("does not wait for a message Focused leaves out", () => {
    expect(opensOn(fromAgent("none"), "focused", place)).not.toContain(120);
  });
});
