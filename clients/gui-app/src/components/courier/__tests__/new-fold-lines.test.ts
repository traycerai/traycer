import type { LegendListRef } from "@legendapp/list/react";
import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { makeUnimplementedListRef } from "@/components/chat/__tests__/legend-list-ref-fixture";
import {
  FOLD_LINE_ATTRIBUTE,
  linesHeightFrom,
  newFoldLines,
  OUTSIDE_FOLD_END_PX,
} from "@/components/courier/new-fold-lines";
import type {
  OutsideFoldEdges,
  OutsideFoldHead,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

function foldHead(open: boolean): OutsideFoldHead {
  return {
    events: ["issue-1"],
    label: "Sentry · CHECKOUT-42",
    number: null,
    count: 1,
    written: false,
    open,
    sentAt: [],
  };
}

function row(
  index: number,
  outsideFold: OutsideFoldEdges | null,
): TranscriptListRow {
  const model = makeMessageAt(index, "user", 100 + index);
  return {
    kind: "hydrated",
    key: model.id,
    ordinal: index,
    model,
    part: null,
    ...(outsideFold === null ? {} : { outsideFold }),
  };
}

function placeholder(index: number): TranscriptListRow {
  return {
    kind: "placeholder",
    key: `placeholder-${String(index)}`,
    ordinal: index,
    entry: null,
    provenance: "index",
  };
}

const OPEN: OutsideFoldEdges = {
  head: foldHead(true),
  end: false,
  endsAtLine: false,
};
const CLOSED: OutsideFoldEdges = {
  head: foldHead(false),
  end: false,
  endsAtLine: false,
};
const END_ONLY: OutsideFoldEdges = {
  head: null,
  end: true,
  endsAtLine: false,
};

const AT_LINE: OutsideFoldEdges = {
  head: null,
  end: false,
  endsAtLine: true,
};

describe("newFoldLines", () => {
  it("marks only existing rows that had no fold line and now carry an open one", () => {
    const before: ReadonlyArray<TranscriptListRow> = [
      row(0, null),
      row(1, END_ONLY),
      row(2, OPEN),
      row(3, CLOSED),
      row(4, null),
      row(5, null),
      placeholder(6),
    ];
    const rows: ReadonlyArray<TranscriptListRow> = [
      row(0, OPEN),
      row(1, OPEN),
      row(2, OPEN),
      row(3, OPEN),
      row(4, CLOSED),
      row(5, null),
      placeholder(6),
      row(7, OPEN),
    ];

    expect(newFoldLines(before, rows).lined).toEqual(
      new Set(["message-0", "message-1"]),
    );
  });

  it("marks only rows whose rule the line of the next fold replaced", () => {
    const before = [row(0, END_ONLY), row(1, END_ONLY), row(2, null)];
    const rows = [row(0, AT_LINE), row(1, null), row(2, AT_LINE)];

    expect(newFoldLines(before, rows).unruled).toEqual(new Set(["message-0"]));
  });

  it("is empty for the same rows", () => {
    const rows = [row(0, null), row(1, OPEN), row(2, END_ONLY)];

    expect(newFoldLines(rows, rows)).toEqual({
      lined: new Set(),
      unruled: new Set(),
    });
  });
});

interface MountedRow {
  readonly index: number;
  readonly rowHeight: number;
  readonly lineHeight: number | null;
}

function makeList(mounted: ReadonlyArray<MountedRow>): LegendListRef {
  const scroller = document.createElement("div");
  for (const { index, rowHeight, lineHeight } of mounted) {
    const rowRoot = document.createElement("div");
    rowRoot.dataset.rowKey = `message-${String(index)}`;
    rowRoot.getBoundingClientRect = () => new DOMRect(0, 0, 400, rowHeight);
    if (lineHeight !== null) {
      const line = document.createElement("div");
      line.setAttribute(FOLD_LINE_ATTRIBUTE, "");
      line.getBoundingClientRect = () => new DOMRect(0, 0, 400, lineHeight);
      rowRoot.append(line);
    }
    scroller.append(rowRoot);
  }
  return makeUnimplementedListRef(scroller, () => {
    throw new Error("unexpected getState call");
  });
}

describe("linesHeightFrom", () => {
  const rows: ReadonlyArray<TranscriptListRow> = [
    row(0, OPEN),
    row(1, OPEN),
    row(2, OPEN),
    row(3, OPEN),
    row(4, OPEN),
    row(5, OPEN),
  ];
  const lined = new Set([
    "message-0",
    "message-1",
    "message-3",
    "message-4",
    "message-5",
  ]);
  const list = () =>
    makeList([
      { index: 0, rowHeight: 200, lineHeight: 24 },
      { index: 1, rowHeight: 200, lineHeight: 30 },
      { index: 2, rowHeight: 200, lineHeight: 40 },
      { index: 3, rowHeight: 200, lineHeight: 18 },
      { index: 4, rowHeight: 200, lineHeight: null },
    ]);

  const lines = { lined, unruled: new Set<string>() };

  it("sums the line elements of lined rows from the anchor down", () => {
    expect(
      linesHeightFrom({
        anchorKey: "message-1",
        withAnchorLine: true,
        lines,
        rows,
        list: list(),
      }),
    ).toBe(48);
  });

  it("leaves out the anchor's own line where the restore allows for it", () => {
    expect(
      linesHeightFrom({
        anchorKey: "message-1",
        withAnchorLine: false,
        lines,
        rows,
        list: list(),
      }),
    ).toBe(18);
  });

  it("takes off the rules replaced from the anchor down", () => {
    expect(
      linesHeightFrom({
        anchorKey: "message-1",
        withAnchorLine: false,
        lines: { lined, unruled: new Set(["message-0", "message-1"]) },
        rows,
        list: list(),
      }),
    ).toBe(18 - OUTSIDE_FOLD_END_PX);
  });

  it("counts from the top when the anchor row is missing", () => {
    expect(
      linesHeightFrom({
        anchorKey: "missing",
        withAnchorLine: true,
        lines,
        rows,
        list: list(),
      }),
    ).toBe(72);
  });

  it("returns zero when nothing is lined or the list is absent", () => {
    expect(
      linesHeightFrom({
        anchorKey: "message-1",
        withAnchorLine: true,
        lines: { lined: new Set(), unruled: new Set() },
        rows,
        list: list(),
      }),
    ).toBe(0);
    expect(
      linesHeightFrom({
        anchorKey: "message-1",
        withAnchorLine: true,
        lines,
        rows,
        list: null,
      }),
    ).toBe(0);
  });
});
