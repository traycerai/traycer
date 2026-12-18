import { describe, expect, it } from "vitest";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  model,
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { unacceptedLocalSend } from "@/stores/chats/__tests__/unaccepted-local-send";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  foldHoldsRowId,
  isOldHistoryRow,
  oldHistoryCut,
  oldHistoryOrdinalEnd,
  type ClosedOldHistoryFold,
  type OldHistoryCut,
} from "../old-history-cut";

const FOLDED: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: "her-first",
  at: 5_000,
};

function row(id: string, createdAt: number): ChatMessage {
  return { ...model(id), createdAt };
}

function userRow(id: string, createdAt: number, pending: boolean): ChatMessage {
  return {
    ...row(id, createdAt),
    role: "user",
    statusLabel: pending ? "Sending" : null,
  };
}

describe("oldHistoryCut", () => {
  it("is none for a chat the host stated nothing about", () => {
    expect(
      oldHistoryCut({ oldHistory: null, messages: [], window: null }),
    ).toBeNull();
  });

  it.each([
    ["new", { version: 1, state: "new" } as const],
    [
      "unavailable",
      { version: 1, state: "unavailable", reason: "no-evidence" } as const,
    ],
  ])("is none when the recorded history is %s", (_label, oldHistory) => {
    expect(
      oldHistoryCut({
        oldHistory,
        messages: [row("a", 1)],
        window: null,
      }),
    ).toBeNull();
  });

  it("is the whole chat while nothing has been sent since", () => {
    expect(
      oldHistoryCut({
        oldHistory: { version: 1, state: "unfolded" },
        messages: [row("a", 1)],
        window: null,
      }),
    ).toEqual({ kind: "whole" });
  });

  it("folds before her message's own row once that row is held", () => {
    const cut = oldHistoryCut({
      oldHistory: FOLDED,
      messages: [row("old", 1_000), userRow("her-first", 4_000, false)],
      window: null,
    });

    expect(cut).toEqual({ kind: "fold", before: 4_000 });
  });

  it("folds before the skeleton's time for her row while its body is not held", () => {
    const cut = oldHistoryCut({
      oldHistory: FOLDED,
      messages: [row("old", 1_000)],
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [
          skeletonEntry("old"),
          { ...skeletonEntry("her-first"), createdAt: 4_500 },
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
    });

    expect(cut).toEqual({ kind: "fold", before: 4_500 });
  });

  it("folds before the host's accept time while no row of hers exists", () => {
    const cut = oldHistoryCut({
      oldHistory: FOLDED,
      messages: [row("old", 1_000)],
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry("old")],
        skeletonComplete: true,
        invalidated: false,
      }),
    });

    expect(cut).toEqual({ kind: "fold", before: 5_000 });
  });

  it("does not take a send still on its way for her row: its clock is this device's", () => {
    const cut = oldHistoryCut({
      oldHistory: FOLDED,
      messages: [userRow("her-first", 99_999, true)],
      window: null,
    });

    expect(cut).toEqual({ kind: "fold", before: 5_000 });
  });
});

// The send the product itself builds while the host has not accepted it,
// through `useRenderedMessages`, so these follow whatever it labels the row.
describe("a local send the host has not accepted yet, as the transcript builds it", () => {
  it("is never old, even when the cut is later than its own clock", () => {
    const send = unacceptedLocalSend({
      messageId: "her-first",
      text: "Sending now",
      timestamp: 1,
    });

    expect(send.id).toBe("her-first");
    expect(isOldHistoryRow({ kind: "fold", before: 4_000 }, send)).toBe(false);
  });

  it("is not taken for her row: the fold falls back to the host's accept time", () => {
    const send = unacceptedLocalSend({
      messageId: "her-first",
      text: "Sending now",
      timestamp: 99_999,
    });

    expect(send.id).toBe("her-first");
    expect(
      oldHistoryCut({ oldHistory: FOLDED, messages: [send], window: null }),
    ).toEqual({ kind: "fold", before: 5_000 });
  });
});

describe("isOldHistoryRow", () => {
  const FOLD: OldHistoryCut = { kind: "fold", before: 4_000 };

  it("calls every row old when the whole chat is", () => {
    expect(isOldHistoryRow({ kind: "whole" }, row("a", 9_999_999))).toBe(true);
    expect(isOldHistoryRow({ kind: "whole" }, userRow("p", 1, true))).toBe(
      true,
    );
  });

  it("calls a row created before the cut old, and one at or after it not", () => {
    expect(isOldHistoryRow(FOLD, row("before", 3_999))).toBe(true);
    expect(isOldHistoryRow(FOLD, row("at", 4_000))).toBe(false);
    expect(isOldHistoryRow(FOLD, row("after", 4_001))).toBe(false);
  });

  it("never calls a pending send old, whatever its clock says", () => {
    expect(isOldHistoryRow(FOLD, userRow("pending", 1, true))).toBe(false);
  });

  it("calls a settled user row old by its time like any other", () => {
    expect(isOldHistoryRow(FOLD, userRow("settled", 1, false))).toBe(true);
  });

  it("does not take a status label on an assistant row for a pending send", () => {
    expect(
      isOldHistoryRow(FOLD, { ...row("a", 1), statusLabel: "Sending" }),
    ).toBe(true);
  });
});

describe("oldHistoryOrdinalEnd", () => {
  function windowOfCount(rowCount: number) {
    return windowOf({
      rowCount,
      spans: [],
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
    });
  }

  function endOf(times: ReadonlyArray<number | null>, before: number): number {
    return oldHistoryOrdinalEnd({
      cut: { kind: "fold", before },
      window: windowOfCount(times.length),
      createdAtOf: (ordinal) => times[ordinal] ?? null,
    });
  }

  it("is every row for the whole chat", () => {
    expect(
      oldHistoryOrdinalEnd({
        cut: { kind: "whole" },
        window: windowOfCount(7),
        createdAtOf: () => null,
      }),
    ).toBe(7);
  });

  it("counts the rows before the cut", () => {
    expect(endOf([1, 2, 3, 4_000, 4_100], 4_000)).toBe(3);
  });

  it("is zero when the first row is already new", () => {
    expect(endOf([4_000, 4_100], 4_000)).toBe(0);
  });

  it("is every row when none is new", () => {
    expect(endOf([1, 2, 3], 4_000)).toBe(3);
  });

  it("puts a hole before the last known old row inside the fold", () => {
    expect(endOf([1, null, null, 3, 4_000], 4_000)).toBe(4);
  });

  it("leaves holes after the last known old row out of the fold", () => {
    expect(endOf([1, 2, null, null, 4_000], 4_000)).toBe(2);
    expect(endOf([1, 2, null, null], 4_000)).toBe(2);
  });

  it("decides a hole before the first new row by that row", () => {
    expect(endOf([null, null, 4_000], 4_000)).toBe(0);
  });
});

describe("foldHoldsRowId", () => {
  const CUT = { kind: "fold", before: 4_000 } as const;
  function foldOf(
    messages: readonly ChatMessage[],
    window: ClosedOldHistoryFold["window"],
  ): ClosedOldHistoryFold {
    return { cut: CUT, messages, window };
  }
  function skeletonWindow(entries: readonly [string, number][]) {
    return windowOf({
      rowCount: entries.length,
      spans: [],
      skeleton: entries.map(([rowId, createdAt]) => ({
        ...skeletonEntry(rowId),
        createdAt,
      })),
      skeletonComplete: true,
      invalidated: false,
    });
  }

  it("holds a held row of the old conversation", () => {
    expect(foldHoldsRowId(foldOf([row("old", 3_999)], null), "old")).toBe(true);
  });

  it("does not hold a held row at or after the cut", () => {
    const messages = [row("at", 4_000), row("after", 4_001)];

    expect(foldHoldsRowId(foldOf(messages, null), "at")).toBe(false);
    expect(foldHoldsRowId(foldOf(messages, null), "after")).toBe(false);
  });

  it("does not hold a local send the host has not accepted, whatever its clock says", () => {
    const send = unacceptedLocalSend({
      messageId: "sending",
      text: "Sending now",
      timestamp: 1,
    });

    expect(foldHoldsRowId(foldOf([send], null), "sending")).toBe(false);
  });

  it("holds a row only the skeleton knows, made before the cut", () => {
    const window = skeletonWindow([
      ["cold-old", 3_999],
      ["cold-new", 4_000],
    ]);

    expect(foldHoldsRowId(foldOf([], window), "cold-old")).toBe(true);
  });

  it("does not hold a row only the skeleton knows, made at or after the cut", () => {
    const window = skeletonWindow([
      ["cold-old", 3_999],
      ["cold-new", 4_000],
      ["cold-newer", 4_500],
    ]);

    expect(foldHoldsRowId(foldOf([], window), "cold-new")).toBe(false);
    expect(foldHoldsRowId(foldOf([], window), "cold-newer")).toBe(false);
  });

  it("does not hold an id nothing names", () => {
    const window = skeletonWindow([["cold-old", 3_999]]);

    expect(foldHoldsRowId(foldOf([row("old", 1)], window), "unknown")).toBe(
      false,
    );
    expect(foldHoldsRowId(foldOf([], null), "unknown")).toBe(false);
  });
});
