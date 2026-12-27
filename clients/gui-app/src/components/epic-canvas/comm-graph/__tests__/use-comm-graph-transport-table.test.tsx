/**
 * WHERE EACH MOVE OF THE TRANSPORT LANDS, every case of it.
 *
 * The position goes to another row only where it is known which one that is:
 * a move onwards waits while a message that may belong in between is still to
 * come. A step visits the newest row before live. A seek to the right edge
 * goes live once the snapshot is whole.
 *
 * Rows are named by their place beside the position: `-3 -2 -1` are earlier,
 * `0` is the position's own, `+1 +2 +3` are later. Each block has a line for
 * none, one and many earlier rows, and in it a column for none, one and many
 * later ones.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphMoveToFraction,
  commGraphPlaybackPace,
  commGraphTransportTrack,
} from "@/lib/comm-graph/comm-graph-transport";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import {
  useCommGraphTransport,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import {
  readCommGraphTimelineEpicState,
  useCommGraphCursor,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-table";

type Action =
  | "tick"
  | "forward"
  | "back"
  | "seekOldest"
  | "seekNewest"
  | "followLive";
type Row = "here" | "missing";
type Amount = "none" | "one" | "many";
type History = "complete" | "whole" | "unread";
type Place = "-3" | "-2" | "-1" | "0" | "+1" | "+2" | "+3";
/** Where the position is after the move. */
type Landing = Place | "live" | "no row to seek to";

type Line = readonly [Landing, Landing, Landing];
type Block = readonly [Line, Line, Line];

const ACTIONS: ReadonlyArray<Action> = [
  "tick",
  "forward",
  "back",
  "seekOldest",
  "seekNewest",
  "followLive",
];
const ROWS: ReadonlyArray<Row> = ["here", "missing"];
const AMOUNTS: ReadonlyArray<Amount> = ["none", "one", "many"];
const HISTORIES: ReadonlyArray<History> = ["complete", "whole", "unread"];

/** `complete`: none is on its way. `whole`: they run to the history's end. */
const KNOWN: Record<
  History,
  { readonly isWhole: boolean; readonly isComplete: boolean }
> = {
  complete: { isWhole: true, isComplete: true },
  whole: { isWhole: true, isComplete: false },
  unread: { isWhole: false, isComplete: false },
};

const EARLIER: Record<Amount, ReadonlyArray<Place>> = {
  none: [],
  one: ["-1"],
  many: ["-3", "-2", "-1"],
};
const LATER: Record<Amount, ReadonlyArray<Place>> = {
  none: [],
  one: ["+1"],
  many: ["+1", "+2", "+3"],
};

interface Entry {
  readonly action: Action;
  readonly row: Row;
  readonly histories: ReadonlyArray<History>;
  readonly lands: Block;
}

const TABLE: ReadonlyArray<Entry> = [
  {
    action: "tick",
    row: "here",
    histories: ["complete", "whole"],
    lands: [
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
    ],
  },
  {
    action: "tick",
    row: "here",
    histories: ["unread"],
    lands: [
      ["0", "+1", "+1"],
      ["0", "+1", "+1"],
      ["0", "+1", "+1"],
    ],
  },
  {
    action: "tick",
    row: "missing",
    histories: ["complete"],
    lands: [
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
    ],
  },
  {
    action: "tick",
    row: "missing",
    histories: ["whole", "unread"],
    lands: [
      ["0", "0", "0"],
      ["0", "0", "0"],
      ["0", "0", "0"],
    ],
  },
  {
    action: "forward",
    row: "here",
    histories: ["complete", "whole"],
    lands: [
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
    ],
  },
  {
    action: "forward",
    row: "here",
    histories: ["unread"],
    lands: [
      ["0", "+1", "+1"],
      ["0", "+1", "+1"],
      ["0", "+1", "+1"],
    ],
  },
  {
    action: "forward",
    row: "missing",
    histories: ["complete"],
    lands: [
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
      ["live", "+1", "+1"],
    ],
  },
  {
    action: "forward",
    row: "missing",
    histories: ["whole", "unread"],
    lands: [
      ["0", "0", "0"],
      ["0", "0", "0"],
      ["0", "0", "0"],
    ],
  },
  {
    action: "back",
    row: "here",
    histories: HISTORIES,
    lands: [
      ["0", "0", "0"],
      ["-1", "-1", "-1"],
      ["-1", "-1", "-1"],
    ],
  },
  {
    action: "back",
    row: "missing",
    histories: ["complete"],
    lands: [
      ["0", "0", "0"],
      ["-1", "-1", "-1"],
      ["-1", "-1", "-1"],
    ],
  },
  {
    action: "back",
    row: "missing",
    histories: ["whole", "unread"],
    lands: [
      ["0", "0", "0"],
      ["0", "0", "0"],
      ["0", "0", "0"],
    ],
  },
  {
    action: "seekOldest",
    row: "here",
    histories: HISTORIES,
    lands: [
      ["0", "0", "0"],
      ["-1", "-1", "-1"],
      ["-3", "-3", "-3"],
    ],
  },
  {
    action: "seekOldest",
    row: "missing",
    histories: HISTORIES,
    lands: [
      ["no row to seek to", "+1", "+1"],
      ["-1", "-1", "-1"],
      ["-3", "-3", "-3"],
    ],
  },
  {
    action: "seekNewest",
    row: "here",
    histories: ["complete", "whole"],
    lands: [
      ["live", "live", "live"],
      ["live", "live", "live"],
      ["live", "live", "live"],
    ],
  },
  {
    action: "seekNewest",
    row: "missing",
    histories: ["complete", "whole"],
    lands: [
      ["no row to seek to", "live", "live"],
      ["live", "live", "live"],
      ["live", "live", "live"],
    ],
  },
  {
    action: "seekNewest",
    row: "here",
    histories: ["unread"],
    lands: [
      ["0", "+1", "+3"],
      ["0", "+1", "+3"],
      ["0", "+1", "+3"],
    ],
  },
  {
    action: "seekNewest",
    row: "missing",
    histories: ["unread"],
    lands: [
      ["no row to seek to", "+1", "+3"],
      ["-1", "+1", "+3"],
      ["-1", "+1", "+3"],
    ],
  },
  {
    action: "followLive",
    row: "here",
    histories: HISTORIES,
    lands: [
      ["live", "live", "live"],
      ["live", "live", "live"],
      ["live", "live", "live"],
    ],
  },
  {
    action: "followLive",
    row: "missing",
    histories: HISTORIES,
    lands: [
      ["live", "live", "live"],
      ["live", "live", "live"],
      ["live", "live", "live"],
    ],
  },
];

interface Cell {
  readonly action: Action;
  readonly row: Row;
  readonly earlier: Amount;
  readonly later: Amount;
  readonly history: History;
  readonly lands: Landing;
}

const CELLS: ReadonlyArray<Cell> = TABLE.flatMap((entry) =>
  entry.histories.flatMap((history) =>
    AMOUNTS.flatMap((earlier, line) =>
      AMOUNTS.map((later, column) => ({
        action: entry.action,
        row: entry.row,
        earlier,
        later,
        history,
        lands: entry.lands[line][column],
      })),
    ),
  ),
);

/**
 * From live, where nothing is held, with the rows here before it. A tick is
 * not an action here: none runs while live unless Play was pressed, and that
 * leaves live for the oldest row, which the tick suite holds.
 */
type LiveAction = Exclude<Action, "tick">;

const LIVE_ROWS: Record<Amount, ReadonlyArray<Place>> = EARLIER;

const LIVE_TABLE: ReadonlyArray<{
  readonly action: LiveAction;
  /** With none, one and many rows here, whatever is known of the history. */
  readonly lands: Line;
}> = [
  { action: "forward", lands: ["live", "live", "live"] },
  { action: "back", lands: ["live", "-1", "-1"] },
  { action: "seekOldest", lands: ["no row to seek to", "-1", "-3"] },
  { action: "seekNewest", lands: ["no row to seek to", "live", "live"] },
  { action: "followLive", lands: ["live", "live", "live"] },
];

const LIVE_CELLS = LIVE_TABLE.flatMap((entry) =>
  HISTORIES.flatMap((history) =>
    AMOUNTS.map((rows, column) => ({
      action: entry.action,
      rows,
      history,
      lands:
        history === "unread" && entry.action === "seekNewest" && rows !== "none"
          ? "-1"
          : entry.lands[column],
    })),
  ),
);

/** A row at its place, a tenth of a second from the ones beside it. */
function row(place: Place): CommGraphEvent {
  const id = Number(place) + 4;
  return {
    hostId: "host-a",
    id,
    eventId: `e${id}`,
    timestamp: id * 100,
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };
}

function cursorOn(place: Place): CommGraphTimeCursor {
  return commGraphCursorForEvent(row(place));
}

function mount(places: ReadonlyArray<Place>, history: History) {
  const held = heldFeedOf({
    events: places.map(row),
    wholeSnapshot: KNOWN[history],
  });
  return {
    held,
    ...renderHook(() => {
      const position = useCommGraphCursor(EPIC);
      const feed = { ...held, position };
      useCommGraphPlayback(EPIC, feed);
      return useCommGraphTransport(EPIC, feed);
    }),
  };
}

function move(
  action: Action,
  transport: CommGraphTransport,
  held: CommGraphHeldFeed,
): void {
  switch (action) {
    case "tick": {
      const { tickMs } = commGraphPlaybackPace(transport.speed);
      vi.advanceTimersByTime(Math.ceil(tickMs) + 1);
      return;
    }
    case "forward":
      transport.stepForward();
      return;
    case "back":
      transport.stepBackward();
      return;
    case "seekOldest":
    case "seekNewest": {
      const track = commGraphTransportTrack(held.events);
      if (track === null) return;
      const move = commGraphMoveToFraction(
        held,
        track,
        action === "seekOldest" ? 0 : 1,
      );
      if (move !== null) transport.moveTo(move.to);
      return;
    }
    case "followLive":
      transport.followLive();
      return;
  }
}

/** The position, whether play is on, and where the Live button goes back to. */
function state() {
  const { cursor, playing, returnCursor } =
    readCommGraphTimelineEpicState(EPIC);
  return { cursor, playing, returnCursor };
}

function cursorAfter(
  lands: Exclude<Landing, "no row to seek to">,
): CommGraphTimeCursor | null {
  return lands === "live" ? null : cursorOn(lands);
}

beforeEach(() => {
  vi.useFakeTimers();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

afterEach(() => {
  // The store outlives the hook, so one left mounted would tick the next case.
  cleanup();
  vi.useRealTimers();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("the transport's table", () => {
  it("names every case once", () => {
    const keys = CELLS.map((cell) =>
      [cell.action, cell.row, cell.earlier, cell.later, cell.history].join(),
    );
    const liveKeys = LIVE_CELLS.map((cell) =>
      [cell.action, cell.rows, cell.history].join(),
    );

    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(
      ACTIONS.length *
        ROWS.length *
        AMOUNTS.length *
        AMOUNTS.length *
        HISTORIES.length,
    );
    expect(new Set(liveKeys).size).toBe(liveKeys.length);
    expect(liveKeys.length).toBe(
      (ACTIONS.length - 1) * AMOUNTS.length * HISTORIES.length,
    );
    expect(
      CELLS.filter((cell) => cell.lands === "no row to seek to").length,
    ).toBe(6);
    expect(
      LIVE_CELLS.filter((cell) => cell.lands === "no row to seek to").length,
    ).toBe(6);
  });
});

describe("a move from a held position, with play on", () => {
  it.each(CELLS.filter((cell) => cell.lands !== "no row to seek to"))(
    "$action, row $row, $earlier earlier, $later later, $history",
    (cell) => {
      if (cell.lands === "no row to seek to") return;
      const own: ReadonlyArray<Place> = cell.row === "here" ? ["0"] : [];
      const { held, result } = mount(
        [...EARLIER[cell.earlier], ...own, ...LATER[cell.later]],
        cell.history,
      );
      act(() => {
        useCommGraphTimelineStore.getState().setCursor(EPIC, cursorOn("0"));
        result.current.togglePlay();
      });

      act(() => move(cell.action, result.current, held));

      // Play ends at the Live button, and where playing itself reaches live.
      const ends =
        cell.action === "followLive" ||
        (cell.action === "tick" && cell.lands === "live");
      expect(state()).toEqual({
        cursor: cursorAfter(cell.lands),
        playing: !ends,
        returnCursor: cell.action === "followLive" ? cursorOn("0") : null,
      });
    },
  );
});

describe("a move from live", () => {
  it.each(LIVE_CELLS.filter((cell) => cell.lands !== "no row to seek to"))(
    "$action, $rows rows, $history",
    (cell) => {
      if (cell.lands === "no row to seek to") return;
      const { held, result } = mount(LIVE_ROWS[cell.rows], cell.history);

      act(() => move(cell.action, result.current, held));

      expect(state()).toEqual({
        cursor: cursorAfter(cell.lands),
        playing: false,
        returnCursor: null,
      });
    },
  );
});
