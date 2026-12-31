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
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphKnownPlace,
  commGraphPlaybackPace,
} from "@/lib/comm-graph/comm-graph-transport";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  numberedMessage,
  numberedMessages,
} from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import {
  COMM_GRAPH_PLAYBACK_SPEEDS,
  readCommGraphTimelineEpicState,
  returnCommGraphToLive,
  useCommGraphCursor,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-tick";

/** The top of the ladder - what the multi-row cases are actually about. */
const FASTEST =
  COMM_GRAPH_PLAYBACK_SPEEDS[COMM_GRAPH_PLAYBACK_SPEEDS.length - 1];

const EVENTS = numberedMessages(1, 12);

const HELD = heldFeedOf({ events: EVENTS });

/** The position of the message with `id`. */
function at(id: number) {
  return commGraphCursorForEvent(EVENTS[id - 1]);
}

/** The asked position, as the store holds it. */
function asked() {
  return readCommGraphTimelineEpicState(EPIC).cursor;
}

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
  const rendered = mountTransport(HELD);
  act(() => {
    cycleTo(speed);
    rendered.result.current.togglePlay();
  });
  return rendered;
}

/** The hooks of a tile that draws its bar, over `held`. */
function useTileBar(held: CommGraphHeldFeed) {
  useCommGraphPlayback(EPIC, held);
  return useCommGraphTransport(EPIC, held);
}

/**
 * The hooks over `feed`, with what is drawn following the asked position as soon
 * as that names a message.
 */
function useTransportAsDrawn(feed: CommGraphHeldFeed) {
  const cursor = useCommGraphCursor(EPIC);
  const held = useMemo(() => {
    const place = commGraphKnownPlace(feed, cursor);
    return {
      ...feed,
      position: place === COMM_GRAPH_FIRST_POSITION ? feed.position : place,
    };
  }, [cursor, feed]);
  return useTileBar(held);
}

/** The hooks over `held`, which `rerender` replaces. */
function mountTransport(held: CommGraphHeldFeed) {
  return renderHook(useTransportAsDrawn, { initialProps: held });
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
    expect(asked()).toEqual(at(1));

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

  it.each([8, FASTEST])(
    "stops on the newest message before going live, at %sx",
    (speed) => {
      expect(commGraphPlaybackPace(speed).rowsPerTick).toBeGreaterThan(1);
      const { result } = mountTransport(HELD);
      act(() => result.current.moveTo(at(11)));
      act(() => {
        cycleTo(speed);
        result.current.togglePlay();
      });

      tick(speed, 1);
      expect(cursorId()).toBe(12);
      expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

      tick(speed, 1);
      expect(cursorId()).toBeNull();
      expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
    },
  );

  it.each([
    { speed: 1, stops: [2, 3, 4] },
    {
      speed: FASTEST,
      stops: [1, 2].map(
        (ticks) => 1 + ticks * commGraphPlaybackPace(FASTEST).rowsPerTick,
      ),
    },
  ])(
    "stops at rows $stops of one millisecond at $speed x",
    ({ speed, stops }) => {
      const burst = EVENTS.map((row) => ({ ...row, timestamp: 1_000 }));
      const { result } = mountTransport(heldFeedOf({ events: burst }));
      act(() => result.current.moveTo(commGraphCursorForEvent(burst[0])));
      act(() => {
        cycleTo(speed);
        result.current.togglePlay();
      });

      const visited = stops.map(() => {
        tick(speed, 1);
        return cursorId();
      });

      expect(visited).toEqual(stops);
    },
  );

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
    const { result } = mountTransport(HELD);
    expect(jumps()).toBe(0);

    // A seek, then a step each way.
    expect(jumpsRaisedBy(() => result.current.moveTo(at(5)))).toBe(1);
    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(1);
    expect(jumpsRaisedBy(() => result.current.stepBackward())).toBe(1);
    expect(cursorId()).toBe(5);

    // Live, back to the replay, and live again.
    expect(jumpsRaisedBy(() => result.current.followLive())).toBe(1);
    expect(jumpsRaisedBy(() => result.current.returnToReplay())).toBe(1);
    expect(cursorId()).toBe(5);
    expect(jumpsRaisedBy(() => result.current.moveTo(null))).toBe(1);
    expect(cursorId()).toBeNull();

    // Play from live goes back to the first row.
    expect(jumpsRaisedBy(() => result.current.togglePlay())).toBe(1);
    expect(asked()).toEqual(at(1));
  });

  it("rises once for a step off the newest end", () => {
    const { result } = mountTransport(HELD);
    act(() => result.current.moveTo(at(12)));

    expect(jumpsRaisedBy(() => result.current.stepForward())).toBe(1);
    expect(cursorId()).toBeNull();
  });

  it("stays put when Live is pressed while live", () => {
    const { result } = mountTransport(HELD);

    expect(jumpsRaisedBy(() => result.current.followLive())).toBe(0);
  });

  it("stays put while playback ticks, and when it reaches the end", () => {
    const { result } = mountTransport(HELD);
    act(() => result.current.moveTo(at(10)));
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
    const { result } = mountTransport(HELD);
    act(() => result.current.moveTo(at(5)));
    const afterSeek = jumps();

    act(() => returnCommGraphToLive(EPIC));

    expect(cursorId()).toBeNull();
    expect(jumps()).toBe(afterSeek);
  });
});

describe("comm-graph playback over a held part of the messages", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("waits while the asked messages load, and goes on by itself", () => {
    const { rerender } = playAt(1);
    tick(1, 1);
    expect(cursorId()).toBe(2);

    rerender({ ...HELD, state: "loading" });
    tick(1, 5);
    expect(cursorId()).toBe(2);
    expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

    rerender(HELD);
    tick(1, 1);
    expect(cursorId()).toBe(3);
  });

  it("waits on the last held message, and goes on once newer ones are held", () => {
    const { result, rerender } = mountTransport(
      heldFeedOf({ events: EVENTS.slice(0, 6), newer: "more" }),
    );
    act(() => result.current.moveTo(at(5)));
    act(() => result.current.togglePlay());

    tick(1, 4);
    expect(cursorId()).toBe(6);
    expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

    rerender(HELD);
    tick(1, 2);
    expect(cursorId()).toBe(8);
  });

  it("goes on to the second message once the first is held", () => {
    const { result, rerender } = mountTransport(
      heldFeedOf({ state: "loading", older: "more", newer: "more" }),
    );
    act(() => result.current.togglePlay());
    tick(1, 2);
    expect(asked()).toBe(COMM_GRAPH_FIRST_POSITION);

    rerender(heldFeedOf({ events: EVENTS, position: at(1) }));
    tick(1, 1);

    expect(cursorId()).toBe(2);
  });

  it("takes every queued press once the asked picture is ready", () => {
    const waiting = heldFeedOf({
      events: EVENTS,
      position: at(1),
      state: "loading",
    });
    const { result, rerender } = mountTransport(waiting);
    act(() => result.current.moveTo(at(2)));

    act(() => result.current.stepForward());
    act(() => result.current.stepForward());
    act(() => result.current.stepForward());

    expect(cursorId()).toBe(2);
    expect(readCommGraphTimelineEpicState(EPIC).pendingSteps).toEqual([3]);

    rerender({ ...waiting, position: at(2), state: "ready" });
    expect(cursorId()).toBe(5);
    expect(readCommGraphTimelineEpicState(EPIC).pendingSteps).toEqual([]);
  });

  it("waits under a ready feed until it draws the asked position", () => {
    const drawn = heldFeedOf({ events: EVENTS, position: at(3) });
    const { result, rerender } = renderHook(useTileBar, {
      initialProps: drawn,
    });
    act(() => result.current.moveTo(at(5)));
    act(() => result.current.togglePlay());

    tick(1, 4);
    expect(cursorId()).toBe(5);
    expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

    rerender({ ...drawn, position: at(5) });
    tick(1, 1);
    expect(cursorId()).toBe(6);
  });

  it("returns onto the newest message and stays held there", () => {
    const { result } = mountTransport(HELD);
    act(() => result.current.moveTo(at(12)));
    act(() => result.current.followLive());

    act(() => result.current.returnToReplay());

    expect(cursorId()).toBe(12);
    expect(result.current.following).toBe(false);
  });
});

describe("the comm-graph first position", () => {
  /** A page from the middle of the log, and the log's first page. */
  const MIDDLE = heldFeedOf({
    events: EVENTS.slice(7, 10),
    older: "more",
    newer: "more",
    position: at(9),
  });
  const START = heldFeedOf({
    events: EVENTS.slice(0, 3),
    newer: "more",
    position: at(1),
  });

  beforeEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("is replaced by the first message's own place, once, when that is held", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.goToFirst());
    expect(asked()).toBe(COMM_GRAPH_FIRST_POSITION);
    const jumpsBefore = jumps();
    const writes: unknown[] = [];
    const unsubscribe = useCommGraphTimelineStore.subscribe(() => {
      if (asked() !== writes.at(-1)) writes.push(asked());
    });

    rerender(START);
    rerender({ ...START });
    unsubscribe();

    expect(writes).toEqual([at(1)]);
    expect(jumps()).toBe(jumpsBefore);
  });

  it("is not replaced once the person has asked for something else", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.goToFirst());
    act(() => result.current.moveTo(at(9)));

    rerender(START);

    expect(asked()).toEqual(at(9));
  });

  it("waits for the feed to be opened, though it has later messages already", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.goToFirst());

    rerender(
      heldFeedOf({
        events: EVENTS.slice(3, 6),
        opened: false,
        state: "loading",
      }),
    );
    expect(asked()).toBe(COMM_GRAPH_FIRST_POSITION);

    rerender(START);
    expect(asked()).toEqual(at(1));
  });

  it("keeps a person on that message when a late one sorts before it", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.goToFirst());
    rerender(START);
    const late = { ...numberedMessage(13), timestamp: 500 };

    rerender({ ...START, events: [late, ...START.events] });
    expect(asked()).toEqual(at(1));

    act(() => result.current.followLive());
    act(() => result.current.returnToReplay());
    expect(asked()).toEqual(at(1));
  });

  it("has no time until the first message is known", () => {
    const { result, rerender } = mountTransport(MIDDLE);

    act(() => result.current.goToFirst());
    // The feed is still `ready` for the position it was at.
    expect(result.current.cursorMs).toBeNull();

    rerender(START);
    expect(result.current.cursorMs).toBe(1_000);
  });
});

describe("comm-graph steps that wait for messages", () => {
  /** Messages 5 to 8, with more on both sides. */
  const MIDDLE = heldFeedOf({
    events: EVENTS.slice(4, 8),
    older: "more",
    newer: "more",
    position: at(6),
  });
  const NEWEST = heldFeedOf({ events: EVENTS.slice(8), older: "more" });
  const START = heldFeedOf({ events: EVENTS.slice(0, 3), newer: "more" });

  beforeEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("goes to the newest message for a step back from live, once it is held", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.moveTo(null));
    act(() => result.current.stepBackward());
    expect(asked()).toBeNull();

    rerender(NEWEST);

    expect(asked()).toEqual(at(12));
  });

  it("goes to the second message for a step on from the start, once it is held", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.goToFirst());
    act(() => result.current.stepForward());

    rerender(START);

    expect(asked()).toEqual(at(2));
  });

  it.each([
    { presses: [1, 1, 1], lands: 11 },
    { presses: [1, 1, -1], lands: 9 },
    { presses: [1, -1], lands: 8 },
  ])(
    "adds up the presses $presses made while messages load",
    ({ presses, lands }) => {
      const { result, rerender } = mountTransport(MIDDLE);
      act(() => result.current.moveTo(at(8)));
      for (const press of presses) {
        act(() =>
          press === 1
            ? result.current.stepForward()
            : result.current.stepBackward(),
        );
      }

      rerender(heldFeedOf({ events: EVENTS }));

      expect(asked()).toEqual(at(lands));
    },
  );

  it.each([
    { then: "a seek", to: at(6) },
    { then: "End again", to: null },
  ])("drops the waiting step on $then", ({ to }) => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.moveTo(null));
    act(() => result.current.stepBackward());
    act(() => result.current.moveTo(to));

    rerender(NEWEST);

    expect(asked()).toEqual(to);
  });

  it("takes the steps pressed before the graph was unmounted, once the next one has messages", () => {
    const first = mountTransport(MIDDLE);
    act(() => first.result.current.moveTo(null));
    act(() => first.result.current.stepBackward());
    first.unmount();

    const { rerender } = mountTransport(
      heldFeedOf({ state: "loading", opened: false }),
    );
    expect(asked()).toBeNull();
    rerender(NEWEST);

    expect(asked()).toEqual(at(12));
  });

  /** Home asked for and playing, with a step on waiting. */
  function playFromHome() {
    const view = mountTransport(MIDDLE);
    act(() => view.result.current.goToFirst());
    act(() => view.result.current.stepForward());
    act(() => view.result.current.togglePlay());
    return view;
  }

  const playing = () => readCommGraphTimelineEpicState(EPIC).playing;
  const pending = () => readCommGraphTimelineEpicState(EPIC).pendingSteps;

  it("goes live and stops when the task turns out to have no message", () => {
    const { rerender } = playFromHome();
    const jumpsBefore = jumps();

    rerender(heldFeedOf({}));

    expect(asked()).toBeNull();
    expect(playing()).toBe(false);
    expect(pending()).toEqual([]);
    expect(jumps()).toBe(jumpsBefore);
  });

  it.each([
    { feed: "still loading", empty: heldFeedOf({ state: "loading" }) },
    { feed: "with older messages", empty: heldFeedOf({ older: "more" }) },
    { feed: "with newer messages", empty: heldFeedOf({ newer: "more" }) },
  ])(
    "keeps asking for the first message of an empty feed $feed",
    ({ empty }) => {
      const { rerender } = playFromHome();

      rerender(empty);

      expect(asked()).toBe(COMM_GRAPH_FIRST_POSITION);
      expect(playing()).toBe(true);
      expect(pending()).toEqual([1]);
    },
  );

  const LOADING = { ...MIDDLE, state: "loading" as const };

  it.each(["failed", "unsupported", "unavailable"] as const)(
    "drops the waiting steps once the load is %s",
    (state) => {
      const { result, rerender } = mountTransport(LOADING);
      act(() => result.current.moveTo(at(2)));
      act(() => result.current.stepForward());
      act(() => result.current.stepForward());
      const jumpsBefore = jumps();

      // Even with the awaited messages held, a failed feed takes no waiting step.
      rerender(heldFeedOf({ events: EVENTS, state }));
      rerender(LOADING);
      rerender(heldFeedOf({ events: EVENTS }));

      expect(asked()).toEqual(at(2));
      expect(jumps()).toBe(jumpsBefore);
    },
  );

  it("takes only the steps pressed since the load was tried again", () => {
    const failed = { ...MIDDLE, state: "failed" as const };
    const { result, rerender } = mountTransport(LOADING);
    act(() => result.current.moveTo(at(2)));
    act(() => result.current.stepForward());
    rerender(failed);
    act(() => result.current.stepForward());
    act(() => result.current.stepForward());

    rerender(LOADING);
    act(() => result.current.stepForward());
    rerender(heldFeedOf({ events: EVENTS }));

    expect(asked()).toEqual(at(3));
  });

  it("leaves the asked position for retry after the load fails", () => {
    const { result } = mountTransport({ ...MIDDLE, state: "failed" });
    act(() => result.current.moveTo(at(6)));

    act(() => result.current.stepForward());

    expect(asked()).toEqual(at(6));
    expect(readCommGraphTimelineEpicState(EPIC).pendingSteps).toEqual([]);
  });

  it.each([
    { pressed: "before", first: "still there", rows: EVENTS },
    { pressed: "after", first: "still there", rows: EVENTS },
    { pressed: "before", first: "deleted meanwhile", rows: EVENTS.slice(1) },
    { pressed: "after", first: "deleted meanwhile", rows: EVENTS.slice(1) },
  ])(
    "ends on the second message for Left then Right pressed $pressed the older page lands, the first one $first",
    ({ pressed, rows }) => {
      const { result, rerender } = mountTransport(
        heldFeedOf({ events: EVENTS, older: "more" }),
      );
      act(() => result.current.moveTo(at(1)));
      const land = () => rerender(heldFeedOf({ events: rows }));
      if (pressed === "after") land();

      act(() => result.current.stepBackward());
      act(() => result.current.stepForward());
      if (pressed === "before") land();

      expect(asked()).toEqual(at(2));
    },
  );

  it("counts a step taken late as one jump", () => {
    const { result, rerender } = mountTransport(MIDDLE);
    act(() => result.current.moveTo(null));
    act(() => result.current.stepBackward());
    const jumpsBefore = jumps();

    rerender(NEWEST);
    rerender({ ...NEWEST });

    expect(jumps()).toBe(jumpsBefore + 1);
  });
});
