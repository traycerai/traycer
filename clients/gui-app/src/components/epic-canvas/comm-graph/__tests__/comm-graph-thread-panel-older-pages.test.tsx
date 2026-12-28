import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMemo, type ReactNode } from "react";
import {
  CommGraphPairSourceContext,
  type CommGraphPairPageReader,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { LongPanel } from "./comm-graph-long-panel";
import {
  bottomScrollTop,
  cleanUpPanelAfterEach,
  cursorOn,
  eventList,
  HELD,
  jumpTo,
  layOutList,
  messageRows,
  numberedEvents,
  render,
  scrollList,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

/** The rows numbered `from` to `to`, as the graph holds the person's own. */
function ownRows(from: number, to: number): StretchRow[] {
  return numberedEvents(from, to).map((row) => ({
    ...row,
    eventId: cloudId(row.id),
    ingestVersion: row.id,
    peerEnd: null,
  }));
}

function cloudId(id: number): string {
  return `00000000-0000-7000-8000-${String(id).padStart(12, "0")}`;
}

function rowNumbered(id: number): HTMLElement {
  return screen.getByTestId(`comm-graph-detail-row-${cloudId(id)}`);
}

/** Asserts the drawn rows are exactly `from` to `to`, in that order. */
function expectDrawn(from: number, to: number): void {
  expect(messageRows().map((row) => row.dataset.testid)).toEqual(
    ownRows(from, to).map((row) => `comm-graph-detail-row-${row.eventId}`),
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

function placeOfRow(id: number): StretchPlace {
  return { capturedAt: id, eventId: cloudId(id) };
}

/** Pages of 50 over rows numbered from 1. */
const pageBefore: CommGraphPairPageReader = (_sides, before) => {
  const from = Math.max(1, before.capturedAt - 50);
  return Promise.resolve({
    rows: ownRows(from, before.capturedAt - 1),
    next: from === 1 ? null : placeOfRow(from),
  });
};

const FEED = {};

/** The graph holds the rows `from` to `to`, and older ones exist. */
function graphOf(
  from: number,
  to: number,
  read: CommGraphPairPageReader | null,
): CommGraphPairSource {
  return {
    scope: FEED,
    read,
    team: [],
    own: {
      rows: ownRows(from, to),
      older: { kind: "more", from: placeOfRow(from) },
      newer: { kind: "end" },
    },
  };
}

function GraphPanel(props: { readonly source: CommGraphPairSource }) {
  const { own, team } = props.source;
  const events = useMemo(() => {
    const [{ timestamp }] = own.rows;
    return [
      ...own.rows,
      ...team.filter((row) => row.timestamp >= timestamp),
    ].sort(compareCommGraphEvents);
  }, [own, team]);
  return (
    <CommGraphPairSourceContext value={props.source}>
      <LongPanel events={events} initialHistoryCaughtUp held={HELD} />
    </CommGraphPairSourceContext>
  );
}

const EARLIER = { name: "Earlier messages" };

describe("CommGraphThreadPanel older pages", () => {
  beforeEach(layOutList);

  afterEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("reads them as the reader nears the top, without moving the reader or the play position", async () => {
    const read = vi.fn(pageBefore);
    jumpTo(cursorOn(180));
    render(<GraphPanel source={graphOf(81, 180, read)} />);
    expect(read).not.toHaveBeenCalled();

    readAt(90);
    await waitFor(() => expectDrawn(31, 180));

    expect(placeOf(90)).toBe(0);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      { a: ["a"], b: ["b"] },
      placeOfRow(81),
      expect.anything(),
    );
    expect(
      useCommGraphTimelineStore.getState().stateByEpicId["epic-1"]?.cursor,
    ).toEqual(cursorOn(180));

    scrollList(0);
    await waitFor(() => expectDrawn(1, 180));

    expect(screen.queryByRole("button", EARLIER)).toBeNull();
  });

  it("leads back from a list too short to scroll, and leaves the focus where it is", async () => {
    render(<GraphPanel source={graphOf(98, 100, pageBefore)} />);

    const button = screen.getByRole("button", EARLIER);
    button.focus();
    fireEvent.click(button);
    expect(button.textContent).toBe("Loading earlier messages…");
    await waitFor(() => expectDrawn(48, 100));
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    await waitFor(() => expectDrawn(1, 100));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close details" }),
    );
  });

  it("says when they could not be read, and reads them again when told to", async () => {
    const read = vi.fn(pageBefore).mockRejectedValueOnce(new Error("away"));
    render(<GraphPanel source={graphOf(81, 180, read)} />);

    scrollList(0);
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("status").textContent).toContain(
      "Earlier messages couldn't be loaded.",
    );
    scrollList(10);
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.click(again);

    await waitFor(() => expectDrawn(31, 180));
    expect(read.mock.calls.map(([, before]) => before)).toEqual([
      placeOfRow(81),
      placeOfRow(81),
    ]);
  });

  it("ends the read as the panel closes", () => {
    const read = vi.fn<CommGraphPairPageReader>(() => new Promise(() => {}));
    const { unmount } = render(<GraphPanel source={graphOf(81, 180, read)} />);
    scrollList(0);
    const signal = read.mock.calls[0][2];
    expect(signal.aborted).toBe(false);

    unmount();

    expect(signal.aborted).toBe(true);
  });

  it("ends the read and lets go of what it brought once the feed is another", async () => {
    const read = vi.fn(pageBefore);
    const own = graphOf(181, 280, read);
    const { rerender } = render(<GraphPanel source={own} />);
    scrollList(0);
    await waitFor(() => expectDrawn(131, 280));
    read.mockReturnValue(new Promise(() => {}));
    scrollList(0);
    const signal = read.mock.calls[1][2];

    rerender(<GraphPanel source={{ ...own, scope: {} }} />);

    expect(signal.aborted).toBe(true);
    expectDrawn(181, 280);
  });

  it("reads nothing while the tab is hidden, and goes on once it is shown", async () => {
    const read = vi.fn(pageBefore);
    const panel = (shown: boolean): ReactNode => (
      <TabBodySelectedContext value={shown}>
        <GraphPanel source={graphOf(81, 180, read)} />
      </TabBodySelectedContext>
    );
    const { rerender } = render(panel(false));
    scrollList(0);
    expect(read).not.toHaveBeenCalled();

    rerender(panel(true));

    await waitFor(() => expectDrawn(31, 180));
  });

  it("puts a team's messages among them", async () => {
    const team = [{ ...ownRows(60, 60)[0], id: 1_000, eventId: cloudId(999) }];
    render(<GraphPanel source={{ ...graphOf(81, 180, pageBefore), team }} />);
    expectDrawn(81, 180);

    scrollList(0);

    await waitFor(() => expect(messageRows()).toHaveLength(151));
    expect(rowNumbered(60).nextElementSibling).toBe(rowNumbered(999));
  });

  it("keeps the reader's rows while the graph lets them go, until the reader is back at the newest", async () => {
    const { rerender } = render(
      <GraphPanel source={graphOf(201, 300, pageBefore)} />,
    );
    for (const from of [151, 101, 51]) {
      scrollList(0);
      await waitFor(() => expectDrawn(from, 300));
    }
    readAt(210);

    rerender(<GraphPanel source={graphOf(221, 320, pageBefore)} />);

    expectDrawn(51, 320);
    expect(placeOf(210)).toBe(0);

    scrollList(bottomScrollTop());

    expectDrawn(121, 320);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
    rerender(<GraphPanel source={graphOf(241, 340, pageBefore)} />);
    expectDrawn(141, 340);
  });
});
