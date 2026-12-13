import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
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
