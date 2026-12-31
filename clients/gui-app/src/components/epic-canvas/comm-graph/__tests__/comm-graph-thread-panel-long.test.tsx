import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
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
  expectDrawnRows,
  LIST_HEIGHT,
  ROW_HEIGHT,
  eventList,
  layOutList,
  messageRows,
  scrollList,
  readAt,
  placeOf,
  rowNumbered,
  bottomScrollTop,
  WRAPPING_TEXT,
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

/** The same rows, each twice as tall. */
const wrapping = (events: ReadonlyArray<CommGraphEvent>): CommGraphEvent[] =>
  events.map((row) => ({ ...row, messageText: WRAPPING_TEXT }));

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

    // 200 rows below the reader's stay.
    scrollList(0);
    expectDrawn(1, 201);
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

  it("goes on from the oldest row held once every drawn row is pruned", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 250);

    rerender(longPanel(numberedEvents(361, 500), true));

    expectDrawn(361, 431);
    expect(placeOf(361)).toBe(0);
  });

  it("shows the next row left when the reader's goes with every one drawn", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    rerender(
      longPanel(
        [...wrapping(numberedEvents(1, 140)), ...numberedEvents(261, 400)],
        true,
      ),
    );

    expectDrawnRows([...numberedEvents(112, 140), ...numberedEvents(261, 331)]);
    expect(placeOf(261)).toBe(0);
  });

  it("stays at the newest row, or at the reader's, as the texts come in", () => {
    const events = numberedEvents(1, 250);
    const bare = events.map((row) => ({ ...row, messageText: null }));
    const { rerender } = render(longPanel(bare, true));

    rerender(longPanel(wrapping(events), true));
    expect(eventList().scrollHeight).toBe(100 * 2 * ROW_HEIGHT);
    expect(eventList().scrollTop).toBe(bottomScrollTop());

    rerender(longPanel(bare, true));
    scrollList((29 * ROW_HEIGHT) / 2);
    expect(placeOf(180)).toBe(0);
    const agent = rowNumbered(180).querySelector("button");
    agent?.focus();
    rerender(longPanel(wrapping(events), true));
    expect(placeOf(180)).toBe(0);
    expect(document.activeElement).toBe(agent);
  });

  it("keeps the newest row in view when only the measured preview moves it", () => {
    const [first, second, ...rest] = numberedEvents(1, 40);
    const before = [{ ...first, messageText: null }, second, ...rest];
    const { rerender } = render(longPanel(before, true));
    const bottom = bottomScrollTop();

    // These previews trade places, so the newest row stays put until the
    // first preview is measured and gains its toggle.
    const after = [
      { ...first, messageText: WRAPPING_TEXT },
      { ...second, messageText: null },
      ...rest,
    ];
    rerender(longPanel(after, true));

    expect(bottomScrollTop()).toBe(bottom + ROW_HEIGHT);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("keeps the selected successor for a text fill with newer messages below", () => {
    const older = numberedEvents(1, 49);
    const [held, successor] = numberedEvents(50, 51).map((row) => ({
      ...row,
      messageText: null,
    }));
    const newer = numberedEvents(52, 52);
    const { rerender } = render(longPanel([...older, held], true));
    rerender(longPanel([...older, held, successor, ...newer], true));
    const before = eventList().scrollTop;

    rerender(longPanel([...older, successor, ...newer], true));
    expect(eventList().scrollTop).toBe(before);
    expect(rowNumbered(51).getBoundingClientRect().bottom).toBe(LIST_HEIGHT);

    rerender(longPanel([...older, ...numberedEvents(51, 52)], true));
    expect(rowNumbered(51).getBoundingClientRect().bottom).toBe(LIST_HEIGHT);
  });

  describe("when the message list resizes", () => {
    beforeEach(() => {
      vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      DeliverableResizeObserver.instances.clear();
    });

    function openThread() {
      const pending = numberedEvents(1, 2);
      const rest = [
        ...numberedEvents(3, 49),
        ...wrapping(numberedEvents(50, 50)),
      ];
      const bare = pending.map((row) => ({ ...row, messageText: null }));
      const { rerender } = render(longPanel([...bare, ...rest], true));
      const list = eventList();
      // Use the shared row measurements in content coordinates, with a
      // variable viewport instead of the fixed-height scroll range.
      list.scrollTop = 0;
      const newest = rowNumbered(50);
      let width = 400;
      let height = 300;
      Object.defineProperties(list, {
        clientWidth: { get: () => width },
        clientHeight: { get: () => height },
        scrollTop: { value: 700, writable: true },
      });
      list.getBoundingClientRect = () => DOMRect.fromRect({ width, height });
      for (const row of messageRows()) {
        const measure = row.getBoundingClientRect.bind(row);
        row.getBoundingClientRect = () => {
          const box = measure();
          box.y -= list.scrollTop;
          if (row === newest && width === 340) box.height += 16;
          return box;
        };
      }
      act(() => DeliverableResizeObserver.deliver());
      expect(list.scrollHeight).toBe(1000);
      expect(placeOf(50)).toBe(260);
      return {
        resize(nextWidth: number, nextHeight: number) {
          width = nextWidth;
          height = nextHeight;
          if (width === 340) {
            Object.defineProperty(list, "scrollHeight", {
              get: () => newest.getBoundingClientRect().bottom + list.scrollTop,
            });
          }
        },
        deliver() {
          act(() => DeliverableResizeObserver.deliver());
        },
        fill(...later: CommGraphEvent[]) {
          rerender(longPanel([...wrapping(pending), ...rest, ...later], true));
        },
      };
    }

    it("keeps the replay replacement at the bottom when its text arrives without a scroll", () => {
      const bare = numberedEvents(1, 250).map((row) => ({
        ...row,
        messageText: null,
      }));
      const { rerender } = render(<ReplayedPanel events={bare} />);
      const opening = eventList().scrollTop;
      scrollList(opening);
      act(() => DeliverableResizeObserver.deliver());
      expectDrawn(151, 250);

      jumpTo(cursorOn(249));
      expectDrawn(150, 249);
      expect(eventList().scrollTop).toBe(opening);

      const filled = bare.map((row) =>
        row.id === 249 ? { ...row, messageText: "Ready" } : row,
      );
      rerender(<ReplayedPanel events={filled} />);
      expect(rowNumbered(249).getBoundingClientRect().bottom).toBe(LIST_HEIGHT);

      const list = eventList();
      const taller = LIST_HEIGHT + ROW_HEIGHT;
      Object.defineProperty(list, "clientHeight", { value: taller });
      list.getBoundingClientRect = () => DOMRect.fromRect({ height: taller });
      act(() => DeliverableResizeObserver.deliver());
      expect(rowNumbered(249).getBoundingClientRect().bottom).toBe(taller);
    });

    it("keeps the whole newest message in view as the previews grow", () => {
      const thread = openThread();
      thread.resize(400, 280);
      thread.deliver();
      thread.fill();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(280);
    });

    it("keeps the older row when text arrives before the scroll event", () => {
      const thread = openThread();
      eventList().scrollTop = 500;
      expect(placeOf(27)).toBe(0);
      thread.fill();
      expect(placeOf(27)).toBe(0);
      thread.resize(400, 280);
      thread.deliver();
      expect(placeOf(27)).toBe(0);
    });

    it("keeps the newest row visible when it wraps as the list shrinks", () => {
      const thread = openThread();
      thread.resize(340, 280);
      expect(eventList().scrollHeight).toBe(1016);
      thread.deliver();
      thread.fill();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(280);
    });

    it("keeps the same row through the scroll event caused by filling above it", () => {
      const thread = openThread();
      thread.fill(...numberedEvents(51, 51));
      expect(eventList().scrollHeight).toBe(1080);
      expect(eventList().scrollTop).toBe(760);
      scrollList(eventList().scrollTop);
      thread.resize(400, 280);
      thread.deliver();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(280);
    });

    it.each(["scroll", "resize"])(
      "keeps the same row through a fractional clamp with %s delivered first",
      (first) => {
        const thread = openThread();
        thread.fill(...numberedEvents(51, 51));
        const list = eventList();
        expect(list.scrollTop).toBe(760);
        scrollList(list.scrollTop);
        thread.resize(400, 340);
        // The browser rounds the extents to pixels but can clamp between pixels.
        list.scrollTop = list.scrollHeight - list.clientHeight - 0.4;
        if (first === "scroll") scrollList(list.scrollTop);
        thread.deliver();
        if (first === "resize") scrollList(list.scrollTop);
        const bottom = rowNumbered(50).getBoundingClientRect().bottom;
        expect(Math.abs(bottom - 340)).toBeLessThanOrEqual(1);
      },
    );

    it("recovers a row entirely below the resized list before observer delivery", () => {
      const thread = openThread();
      thread.resize(400, 250);
      thread.fill();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(250);
      thread.deliver();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(250);
    });

    it("does not preserve empty space below a short thread after a batch arrives", () => {
      const first = numberedEvents(1, 1);
      const { rerender } = render(longPanel(first, true));
      const list = eventList();
      const row = rowNumbered(1);
      let height = 300;
      Object.defineProperties(list, {
        clientHeight: { get: () => height },
        scrollHeight: {
          get: () =>
            Math.max(height, 80 + (list.childElementCount - 1) * ROW_HEIGHT),
        },
      });
      list.getBoundingClientRect = () => DOMRect.fromRect({ height });
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -list.scrollTop, height: 80 });
      act(() => DeliverableResizeObserver.deliver());
      rerender(longPanel([...first, ...numberedEvents(2, 50)], true));
      expect(list.scrollTop).toBe(0);
      height = 200;
      act(() => DeliverableResizeObserver.deliver());
      expect(row.getBoundingClientRect().bottom).toBe(80);
      expect(list.scrollTop).toBe(0);
    });

    it("follows the row when a narrower preview gains its toggle after the list resize", () => {
      const events = numberedEvents(1, 50).map((row) =>
        row.id === 50
          ? {
              ...row,
              messageText:
                "Please check the release notes for each package. ".repeat(2),
            }
          : row,
      );
      render(longPanel(events, true));
      const list = eventList();
      const newest = rowNumbered(50);
      const preview = screen.getByTestId("comm-graph-detail-preview-host-a-50");
      let width = 400;
      Object.defineProperty(list, "clientWidth", { get: () => width });
      list.getBoundingClientRect = () =>
        DOMRect.fromRect({ width, height: LIST_HEIGHT });
      preview.getBoundingClientRect = () =>
        DOMRect.fromRect({ width, height: 32 });
      Object.defineProperties(preview, {
        clientHeight: { value: 32 },
        scrollHeight: { get: () => (width === 400 ? 32 : 48) },
      });
      act(() => DeliverableResizeObserver.deliver());
      expect(newest.getBoundingClientRect().bottom).toBe(LIST_HEIGHT);
      expect(
        screen.queryByTestId("comm-graph-detail-toggle-host-a-50"),
      ).toBeNull();
      width = 280;
      act(() => DeliverableResizeObserver.deliver());
      expect(
        screen
          .getByTestId("comm-graph-detail-toggle-host-a-50")
          .getAttribute("aria-label"),
      ).toBe("Expand message");
      act(() => DeliverableResizeObserver.deliver());
      expect(newest.getBoundingClientRect().bottom).toBe(LIST_HEIGHT);
    });

    it("respects a scroll position clamped by the growing list", () => {
      const thread = openThread();
      thread.resize(400, 320);
      eventList().scrollTop = 680;
      thread.deliver();
      thread.fill();
      expect(rowNumbered(50).getBoundingClientRect().bottom).toBe(320);
    });

    it("keeps the place of a reader who scrolled up before the resize", () => {
      const thread = openThread();
      scrollList(500);
      expect(placeOf(27)).toBe(0);
      thread.resize(400, 280);
      thread.deliver();
      expect(placeOf(27)).toBe(0);
      thread.fill();
      expect(placeOf(27)).toBe(0);
    });
  });

  it("draws no more for a burst of late messages between two that are drawn", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    const late = numberedEvents(1_001, 6_000).map((row) => ({
      ...row,
      timestamp: 200,
    }));
    rerender(
      longPanel(
        [...numberedEvents(1, 200), ...late, ...numberedEvents(201, 250)],
        true,
      ),
    );
    expectDrawnRows([...numberedEvents(151, 200), ...late.slice(0, 50)]);
    expect(placeOf(180)).toBe(0);

    scrollList(bottomScrollTop());
    expectDrawnRows([...numberedEvents(151, 200), ...late.slice(0, 150)]);
  });

  it("holds the newest row and its focus as late messages come in above it", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT * 2);
    scrollList(bottomScrollTop());
    const agent = rowNumbered(250).querySelector("button");
    agent?.focus();
    const place = placeOf(250);
    expect(place).toBe(LIST_HEIGHT - ROW_HEIGHT);
    const late = numberedEvents(1_001, 1_202).map((row) => ({
      ...row,
      timestamp: 240,
    }));
    const upTo = (newest: number, lateRows: number) =>
      longPanel(
        [
          ...numberedEvents(1, 240),
          ...late.slice(0, lateRows),
          ...numberedEvents(241, newest),
        ],
        true,
      );

    rerender(upTo(250, 101));
    expect(placeOf(250)).toBe(place);

    // Newer ones come in below, which leaves the reader where they are.
    rerender(upTo(270, 101));
    rerender(upTo(270, 202));
    expect(placeOf(250)).toBe(place);
    expect(rowNumbered(270)).toBeDefined();
    expect(document.activeElement).toBe(agent);
  });

  it("lets go of the rows far above a reader who scrolls down, and keeps their place", () => {
    render(longPanel(numberedEvents(1, 500), true));
    scrollList(LIST_HEIGHT);
    readAt(301);
    expectDrawn(201, 500);

    readAt(470);

    expectDrawn(270, 500);
    expect(placeOf(470)).toBe(0);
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
