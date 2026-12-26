/**
 * THE PLAYBACK TICK, on a clock this suite owns.
 *
 * The tick had no coverage of its own at all - the timeline suite pins the
 * play/pause BUTTON and the scrubber's geometry, and nothing drove the timer
 * that actually walks the cursor. That was survivable while a tick was one
 * `setTimeout` and one row; it is not now that the fast half of the speed
 * ladder advances several rows on one tick, because the rule that decides how
 * many lives in a loop whose only observable output is where the cursor landed.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { commGraphPlaybackPace } from "@/lib/comm-graph/comm-graph-transport";
import {
  useCommGraphTransport,
  type CommGraphHeldRows,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import {
  COMM_GRAPH_PLAYBACK_SPEEDS,
  readCommGraphTimelineEpicState,
  returnCommGraphToLive,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-tick";

/** The top of the ladder - what the multi-row cases are actually about. */
const FASTEST =
  COMM_GRAPH_PLAYBACK_SPEEDS[COMM_GRAPH_PLAYBACK_SPEEDS.length - 1];

function event(id: number): CommGraphEvent {
  return {
    hostId: "host-a",
    id,
    // A second apart, so nothing here depends on the wall clock: playback is
    // event-paced and these intervals are never replayed.
    timestamp: id * 1_000,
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

const EVENTS: ReadonlyArray<CommGraphEvent> = Array.from(
  { length: 12 },
  (_unused, index) => event(index + 1),
);

/** All of them, with none on its way. */
const WHOLE: CommGraphHeldRows = {
  events: EVENTS,
  isWhole: true,
  isComplete: true,
};

/** Which row the cursor is on, as a 1-based id, or `null` for live. */
function cursorId(): number | null {
  const cursor = readCommGraphTimelineEpicState(EPIC).cursor;
  return cursor === null ? null : cursor.id;
}

/**
 * The store offers only `cycleSpeed`, so a case that wants a rung presses the
 * control until it gets there - which also means a rung that leaves the ladder
 * fails here loudly rather than silently testing a different speed.
 */
function cycleTo(speed: number): void {
  for (let press = 0; press <= COMM_GRAPH_PLAYBACK_SPEEDS.length; press += 1) {
    if (readCommGraphTimelineEpicState(EPIC).speed === speed) return;
    useCommGraphTimelineStore.getState().cycleSpeed(EPIC);
  }
  throw new Error(`${speed}x is not on the playback ladder`);
}

function playAt(speed: number) {
  const rendered = renderHook(() => useCommGraphTransport(EPIC, WHOLE));
  act(() => {
    cycleTo(speed);
    rendered.result.current.togglePlay();
  });
  return rendered;
}

/** One tick at this speed, whatever length the pace says that is. */
function tick(speed: number, times: number): void {
  const pace = commGraphPlaybackPace(speed);
  for (let step = 0; step < times; step += 1) {
    act(() => {
      vi.advanceTimersByTime(Math.ceil(pace.tickMs) + 1);
    });
  }
}

describe("the comm-graph playback tick", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    // UNMOUNTED, not merely forgotten. The hook's own doc says the store
    // outlives it and playback resumes on the next mount - so a hook left
    // mounted by an earlier case goes on ticking this same epic, and the next
    // case measures two transports advancing one cursor. That is exactly how
    // this suite first read 4 rows a tick out of a 2-row pace.
    cleanup();
    vi.useRealTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("advances exactly one row per tick at the speeds below the floor", () => {
    playAt(1);
    // Play from live rewinds to the first row before the first tick lands.
    expect(cursorId()).toBe(1);

    tick(1, 3);

    expect(cursorId()).toBe(4);
  });

  it("advances SEVERAL rows on one tick at the top of the ladder", () => {
    const speed = FASTEST;
    const pace = commGraphPlaybackPace(speed);
    // GUARD, not a red of its own: this case is only about multi-row ticks if
    // the top rung actually produces one. A ladder or a floor that changed
    // until 16x stepped a single row would leave the assertion below green
    // while proving the opposite of what it says.
    expect(pace.rowsPerTick).toBeGreaterThan(1);

    playAt(speed);
    expect(cursorId()).toBe(1);

    tick(speed, 2);

    // Two ticks, `rowsPerTick` rows each - not two rows.
    expect(cursorId()).toBe(1 + pace.rowsPerTick * 2);
  });

  it("re-attaches to live and stops when a tick runs off the end", () => {
    const speed = FASTEST;
    playAt(speed);

    // Far more ticks than there are rows: the last one runs out mid-tick,
    // which is the branch a single-row tick could never reach.
    tick(speed, 20);

    expect(cursorId()).toBeNull();
    expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
  });

  it("moves the cursor ONCE per tick, not once per row it walked", () => {
    // Every cursor change re-renders and re-plans the whole graph. A multi-row
    // tick that wrote each row it passed would cost sixteen plans a tick at
    // 16x and draw fifteen states nobody sees.
    //
    // Counted by SUBSCRIBING rather than by spying the action: zustand hands
    // out a fresh state object per write, so a spy installed on `getState()`
    // is a spy on an object the next write replaces.
    const speed = FASTEST;
    const pace = commGraphPlaybackPace(speed);
    expect(pace.rowsPerTick).toBeGreaterThan(1);
    playAt(speed);

    let moves = 0;
    let last = readCommGraphTimelineEpicState(EPIC).cursor;
    const unsubscribe = useCommGraphTimelineStore.subscribe(() => {
      const now = readCommGraphTimelineEpicState(EPIC).cursor;
      if (now === last) return;
      last = now;
      moves += 1;
    });
    tick(speed, 1);
    unsubscribe();

    expect(moves).toBe(1);
  });

  it("never slows down as the speed control is pressed", () => {
    // What a cycling control owes its user, end to end rather than as
    // arithmetic: each rung must replay a row faster than the one before it.
    const perRow = COMM_GRAPH_PLAYBACK_SPEEDS.map((speed) => {
      const pace = commGraphPlaybackPace(speed);
      return pace.tickMs / pace.rowsPerTick;
    });
    for (let i = 1; i < perRow.length; i += 1) {
      expect(perRow[i]).toBeLessThan(perRow[i - 1]);
    }
    // And the fastest rung is fast enough to be worth pressing: a busy epic's
    // couple of thousand rows in well under a minute, against the six the old
    // 4x ceiling took. This is the "even at 4x, the graph is filling super
    // slow" complaint, as a number.
    const fastest = perRow[perRow.length - 1];
    expect(fastest * 2_000).toBeLessThan(60_000);
    // Stated against what it replaced, so the rung cannot quietly come back
    // down: 4x was 175ms a row, which is where "super slow" came from.
    expect(fastest).toBeLessThan(700 / 4 / 4);
  });
});

/** How many times the person has moved the play position themselves. */
function jumps(): number {
  return readCommGraphTimelineEpicState(EPIC).jumps;
}

function mountTransport() {
  return renderHook(() => useCommGraphTransport(EPIC, WHOLE));
}

/** Runs `move` once and returns how far it raised the jump count. */
function jumpsRaisedBy(move: () => void): number {
  const before = jumps();
  act(move);
  return jumps() - before;
}

describe("the comm-graph jump count", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("rises once for each move of the person's own", () => {
    const { result } = mountTransport();
    expect(jumps()).toBe(0);

    // A seek, then a step each way.
    expect(jumpsRaisedBy(() => result.current.seekToEvent(EVENTS[4]))).toBe(1);
    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(1);
    expect(jumpsRaisedBy(() => result.current.stepBackward())).toBe(1);
    expect(cursorId()).toBe(5);

    // Live, back to the replay, and live again.
    expect(jumpsRaisedBy(() => result.current.followLive())).toBe(1);
    expect(jumpsRaisedBy(() => result.current.returnToReplay())).toBe(1);
    expect(cursorId()).toBe(5);
    expect(jumpsRaisedBy(() => result.current.seekToEvent(EVENTS[11]))).toBe(1);
    expect(cursorId()).toBeNull();

    // Play from live goes back to the first row.
    expect(jumpsRaisedBy(() => result.current.togglePlay())).toBe(1);
    expect(cursorId()).toBe(1);
  });

  it("rises once for a step off the newest end", () => {
    const { result } = mountTransport();
    act(() => result.current.seekToEvent(EVENTS[10]));

    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(1);
    expect(cursorId()).toBeNull();
  });

  it("stays put when Live is pressed while live", () => {
    const { result } = mountTransport();

    expect(jumpsRaisedBy(() => result.current.followLive())).toBe(0);
  });

  it("stays put while playback ticks, and when it reaches the end", () => {
    const { result } = mountTransport();
    act(() => result.current.seekToEvent(EVENTS[9]));
    act(() => result.current.togglePlay());
    const afterPlay = jumps();

    tick(1, 1);
    expect(cursorId()).toBe(11);
    tick(1, 2);

    expect(cursorId()).toBeNull();
    expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
    expect(jumps()).toBe(afterPlay);
  });

  it("stays put when the graph returns to live by itself", () => {
    const { result } = mountTransport();
    act(() => result.current.seekToEvent(EVENTS[4]));
    const afterSeek = jumps();

    act(() => returnCommGraphToLive(EPIC));

    expect(cursorId()).toBeNull();
    expect(jumps()).toBe(afterSeek);
  });
});

describe("stepping from before the first held row", () => {
  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("goes forward to the first row", () => {
    const { result } = renderHook(() => useCommGraphTransport(EPIC, WHOLE));
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, { timestamp: 500, hostId: "host-a", id: 99 });
    });
    expect(result.current.cursorIndex).toBe(0);

    act(() => result.current.stepForward());

    expect(cursorId()).toBe(1);
  });
});

describe("play while more messages are on their way", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  function mountHeld(initialProps: CommGraphHeldRows) {
    return renderHook(
      (rows: CommGraphHeldRows) => useCommGraphTransport(EPIC, rows),
      { initialProps },
    );
  }

  /** `events`, with more that may come after them or between them. */
  function partial(events: ReadonlyArray<CommGraphEvent>): CommGraphHeldRows {
    return { events, isWhole: false, isComplete: false };
  }

  function holdOn(row: CommGraphEvent): void {
    useCommGraphTimelineStore.getState().setCursor(EPIC, row);
  }

  function playing(): boolean {
    return readCommGraphTimelineEpicState(EPIC).playing;
  }

  it("waits on the last held row, goes to the next one, and goes live once that is all", () => {
    const { result, rerender } = mountHeld(partial(EVENTS.slice(0, 3)));
    act(() => {
      holdOn(EVENTS[2]);
      result.current.togglePlay();
    });

    tick(1, 2);

    expect(cursorId()).toBe(3);
    expect(playing()).toBe(true);

    rerender(partial(EVENTS.slice(0, 4)));
    tick(1, 2);

    expect(cursorId()).toBe(4);
    expect(playing()).toBe(true);

    rerender({
      events: EVENTS.slice(0, 4),
      isWhole: true,
      isComplete: true,
    });
    tick(1, 1);

    expect(cursorId()).toBeNull();
    expect(playing()).toBe(false);
  });

  it("stops a tick of several rows on the last held one", () => {
    expect(commGraphPlaybackPace(FASTEST).rowsPerTick).toBeGreaterThan(2);
    const { result } = mountHeld(partial(EVENTS));
    act(() => {
      cycleTo(FASTEST);
      holdOn(EVENTS[9]);
      result.current.togglePlay();
    });

    tick(FASTEST, 1);

    expect(cursorId()).toBe(12);
    expect(playing()).toBe(true);
  });

  it.each([
    {
      move: "a seek to the newest row",
      go: (transport: CommGraphTransport) => transport.seekToEvent(EVENTS[11]),
    },
    {
      move: "a step off the newest end",
      go: (transport: CommGraphTransport) => transport.stepForward(),
    },
  ])("ends with $move, which goes live", ({ go }) => {
    const { result } = mountHeld(partial(EVENTS));
    act(() => {
      holdOn(EVENTS[10]);
      result.current.togglePlay();
    });
    act(() => go(result.current));
    expect(cursorId()).toBeNull();

    tick(1, 1);

    expect(playing()).toBe(false);
    expect(cursorId()).toBeNull();
  });

  /** Positions of messages that are not among the rows. */
  const BETWEEN = { ...EVENTS[1], timestamp: 2_500, id: 99 };
  const BEFORE_ALL = { ...EVENTS[0], timestamp: 500, id: 99 };

  it("neither plays nor steps forward from a missing message, and steps back to an earlier one", () => {
    const { result } = mountHeld(partial(EVENTS));
    act(() => {
      holdOn(BETWEEN);
      result.current.togglePlay();
    });

    tick(1, 3);

    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(0);
    expect(cursorId()).toBe(99);
    expect(playing()).toBe(true);

    act(() => result.current.stepBackward());

    expect(cursorId()).toBe(1);
  });

  it("moves neither way from a missing message with only later ones here", () => {
    const { result } = mountHeld({
      events: EVENTS,
      isWhole: true,
      isComplete: false,
    });
    act(() => {
      holdOn(BEFORE_ALL);
      result.current.togglePlay();
    });

    tick(1, 3);

    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(0);
    expect(jumpsRaisedBy(() => result.current.stepBackward())).toBe(0);
    expect(cursorId()).toBe(99);
    expect(playing()).toBe(true);
  });

  it.each([
    {
      move: "play",
      go: (transport: CommGraphTransport) => transport.togglePlay(),
      lands: 3,
    },
    {
      move: "a step forward",
      go: (transport: CommGraphTransport) => transport.stepForward(),
      lands: 3,
    },
    {
      move: "a step back",
      go: (transport: CommGraphTransport) => transport.stepBackward(),
      lands: 1,
    },
  ])(
    "goes on with $move from a missing message once none is on its way",
    ({ go, lands }) => {
      const { result } = mountHeld(WHOLE);
      act(() => holdOn(BETWEEN));

      act(() => go(result.current));
      tick(1, readCommGraphTimelineEpicState(EPIC).playing ? 1 : 0);

      expect(cursorId()).toBe(lands);
    },
  );

  it("plays off the end to live while more may come after rows that are the whole history", () => {
    const { result } = mountHeld({
      events: EVENTS,
      isWhole: true,
      isComplete: false,
    });
    act(() => {
      holdOn(EVENTS[10]);
      result.current.togglePlay();
    });

    tick(1, 2);

    expect(cursorId()).toBeNull();
    expect(playing()).toBe(false);
  });

  it("steps forward from a row that is held", () => {
    const { result } = mountHeld(partial(EVENTS));
    act(() => holdOn(EVENTS[4]));

    act(() => result.current.stepForward());

    expect(cursorId()).toBe(6);
  });
});
