import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphPairReader } from "@/lib/comm-graph/comm-graph-pair-reader";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  allOf,
  cloudId,
  earlier,
  emptyPanel,
  expectDrawn,
  graphOf,
  pageBefore,
  pagesOf,
  panel,
  panelOn,
  placeOf,
  placeOfRow,
  positionOn,
  readAt,
  rowNumbered,
  rowsAt,
  watchers,
} from "./comm-graph-older-pages-panel";
import {
  bottomScrollTop,
  cleanUpPanelAfterEach,
  eventList,
  jumpTo,
  layOutList,
  messageRows,
  render,
  scrollList,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

describe("CommGraphThreadPanel older pages", () => {
  beforeEach(layOutList);

  afterEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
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
