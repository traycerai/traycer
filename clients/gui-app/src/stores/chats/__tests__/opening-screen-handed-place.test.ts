import { isOrdinalSeated } from "../transcript-window";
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
    { index: DETAILED.skeleton, held: ROWS },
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
      { index: [], held: [] },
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

/** The answer at row `at` of `DETAILED`, loaded. */
const answerAt = (at: number) => ({
  ...makeMessageAt(at, "assistant", at),
  id: `row-${String(at)}`,
});

/** The Focused index that lists those of `DETAILED`'s rows. */
function focusedListing(rows: readonly number[]): TranscriptWindow {
  return {
    ...focused(DETAILED),
    rowCount: rows.length,
    skeleton: rows.map((at) => DETAILED.skeleton[at]),
  };
}

/**
 * The first rows Focused opens on for a reader at row 120 of a Detailed view
 * that holds `held`, of which Focused draws `drawn`.
 */
function focusedOpensOn(input: {
  readonly held: readonly number[];
  readonly drawn: readonly number[];
  readonly listed: readonly number[];
}): readonly (string | undefined)[] {
  const held = input.held.map(answerAt);
  const place = placeInOtherView(
    {
      mode: "free-scrolling",
      anchorMessageId: "row-120",
      anchorRowKey: "row-120",
      anchorIndex: 120,
      offset: 0,
    },
    held,
    input.drawn.map(answerAt),
    { index: DETAILED.skeleton, held },
  );
  if (place === null) throw new Error("expected a place");
  const window = focusedListing(input.listed);
  return (opensOn(window, "focused", place) ?? [])
    .slice(0, 3)
    .map((ordinal) => window.skeleton[ordinal]?.rowId);
}

describe("a place handed over by a view that holds few of its rows", () => {
  const around = rowsFrom(113, 131);
  const tail = rowsFrom(180, 199);

  it("opens at the row drawn above the reader, not at the newest rows it holds", () => {
    expect(
      focusedOpensOn({
        held: [...around, ...tail],
        drawn: tail,
        listed: [50, 99, ...tail],
      }),
    ).toEqual(["row-50", "row-99", "row-180"]);
  });

  it("does not pass over a row it has not loaded for one it holds further up", () => {
    const head = rowsFrom(0, 5);

    expect(
      focusedOpensOn({
        held: [...head, ...around],
        drawn: head,
        listed: [...head, 99, ...tail],
      }),
    ).toEqual(["row-5", "row-99", "row-180"]);
  });

  it("opens at the next row below where Focused draws none above", () => {
    expect(
      focusedOpensOn({
        held: [...around, ...tail],
        drawn: tail,
        listed: [150, 151, ...tail],
      }),
    ).toEqual(["row-150", "row-151", "row-180"]);
  });
});

describe("a place handed over from far inside a run Focused leaves out", () => {
  it.each([501, 5_000])(
    "opens at the row drawn above the reader with %d rows between them",
    (between) => {
      // A person's message, the report Focused draws, then the run.
      const reader = 21 + between;
      const detailed = withRows(
        windowFrom({
          rowCount: reader + 40,
          heldFrom: reader + 40,
          byteLength: 0,
        }),
        (entry, ordinal) =>
          ordinal === 10 ? { ...entry, role: "user" } : entry,
      );
      const tail = rowsFrom(reader + 20, reader + 39);
      const held = [...rowsFrom(reader - 7, reader + 11), ...tail].map(
        answerAt,
      );
      const place = placeInOtherView(
        {
          mode: "free-scrolling",
          anchorMessageId: `row-${String(reader)}`,
          anchorRowKey: `row-${String(reader)}`,
          anchorIndex: reader,
          offset: 0,
        },
        held,
        tail.map(answerAt),
        { index: detailed.skeleton, held },
      );
      if (place === null) throw new Error("expected a place");
      const listed = [10, 20, ...tail];
      const window: TranscriptWindow = {
        ...focused(detailed),
        rowCount: listed.length,
        skeleton: listed.map((at) => detailed.skeleton[at]),
      };

      expect(
        (opensOn(window, "focused", place) ?? [])
          .slice(0, 3)
          .map((ordinal) => window.skeleton[ordinal]?.rowId),
      ).toEqual(["row-10", "row-20", `row-${String(reader + 20)}`]);
    },
  );
});

it("counts the separate reads blocking a partly loaded Detailed screen", () => {
  // Ten possible suffix boundaries in the screen handed over at row 120.
  const counts = [];
  for (let heldFrom = 120; heldFrom <= 130; heldFrom++) {
    const view = windowFrom({ rowCount: 200, heldFrom, byteLength: 0 });
    const screen = opensOn(view, "detailed", handedOver(0, undefined));
    if (!screen) throw new Error("missing opening screen");
    const missing = screen.filter((n) => !isOrdinalSeated(view, n));
    counts.push(
      missing.filter((n, i) => i === 0 || missing[i - 1] + 1 !== n).length,
    );
  }
  expect(counts).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
});
