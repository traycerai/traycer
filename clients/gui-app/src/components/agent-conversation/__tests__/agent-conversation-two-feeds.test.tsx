import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  EMPTY_PAGE,
  addThreads,
  armFixture,
  chatMessagesFixture,
  configureFeed,
  emptyPageBefore,
  expectNotice,
  expectUnavailable,
  feedConfiguration,
  lookAt,
  moveReadiness,
  openedFeed,
  pageAt,
  pairReadFixture,
  readUpFrom,
  reads,
  rowTop,
  sent,
  setup,
  tile,
  type PairReadPageFixture,
  type PairReadQueued,
} from "./agent-conversation-tab-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  deferred,
  pairPosition,
  type PairPosition,
} from "./pair-read-fixtures";

const BOTH = ["host-a", "host-b"];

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

/**
 * A, the person's, has brought `own`, and its feed has ended. B, a team's, reads
 * from then on, and brings `team` in turn.
 */
async function movedToTeam(
  own: PairReadPageFixture,
  team: ReadonlyArray<PairReadQueued>,
) {
  configureFeed(BOTH, BOTH, "host-a", false);
  feedConfiguration.teamHostIds = ["host-b"];
  pairReadFixture.pages = [own, ...team];
  const rendered = setup(true, true);
  await reads(1);
  const feed = await openedFeed(0);
  act(() => feed.handlers.onStatus("unreachable"));
  await reads(2);
  return rendered;
}

/** Where each read after the newest pages started. */
function olderReads(newest: number): ReadonlyArray<PairPosition | null> {
  return pairReadFixture.requests
    .slice(newest)
    .map((request) => request.before);
}

function rowId(id: number): string {
  return `agent-conversation:host-a:${String(id)}`;
}

function olderNotice(): string | null {
  return screen.queryByTestId("agent-conversation-older")?.textContent ?? null;
}

const UNANSWERED = deferred<PairReadPageFixture>().promise;
const LOADING = "Loading earlier messages…";
const MISSING = "Earlier messages can't be loaded right now.";

describe("the older pages of the feed being read, under older rows of another", () => {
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
    expect(olderReads(1)).toEqual([]);

    readUpFrom("Row 89", 1900);
    await settleLegendList();
    await reads(2);
    expect(olderReads(1)).toEqual([pairPosition(60)]);
    expect(olderNotice()).toBe(LOADING);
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

  it.each([
    { rows: "another feed's", own: [sent(20, "Old"), sent(40, "Old")] },
    { rows: "a team environment's", own: [] },
  ])(
    "come until they reach a reader among $rows older rows",
    async ({ own }) => {
      if (own.length === 0)
        armFixture.events = [sent(20, "Old"), sent(40, "Old")];
      chatMessagesFixture.captureCallbacks = true;
      await movedToTeam(pageAt(own, 40), [
        rowsPage(80, 90, pairPosition(80)),
        rowsPage(60, 70, pairPosition(60)),
        rowsPage(30, 35, pairPosition(30)),
      ]);

      lookAt(rowId(81));
      await settleLegendList();
      expect(olderReads(2)).toEqual([]);

      lookAt(rowId(40));
      await reads(4);

      expect(olderReads(2)).toEqual([pairPosition(80), pairPosition(60)]);
      expect(olderNotice()).toBeNull();
    },
  );
});

describe("the older pages of a feed that is the only one", () => {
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
    expect(olderReads(1)).toEqual([pairPosition(60)]);

    readUpFrom("Row 60", 4500);
    await settleLegendList();
    await reads(3);
    expect(olderReads(1)).toEqual([pairPosition(60), pairPosition(20)]);
  });
});

describe("another feed's messages, not read back to the first", () => {
  it("are said to be missing where they break off, until that feed is read again", async () => {
    const { handle, view } = await movedToTeam(
      rowsPage(20, 40, pairPosition(20)),
      [rowsPage(60, 90, null), rowsPage(1, 19, null)],
    );
    const team = await openedFeed(1);
    await settleLegendList();
    expect(olderNotice()).toBeNull();

    readUpFrom("Row 90", 6000);
    await settleLegendList();
    expect(olderNotice()).toBe(MISSING);
    expect(olderReads(2)).toEqual([]);

    moveReadiness(handle, view, "host-a");
    act(() => team.handlers.onStatus("unreachable"));
    await reads(3);

    expect(olderReads(2)).toEqual([pairPosition(20)]);
    expect(olderNotice()).toBeNull();
    expectNotice("");
  });

  it("stay said to be missing when a thread is found later", async () => {
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = await movedToTeam(
      rowsPage(20, 40, pairPosition(20)),
      [rowsPage(60, 90, null), rowsPage(60, 90, null)],
    );
    // The read that starts again would ask A first.
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));

    act(() => addThreads(handle, 1));
    await reads(3);
    lookAt(rowId(60));
    expect(olderNotice()).toBeNull();
    lookAt(rowId(20));

    expect(olderNotice()).toBe(MISSING);
  });

  it("are never called missing while older ones of the feed being read still come", async () => {
    chatMessagesFixture.captureCallbacks = true;
    await movedToTeam(rowsPage(20, 40, pairPosition(20)), [
      rowsPage(80, 90, pairPosition(80)),
      rowsPage(60, 79, pairPosition(60)),
      UNANSWERED,
    ]);
    const replaced: Array<string | null> = [];
    const observer = new MutationObserver((records) => {
      replaced.push(...records.map((record) => record.oldValue));
    });
    observer.observe(document.body, {
      subtree: true,
      characterData: true,
      characterDataOldValue: true,
    });

    lookAt(rowId(20));
    await reads(4);

    expect(olderNotice()).toBe(LOADING);
    expect(replaced).not.toContain(MISSING);
    observer.disconnect();
  });

  it("are not called missing before the feed being read has brought its newest", async () => {
    chatMessagesFixture.captureCallbacks = true;
    await movedToTeam(rowsPage(20, 40, pairPosition(20)), [UNANSWERED]);

    lookAt(rowId(20));

    expect(olderNotice()).toBeNull();
  });

  it("are not taken for none when neither feed has shown a message", async () => {
    await movedToTeam(emptyPageBefore(80), [UNANSWERED, EMPTY_PAGE]);
    await reads(3);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a", "host-b"]);
    expectUnavailable();
  });
});
