import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  chatMessagesFixture,
  lookAt,
  pageAt,
  pairReadFixture,
  readUpFrom,
  reads,
  rowTop,
  sent,
  setup,
  teamGives,
  teamHas,
  teamPosition,
  teamReadFixture,
  teamReads,
  teamSent,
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

function teamRow(id: number) {
  return teamSent(id, `Team ${String(id)}`);
}

function teamRowId(id: number): string {
  return `agent-conversation:host-team:${String(id)}`;
}

function olderNotice(): string | null {
  return screen.queryByTestId("agent-conversation-older")?.textContent ?? null;
}

describe("the older pages, beside a team environment's", () => {
  it("bring the team's older rows with them, once they reach those, with the reader's row in place", async () => {
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [rowsPage(60, 99, pairPosition(60)), older.promise];
    teamHas(Array.from({ length: 40 }, (_, index) => teamRow(10 + index)));
    setup(true, true);
    await reads(1);
    await teamReads(1);
    expect(chatMessagesFixture.drawnRows).toBe(40);
    readUpFrom("Row 99", 900);
    await settleLegendList();
    expect(olderReads()).toEqual([]);

    readUpFrom("Row 89", 1950);
    await settleLegendList();
    await reads(2);
    expect(olderReads()).toEqual([pairPosition(60)]);
    expect(olderNotice()).toBe("Loading earlier messages…");
    const top = rowTop("Row 64");
    await act(async () => {
      older.resolve(rowsPage(50, 59, null));
      await older.promise;
    });
    await settleLegendList();

    expect(rowTop("Row 64")).toBe(top);
    expect(screen.getByText("Row 59")).toBeTruthy();
    expect(chatMessagesFixture.drawnRows).toBe(90);
    expect(olderNotice()).toBeNull();
  });

  it("come from the feed that has been read back the least far", async () => {
    chatMessagesFixture.captureCallbacks = true;
    pairReadFixture.pages = [
      rowsPage(80, 90, pairPosition(80)),
      rowsPage(60, 70, null),
    ];
    teamGives(
      { ...pageAt([teamRow(85)], 90), next: teamPosition(85) },
      { ...pageAt([teamRow(50)], 90), next: null },
    );
    setup(true, true);
    await reads(1);
    await teamReads(1);

    lookAt(teamRowId(85));
    await teamReads(2);
    expect(olderReads()).toEqual([]);
    expect(teamReadFixture.requests[1]?.before).toEqual(teamPosition(85));

    lookAt(rowId(80));
    await reads(2);
    expect(olderReads()).toEqual([pairPosition(80)]);
    expect(teamReadFixture.requests).toHaveLength(2);
    expect(chatMessagesFixture.drawnRows).toBe(24);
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
