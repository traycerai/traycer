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
  isOldHistoryRow,
  oldHistoryCut,
  oldHistoryOrdinalEnd,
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

  it("is none for a chat that never folds", () => {
    expect(
      oldHistoryCut({
        oldHistory: { version: 1, state: "never" },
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
