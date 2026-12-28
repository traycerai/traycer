import { describe, expect, it } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  BASE_STEP_MS,
  commGraphCursorIndex,
  commGraphEventAtFraction,
  commGraphIsShown,
  commGraphMarkerIndexNearFraction,
  commGraphMoveToFraction,
  commGraphPlaybackPace,
  commGraphPlayheadFraction,
  commGraphStep,
  commGraphStepsWith,
  commGraphTrackFraction,
  commGraphTransportMarkers,
  commGraphTransportTrack,
  commGraphWalk,
  MIN_TICK_MS,
  NO_COMM_GRAPH_STEPS,
  type CommGraphHeldRows,
  type CommGraphTransportTrack,
} from "@/lib/comm-graph/comm-graph-transport";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

function event(
  overrides: Partial<CommGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): CommGraphEvent {
  return {
    hostId: "host-a",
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
    ...overrides,
  };
}

const EVENTS: ReadonlyArray<CommGraphEvent> = [
  event({ id: 1, timestamp: 1_000 }),
  event({ id: 2, timestamp: 2_000 }),
  event({ id: 3, timestamp: 3_000 }),
];

/** The track these events actually produce, asserted non-null once. */
function trackFor(
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphTransportTrack {
  const track = commGraphTransportTrack(events);
  if (track === null) throw new Error("expected a track for these events");
  return track;
}

/**
 * The three base rows are a second apart, which is longer than one playback
 * step - so each gap trims to `BASE_STEP_MS` and the three land at 0, 0.5 and
 * 1, exactly where the old wall-clock axis put them. Kept that way on purpose:
 * the cases below that are NOT about trimming should not have to change because
 * the axis did.
 */
const TRACK = trackFor(EVENTS);

describe("commGraphTransportTrack", () => {
  it("measures a gap in the replay time playback will spend crossing it", () => {
    // A second apart is more than one step, so each gap costs exactly one.
    expect(TRACK).toEqual({
      offsets: [0, BASE_STEP_MS, BASE_STEP_MS * 2],
      totalMs: BASE_STEP_MS * 2,
    });
  });

  it("TRIMS an idle gap to one step, whatever the wall clock says", () => {
    // THE FEEDBACK, as arithmetic. Three rows in a burst, an hour of nothing,
    // then three more. On a wall-clock axis the idle is 99.9% of the span and
    // both bursts render as a smear at either end.
    const burstThenIdle = [
      event({ id: 1, timestamp: 0 }),
      event({ id: 2, timestamp: 100 }),
      event({ id: 3, timestamp: 200 }),
      event({ id: 4, timestamp: 3_600_000 }),
      event({ id: 5, timestamp: 3_600_100 }),
      event({ id: 6, timestamp: 3_600_200 }),
    ];
    const track = trackFor(burstThenIdle);

    // The hour costs one step; the four 100ms gaps cost 100ms each.
    expect(track.totalMs).toBe(BASE_STEP_MS + 400);

    // THE IDLE STOPS SCALING, which is the property - not "the idle is small".
    // It still takes 64% of this track, because six rows either side of an
    // hour genuinely IS mostly a wait; what it no longer does is grow. Make
    // the hour a week and the track does not move by a millisecond, where the
    // wall-clock axis would have handed the wait everything there was.
    const week = [...burstThenIdle];
    for (let i = 3; i < week.length; i += 1) {
      week[i] = event({
        ...week[i],
        timestamp: week[i].timestamp + 604_800_000,
      });
    }

    expect(trackFor(week).totalMs).toBe(track.totalMs);
    // Stated as a number so the comparison is not rhetorical: under the axis
    // this replaced, that week would have been all but the whole bar.
    expect(604_800_000 / 604_800_200).toBeGreaterThan(0.999);
  });

  it("renders a SUB-STEP gap proportionally, so a burst still looks like a burst", () => {
    // Trimming is not bucketing: four messages inside a second must still pack
    // tighter than four a second apart, or the axis would have thrown away the
    // density `commGraphTransportMarkers` refuses to throw away.
    const tight = trackFor([
      event({ id: 1, timestamp: 0 }),
      event({ id: 2, timestamp: 10 }),
      event({ id: 3, timestamp: 20 }),
    ]);

    expect(tight.totalMs).toBe(20);
    expect(tight.offsets).toEqual([0, 10, 20]);
  });

  it("is null for an empty log, rather than an invented axis", () => {
    expect(commGraphTransportTrack([])).toBeNull();
  });

  it("stays monotone when rows share an instant", () => {
    const together = trackFor([
      event({ id: 1, timestamp: 1_000 }),
      event({ id: 2, timestamp: 1_000 }),
    ]);

    expect(together).toEqual({ offsets: [0, 0], totalMs: 0 });
  });
});

describe("commGraphTrackFraction", () => {
  it("maps the ends to 0 and 1 and an evenly spaced middle to 0.5", () => {
    expect(commGraphTrackFraction(TRACK, 0)).toBe(0);
    expect(commGraphTrackFraction(TRACK, 1)).toBe(0.5);
    expect(commGraphTrackFraction(TRACK, 2)).toBe(1);
  });

  it("clamps an index outside the log instead of running off the track", () => {
    expect(commGraphTrackFraction(TRACK, -3)).toBe(0);
    expect(commGraphTrackFraction(TRACK, 99)).toBe(1);
  });

  it("puts a zero-length track at the LIVE edge, not the start", () => {
    // Every row shares the newest instant, so they all belong at the right -
    // parking the playhead left while the graph shows the newest state reads as
    // a broken scrubber rather than as a short session.
    expect(commGraphTrackFraction({ offsets: [0, 0], totalMs: 0 }, 0)).toBe(1);
  });
});

describe("commGraphTransportMarkers", () => {
  it("emits one marker per millisecond, standing for the last message in it", () => {
    const crowded = [
      event({ id: 1, timestamp: 1_000 }),
      event({ id: 2, timestamp: 1_000 }),
      event({ id: 3, timestamp: 1_000 }),
      event({ id: 4, timestamp: 3_000 }),
    ];
    expect(
      commGraphTransportMarkers(crowded, trackFor(crowded)).map(
        (marker) => marker.event.id,
      ),
    ).toEqual([3, 4]);
  });

  it("flags a mark whose millisecond holds a notice, and no other", () => {
    const rows = [
      event({ id: 1, timestamp: 1_000, kind: "a2a_notice" }),
      event({ id: 2, timestamp: 1_000 }),
      event({ id: 3, timestamp: 2_000 }),
    ];
    expect(
      commGraphTransportMarkers(rows, trackFor(rows)).map(
        (marker) => marker.hasNotice,
      ),
    ).toEqual([true, false]);
  });

  it("keys markers by host AND row id, because ids are per-host", () => {
    const rows = [
      event({ id: 1, timestamp: 1_000 }),
      event({ id: 1, timestamp: 2_000, hostId: "host-b" }),
    ];
    const markers = commGraphTransportMarkers(rows, trackFor(rows));
    expect(markers.map((marker) => marker.key)).toEqual([
      "host-a:1",
      "host-b:1",
    ]);
  });

  it("keys reused cloud origin sequences by canonical event id", () => {
    const rows = [
      event({
        id: 1,
        eventId: "cloud-before-repair",
        timestamp: 1_000,
      }),
      event({
        id: 1,
        eventId: "cloud-after-repair",
        timestamp: 2_000,
      }),
    ];
    const markers = commGraphTransportMarkers(rows, trackFor(rows));

    expect(markers.map((marker) => marker.key)).toEqual([
      "cloud-before-repair",
      "cloud-after-repair",
    ]);
  });
});

describe("commGraphPlayheadFraction", () => {
  it("pins LIVE to the right edge", () => {
    expect(commGraphPlayheadFraction(EVENTS, null, TRACK)).toBe(1);
  });

  it("places a held cursor on its own ROW, not its own instant", () => {
    expect(
      commGraphPlayheadFraction(
        EVENTS,
        commGraphCursorForEvent(EVENTS[1]),
        TRACK,
      ),
    ).toBe(0.5);
  });

  it("puts the playhead where a trimmed gap actually left the row", () => {
    // The defect this signature change closes: the middle row is an hour after
    // the first and a tenth of a second before the last, so a timestamp-based
    // playhead would sit at 0.99993 - the right-hand edge - while the graph
    // showed the SECOND of three rows.
    const spread = [
      event({ id: 1, timestamp: 0 }),
      event({ id: 2, timestamp: 3_600_000 }),
      event({ id: 3, timestamp: 3_600_100 }),
    ];
    const track = trackFor(spread);

    const fraction = commGraphPlayheadFraction(
      spread,
      commGraphCursorForEvent(spread[1]),
      track,
    );
    expect(fraction).toBeCloseTo(BASE_STEP_MS / (BASE_STEP_MS + 100), 10);
    expect(fraction).toBeLessThan(0.9);
  });

  it("is at the edge when there is no track to place it in", () => {
    expect(commGraphPlayheadFraction(EVENTS, null, null)).toBe(1);
  });
});

describe("commGraphEventAtFraction", () => {
  it("seeks to the LAST row at or before the point", () => {
    // "Show me the graph as of here", not "jump to the nearest thing".
    expect(commGraphEventAtFraction(EVENTS, TRACK, 0.75)?.id).toBe(2);
    expect(commGraphEventAtFraction(EVENTS, TRACK, 0.5)?.id).toBe(2);
    expect(commGraphEventAtFraction(EVENTS, TRACK, 1)?.id).toBe(3);
  });

  it("floors at the first row rather than an empty graph", () => {
    expect(commGraphEventAtFraction(EVENTS, TRACK, 0)?.id).toBe(1);
    expect(commGraphEventAtFraction(EVENTS, TRACK, -5)?.id).toBe(1);
  });

  it("reaches every row of a burst that used to share one pixel", () => {
    // The other half of trimming: a click has to be able to LAND on each of
    // these. On the wall-clock axis all three burst rows sat within 0.006% of
    // the track and no pointer could separate them.
    const burstThenIdle = [
      event({ id: 1, timestamp: 0 }),
      event({ id: 2, timestamp: 100 }),
      event({ id: 3, timestamp: 200 }),
      event({ id: 4, timestamp: 3_600_000 }),
    ];
    const track = trackFor(burstThenIdle);
    const reached = new Set<number>();
    for (let step = 0; step <= 100; step += 1) {
      const found = commGraphEventAtFraction(burstThenIdle, track, step / 100);
      if (found !== null) reached.add(found.id);
    }

    expect([...reached].sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
  });

  it("is null only when there is nothing to seek to", () => {
    expect(commGraphEventAtFraction([], TRACK, 0.5)).toBeNull();
  });
});

describe("commGraphMarkerIndexNearFraction", () => {
  // Drawn at 0, 0.5 and 1 - see `TRACK`.
  const MARKERS = commGraphTransportMarkers(EVENTS, TRACK);
  const REACH = 0.05;

  it("finds the marker the pointer is exactly on", () => {
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0, REACH)).toBe(0);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.5, REACH)).toBe(1);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 1, REACH)).toBe(2);
  });

  it("picks the NEARER of the two neighbours, on either side", () => {
    // Not "the last row at or before", which is the seek's rule: a pointer
    // just left of a tick is on that tick.
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.48, REACH)).toBe(1);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.52, REACH)).toBe(1);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.97, REACH)).toBe(2);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.03, REACH)).toBe(0);
  });

  it("is null between ticks, so empty track shows no label", () => {
    // The control on the two cases above: "always the nearest" would satisfy
    // them and would hang a label on the pointer wherever it went.
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.25, REACH)).toBeNull();
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.44, REACH)).toBeNull();
  });

  it("reaches exactly as far as the tolerance and no farther", () => {
    const quarter = 0.25;
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.75, quarter)).toBe(2);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.7, 0.19)).toBeNull();
  });

  it("gives a pointer exactly between two ticks to the LATER row", () => {
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.25, 0.25)).toBe(1);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 0.75, 0.25)).toBe(2);
  });

  it("is null for an empty log", () => {
    expect(commGraphMarkerIndexNearFraction([], 0.5, REACH)).toBeNull();
  });

  it("finds a single row at the live edge, where it is drawn", () => {
    const one = [event({ id: 1, timestamp: 1_000 })];
    const markers = commGraphTransportMarkers(one, trackFor(one));
    expect(markers[0].fraction).toBe(1);

    expect(commGraphMarkerIndexNearFraction(markers, 0.98, REACH)).toBe(0);
    expect(commGraphMarkerIndexNearFraction(markers, 0, REACH)).toBeNull();
  });

  it("resolves a track whose rows all share one instant", () => {
    // A zero-length track: `offsets / totalMs` is 0 / 0 here, which is why the
    // search runs over the drawn fractions and not the replay offsets.
    const together = [
      event({ id: 1, timestamp: 1_000 }),
      event({ id: 2, timestamp: 1_000 }),
      event({ id: 3, timestamp: 1_000 }),
    ];
    const markers = commGraphTransportMarkers(together, trackFor(together));
    expect(markers.map((marker) => marker.fraction)).toEqual([1]);

    expect(commGraphMarkerIndexNearFraction(markers, 0.99, REACH)).toBe(0);
    expect(commGraphMarkerIndexNearFraction(markers, 0.5, REACH)).toBeNull();
  });

  it("clamps nothing: a pointer past either end still resolves by distance", () => {
    expect(commGraphMarkerIndexNearFraction(MARKERS, -0.02, REACH)).toBe(0);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 1.02, REACH)).toBe(2);
    expect(commGraphMarkerIndexNearFraction(MARKERS, 1.5, REACH)).toBeNull();
  });
});

describe("commGraphPlaybackPace", () => {
  it("shortens the tick and advances one row while there is room to", () => {
    expect(commGraphPlaybackPace(1)).toEqual({
      tickMs: BASE_STEP_MS,
      rowsPerTick: 1,
    });
    expect(commGraphPlaybackPace(0.5)).toEqual({
      tickMs: BASE_STEP_MS * 2,
      rowsPerTick: 1,
    });
    expect(commGraphPlaybackPace(4)).toEqual({
      tickMs: BASE_STEP_MS / 4,
      rowsPerTick: 1,
    });
  });

  it("buys ROWS rather than a shorter tick past the renderer's floor", () => {
    // The point of the three new rungs: 16x has to actually be four times 4x,
    // and a 44ms timer would not have delivered that.
    const fast = commGraphPlaybackPace(16);
    expect(fast.rowsPerTick).toBeGreaterThan(1);
    expect(fast.tickMs).toBeGreaterThan(BASE_STEP_MS / 16);
    expect(fast.tickMs / fast.rowsPerTick).toBeCloseTo(BASE_STEP_MS / 16, 10);
  });

  it("gets strictly faster per row at every rung of the ladder", () => {
    // The guarantee a cycling control owes its user: pressing it never makes
    // the replay slower. A floor applied without the rows-per-tick half would
    // have flattened the top of the ladder instead.
    const perRow = [0.5, 1, 2, 4, 8, 16].map((speed) => {
      const at = commGraphPlaybackPace(speed);
      return at.tickMs / at.rowsPerTick;
    });
    for (let i = 1; i < perRow.length; i += 1) {
      expect(perRow[i]).toBeLessThan(perRow[i - 1]);
    }
  });

  it("never schedules a tick shorter than the floor it documents", () => {
    // AGAINST THE FLOOR ITSELF, not a round number under it. `> 50` was true
    // of the 87.5ms tick that rounding produced at 16x and at 32x, so it read
    // as pinning this and pinned only that the arithmetic had not collapsed.
    for (const speed of [8, 16, 32, 64, 1_000]) {
      expect(commGraphPlaybackPace(speed).tickMs).toBeGreaterThanOrEqual(
        MIN_TICK_MS,
      );
    }
  });

  it("charges the floor no more than one row of slack", () => {
    // The control on the line above: `rowsPerTick = Infinity` would satisfy it
    // and stall playback. Ceiling overshoots by less than one row's worth.
    for (const speed of [16, 32, 64, 1_000]) {
      const at = commGraphPlaybackPace(speed);
      expect(at.tickMs - at.tickMs / at.rowsPerTick).toBeLessThan(MIN_TICK_MS);
    }
  });
});

/** `events` held with nothing beyond either end, unless `ends` says so. */
function held(
  events: ReadonlyArray<CommGraphEvent>,
  ends: Omit<Partial<CommGraphHeldRows>, "events">,
): CommGraphHeldRows {
  return { events, older: "end", newer: "end", opened: true, ...ends };
}

describe("commGraphMoveToFraction", () => {
  it("means live at the right end where nothing newer exists", () => {
    expect(commGraphMoveToFraction(held(EVENTS, {}), TRACK, 1)).toEqual({
      to: null,
    });
  });

  it("means the last held message at the right end where more exist", () => {
    expect(
      commGraphMoveToFraction(held(EVENTS, { newer: "more" }), TRACK, 1),
    ).toEqual({ to: commGraphCursorForEvent(EVENTS[2]) });
  });

  it("means the last held message at the right end of a feed not opened yet", () => {
    expect(
      commGraphMoveToFraction(held(EVENTS, { opened: false }), TRACK, 1),
    ).toEqual({ to: commGraphCursorForEvent(EVENTS[2]) });
  });

  it("means the outermost mark at the left end, older messages or not", () => {
    expect(
      commGraphMoveToFraction(held(EVENTS, { older: "more" }), TRACK, 0),
    ).toEqual({ to: commGraphCursorForEvent(EVENTS[0]) });
  });

  it.each([
    { messages: "one message", ids: [1] },
    { messages: "several of one millisecond", ids: [1, 2, 3] },
  ])("means live at the right edge alone, with $messages", ({ ids }) => {
    const rows = ids.map((id) => event({ id, timestamp: 1_000 }));
    const track = trackFor(rows);
    const newest = commGraphCursorForEvent(rows[rows.length - 1]);

    expect(commGraphMoveToFraction(held(rows, {}), track, 1)).toEqual({
      to: null,
    });
    for (const fraction of [0, 0.5, 0.999]) {
      expect(commGraphMoveToFraction(held(rows, {}), track, fraction)).toEqual({
        to: newest,
      });
    }
  });

  it("leads nowhere with nothing held", () => {
    expect(commGraphMoveToFraction(held([], {}), TRACK, 0.5)).toBeNull();
  });
});

describe("commGraphStep", () => {
  // One millisecond, told apart by id alone, which is compared as text.
  const BURST = ["m-1", "m-10", "m-2"].map((eventId, index) =>
    event({ id: index + 1, eventId, timestamp: 1_000 }),
  );

  function at(row: CommGraphEvent) {
    return commGraphCursorForEvent(row);
  }

  it("goes one row at a time through the messages of one millisecond", () => {
    const rows = held(BURST, {});
    expect(commGraphStep(rows, at(BURST[0]), 1)).toEqual({ to: at(BURST[1]) });
    expect(commGraphStep(rows, at(BURST[1]), 1)).toEqual({ to: at(BURST[2]) });
    expect(commGraphStep(rows, at(BURST[2]), -1)).toEqual({ to: at(BURST[1]) });
    expect(commGraphStep(rows, at(BURST[1]), -1)).toEqual({ to: at(BURST[0]) });
  });

  it("treats live as a place after the newest message", () => {
    const rows = held(EVENTS, {});
    expect(commGraphStep(rows, null, -1)).toEqual({ to: at(EVENTS[2]) });
    expect(commGraphStep(rows, at(EVENTS[1]), 1)).toEqual({
      to: at(EVENTS[2]),
    });
    expect(commGraphStep(rows, at(EVENTS[2]), 1)).toEqual({ to: null });
    expect(commGraphStep(rows, null, 1)).toEqual({ to: null });
  });

  it("waits for a missing position until the whole snapshot catches up", () => {
    const kept = [EVENTS[0], EVENTS[2]];
    const from = at(EVENTS[1]);
    expect(
      commGraphStep(
        held(kept, { wholeSnapshot: { isWhole: true, isComplete: false } }),
        from,
        1,
      ),
    ).toBe("unheld");
    expect(
      commGraphStep(
        held(kept, { wholeSnapshot: { isWhole: true, isComplete: true } }),
        from,
        1,
      ),
    ).toEqual({ to: at(EVENTS[2]) });
  });

  it("waits at the last message until the snapshot reaches the end", () => {
    const from = at(EVENTS[2]);
    expect(
      commGraphStep(
        held(EVENTS, { wholeSnapshot: { isWhole: false, isComplete: false } }),
        from,
        1,
      ),
    ).toBe("unheld");
    expect(
      commGraphStep(
        held(EVENTS, { wholeSnapshot: { isWhole: true, isComplete: false } }),
        from,
        1,
      ),
    ).toEqual({ to: null });
  });

  it("does not move past an end with more messages", () => {
    expect(
      commGraphStep(held(EVENTS, { newer: "more" }), at(EVENTS[2]), 1),
    ).toBe("unheld");
    expect(
      commGraphStep(held(EVENTS, { older: "more" }), at(EVENTS[0]), -1),
    ).toBe("unheld");
    expect(commGraphStep(held(EVENTS, {}), at(EVENTS[0]), -1)).toBe("end");
  });

  it.each([
    {
      deleted: 0,
      back: null,
      on: 0,
    },
    { deleted: 1, back: 0, on: 1 },
  ])(
    "steps from deleted row $deleted onto the rows it stood between",
    ({ deleted, back, on }) => {
      const kept = EVENTS.filter((_row, index) => index !== deleted);
      const from = at(EVENTS[deleted]);

      expect(commGraphStep(held(kept, {}), from, 1)).toEqual({
        to: at(kept[on]),
      });
      expect(commGraphStep(held(kept, {}), from, -1)).toEqual(
        back === null ? "end" : { to: at(kept[back]) },
      );
    },
  );

  it.each([
    { where: "after", timestamp: 9_000, ends: { newer: "more" as const } },
    { where: "before", timestamp: 500, ends: { older: "more" as const } },
  ])(
    "does not move from a place $where the held messages with others between",
    ({ timestamp, ends }) => {
      const from = at(event({ id: 9, timestamp }));
      expect(commGraphStep(held(EVENTS, ends), from, 1)).toBe("unheld");
      expect(commGraphStep(held(EVENTS, ends), from, -1)).toBe("unheld");
    },
  );

  it("does not step back from live while newer messages are not held", () => {
    expect(commGraphStep(held(EVENTS, { newer: "more" }), null, -1)).toBe(
      "unheld",
    );
  });

  it("counts the first position as the first message once the start is held", () => {
    expect(
      commGraphStep(held(EVENTS, {}), COMM_GRAPH_FIRST_POSITION, 1),
    ).toEqual({ to: at(EVENTS[1]) });
    expect(
      commGraphStep(
        held(EVENTS, { older: "more" }),
        COMM_GRAPH_FIRST_POSITION,
        1,
      ),
    ).toBe("unheld");
    expect(
      commGraphStep(
        held(EVENTS, { opened: false }),
        COMM_GRAPH_FIRST_POSITION,
        1,
      ),
    ).toBe("unheld");
  });
});

describe("commGraphIsShown", () => {
  it("has a whole feed at the position asked for while messages are loading, and no other feed", () => {
    const position = commGraphCursorForEvent(EVENTS[1]);
    const loading = heldFeedOf({ events: EVENTS, position, state: "loading" });
    expect(commGraphIsShown(loading, position)).toBe(false);

    const whole = {
      ...loading,
      wholeSnapshot: { isComplete: false, isWhole: false },
    };
    expect(commGraphIsShown(whole, position)).toBe(true);
    expect(commGraphIsShown(whole, null)).toBe(false);
  });
});

describe("commGraphStepsWith", () => {
  it("adds up presses one way and keeps opposite ones apart", () => {
    const presses = [-1, -1, 1, 1, -1] as const;

    expect(presses.reduce(commGraphStepsWith, NO_COMM_GRAPH_STEPS)).toEqual([
      -2, 2, -1,
    ]);
  });
});

describe("commGraphWalk", () => {
  function at(index: number) {
    return commGraphCursorForEvent(EVENTS[index]);
  }

  it.each([
    { walk: "several steps on", from: at(0), steps: [2], to: at(2) },
    {
      walk: "several steps back from live",
      from: null,
      steps: [-2],
      to: at(1),
    },
    { walk: "on past live", from: at(1), steps: [5], to: null },
    {
      walk: "back past the first message",
      from: at(1),
      steps: [-5],
      to: at(0),
    },
    {
      walk: "past the first message and on",
      from: at(0),
      steps: [-1, 1],
      to: at(1),
    },
    { walk: "past live and back", from: at(1), steps: [5, -1], to: at(2) },
  ])("takes $walk, leaving none waiting", ({ from, steps, to }) => {
    expect(commGraphWalk(held(EVENTS, {}), from, steps)).toEqual({
      to,
      waiting: [],
    });
  });

  it.each([
    { ends: { newer: "more" as const }, steps: [3], to: at(2), waiting: [2] },
    { ends: { older: "more" as const }, steps: [-3], to: at(0), waiting: [-2] },
    {
      ends: { older: "more" as const },
      steps: [-2, 1],
      to: at(0),
      waiting: [-1, 1],
    },
  ])(
    "takes what it can of $steps and leaves $waiting waiting",
    ({ ends, steps, to, waiting }) => {
      expect(commGraphWalk(held(EVENTS, ends), at(1), steps)).toEqual({
        to,
        waiting,
      });
    },
  );
});

describe("commGraphCursorIndex", () => {
  it("reports LIVE as the last index, not a sentinel", () => {
    expect(commGraphCursorIndex(EVENTS, null)).toBe(2);
  });

  it("finds the row a cursor names", () => {
    expect(
      commGraphCursorIndex(EVENTS, commGraphCursorForEvent(EVENTS[0])),
    ).toBe(0);
    expect(
      commGraphCursorIndex(EVENTS, commGraphCursorForEvent(EVENTS[1])),
    ).toBe(1);
  });

  it("resolves a cursor naming an absent row to the as-of row", () => {
    // Matches the as-of projection rather than reporting "not found".
    expect(
      commGraphCursorIndex(EVENTS, {
        timestamp: 2_500,
        hostId: "host-a",
        id: 99,
      }),
    ).toBe(1);
  });

  it("puts a position before every row on the first", () => {
    expect(
      commGraphCursorIndex(EVENTS, {
        timestamp: 0,
        hostId: "host-a",
        id: 0,
      }),
    ).toBe(0);
  });

  it("is -1 only for an empty log", () => {
    expect(commGraphCursorIndex([], null)).toBe(-1);
  });
});
