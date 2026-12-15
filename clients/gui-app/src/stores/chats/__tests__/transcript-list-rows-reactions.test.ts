import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { courierHidesUnloadedRow } from "@/components/courier/courier-transcript-projection";
import {
  chatTurnMinimapItems,
  createChatTurnMinimapItemsCache,
} from "@/components/chat/chat-turn-minimap-logic";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { transcriptReadyStretches } from "@/stores/chats/transcript-ready-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "./transcript-list-rows-fixtures";

/**
 * A person's reaction is a mark under a bot's bubble, never a row. A row the
 * client holds is withheld by `rowPaintsNothing`; one it has only a skeleton
 * entry for says so there (`personReaction: true`), and gets no placeholder, so
 * the list neither draws a blank band nor hydrates the row. Every other
 * ordinal keeps its place and its number.
 */

function reactionEntry(rowId: string): RowSkeletonEntry {
  return { ...skeletonEntry(rowId), role: "user", personReaction: true };
}

/** `H:<key>` for a hydrated row, `P:<ordinal>` for a placeholder. */
function shape(rows: readonly TranscriptListRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === "hydrated") return `H:${row.key}`;
    if (row.kind === "placeholder") return `P:${String(row.ordinal)}`;
    return row.kind;
  });
}

function rowsOf(input: {
  readonly skeleton: readonly (RowSkeletonEntry | undefined)[];
  readonly carriedSkeleton: readonly (RowSkeletonEntry | undefined)[];
}): string[] {
  return shape(
    transcriptListRows({
      splitLongTurns: true,
      window: windowOf({
        rowCount: 6,
        spans: [span(1, ["r-1"])],
        skeleton: input.skeleton,
        carriedSkeleton: input.carriedSkeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [model("r-1")],
      oldHistory: null,
    }),
  );
}

const PLAIN = (ordinal: number): RowSkeletonEntry =>
  skeletonEntry(`r-${String(ordinal)}`);

describe("transcriptListRows with a person's reaction in the skeleton", () => {
  it("gives a cold ordinal whose entry names a reaction no placeholder, and keeps its neighbours and their ordinals", () => {
    const rows = rowsOf({
      skeleton: [
        PLAIN(0),
        PLAIN(1),
        reactionEntry("r-2"),
        PLAIN(3),
        reactionEntry("r-4"),
        PLAIN(5),
      ],
      carriedSkeleton: [],
    });

    expect(rows).toEqual(["P:0", "H:r-1", "P:3", "P:5"]);
  });

  it("lists every cold ordinal when no entry names a reaction", () => {
    const rows = rowsOf({
      skeleton: [0, 1, 2, 3, 4, 5].map(PLAIN),
      carriedSkeleton: [],
    });

    expect(rows).toEqual(["P:0", "H:r-1", "P:2", "P:3", "P:4", "P:5"]);
  });

  it("reads the carried entry for an ordinal the skeleton has not described yet", () => {
    const rows = rowsOf({
      skeleton: [PLAIN(0), PLAIN(1), undefined, PLAIN(3), PLAIN(4), PLAIN(5)],
      carriedSkeleton: [undefined, undefined, reactionEntry("r-2")],
    });

    expect(rows).toEqual(["P:0", "H:r-1", "P:3", "P:4", "P:5"]);
  });

  it("prefers the authoritative entry to a carried one that says otherwise", () => {
    const rows = rowsOf({
      skeleton: [0, 1, 2, 3, 4, 5].map(PLAIN),
      carriedSkeleton: [undefined, undefined, reactionEntry("r-2")],
    });

    expect(rows).toEqual(["P:0", "H:r-1", "P:2", "P:3", "P:4", "P:5"]);
  });
});

describe("transcriptListRows while the index is void (a refresh)", () => {
  function userEntry(rowId: string): RowSkeletonEntry {
    return { ...skeletonEntry(rowId), role: "user" };
  }

  /** What the list and the minimap make of a refresh. */
  function refreshOf(window: TranscriptWindow): {
    readonly list: string[];
    readonly minimapKeys: string[];
  } {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window,
      rendered: [{ ...model("u-0"), role: "user" }],
      oldHistory: null,
    });
    return {
      list: shape(rows),
      minimapKeys: chatTurnMinimapItems({
        rows,
        window,
        senderFirst: false,
        cache: createChatTurnMinimapItemsCache(),
      }).map((item) => item.key),
    };
  }

  it("draws no spacer and no minimap target for a reaction the current skeleton names", () => {
    const refresh = refreshOf(
      windowOf({
        rowCount: 4,
        spans: [],
        staleSpans: [span(0, ["u-0"])],
        skeleton: [
          userEntry("u-0"),
          reactionEntry("u-1"),
          userEntry("u-2"),
          undefined,
        ],
        skeletonComplete: false,
        invalidated: true,
      }),
    );

    expect(refresh.list).toEqual(["H:u-0", "P:2", "P:3"]);
    expect(refresh.minimapKeys).toEqual(["u-0", "u-2"]);
  });

  it("draws none for a reaction only the carried skeleton names", () => {
    const refresh = refreshOf(
      windowOf({
        rowCount: 4,
        spans: [],
        staleSpans: [span(0, ["u-0"])],
        skeleton: [userEntry("u-0"), undefined, undefined, undefined],
        carriedSkeleton: [
          undefined,
          reactionEntry("u-1"),
          userEntry("u-2"),
          undefined,
        ],
        skeletonComplete: false,
        invalidated: true,
      }),
    );

    expect(refresh.list).toEqual(["H:u-0", "P:2", "P:3"]);
    expect(refresh.minimapKeys).toEqual(["u-0", "u-2"]);
  });

  it("keeps a spacer for every ordinal when none is a reaction", () => {
    const refresh = refreshOf(
      windowOf({
        rowCount: 4,
        spans: [],
        staleSpans: [span(0, ["u-0"])],
        skeleton: [
          userEntry("u-0"),
          userEntry("u-1"),
          userEntry("u-2"),
          undefined,
        ],
        skeletonComplete: false,
        invalidated: true,
      }),
    );

    expect(refresh.list).toEqual(["H:u-0", "P:1", "P:2", "P:3"]);
    expect(refresh.minimapKeys).toEqual(["u-0", "u-1", "u-2"]);
  });
});

describe("a person's reaction that ends a new bot's greeting turn", () => {
  const GREETING: RowSkeletonEntry = {
    ...skeletonEntry(botGreetingMessageId("chat-1")),
    role: "user",
    sentByAgent: true,
  };

  /** The greeting, its turn, a reaction ending it, a reply's turn, then a later reaction. */
  const SKELETON: readonly RowSkeletonEntry[] = [
    GREETING,
    skeletonEntry("t-1"),
    reactionEntry("end-reaction"),
    skeletonEntry("t-2"),
    reactionEntry("later-reaction"),
  ];

  function listOf(invalidated: boolean): readonly TranscriptListRow[] {
    return transcriptListRows({
      splitLongTurns: true,
      window: windowOf({
        rowCount: SKELETON.length,
        spans: [],
        skeleton: SKELETON,
        skeletonComplete: true,
        invalidated,
      }),
      rendered: [],
      oldHistory: null,
    });
  }

  it.each([
    ["settled", false],
    ["refreshing", true],
  ] as const)(
    "keeps its placeholder and no other reaction's, in a %s list",
    (_name, invalidated) => {
      expect(shape(listOf(invalidated))).toEqual(["P:0", "P:1", "P:2", "P:3"]);
    },
  );

  it("loads the carried greeting boundary through a hole before a later reaction", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: windowOf({
        rowCount: SKELETON.length,
        spans: [],
        skeleton: SKELETON.map((entry, index) =>
          index === 2 ? undefined : entry,
        ),
        carriedSkeleton: SKELETON,
        skeletonComplete: false,
        invalidated: false,
      }),
      rendered: [],
      oldHistory: null,
    });
    expect(shape(rows)).toEqual(["P:0", "P:1", "P:2", "P:3"]);
  });

  it("is not omitted as hidden in the bots view's ready stretch before it loads", () => {
    const { stretches, undecidedOrdinals } = transcriptReadyStretches({
      rows: listOf(false),
      view: {
        withheldRowIds: new Set(),
        hidesIndexedRow: courierHidesUnloadedRow,
        hasFreshBody: () => true,
        hidesByOwnBody: () => true,
      },
      rowCount: SKELETON.length,
      skeleton: SKELETON,
      remembered: new Map(),
    });
    const stretch = stretches[stretches.length - 1];

    expect(stretch.rows).toEqual([]);
    expect(undecidedOrdinals).toEqual([0, 1, 2, 3]);
  });

  it("is omitted like any other reaction when the index does not open with the greeting", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: windowOf({
        rowCount: 3,
        spans: [],
        skeleton: [
          { ...skeletonEntry("u-0"), role: "user" },
          skeletonEntry("t-1"),
          reactionEntry("first-reaction"),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [],
      oldHistory: null,
    });

    expect(shape(rows)).toEqual(["P:0", "P:1"]);
  });
});
