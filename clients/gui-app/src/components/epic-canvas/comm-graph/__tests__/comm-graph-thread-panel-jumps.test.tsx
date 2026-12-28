import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import type { ReactNode } from "react";
import { LongPanel, ReplayedPanel } from "./comm-graph-long-panel";
import {
  render,
  event,
  HELD,
  cleanUpPanelAfterEach,
  numberedEvents,
  cursorOn,
  jumpTo,
  expectDrawn,
  LIST_HEIGHT,
  eventList,
  WRAPPING_TEXT,
  layOutList,
  scrollList,
  rowNumbered,
  readAt,
  placeOf,
  bottomScrollTop,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

function longPanel(
  events: ReadonlyArray<CommGraphEvent>,
  initialHistoryCaughtUp: boolean,
): ReactNode {
  return (
    <LongPanel
      events={events}
      initialHistoryCaughtUp={initialHistoryCaughtUp}
      held={HELD}
    />
  );
}

describe("CommGraphThreadPanel jumps and late rows in long threads", () => {
  beforeEach(layOutList);

  afterEach(() => {
    vi.restoreAllMocks();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("keeps the reader in place over a jump of one row", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 251)} />);
    readAt(180);

    jumpTo(null);

    expectDrawn(151, 251);
    expect(placeOf(180)).toBe(0);
  });

  it("does not hold a jump that left its rows alone against later arrivals", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);

    jumpTo(null);
    rerender(<ReplayedPanel events={numberedEvents(1, 351)} />);

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });

  it("measures a jump from the last drawn row, not the last held one", () => {
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);
    rerender(<ReplayedPanel events={numberedEvents(1, 700)} />);
    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);

    // 310 past the last drawn row, so the panel opens at it.
    jumpTo(cursorOn(660));
    expectDrawn(561, 660);
    expect(eventList().scrollTop).toBe(bottomScrollTop());

    // 40 past it, so the reader stays and the rows are added below.
    const scrollTop = eventList().scrollTop;
    jumpTo(null);
    expectDrawn(561, 700);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("keeps the reader when a jump goes 100 rows past the drawn ones", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 351)} />);
    readAt(180);

    jumpTo(cursorOn(350));

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });

  it("opens at a jump's row 101 past the drawn ones while more are held", () => {
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);
    rerender(<ReplayedPanel events={numberedEvents(1, 700)} />);

    jumpTo(cursorOn(451));

    expectDrawn(352, 451);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("never moves the reader for a jump that brings the panel no other newest row", () => {
    // Two rows of another pair and one far ahead, so that a jump between the
    // two cuts the list anew and still ends it on the same row.
    const elsewhere = (id: number) =>
      event({ id, timestamp: id, senderAgentId: "c", receiverAgentId: "d" });
    const feed = (to: number) => [
      ...numberedEvents(1, to),
      elsewhere(800),
      elsewhere(900),
      ...numberedEvents(1000, 1000),
    ];
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(800));
    const { rerender } = render(<ReplayedPanel events={feed(250)} />);
    readAt(180);
    rerender(<ReplayedPanel events={feed(700)} />);
    expectDrawn(151, 350);
    const scrollTop = eventList().scrollTop;

    // A later step that is none of this panel's rows.
    jumpTo(cursorOn(900));

    expectDrawn(151, 350);
    expect(eventList().scrollTop).toBe(scrollTop);

    // Nor is the move held against the rows that arrive after it.
    rerender(<ReplayedPanel events={feed(701)} />);

    expectDrawn(151, 350);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("starts again at the newest rows when a replay goes back past them", () => {
    render(<ReplayedPanel events={numberedEvents(1, 250)} />);
    readAt(180);

    jumpTo(cursorOn(120));
    expectDrawn(21, 120);
    expect(eventList().scrollTop).toBe(bottomScrollTop());

    jumpTo(cursorOn(121));
    expectDrawn(21, 121);
  });

  it("fills a step of rows when a replay goes back to just inside them", () => {
    render(<ReplayedPanel events={numberedEvents(1, 250)} />);

    jumpTo(cursorOn(152));

    expectDrawn(53, 152);
  });

  it("draws a late row older than all once every row is drawn", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 150), true));
    scrollList(0);
    expectDrawn(1, 150);

    rerender(longPanel(numberedEvents(0, 150), true));

    expectDrawn(0, 150);
  });

  it("keeps the reader's row when a late row lands above it", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(
      longPanel(
        [
          ...events.slice(0, 180),
          event({ id: 1000, timestamp: 180.5 }),
          ...events.slice(180),
        ],
        true,
      ),
    );

    expect(rowNumbered(1000)).toBeDefined();
    expect(placeOf(200)).toBe(0);
  });

  it("finds the reader's row by measuring a few of many rows", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    scrollList(30);
    expectDrawn(1, 250);
    readAt(240);
    // The list is at its bottom, which leaves the row below the top of it.
    const place = placeOf(240);
    const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
    measure.mockClear();

    rerender(longPanel(numberedEvents(1, 251), true));

    const list = eventList();
    const rowsMeasured = measure.mock.contexts.filter(
      (element) => element instanceof Element && element.parentElement === list,
    );
    // Halving 250 rows takes 8, then the reader's row twice. A second pass
    // for the append would double that.
    expect(rowsMeasured.length).toBeGreaterThan(0);
    expect(rowsMeasured.length).toBeLessThanOrEqual(12);
    expect(placeOf(240)).toBe(place);
  });

  /** `numberedEvents(1, 250)` with a long message landing after row 180. */
  function withLateWrappingRow(
    events: ReadonlyArray<CommGraphEvent>,
  ): CommGraphEvent[] {
    const after = events.findIndex((row) => row.id === 180) + 1;
    return [
      ...events.slice(0, after),
      event({ id: 1000, timestamp: 180.5, messageText: WRAPPING_TEXT }),
      ...events.slice(after),
    ];
  }

  it("keeps the reader's row when a row added above grows as its toggle appears", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(longPanel(withLateWrappingRow(events), true));

    expect(rowNumbered(1000).dataset.collapsible).toBe("true");
    expect(placeOf(200)).toBe(0);
  });

  it("does so too when as many rows left above as were added", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(
      longPanel(
        withLateWrappingRow(events.filter((row) => row.id !== 170)),
        true,
      ),
    );

    expect(rowNumbered(1000).dataset.collapsible).toBe("true");
    expect(placeOf(200)).toBe(0);
  });
});
