import { describe, expect, it } from "vitest";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import {
  asListed,
  DAY_ONE,
  drawRun,
  outsideRow,
  ownerRow,
  post,
  posted,
  priya,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  createActivityProjection,
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { activityTabMixedOrdinals } from "@/components/courier/outside-activity";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import type { OutsideTurnEvents } from "@/components/courier/outside-events";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";

interface ActivityInput {
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly skeleton: TranscriptWindow["skeleton"];
  readonly opened: ReadonlySet<string>;
}

function inputFor(messages: readonly Message[]): ActivityInput {
  const drawn = drawRun(
    messages,
    { events: [], activeTurn: null },
    [],
    asListed,
  );
  const rows = drawn.listed.map((row, ordinal) =>
    row.kind === "hydrated" ? { ...row, ordinal } : row,
  );
  const skeleton = rows.map((row, ordinal) => {
    const id = row.kind === "hydrated" ? row.model.id : row.key;
    const model = row.kind === "hydrated" ? row.model : null;
    const outside = model?.externalMessage
      ? outsideArrival(
          model.externalMessage,
          id,
          model.externalMessage.ended ? "ended" : "unknown",
        )
      : undefined;
    return {
      rowId: id,
      createdAt: model?.createdAt ?? DAY_ONE + ordinal,
      role: model?.role ?? "assistant",
      byteLength: 0,
      bodyDigest: id,
      ...(outside ? { outside } : {}),
    };
  });
  return {
    rows,
    turnEvents: outsideTurnEvents(drawn.rendered),
    skeleton,
    opened: new Set(),
  };
}

function compare(
  project: (input: ActivityInput) => FoldedOutsideRows,
  input: ActivityInput,
): FoldedOutsideRows {
  const cached = project(input);
  expect(cached).toEqual(foldOutsideActivity(input));
  return cached;
}

function counts(result: FoldedOutsideRows) {
  return [...result.lines.values()].map(({ count, answered, active }) => ({
    count,
    answered,
    active,
  }));
}

describe("incremental outside activity revisions", () => {
  it("matches a fresh fold through row and index changes without mutating earlier results", () => {
    const project = createActivityProjection();
    const ask = outsideRow(priya("ask", DAY_ONE));
    const middle = outsideRow(priya("middle", DAY_ONE + 1));
    const reply = turn("answer", DAY_ONE + 2, [
      post("post-ask", DAY_ONE + 2, "ask", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
    ]);
    const later = outsideRow(priya("later", DAY_ONE + 3));
    const original = compare(project, inputFor([ask, reply, later]));
    const originalRows = original.rows.map((row) => row.key);
    const originalCounts = counts(original);
    expect(originalCounts).toEqual([{ count: 2, answered: 0, active: 1 }]);
    expect(original.targets.has("ask")).toBe(true);

    const inserted = compare(project, inputFor([ask, middle, reply, later]));
    expect(counts(inserted).map(({ count }) => count)).toEqual([3]);
    expect(inserted.targets.has("middle")).toBe(true);
    const removed = compare(project, inputFor([ask, reply, later]));
    expect(counts(removed).map(({ count }) => count)).toEqual([2]);

    const unchangedPositions = inputFor([ask, reply, later]);
    compare(project, {
      ...unchangedPositions,
      rows: unchangedPositions.rows.toReversed(),
    });
    compare(project, unchangedPositions);
    const skeleton = unchangedPositions.skeleton.map((entry) =>
      entry?.rowId === "ask" && entry.outside?.kind === "arrival"
        ? { ...entry, outside: { ...entry.outside, count: 3 } }
        : entry,
    );
    const indexedChange = compare(project, { ...unchangedPositions, skeleton });
    expect(counts(indexedChange).map(({ count }) => count)).toEqual([4]);

    const boundary = compare(
      project,
      inputFor([ask, ownerRow("human", DAY_ONE + 2), later]),
    );
    expect(counts(boundary).map(({ count }) => count)).toEqual([1, 1]);
    expect(
      boundary.rows.some(
        (row) => row.kind === "hydrated" && row.model.id === "human",
      ),
    ).toBe(true);
    expect(boundary.targets.has("ask")).toBe(true);
    expect(boundary.targets.has("later")).toBe(true);

    const checkingInput = inputFor([ask, reply]);
    const checking = compare(project, checkingInput);
    const confirmed = compare(
      project,
      inputFor([
        ask,
        turn("answer", DAY_ONE + 2, [posted("post-ask", DAY_ONE + 2, "ask")]),
      ]),
    );
    expect(counts(checking)).toEqual([{ count: 1, answered: 0, active: 1 }]);
    expect(counts(confirmed)).toEqual([{ count: 1, answered: 1, active: 0 }]);
    expect([...confirmed.lines.keys()]).toEqual([...checking.lines.keys()]);
    expect(original.rows.map((row) => row.key)).toEqual(originalRows);
    expect(counts(original)).toEqual(originalCounts);
  });
});

it("keeps a restored tab's mixed boundaries without fetching earlier turns", () => {
  const input = inputFor([
    ownerRow("unrelated", DAY_ONE),
    ownerRow("before", DAY_ONE + 1),
    outsideRow(priya("event", DAY_ONE + 2)),
    ownerRow("after", DAY_ONE + 3),
  ]);
  const folded = foldOutsideActivity(input);
  const [line] = folded.lines.values();
  const skeleton = input.skeleton.map((entry, at) =>
    at === 2 || !entry
      ? entry
      : { ...entry, outside: { kind: "mixed" as const, outsideOnly: false } },
  );
  expect(activityTabMixedOrdinals(line, folded.rows, skeleton)).toEqual([1, 3]);
});
