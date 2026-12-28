import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
  type CommGraphDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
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

  it("asks for details of displayed page rows when the panel is shown", async () => {
    const older = "00000000-0000-7000-8000-000000000001";
    const newest = "00000000-0000-7000-8000-000000000150";
    const events = numberedEvents(1, 150);
    events[0] = {
      ...events[0],
      eventId: older,
      messageText: null,
      detailsMissing: true,
    };
    events[149] = {
      ...events[149],
      eventId: newest,
      messageText: null,
      detailsMissing: true,
    };
    const read = vi.fn<CommGraphDetailsReader>(() =>
      Promise.resolve(
        new Map([
          [
            newest,
            {
              eventId: newest,
              messageText: "Fetched for the open pair panel",
              originKind: null,
              originChatId: null,
              originRefId: null,
            },
          ],
        ]),
      ),
    );
    const source = { scope: {}, relayHostId: "relay-a", read };
    const detailPanel = (shown: boolean): ReactNode => (
      <TabBodySelectedContext value={shown}>
        <CommGraphDetailsContext value={source}>
          {panel(events, HELD)}
        </CommGraphDetailsContext>
      </TabBodySelectedContext>
    );
    const { rerender } = render(detailPanel(false));
    expect(read).not.toHaveBeenCalled();
    rerender(detailPanel(true));

    expect(
      await screen.findByText("Fetched for the open pair panel"),
    ).toBeTruthy();
    expect(read).toHaveBeenCalledExactlyOnceWith([newest], expect.anything());
  });

  it("finishes a detail batch during playback and keeps its text through a relay change", async () => {
    const first = "00000000-0000-7000-8000-000000000001";
    const second = "00000000-0000-7000-8000-000000000002";
    const [a, b] = numberedEvents(1, 2);
    const before = [
      { ...a, eventId: first, detailsMissing: true, messageText: null },
    ];
    const after = [
      ...before,
      { ...b, eventId: second, detailsMissing: true, messageText: null },
    ];
    const pending =
      Promise.withResolvers<
        ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>
      >();
    const read = vi.fn<CommGraphDetailsReader>(() => pending.promise);
    const detail = (
      eventId: string,
      messageText: string,
    ): HostCommunicationGraphEventDetailsV10 => ({
      eventId,
      messageText,
      originKind: null,
      originChatId: null,
      originRefId: null,
    });
    const pool = vi
      .fn<CommGraphDetailsReader>()
      .mockResolvedValue(new Map([[second, detail(second, "Second detail")]]));
    const scope = {};
    const detailPanel = (
      source: CommGraphDetailsSource,
      rows: ReadonlyArray<CommGraphEvent>,
    ) => (
      <CommGraphDetailsContext value={source}>
        {panel(rows, HELD)}
      </CommGraphDetailsContext>
    );
    const { rerender } = render(
      detailPanel({ scope, relayHostId: "relay-a", read }, before),
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    rerender(detailPanel({ scope, relayHostId: "relay-b", read: pool }, after));

    expect(read.mock.calls[0][1].aborted).toBe(false);
    expect(await screen.findByText("Second detail")).toBeTruthy();
    expect(read.mock.calls[0][1].aborted).toBe(false);
    pending.resolve(new Map([[first, detail(first, "First detail")]]));

    expect(await screen.findByText("First detail")).toBeTruthy();
    expect(pool).toHaveBeenCalledExactlyOnceWith([second], expect.anything());
  });

  it("retries failed details and clears them when the feed changes", async () => {
    const id = "00000000-0000-7000-8000-000000000001";
    const [row] = numberedEvents(1, 1);
    const events = [
      { ...row, eventId: id, messageText: null, detailsMissing: true },
    ];
    const read = vi
      .fn<CommGraphDetailsReader>()
      .mockRejectedValueOnce(new Error("details unavailable"))
      .mockResolvedValueOnce(
        new Map([
          [
            id,
            {
              eventId: id,
              messageText: "Message after retry",
              originKind: null,
              originChatId: null,
              originRefId: null,
            },
          ],
        ]),
      );
    const detailPanel = (source: CommGraphDetailsSource | null): ReactNode => (
      <CommGraphDetailsContext value={source}>
        {panel(events, HELD)}
      </CommGraphDetailsContext>
    );
    const { rerender } = render(
      detailPanel({ scope: {}, relayHostId: "relay-a", read }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Message after retry")).toBeTruthy();
    expect(read.mock.calls.map(([ids]) => ids)).toEqual([[id], [id]]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    rerender(detailPanel(null));

    expect(screen.queryByText("Message after retry")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("reads other rows when a detail fails and offers retry only for the missing row shown", async () => {
    const [a, b] = numberedEvents(1, 2);
    const first = {
      ...a,
      eventId: "first",
      detailsMissing: true,
      messageText: null,
    };
    const second = {
      ...b,
      eventId: "second",
      detailsMissing: true,
      messageText: null,
    };
    const read = vi
      .fn<CommGraphDetailsReader>()
      .mockRejectedValueOnce(new Error("first row unavailable"))
      .mockResolvedValueOnce(
        new Map([
          [
            "second",
            {
              eventId: "second",
              messageText: "Second row text",
              originKind: null,
              originChatId: null,
              originRefId: null,
            },
          ],
        ]),
      );
    const source = { scope: {}, relayHostId: "relay-a", read };
    const viewOf = (rows: ReadonlyArray<CommGraphEvent>) => (
      <CommGraphDetailsContext value={source}>
        {panel(rows, HELD)}
      </CommGraphDetailsContext>
    );
    const view = render(viewOf([first]));
    expect(
      await screen.findByRole("button", { name: "Try again" }),
    ).toBeTruthy();

    view.rerender(viewOf([first, second]));
    expect(await screen.findByText("Second row text")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    view.rerender(viewOf([second]));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(read.mock.calls.map(([ids]) => ids)).toEqual([
      ["first"],
      ["second"],
    ]);
  });

  it("aborts a text read once all its rows leave the panel", async () => {
    const [a, b] = numberedEvents(1, 2);
    const first = {
      ...a,
      eventId: "first",
      detailsMissing: true,
      messageText: null,
    };
    const second = {
      ...b,
      eventId: "second",
      detailsMissing: true,
      messageText: null,
    };
    const pending =
      Promise.withResolvers<
        ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>
      >();
    const read = vi
      .fn<CommGraphDetailsReader>()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(new Map());
    const source = { scope: {}, relayHostId: "relay-a", read };
    const viewOf = (row: CommGraphEvent) => (
      <CommGraphDetailsContext value={source}>
        {panel([row], HELD)}
      </CommGraphDetailsContext>
    );
    const view = render(viewOf(first));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    view.rerender(viewOf(second));

    await waitFor(() =>
      expect(read.mock.calls.map(([ids]) => ids)).toEqual([
        ["first"],
        ["second"],
      ]),
    );
    expect(read.mock.calls[0][1].aborted).toBe(true);
    await act(async () => {
      pending.reject(new Error("retired"));
      await pending.promise.catch(() => undefined);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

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

    // The next one, and as many after it as before.
    expectDrawn(361, 461);
  });

  it("is done with a jump that ends on the same rows", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    readAt(180);

    rerender(panel(SHOWN, HELD_LOADING));
    jumpTo(cursorOn(250));
    rerender(panel(SHOWN, heldAt(cursorOn(250))));
    rerender(panel(numberedEvents(1, 351), heldAt(cursorOn(250))));

    expectDrawn(151, 250);
    expect(placeOf(180)).toBe(0);
  });
});

/** The keeper over a list of `rows` plain rows. */
function KeptList(props: { readonly rows: number }) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <CommGraphReaderPlace list={list} reading={0} edge="top">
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
