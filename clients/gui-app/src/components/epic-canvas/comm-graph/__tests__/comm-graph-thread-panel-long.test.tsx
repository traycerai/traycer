import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import type { ReactNode } from "react";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { LongPanel, ReplayedPanel } from "./comm-graph-long-panel";
import {
  render,
  HELD,
  cleanUpPanelAfterEach,
  numberedEvents,
  cursorOn,
  jumpTo,
  expectDrawn,
  LIST_HEIGHT,
  ROW_HEIGHT,
  eventList,
  layOutList,
  scrollList,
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

describe("CommGraphThreadPanel long threads", () => {
  beforeEach(layOutList);

  afterEach(() => {
    vi.restoreAllMocks();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("opens with the newest 100 rows, oldest first", () => {
    render(longPanel(numberedEvents(1, 250), true));

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("draws older rows near the top and keeps the reader's place", () => {
    render(longPanel(numberedEvents(1, 250), true));

    scrollList(LIST_HEIGHT);
    expectDrawn(51, 250);
    expect(eventList().scrollTop).toBe(LIST_HEIGHT + 100 * ROW_HEIGHT);

    scrollList(30);
    expectDrawn(1, 250);
    expect(eventList().scrollTop).toBe(30 + 50 * ROW_HEIGHT);

    scrollList(0);
    expectDrawn(1, 250);
    expect(eventList().scrollTop).toBe(0);
  });

  it("draws nothing more while the reader is further down", () => {
    render(longPanel(numberedEvents(1, 250), true));

    scrollList(LIST_HEIGHT + 1);

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(LIST_HEIGHT + 1);
  });

  it("adds a later arrival below without dropping a row above", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));

    rerender(longPanel(numberedEvents(1, 251), true));

    expectDrawn(151, 251);
  });

  it("leaves the reader in place when 101 newer rows arrive in one snapshot", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    readAt(80);
    const scrollTop = eventList().scrollTop;

    rerender(longPanel(numberedEvents(1, 351), false));
    rerender(longPanel(numberedEvents(1, 351), true));

    expectDrawn(51, 250);
    expect(placeOf(80)).toBe(0);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("opens at the newest rows when a jump goes on by 101 rows", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 351)} />);
    expectDrawn(151, 250);
    readAt(180);

    jumpTo(null);

    expectDrawn(252, 351);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("keeps the reader's row when the rows above it are pruned", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    rerender(longPanel(numberedEvents(161, 250), true));

    expectDrawn(161, 250);
    expect(placeOf(180)).toBe(0);
  });

  it("puts the next row left where the reader's pruned row stood", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    rerender(longPanel(numberedEvents(191, 250), true));

    expectDrawn(191, 250);
    expect(placeOf(191)).toBe(0);
  });

  it("keeps every drawn row left of more than a step", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    readAt(120);

    rerender(longPanel(numberedEvents(101, 250), true));

    expectDrawn(101, 250);
    expect(placeOf(120)).toBe(0);
  });

  it("draws around where the drawn rows were when all of them leave the middle", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 350);

    rerender(
      longPanel([...numberedEvents(1, 150), ...numberedEvents(351, 500)], true),
    );

    expectDrawn(51, 150);
  });

  it("ends on the newest drawn row left when the ones after it leave", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 350);

    rerender(
      longPanel([...numberedEvents(1, 300), ...numberedEvents(361, 500)], true),
    );

    expectDrawn(151, 300);
  });

  it("draws on after the last row left before them when those just before the drawn ones leave too", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 500), true));
    expectDrawn(401, 500);

    rerender(
      longPanel([...numberedEvents(1, 350), ...numberedEvents(501, 600)], true),
    );

    expectDrawn(501, 600);
  });

  it("goes on from the oldest row held once every drawn row is pruned", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 250);

    rerender(longPanel(numberedEvents(361, 500), true));

    expectDrawn(361, 460);
    expect(eventList().scrollTop).toBeLessThan(bottomScrollTop());
  });

  it("draws none of what arrives below a reader who scrolled back, until they come near it", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    for (let newest = 300; newest <= 3_000; newest += 300) {
      rerender(longPanel(numberedEvents(1, newest), true));
    }
    expectDrawn(151, 250);
    expect(placeOf(180)).toBe(0);

    scrollList(bottomScrollTop());
    expectDrawn(151, 350);
    expect(eventList().scrollTop).toBe(bottomScrollTop() - 100 * ROW_HEIGHT);
  });

  it("draws one step below a reader who stays at the bottom, however much arrives", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));

    for (let newest = 251; newest <= 1_000; newest += 107) {
      rerender(longPanel(numberedEvents(1, newest), true));
    }

    expectDrawn(151, 251);
  });

  it("draws more than a step of newer rows only as the reader nears the bottom", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 400), true));
    expectDrawn(151, 350);

    rerender(longPanel(numberedEvents(1, 401), true));
    expectDrawn(151, 350);
    scrollList(bottomScrollTop() - LIST_HEIGHT - 1);
    expectDrawn(151, 350);

    scrollList(bottomScrollTop() - LIST_HEIGHT);
    expectDrawn(151, 401);
  });

  it("keeps the drawn rows while a reconnect catches up", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));

    rerender(longPanel(numberedEvents(1, 251), false));

    expectDrawn(151, 251);
  });

  it("ends on the newest 100 when rows arrive before the history is in", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 150), false));
    expectDrawn(51, 150);

    rerender(longPanel(numberedEvents(1, 250), false));
    rerender(longPanel(numberedEvents(1, 250), true));

    expectDrawn(151, 250);
  });
});
