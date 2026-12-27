import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  armFixture,
  chatMessagesFixture,
  lookAt,
  pageAt,
  pairReadFixture,
  readUpFrom,
  reads,
  rowTop,
  sent,
  setup,
  tile,
  type PairReadPageFixture,
} from "./agent-conversation-tab-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  deferred,
  pairPosition,
  type PairPosition,
} from "./pair-read-fixtures";

/** A page of the rows numbered `from` through `to`, with older ones at `next`. */
function rowsPage(
  from: number,
  to: number,
  next: PairPosition | null,
): PairReadPageFixture {
  const events = Array.from({ length: to - from + 1 }, (_, index) =>
    sent(from + index, `Row ${String(from + index)}`),
  );
  return { ...pageAt(events, to), next };
}

/** Where each read after the newest page started. */
function olderReads(): ReadonlyArray<PairPosition | null> {
  return pairReadFixture.requests.slice(1).map((request) => request.before);
}

function rowId(id: number): string {
  return `agent-conversation:host-a:${String(id)}`;
}

function olderNotice(): string | null {
  return screen.queryByTestId("agent-conversation-older")?.textContent ?? null;
}

describe("the older pages, under a team environment's older rows", () => {
  it("come as the reader scrolls back to where they start, with the first row far above", async () => {
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [rowsPage(60, 99, pairPosition(60)), older.promise];
    const { handle, view } = setup(true, true);
    await reads(1);
    readUpFrom("Row 99", 900);
    await settleLegendList();
    armFixture.events = rowsPage(10, 49, null).events;
    view.rerender(tile(handle));
    await settleLegendList();
    expect(olderReads()).toEqual([]);

    readUpFrom("Row 89", 1950);
    await settleLegendList();
    await reads(2);
    expect(olderReads()).toEqual([pairPosition(60)]);
    expect(olderNotice()).toBe("Loading earlier messages…");
    expect(screen.queryByText("Row 10")).toBeNull();
    const top = rowTop("Row 64");
    await act(async () => {
      older.resolve(rowsPage(50, 59, null));
      await older.promise;
    });
    await settleLegendList();

    expect(rowTop("Row 64")).toBe(top);
    expect(screen.getByText("Row 59")).toBeTruthy();
    expect(olderNotice()).toBeNull();
  });

  it("come until they reach a reader among those rows", async () => {
    armFixture.events = [sent(20, "Old"), sent(40, "Old")];
    chatMessagesFixture.captureCallbacks = true;
    pairReadFixture.pages = [
      rowsPage(80, 90, pairPosition(80)),
      rowsPage(60, 70, pairPosition(60)),
      rowsPage(30, 35, pairPosition(30)),
    ];
    setup(true, true);
    await reads(1);

    lookAt(rowId(81));
    await settleLegendList();
    expect(olderReads()).toEqual([]);

    lookAt(rowId(40));
    await reads(3);

    expect(olderReads()).toEqual([pairPosition(80), pairPosition(60)]);
    expect(olderNotice()).toBeNull();
  });
});

describe("the older pages, with no other messages in the tab", () => {
  it("wait until the first message is in view, also when it is drawn above", async () => {
    pairReadFixture.pages = [
      rowsPage(60, 99, pairPosition(60)),
      rowsPage(50, 59, null),
    ];
    setup(true, true);
    await reads(1);

    // The rows ahead come later in a scroll longer than the view, so the reader
    // gets near in one and goes on in a shorter one.
    readUpFrom("Row 99", 2500);
    await settleLegendList();
    readUpFrom("Row 65", 200);
    await settleLegendList();
    // The view begins at 0, below where even the second message does.
    expect(rowTop("Row 60")).toBeLessThan(rowTop("Row 61"));
    expect(rowTop("Row 61")).toBeLessThan(0);
    expect(olderReads()).toEqual([]);

    readUpFrom("Row 61", 240);
    await settleLegendList();
    await reads(2);
    expect(olderReads()).toEqual([pairPosition(60)]);
  });

  it("come one for each time the reader reaches the first message", async () => {
    pairReadFixture.pages = [
      rowsPage(60, 99, pairPosition(60)),
      rowsPage(20, 59, pairPosition(20)),
      rowsPage(1, 19, null),
    ];
    setup(true, true);
    await reads(1);

    readUpFrom("Row 99", 3500);
    await settleLegendList();
    await reads(2);
    expect(olderReads()).toEqual([pairPosition(60)]);

    readUpFrom("Row 60", 4500);
    await settleLegendList();
    await reads(3);
    expect(olderReads()).toEqual([pairPosition(60), pairPosition(20)]);
  });
});
