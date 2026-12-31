import { describe, expect, it } from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  assistantRowId,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { courierRowsAdjacent } from "@/components/courier/courier-transcript-projection";
import {
  model,
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

describe("which rows are next to each other while the chat's index is replaced", () => {
  const [first, between, last] = [1, 2, 3].map((index) =>
    makeMessageAt(index, "assistant", index * 1_000),
  );
  /** The old index named the three; the new one has come as far as `named`. */
  function replaced(named: readonly RowSkeletonEntry[]): TranscriptWindow {
    return windowOf({
      rowCount: 4,
      spans: [],
      skeleton: named,
      skeletonComplete: false,
      invalidated: true,
      carriedSkeleton: [first, between, last].map((row) =>
        skeletonEntry(row.id),
      ),
    });
  }

  it("keeps two apart by a row between them that only the old one names, until it is loaded", () => {
    const window = replaced([]);
    expect(
      courierRowsAdjacent(
        [first, last],
        window,
        NO_EXCHANGE_PEERS,
      )(first, last),
    ).toBe(false);
    expect(
      courierRowsAdjacent(
        [first, between, last],
        window,
        NO_EXCHANGE_PEERS,
      )(first, last),
    ).toBe(true);
  });

  it("keeps no two apart by a row that had left the Focused view in the old one", () => {
    const window: TranscriptWindow = {
      ...replaced([]),
      focused: { ruleVersion: BOTS_VIEW_RULE_VERSION },
      carriedSkeleton: [
        skeletonEntry(first.id),
        { ...skeletonEntry(between.id), focusedClass: "none" },
        skeletonEntry(last.id),
      ],
    };
    expect(
      courierRowsAdjacent(
        [first, last],
        window,
        NO_EXCHANGE_PEERS,
      )(first, last),
    ).toBe(true);
  });

  it("takes the new one's word for a place that both name", () => {
    const window = replaced([
      skeletonEntry(first.id),
      skeletonEntry("put-between"),
    ]);
    expect(
      courierRowsAdjacent(
        [first, between, last],
        window,
        NO_EXCHANGE_PEERS,
      )(first, between),
    ).toBe(false);
  });

  it.each([
    { index: "the index", replacing: false },
    { index: "the old index", replacing: true },
  ])(
    "puts a piece of a turn where $index names the whole turn",
    ({ replacing }) => {
      const piece = model(assistantSliceRowId("turn-running", 0, true));
      const named = [first.id, between.id, assistantRowId("turn-running")].map(
        skeletonEntry,
      );
      const window = windowOf({
        rowCount: 3,
        spans: [],
        skeleton: replacing ? [] : named,
        skeletonComplete: !replacing,
        invalidated: replacing,
        carriedSkeleton: replacing ? named : [],
      });
      expect(
        courierRowsAdjacent(
          [first, between, piece],
          window,
          NO_EXCHANGE_PEERS,
        )(between, piece),
      ).toBe(true);
      // Not next to a row with one between them that is not loaded.
      expect(
        courierRowsAdjacent(
          [first, piece],
          window,
          NO_EXCHANGE_PEERS,
        )(first, piece),
      ).toBe(false);
    },
  );

  it("lets a live row follow the last row of the old one, however many rows the new one adds", () => {
    const live = model("live");
    /** The old index named `carried`; the new one has two rows more. */
    const grown = (
      carried: readonly (RowSkeletonEntry | undefined)[],
    ): TranscriptWindow =>
      windowOf({
        rowCount: carried.length + 2,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        carriedSkeleton: carried,
      });
    const [atFirst, atBetween] = [first, between].map((row) =>
      skeletonEntry(row.id),
    );

    expect(
      courierRowsAdjacent(
        [first, live],
        grown([atFirst]),
        NO_EXCHANGE_PEERS,
      )(first, live),
    ).toBe(true);
    // A place inside the old one with no name, or with a row that is not loaded.
    expect(
      courierRowsAdjacent(
        [first, live],
        grown([atFirst, undefined]),
        NO_EXCHANGE_PEERS,
      )(first, live),
    ).toBe(false);
    expect(
      courierRowsAdjacent(
        [first, live],
        grown([atFirst, atBetween]),
        NO_EXCHANGE_PEERS,
      )(first, live),
    ).toBe(false);
  });
});
