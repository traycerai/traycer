import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierRowsAdjacent } from "@/components/courier/courier-transcript-projection";
import {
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
    expect(courierRowsAdjacent([first, last], window)(first, last)).toBe(false);
    expect(
      courierRowsAdjacent([first, between, last], window)(first, last),
    ).toBe(true);
  });

  it("takes the new one's word for a place that both name", () => {
    const window = replaced([
      skeletonEntry(first.id),
      skeletonEntry("put-between"),
    ]);
    expect(
      courierRowsAdjacent([first, between, last], window)(first, between),
    ).toBe(false);
  });
});
