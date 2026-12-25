import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { withoutRowsLeftOut } from "@/components/courier/courier-transcript-projection";
import {
  model,
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  focusedIndexLeavesOut,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const PEERS: ReadonlyMap<string, string> = new Map([["agent-1", "Other bot"]]);

function exchange(agentIds: readonly string[]): RowSkeletonEntry {
  return {
    ...skeletonEntry("row"),
    focusedClass: "exchange",
    focusedExchangeAgentIds: [...agentIds],
  };
}

describe("focusedIndexLeavesOut", () => {
  it("leaves out a row classed none", () => {
    expect(
      focusedIndexLeavesOut(
        { ...skeletonEntry("row"), focusedClass: "none" },
        PEERS,
      ),
    ).toBe(true);
  });

  it("leaves out an exchange only when none of its chats is a peer", () => {
    expect(focusedIndexLeavesOut(exchange(["agent-9"]), PEERS)).toBe(true);
    expect(focusedIndexLeavesOut(exchange(["agent-9", "agent-1"]), PEERS)).toBe(
      false,
    );
  });

  it.each([undefined, "pending", "drawn", "full", "decoration"] as const)(
    "keeps a row classed %s",
    (focusedClass) => {
      expect(
        focusedIndexLeavesOut({ ...skeletonEntry("row"), focusedClass }, PEERS),
      ).toBe(false);
    },
  );
});

describe("withoutRowsLeftOut", () => {
  const rows = [model("m-0"), model("m-1")];
  const windowWith = (
    second: RowSkeletonEntry,
    focused: TranscriptWindow["focused"],
  ): TranscriptWindow => ({
    ...windowOf({
      rowCount: 2,
      spans: [],
      skeleton: [skeletonEntry("m-0"), second],
      skeletonComplete: true,
      invalidated: false,
    }),
    focused,
  });
  const hidden: RowSkeletonEntry = {
    ...skeletonEntry("m-1"),
    focusedClass: "none",
  };

  it("drops the rows a Focused window classes none", () => {
    expect(
      withoutRowsLeftOut(rows, windowWith(hidden, { ruleVersion: 1 })),
    ).toEqual([rows[0]]);
  });

  it("drops a row the old index classes none while the new one has not come to it", () => {
    const window = windowWith(hidden, { ruleVersion: 1 });
    const replaced = (skeleton: TranscriptWindow["skeleton"]) => ({
      ...window,
      skeleton,
      skeletonComplete: false,
      invalidated: true,
      carriedSkeleton: window.skeleton,
    });

    expect(withoutRowsLeftOut(rows, replaced([]))).toEqual([rows[0]]);
    // The new index lists the row again, at another place.
    expect(withoutRowsLeftOut(rows, replaced([skeletonEntry("m-1")]))).toBe(
      rows,
    );
  });

  it("returns the same array when it drops nothing", () => {
    expect(
      withoutRowsLeftOut(
        rows,
        windowWith(skeletonEntry("m-1"), { ruleVersion: 1 }),
      ),
    ).toBe(rows);
    expect(withoutRowsLeftOut(rows, windowWith(hidden, null))).toBe(rows);
    expect(withoutRowsLeftOut(rows, null)).toBe(rows);
  });
});
