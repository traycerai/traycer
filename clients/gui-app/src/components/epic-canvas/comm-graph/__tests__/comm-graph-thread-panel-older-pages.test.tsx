import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphPairPage,
  CommGraphPairReader,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  allOf,
  BUTTON,
  cloudId,
  earlier,
  expectDrawn,
  graphOf,
  pageBefore,
  pagesOf,
  panel,
  panelOn,
  PERSON,
  placeOf,
  placeOfRow,
  positionOn,
  readAt,
  rowNumbered,
  rowsAt,
  tryAgain,
  watchers,
} from "./comm-graph-older-pages-panel";
import {
  bottomScrollTop,
  cleanUpPanelAfterEach,
  jumpTo,
  layOutList,
  messageRows,
  render,
  scrollList,
} from "./comm-graph-thread-panel-test-support";

cleanUpPanelAfterEach();

const TEAM = "environment-1";
const PERSON_AND_TEAM = [null, TEAM];
const teamId = (id: number): string => cloudId(100_000 + id);
/** A message of the team's, sent with the person's that has the number `id`. */
const teamRow = (id: number): StretchRow => ({
  ...rowsAt(id, id)[0],
  eventId: teamId(id),
  environmentId: TEAM,
});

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
});
