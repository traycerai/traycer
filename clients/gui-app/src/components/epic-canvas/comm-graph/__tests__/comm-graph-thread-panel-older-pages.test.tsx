import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  CommGraphPairSourceContext,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import { CommGraphThreadPanel } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import type { CommGraphRowWatcher } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphPairPage,
  CommGraphPairReader,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import {
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  AGENT_NAMES,
  bottomScrollTop,
  cleanUpPanelAfterEach,
  eventList,
  FOREIGN_END_OF,
  heldAt,
  jumpTo,
  layOutList,
  messageRows,
  numberedEvents,
  openerTo,
  render,
  scrollList,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

const cloudId = (id: number): string =>
  `00000000-0000-7000-8000-${String(id).padStart(12, "0")}`;
const placeOfRow = (id: number): StretchPlace => ({
  capturedAt: id,
  eventId: cloudId(id),
});
const positionOn = (id: number): CommGraphTimeCursor => ({
  timestamp: id,
  hostId: "host-a",
  id,
  eventId: cloudId(id),
});

/** The messages `a` sent `b`, numbered `from` to `to`. */
function rowsAt(from: number, to: number): StretchRow[] {
  return numberedEvents(from, to).map((row) => ({
    ...row,
    eventId: cloudId(row.id),
    ingestVersion: row.id,
    environmentId: null,
    peerEnd: null,
  }));
}

/** Pages of `size` over messages numbered from 1. */
function pagesOf(size: number): CommGraphPairReader {
  return (_pair, { before }) => {
    const from = Math.max(1, before.capturedAt - size);
    return Promise.resolve({
      rows: rowsAt(from, before.capturedAt - 1),
      next: from === 1 ? null : placeOfRow(from),
    });
  };
}
const pageBefore = pagesOf(150);

const PERSON: ReadonlyArray<null> = [null];
const TEAM = "environment-1";
const PERSON_AND_TEAM = [null, TEAM];
const teamId = (id: number): string => cloudId(100_000 + id);
/** A message of the team's, sent with the person's that has the number `id`. */
const teamRow = (id: number): StretchRow => ({
  ...rowsAt(id, id)[0],
  eventId: teamId(id),
  environmentId: TEAM,
});

const nothingDeleted = (): boolean => false;
const watchNothing: CommGraphPairSource["watch"] = () => () => undefined;

/** What follows the live feeds, and a way to bring it rows. */
function watchers(): {
  readonly watch: CommGraphPairSource["watch"];
  readonly tell: CommGraphRowWatcher;
  readonly count: () => number;
} {
  const watching = new Set<CommGraphRowWatcher>();
  return {
    watch: (watcher) => {
      watching.add(watcher);
      return () => watching.delete(watcher);
    },
    tell: (rows) =>
      act(() => {
        for (const watcher of Array.from(watching)) watcher(rows);
      }),
    count: () => watching.size,
  };
}

/** The graph holds the messages `from` to `to`, and older ones exist. */
function graphOf(
  from: number,
  to: number,
  read: CommGraphPairReader | null,
): CommGraphPairSource {
  return {
    feeds: PERSON,
    read,
    watch: watchNothing,
    isDeleted: nothingDeleted,
    own: {
      rows: rowsAt(from, to),
      older: { kind: "more", from: placeOfRow(from) },
      newer: { kind: "end" },
    },
  };
}

interface PanelInput {
  readonly source: CommGraphPairSource;
  readonly position: CommGraphTimeCursor | null;
  /** The graph's rows of the pair, cut at `position` here. */
  readonly events: ReadonlyArray<StretchRow>;
  readonly foreignEndOf: CommGraphForeignEndOf;
}

function panelOn(input: PanelInput): ReactNode {
  const { events, foreignEndOf, position, source } = input;
  return (
    <TooltipProvider>
      <CommGraphPairSourceContext value={source}>
        <CommGraphThreadPanel
          pair={{
            id: "a-b",
            agentAId: "a",
            agentBId: "b",
            events: commGraphEventsAsOfCursor(events, position),
          }}
          endNames={AGENT_NAMES}
          epicId="epic-1"
          agentNames={AGENT_NAMES}
          foreignEndOf={foreignEndOf}
          held={heldAt(position)}
          initialHistoryCaughtUp
          canJump={() => false}
          onJump={() => undefined}
          canJumpToSender={() => false}
          onJumpToSender={() => undefined}
          canJumpToCreated={() => false}
          onJumpToCreated={() => undefined}
          openerOf={openerTo(() => undefined)}
          onClose={() => undefined}
        />
      </CommGraphPairSourceContext>
    </TooltipProvider>
  );
}

/** Live, with every row of the graph the pair's. */
const allOf = (source: CommGraphPairSource): PanelInput => ({
  source,
  position: null,
  events: source.own.rows,
  foreignEndOf: FOREIGN_END_OF,
});
const panel = (source: CommGraphPairSource): ReactNode =>
  panelOn(allOf(source));
/** The pair has no message among the graph's. */
const emptyPanel = (source: CommGraphPairSource): ReactNode =>
  panelOn({ ...allOf(source), events: [] });

const rowNumbered = (id: number): HTMLElement =>
  screen.getByTestId(`comm-graph-detail-row-${cloudId(id)}`);

/** Asserts the drawn rows are exactly `from` to `to`, in that order. */
function expectDrawn(from: number, to: number): void {
  expect(messageRows().map((row) => row.dataset.testid)).toEqual(
    rowsAt(from, to).map((row) => `comm-graph-detail-row-${row.eventId}`),
  );
}

/** Where the row numbered `id` starts, from the top of the view. */
function placeOf(id: number): number {
  return (
    rowNumbered(id).getBoundingClientRect().top -
    eventList().getBoundingClientRect().top
  );
}

/** Puts the drawn row numbered `id` at the top of the view. */
function readAt(id: number): void {
  scrollList(eventList().scrollTop + placeOf(id));
}

// By text: a role is looked for in every row, which takes long in a long list.
const BUTTON = { selector: "button" };
const earlier = (): HTMLElement => screen.getByText("Earlier messages", BUTTON);
const tryAgain = (): Promise<HTMLElement> =>
  screen.findByText("Try again", BUTTON);

describe("CommGraphThreadPanel older pages", () => {
  beforeEach(layOutList);

  afterEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("reads them as the reader nears the top, without moving the reader or the play position", async () => {
    const read = vi.fn(pageBefore);
    jumpTo(positionOn(180));
    render(
      panelOn({
        ...allOf(graphOf(81, 180, read)),
        position: positionOn(180),
      }),
    );
    expect(read).not.toHaveBeenCalled();

    readAt(90);
    await waitFor(() => expectDrawn(30, 180));

    expect(placeOf(90)).toBe(0);
    expect(
      useCommGraphTimelineStore.getState().stateByEpicId["epic-1"]?.cursor,
    ).toEqual(positionOn(180));

    scrollList(0);
    await waitFor(() => expectDrawn(1, 180));

    expect(screen.queryByText("Earlier messages", BUTTON)).toBeNull();
  });

  it("leads back from a list too short to scroll, and leaves the focus where it is", async () => {
    render(panel(graphOf(98, 100, pagesOf(50))));

    const button = earlier();
    button.focus();
    fireEvent.click(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent).toContain("Earlier messages");
    await waitFor(() => expectDrawn(50, 100));
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    await waitFor(() => expectDrawn(1, 100));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close details" }),
    );
  });

  it("says when they could not be read, and reads them again when told to", async () => {
    const read = vi.fn(pageBefore).mockRejectedValueOnce(new Error("away"));
    render(panel(graphOf(81, 180, read)));

    scrollList(0);
    const again = await tryAgain();
    expect(screen.getByRole("status").textContent).toContain(
      "Earlier messages couldn't be loaded.",
    );
    scrollList(10);
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.click(again);
    expect(again.textContent).toContain("Try again");

    await waitFor(() => expect(earlier()).toBe(again));
    expect(read.mock.calls[1][1]).toEqual(read.mock.calls[0][1]);
  });

  it("can be asked for again after one failed and the reader went back to the newest", async () => {
    const read = vi.fn(pageBefore);
    render(panel(graphOf(361, 400, read)));
    scrollList(0);
    fireEvent.click(earlier());
    await waitFor(() => expectDrawn(261, 400));
    scrollList(0);
    expectDrawn(250, 400);
    read.mockRejectedValueOnce(new Error("away"));
    scrollList(0);
    await tryAgain();

    scrollList(bottomScrollTop());
    expectDrawn(301, 400);
    expect(earlier().getAttribute("aria-busy")).toBe("false");

    fireEvent.click(earlier());
    await waitFor(() => expectDrawn(250, 400));
  });

  it("ends the read as the panel closes", () => {
    const read = vi.fn<CommGraphPairReader>(() => new Promise(() => {}));
    const { unmount } = render(panel(graphOf(81, 180, read)));
    scrollList(0);
    const signal = read.mock.calls[0][2];
    expect(signal.aborted).toBe(false);

    unmount();

    expect(signal.aborted).toBe(true);
  });

  it("reads nothing while the tab is hidden, and goes on once it is shown", async () => {
    const read = vi.fn(pageBefore);
    const tab = (shown: boolean): ReactNode => (
      <TabBodySelectedContext value={shown}>
        {panel(graphOf(81, 180, read))}
      </TabBodySelectedContext>
    );
    const { rerender } = render(tab(false));
    scrollList(0);
    expect(read).not.toHaveBeenCalled();

    rerender(tab(true));

    await waitFor(() => expectDrawn(30, 180));
  });

  it("leaves what arrives while the tab is hidden to the page read after that", async () => {
    const rowsTold = watchers();
    const source = { ...graphOf(81, 180, pageBefore), watch: rowsTold.watch };
    const tab = (shown: boolean): ReactNode => (
      <TabBodySelectedContext value={shown}>
        {panel(source)}
      </TabBodySelectedContext>
    );
    const { rerender } = render(tab(true));
    scrollList(0);
    rerender(tab(false));

    rowsTold.tell([{ ...rowsAt(60, 60)[0], eventId: cloudId(999) }]);
    rerender(tab(true));

    await waitFor(() => expectDrawn(30, 180));
  });

  it("lets go of them once other feeds make up the graph", async () => {
    const own = graphOf(181, 280, pageBefore);
    const { rerender } = render(panel(own));
    scrollList(0);
    await waitFor(() => expectDrawn(130, 280));

    rerender(panel({ ...own, feeds: PERSON_AND_TEAM }));

    expectDrawn(181, 280);
  });

  it("puts a team's messages among the person's, and lets them go at once when the team is withdrawn, with the page on its way", async () => {
    const onItsWay = Promise.withResolvers<CommGraphPairPage>();
    const read = vi.fn<CommGraphPairReader>((pair, start, signal) => {
      if (start.feed === null) return pageBefore(pair, start, signal);
      return start.before.capturedAt > 200
        ? Promise.resolve({ rows: [teamRow(150)], next: placeOfRow(140) })
        : onItsWay.promise;
    });
    const own = { ...graphOf(181, 280, read), feeds: PERSON_AND_TEAM };
    const { rerender } = render(panel(own));
    scrollList(0);
    await waitFor(() => expect(messageRows()).toHaveLength(142));
    expect(
      messageRows()
        .slice(0, 12)
        .map((row) => row.dataset.testid),
    ).toEqual([
      ...rowsAt(140, 150).map(
        ({ eventId }) => `comm-graph-detail-row-${eventId}`,
      ),
      `comm-graph-detail-row-${teamId(150)}`,
    ]);
    scrollList(0);
    expect(read.mock.calls.at(-1)?.[1]).toEqual({
      feed: TEAM,
      before: placeOfRow(140),
    });

    rerender(panel({ ...own, feeds: PERSON }));
    expectDrawn(181, 280);
    expect(read.mock.calls.at(-1)?.[2].aborted).toBe(true);
    await act(async () => {
      onItsWay.resolve({ rows: [teamRow(100)], next: null });
      await onItsWay.promise;
    });

    expectDrawn(181, 280);
  });

  it("shows no message twice and none missing while the graph's older edge moves over a team's", async () => {
    const team = [150, 200, 255, 262, 300].map(teamRow);
    const read: CommGraphPairReader = (pair, start, signal) =>
      start.feed === null
        ? pageBefore(pair, start, signal)
        : Promise.resolve({
            rows: team.filter(
              ({ timestamp }) => timestamp < start.before.capturedAt,
            ),
            next: null,
          });
    const inOrder = (rows: ReadonlyArray<StretchRow>): StretchRow[] =>
      [...rows].sort(compareCommGraphEvents);
    const graphAt = (from: number, to: number): CommGraphPairSource => {
      const graph = graphOf(from, to, read);
      const held = team.filter(
        ({ timestamp }) => timestamp >= from && timestamp <= to,
      );
      return {
        ...graph,
        feeds: PERSON_AND_TEAM,
        own: { ...graph.own, rows: inOrder([...graph.own.rows, ...held]) },
      };
    };
    const { rerender } = render(panel(graphAt(221, 300)));
    scrollList(0);
    await waitFor(() => expect(messageRows().length).toBeGreaterThan(83));
    const first = Number(messageRows()[0].dataset.testid?.slice(-6));

    for (const from of [230, 256, 263]) {
      rerender(panel(graphAt(from, from + 79)));
      scrollList(bottomScrollTop() - 10);
      expect(messageRows().map((row) => row.dataset.testid)).toEqual(
        inOrder([...rowsAt(first, from + 79), ...team])
          .filter(({ timestamp }) => timestamp >= first)
          .map(({ eventId }) => `comm-graph-detail-row-${eventId}`),
      );
    }
  });

  it("reads only the team's page again after that one failed", async () => {
    let isAway = true;
    const read = vi.fn<CommGraphPairReader>((pair, start, signal) => {
      if (start.feed === null) return pageBefore(pair, start, signal);
      return isAway
        ? Promise.reject(new Error("away"))
        : Promise.resolve({ rows: [teamRow(60)], next: null });
    });
    render(panel({ ...graphOf(81, 180, read), feeds: PERSON_AND_TEAM }));
    scrollList(0);
    const again = await tryAgain();
    expectDrawn(81, 180);

    isAway = false;
    read.mockClear();
    fireEvent.click(again);

    await waitFor(() => expect(messageRows()).toHaveLength(152));
    expect(read.mock.calls.map(([, { feed }]) => feed)).toEqual([TEAM]);
    expect(
      rowNumbered(60).nextElementSibling?.getAttribute("data-testid"),
    ).toBe(`comm-graph-detail-row-${teamId(60)}`);
  });

  it("keeps the reader's rows while the graph lets them go, until the reader is back at the newest", async () => {
    const { rerender } = render(panel(graphOf(201, 300, pageBefore)));
    scrollList(0);
    await waitFor(() => expectDrawn(150, 300));
    readAt(210);

    rerender(panel(graphOf(261, 360, pageBefore)));

    // All that the graph has let go of since is in what was read ahead.
    expectDrawn(150, 300);
    expect(placeOf(210)).toBe(0);
    scrollList(bottomScrollTop());
    expectDrawn(150, 360);

    scrollList(bottomScrollTop());

    expectDrawn(261, 360);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
    rerender(panel(graphOf(262, 361, pageBefore)));
    expectDrawn(262, 361);
  });

  it("keeps the list as it is while the graph has gone past what was read ahead", async () => {
    const answers: Array<() => void> = [];
    const read = vi.fn(pageBefore);
    const { rerender } = render(panel(graphOf(201, 300, read)));
    scrollList(0);
    await waitFor(() => expectDrawn(150, 300));
    readAt(210);
    read.mockImplementation(
      (pair, start, signal) =>
        new Promise((resolve) => {
          answers.push(() => {
            void pageBefore(pair, start, signal).then(resolve);
          });
        }),
    );

    const ahead = graphOf(341, 440, read);
    rerender(panel(ahead));
    expectDrawn(150, 300);

    // What is deleted, or after the position drawn, goes at once.
    const isDeleted: CommGraphPairSource["isDeleted"] = ({ id }) => id === 299;
    rerender(
      panelOn({
        ...allOf({ ...ahead, isDeleted }),
        position: positionOn(299),
      }),
    );
    expectDrawn(150, 298);
    expect(placeOf(210)).toBe(0);

    rerender(panel(ahead));
    expect(answers).toHaveLength(1);
    act(() => answers[0]());
    await waitFor(() => {
      scrollList(bottomScrollTop() - 10);
      expect(rowNumbered(301)).toBeDefined();
    });
    expect(rowNumbered(300).previousElementSibling).toBe(rowNumbered(298));
  });

  it("opens at the newest again when the person goes beyond what was read", async () => {
    const { rerender } = render(panel(graphOf(201, 300, pageBefore)));
    scrollList(0);
    await waitFor(() => expectDrawn(150, 300));

    jumpTo(positionOn(1_000));
    const there = graphOf(901, 1_000, pageBefore);
    rerender(panelOn({ ...allOf(there), position: positionOn(1_000) }));

    expectDrawn(901, 1_000);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("puts a message that was sent long ago and arrives now in its place", async () => {
    const rowsTold = watchers();
    const source = { ...graphOf(81, 180, pageBefore), watch: rowsTold.watch };
    render(panel(source));
    scrollList(0);
    const [late] = rowsAt(60, 60);
    // The page on its way can be from before this one.
    rowsTold.tell([{ ...late, eventId: cloudId(997) }]);
    await waitFor(() => expect(rowNumbered(997)).toBeDefined());

    rowsTold.tell([
      { ...late, receiverAgentId: "c", eventId: cloudId(998) },
      { ...late, eventId: cloudId(999) },
    ]);

    expect(rowNumbered(60).nextElementSibling).toBe(rowNumbered(997));
    expect(rowNumbered(997).nextElementSibling).toBe(rowNumbered(999));
    expect(messageRows()).toHaveLength(153);

    rowsTold.tell(null);
    expectDrawn(81, 180);
    expect(rowsTold.count()).toBe(0);
  });

  it("reads the newest ones by itself once none of the pair's is left in the graph", async () => {
    const { rerender } = render(panel(graphOf(201, 300, pageBefore)));

    rerender(emptyPanel(graphOf(301, 400, pagesOf(300))));

    await waitFor(() => expectDrawn(201, 300));
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("asks before it reads on through a long silent stretch up to the graph", async () => {
    const read = vi.fn(pageBefore);
    const { rerender } = render(panel(graphOf(201, 300, read)));
    scrollList(0);
    await waitFor(() => expectDrawn(150, 300));
    readAt(210);

    // Nothing of the pair's among the feed's messages 301 to 5000.
    read.mockClear();
    read.mockImplementation((pair, { feed, before }, signal) => {
      const from = before.capturedAt - 500;
      return from > 300
        ? Promise.resolve({ rows: [], next: placeOfRow(from) })
        : pageBefore(pair, { feed, before: placeOfRow(301) }, signal);
    });
    rerender(panel(graphOf(5_001, 5_100, read)));

    // The button is in view, above the first of them.
    await waitFor(() => expectDrawn(5_001, 5_091));
    expect(eventList().scrollTop).toBe(0);
    expect(read).toHaveBeenCalledTimes(4);

    fireEvent.click(earlier());
    expect(earlier().getAttribute("aria-busy")).toBe("true");
    await waitFor(() =>
      expect(earlier().getAttribute("aria-busy")).toBe("false"),
    );
    expect(read).toHaveBeenCalledTimes(8);
    fireEvent.click(earlier());
    await waitFor(() => expect(rowNumbered(300)).toBeDefined());
    expect(rowNumbered(300).nextElementSibling).toBe(rowNumbered(5_001));
  });

  it("stops after a while with nothing found, and goes on from there when told to", async () => {
    const read = vi.fn<CommGraphPairReader>((_pair, { before }) =>
      Promise.resolve({
        rows: [],
        next: placeOfRow(before.capturedAt - 500),
      }),
    );
    const graph = graphOf(5_001, 5_100, read);
    const { rerender } = render(panel(graph));
    rerender(emptyPanel(graph));

    await waitFor(() =>
      expect(earlier().getAttribute("aria-busy")).toBe("false"),
    );
    expect(read).toHaveBeenCalledTimes(4);
    const list = screen.getByTestId("comm-graph-thread-panel-empty");
    expect(list.textContent).toContain("No messages found so far.");

    read.mockResolvedValue({ rows: [], next: null });
    fireEvent.click(earlier());

    await waitFor(() =>
      expect(list.textContent).toContain("No messages on this pair yet."),
    );
    expect(read.mock.calls[4][1].before).toEqual(placeOfRow(5_100 - 4 * 500));
  });

  it("names the far end of an older message by the pair", async () => {
    // This task has an agent `b` as well, so the ids do not say it.
    const across = (row: StretchRow): StretchRow => ({
      ...row,
      peerEpicId: "epic-2",
      peerEnd: "receiver",
    });
    const read = vi.fn<CommGraphPairReader>(() =>
      Promise.resolve({ rows: [across(rowsAt(50, 50)[0])], next: null }),
    );
    const graph = graphOf(98, 100, read);
    render(
      panelOn({
        ...allOf(graph),
        events: graph.own.rows.map(across),
        // The graph can say it of the rows it holds.
        foreignEndOf: ({ id }) => (id >= 98 ? "receiver" : null),
      }),
    );
    fireEvent.click(earlier());
    await waitFor(() => expect(rowNumbered(50)).toBeDefined());

    expect(read.mock.calls[0][0]).toEqual({
      a: "a",
      b: "b",
      farTask: "epic-2",
      isFarIdKnownHere: true,
    });
    expect(rowNumbered(50).textContent).toBe(rowNumbered(98).textContent);
  });
});
