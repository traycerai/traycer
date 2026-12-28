import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommGraphReaderPlace } from "@/components/epic-canvas/comm-graph/comm-graph-reader-place";
import type { CommGraphThreadPanelProps } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { useRef, type ReactNode } from "react";
import { LongPanel } from "./comm-graph-long-panel";
import {
  render,
  HELD,
  HELD_LOADING,
  cleanUpPanelAfterEach,
  messageRows,
  numberedEvents,
  heldAt,
  cursorOn,
  jumpTo,
  expectDrawn,
  eventList,
  layOutList,
  readAt,
  placeOf,
  bottomScrollTop,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

/**
 * A position asked for counts as a jump at once, and the rows drawn there come
 * later, once the feed holds them.
 */
describe("CommGraphThreadPanel positions still loading", () => {
  beforeEach(layOutList);

  afterEach(() => {
    vi.restoreAllMocks();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  const SHOWN = numberedEvents(1, 250);

  function panel(
    events: ReadonlyArray<CommGraphEvent>,
    held: CommGraphThreadPanelProps["held"],
  ): ReactNode {
    return <LongPanel events={events} initialHistoryCaughtUp held={held} />;
  }

  it("moves nothing until the rows asked for come, then opens at them", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    readAt(180);
    const scrollTop = eventList().scrollTop;

    rerender(panel(SHOWN, HELD_LOADING));
    jumpTo(cursorOn(660));

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(scrollTop);

    rerender(panel(numberedEvents(1, 660), heldAt(cursorOn(660))));

    expectDrawn(561, 660);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it.each<{
    readonly way: string;
    /** Where the person stands before the jump, `null` being the end. */
    readonly from: CommGraphTimeCursor | null;
    readonly shown: readonly [number, number];
    readonly readerOn: number;
    readonly asked: CommGraphTimeCursor | null;
    readonly page: readonly [number, number];
  }>([
    {
      way: "on to the end",
      from: cursorOn(250),
      shown: [1, 250],
      readerOn: 180,
      asked: null,
      page: [1001, 1300],
    },
    {
      way: "back",
      from: null,
      shown: [1001, 1300],
      readerOn: 1250,
      asked: cursorOn(250),
      page: [1, 250],
    },
  ])(
    "opens at the newest rows of a page that shares none with the old one, jumping $way",
    ({ from, shown, readerOn, asked, page }) => {
      jumpTo(from);
      const old = numberedEvents(...shown);
      const { rerender } = render(panel(old, heldAt(from)));
      readAt(readerOn);

      rerender(panel(old, HELD_LOADING));
      jumpTo(asked);
      rerender(panel(numberedEvents(...page), heldAt(asked)));

      expectDrawn(page[1] - 99, page[1]);
      expect(eventList().scrollTop).toBe(bottomScrollTop());
    },
  );

  it.each<{
    readonly way: string;
    readonly from: CommGraphTimeCursor | null;
    readonly shown: readonly [number, number];
    readonly readerOn: number;
    readonly asked: CommGraphTimeCursor | null;
    readonly page: readonly [number, number];
  }>([
    {
      way: "on to a later page",
      from: cursorOn(250),
      shown: [1, 250],
      readerOn: 180,
      asked: cursorOn(1300),
      page: [1001, 1300],
    },
    {
      way: "back to an earlier page",
      from: cursorOn(1300),
      shown: [1001, 1300],
      readerOn: 1250,
      asked: cursorOn(250),
      page: [1, 250],
    },
  ])(
    "waits for the rows asked for while the feed still says ready, going $way",
    ({ from, shown, readerOn, asked, page }) => {
      jumpTo(from);
      const old = numberedEvents(...shown);
      const { rerender } = render(panel(old, heldAt(from)));
      readAt(readerOn);
      const drawn = messageRows().map((row) => row.dataset.testid);
      const scrollTop = eventList().scrollTop;

      // The position moves before the feed has heard of it.
      jumpTo(asked);
      rerender(panel(old, heldAt(from)));
      rerender(panel(old, heldFeedOf({ state: "loading", position: from })));

      expect(messageRows().map((row) => row.dataset.testid)).toEqual(drawn);
      expect(eventList().scrollTop).toBe(scrollTop);

      rerender(panel(numberedEvents(...page), heldAt(asked)));

      expectDrawn(page[1] - 99, page[1]);
      expect(eventList().scrollTop).toBe(bottomScrollTop());
    },
  );

  it("does not open for rows that leave while the position loads", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    rerender(panel(numberedEvents(1, 500), HELD));
    expectDrawn(151, 350);

    // The move and the feed's letting go of rows land in one render.
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .jumpToCursor("epic-1", cursorOn(900));
      rerender(panel(numberedEvents(361, 500), HELD_LOADING));
    });

    expectDrawn(361, 460);
  });

  it("is done with a jump that ends on the same rows", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    readAt(180);

    rerender(panel(SHOWN, HELD_LOADING));
    jumpTo(cursorOn(250));
    rerender(panel(SHOWN, heldAt(cursorOn(250))));
    rerender(panel(numberedEvents(1, 351), heldAt(cursorOn(250))));

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });
});

/** The keeper over a list of `rows` plain rows. */
function KeptList(props: { readonly rows: number }) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <CommGraphReaderPlace list={list}>
      <div ref={list}>
        {Array.from({ length: props.rows }, (_unused, index) => (
          <p key={index}>row</p>
        ))}
      </div>
    </CommGraphReaderPlace>
  );
}

describe("CommGraphReaderPlace with no row to keep", () => {
  // jsdom gives every element an empty box, so no row is ever in view.
  it.each([
    ["rows that are all out of view", 3],
    ["an empty list", 0],
  ])("moves nothing over %s", (_case, rows) => {
    const scrolled = vi.spyOn(Element.prototype, "scrollTop", "set");
    const { rerender } = render(<KeptList rows={rows} />);

    rerender(<KeptList rows={rows + 1} />);

    expect(screen.getAllByText("row")).toHaveLength(rows + 1);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
