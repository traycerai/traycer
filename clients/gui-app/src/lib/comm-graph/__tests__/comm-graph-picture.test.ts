import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCommGraphPicture } from "@/lib/comm-graph/__tests__/picture-hook";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphArchivedAsOf,
  commGraphNamedAgentIds,
  commGraphPictureBounds,
  commGraphShownAgentIds,
  type CommGraphPictureBounds,
} from "@/lib/comm-graph/comm-graph-picture";
import {
  commGraphCreationCursorByAgentId,
  commGraphCursorForEvent,
  commGraphEventKey,
  commGraphRowsAround,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import type {
  CommGraphAgentNode,
  CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  PEER_X_EITHER_WAY,
  peerCollision,
} from "@/lib/comm-graph/__tests__/peer-collision-fixture";

/** A message `from` sent `to`, whose id ends in the random part `part`. */
function row(
  index: number,
  part: string,
  overrides: Partial<CommGraphEvent>,
): CommGraphEvent {
  return {
    eventId: `row-${String(index)}-${part}`,
    hostId: "host-a",
    id: index,
    timestamp: index,
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: null,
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

/** No row of these cases is between two tasks. */
const NO_FOREIGN_END: CommGraphForeignEndOf = () => null;

const HIGH = "ffffffffffff";
const LOW = "000000000000";

/** `length` rows with one random part, except those `lowAt` names. */
function rowsWithLow(
  length: number,
  lowAt: ReadonlyArray<number>,
): CommGraphEvent[] {
  return Array.from({ length }, (_unused, index) =>
    row(index, lowAt.includes(index) ? LOW : HIGH, {}),
  );
}

/** Uniform in [0, 1), the same run of numbers for the same seed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function randomRows(length: number, seed: number): CommGraphEvent[] {
  const random = seeded(seed);
  const half = () =>
    Math.floor(random() * 0x1000000)
      .toString(16)
      .padStart(6, "0");
  return Array.from({ length }, (_unused, index) =>
    row(index, `${half()}${half()}`, {}),
  );
}

/** The bounds of the picture at the message at `index`. */
function boundsAt(events: ReadonlyArray<CommGraphEvent>, index: number) {
  return commGraphPictureBounds(
    events,
    commGraphRowsAround(events, commGraphCursorForEvent(events[index])),
  );
}

describe("commGraphPictureBounds", () => {
  it("has none without a message", () => {
    expect(commGraphPictureBounds([], { before: 0, after: 0 })).toBeNull();
  });

  it.each([
    { index: 9, bounds: { start: 0, end: 9 } },
    { index: 3, bounds: { start: 0, end: 9 } },
  ])(
    "draws from the first of few messages to the newest, at row $index",
    ({ index, bounds }) => {
      expect(boundsAt(rowsWithLow(10, [5]), index)).toEqual(bounds);
    },
  );

  it.each([
    { index: 1_998, start: 0 },
    { index: 1_999, start: 100 },
  ])(
    "picks its START from the oldest band once 2,000 are up to row $index",
    ({ index, start }) => {
      expect(boundsAt(rowsWithLow(2_000, [100]), index)).toMatchObject({
        start,
      });
    },
  );

  it.each([
    { where: "before the band", lowAt: 0, start: 1 },
    { where: "the band's last", lowAt: 250, start: 250 },
    { where: "after the band", lowAt: 251, start: 1 },
  ])(
    "takes the START of 2,001 messages from its band, the lowest $where",
    ({ lowAt, start }) => {
      expect(boundsAt(rowsWithLow(2_001, [lowAt]), 2_000)).toEqual({
        start,
        end: 2_000,
      });
    },
  );

  it.each([
    { following: 249, length: 260, end: 259 },
    { following: 250, length: 261, end: 110 },
    { following: 300, length: 311, end: 110 },
  ])(
    "ends on the newest until $following messages follow",
    ({ length, end }) => {
      expect(boundsAt(rowsWithLow(length, [110]), 10)).toMatchObject({ end });
    },
  );

  it("picks an END no further than 250 messages on", () => {
    expect(boundsAt(rowsWithLow(400, [261]), 10)).toMatchObject({
      end: 11,
    });
    expect(boundsAt(rowsWithLow(400, [260]), 10)).toMatchObject({
      end: 260,
    });
  });

  it("takes the first of two messages with the same random part", () => {
    expect(
      boundsAt(rowsWithLow(3_000, [700, 710, 2_100, 2_110]), 2_000),
    ).toEqual({ start: 1, end: 2_100 });
    expect(boundsAt(rowsWithLow(3_000, [100, 110]), 2_050)).toMatchObject({
      start: 100,
    });
  });

  it("reads a row without a cloud id by its host and number", () => {
    const events = rowsWithLow(2_001, []).map((event) => ({
      ...event,
      eventId: undefined,
      id: event.id === 7 ? 0 : event.id + 1_000_000,
    }));

    expect(boundsAt(events, 2_000)).toMatchObject({ start: 7 });
  });

  it("keeps its START where the position's own message was deleted", () => {
    const all = rowsWithLow(2_750, [350]);
    // 1,999 rows before the deleted one, then 2,249 once a page of 250 older
    // ones is added: the band moves off the first row and keeps the same pick.
    const deleted = all[2_249];
    const kept = all.filter((event) => event !== deleted);
    const startOf = (events: ReadonlyArray<CommGraphEvent>) => {
      const around = commGraphRowsAround(
        events,
        commGraphCursorForEvent(deleted),
      );
      const bounds = commGraphPictureBounds(events, around);
      if (bounds === null) throw new Error("expected bounds");
      return events[bounds.start];
    };

    expect(startOf(kept.slice(250))).toBe(all[350]);
    expect(startOf(kept)).toBe(all[350]);
  });

  it("moves its bounds rarely and never back as the position goes on", () => {
    const events = randomRows(6_000, 7);
    const bounds: CommGraphPictureBounds[] = [];
    for (let index = 0; index < events.length; index += 1) {
      const at = boundsAt(events, index);
      if (at === null) throw new Error("expected bounds");
      bounds.push(at);
    }

    const steps = bounds.slice(1).map((at, index) => ({
      startMoved: at.start - bounds[index].start,
      endMoved: at.end - bounds[index].end,
    }));
    expect(steps.filter((step) => step.startMoved < 0)).toEqual([]);
    expect(steps.filter((step) => step.endMoved < 0)).toEqual([]);
    expect(steps.filter((step) => step.startMoved > 0)).toHaveLength(30);
    expect(steps.filter((step) => step.endMoved > 0)).toHaveLength(44);

    const sizes = bounds.map((at, index) => index - at.start + 1);
    expect(Math.max(...sizes)).toBe(2_000);
    expect(Math.min(...sizes.slice(1_999))).toBeGreaterThanOrEqual(1_751);
  });
});

describe("commGraphNamedAgentIds", () => {
  it("names both ends, and nobody for an end a row lacks", () => {
    const named = commGraphNamedAgentIds(
      [
        row(1, HIGH, { senderAgentId: "a", receiverAgentId: null }),
        row(2, HIGH, { senderAgentId: null, receiverAgentId: "c" }),
      ],
      NO_FOREIGN_END,
    );

    expect([...named]).toEqual(["a", "c"]);
  });
});

describe("commGraphShownAgentIds", () => {
  const AGENTS = [
    { id: "bot", createdAt: 10 },
    { id: "thread", createdAt: 10 },
    { id: "later-thread", createdAt: 500 },
    { id: "sender-worker", createdAt: 10 },
    { id: "receiver-worker", createdAt: 10 },
    { id: "silent-worker", createdAt: 10 },
    { id: "ahead-worker", createdAt: 10 },
  ];
  const WORKERS = new Set([
    "sender-worker",
    "receiver-worker",
    "silent-worker",
    "ahead-worker",
  ]);
  const DRAWN = [
    row(1, HIGH, {
      senderAgentId: "sender-worker",
      receiverAgentId: "receiver-worker",
    }),
  ];
  /** The position of a message sent at `timestamp`. */
  function at(timestamp: number) {
    return commGraphCursorForEvent(row(0, HIGH, { timestamp }));
  }

  function shown(
    drawn: ReadonlyArray<CommGraphEvent>,
    created: ReadonlyArray<CommGraphEvent>,
    position: CommGraphTimeCursor | null,
  ): ReadonlyArray<string> {
    return [
      ...commGraphShownAgentIds({
        agents: AGENTS,
        namedOnlyIds: WORKERS,
        drawn,
        foreignEndOf: NO_FOREIGN_END,
        position,
        creationCursorByAgentId: commGraphCreationCursorByAgentId(
          created,
          NO_FOREIGN_END,
        ),
      }),
    ];
  }

  it("shows a worker only while a drawn message names it, and a silent bot or thread from its creation", () => {
    expect(shown(DRAWN, [], at(100))).toEqual([
      "bot",
      "thread",
      "sender-worker",
      "receiver-worker",
    ]);
  });

  it("shows every bot and thread while live, and still no unnamed worker", () => {
    expect(shown(DRAWN, [], null)).toEqual([
      "bot",
      "thread",
      "later-thread",
      "sender-worker",
      "receiver-worker",
    ]);
  });

  /** `bot` creating `receiverAgentId` at `timestamp`. */
  function creationOf(receiverAgentId: string, timestamp: number) {
    return row(1, HIGH, {
      kind: "agent_created",
      timestamp,
      senderAgentId: "bot",
      receiverAgentId,
    });
  }

  it("holds back a thread until its creating message, though its record is older", () => {
    const creation = creationOf("thread", 200);

    expect(shown([], [creation], at(100))).not.toContain("thread");
    expect(shown([], [creation], at(300))).toContain("thread");
  });

  it("shows a thread from its creating message on, though its record is newer", () => {
    const creation = creationOf("later-thread", 50);

    expect(shown([], [creation], at(100))).toContain("later-thread");
    expect(shown([], [creation], at(20))).not.toContain("later-thread");
  });

  it("shows a thread a drawn message names at an earlier time than its creating message", () => {
    // Two computers whose clocks disagree.
    const creation = creationOf("later-thread", 200);
    const message = row(2, HIGH, {
      timestamp: 50,
      senderAgentId: "later-thread",
      receiverAgentId: "bot",
    });

    expect(shown([message], [creation], at(100))).toContain("later-thread");
    expect(shown([], [creation], at(100))).not.toContain("later-thread");
  });

  it("shows a thread held on its creating message itself", () => {
    const creation = creationOf("later-thread", 50);

    expect(shown([], [creation], commGraphCursorForEvent(creation))).toContain(
      "later-thread",
    );
  });

  it("shows a thread at the very time of its record", () => {
    expect(shown([], [], at(500))).toContain("later-thread");
    expect(shown([], [], at(499))).not.toContain("later-thread");
  });
});

describe("commGraphArchivedAsOf", () => {
  it.each([
    {
      when: "with no archive time, held",
      archivedAt: null,
      at: 100,
      is: false,
    },
    {
      when: "with no archive time, live",
      archivedAt: null,
      at: null,
      is: false,
    },
    { when: "before it was archived", archivedAt: 100, at: 99, is: false },
    { when: "at the very moment", archivedAt: 100, at: 100, is: true },
    { when: "after it", archivedAt: 100, at: 101, is: true },
    { when: "live", archivedAt: 100, at: null, is: true },
  ])("says $is $when", ({ archivedAt, at, is }) => {
    expect(commGraphArchivedAsOf(archivedAt, at)).toBe(is);
  });
});

function botNode(id: string, createdAt: number): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name: id,
    hostId: "host-a",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt,
  };
}

describe("useCommGraphTimelineProjection", () => {
  const EPIC = "epic-picture-newest";
  const EVENTS = [
    row(1, HIGH, { timestamp: 1_000 }),
    row(2, HIGH, { timestamp: 2_000 }),
  ];

  // Nobody names either of the silent ones. `made-since` is newer than the
  // newest message.
  const AGENTS = {
    nodes: [
      botNode("a", 1),
      botNode("b", 1),
      botNode("silent-bot", 2_000),
      botNode("made-since", 2_001),
      botNode("silent-worker", 1),
    ],
    namedOnlyIds: new Set(["silent-worker"]),
    foreignEndOf: NO_FOREIGN_END,
  };

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  function project(
    held: CommGraphHeldFeed,
    agents: Parameters<typeof useCommGraphPicture>[2],
  ) {
    return renderHook(() => useCommGraphPicture(EPIC, held, agents)).result
      .current;
  }

  it.each([
    {
      where: "live",
      position: null,
      shown: ["a", "b", "silent-bot", "made-since"],
    },
    {
      where: "held on the newest",
      position: EVENTS[1],
      shown: ["a", "b", "silent-bot"],
    },
    { where: "held before it", position: EVENTS[0], shown: ["a", "b"] },
  ])("shows these agents, $where", ({ position, shown }) => {
    const held = heldFeedOf({
      events: EVENTS,
      position: position === null ? null : commGraphCursorForEvent(position),
    });

    expect([...project(held, AGENTS).visibleAgentIds]).toEqual(shown);
  });

  it("draws nothing of the rows after a position whose message was deleted", () => {
    const [deleted, ...rest] = [1, 2, 3].map((index) =>
      row(index, HIGH, {
        senderAgentId: `sender-${String(index)}`,
        receiverAgentId: "a",
      }),
    );
    const senders = ["sender-2", "sender-3"];
    useCommGraphTimelineStore.getState().setPlaying(EPIC, true);
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(deleted));

    const projected = project(
      heldFeedOf({
        events: rest,
        position: commGraphCursorForEvent(deleted),
      }),
      {
        nodes: senders.map((id) => botNode(id, 5_000)),
        namedOnlyIds: new Set(senders),
        foreignEndOf: NO_FOREIGN_END,
      },
    );

    expect(projected.drawnEvents).toEqual([]);
    expect(projected.asOfEvents).toEqual([]);
    expect(projected.pulse).toBeNull();
    expect([...projected.visibleAgentIds]).toEqual([]);
    // Both still have the places their messages give them.
    expect(projected.placedEvents).toEqual(rest);
    expect(projected.placedAgents.map(({ id }) => id)).toEqual(senders);
  });

  it("draws at the held position, wherever the store's cursor is", () => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(EVENTS[1]));
    const held = heldFeedOf({
      events: EVENTS,
      position: commGraphCursorForEvent(EVENTS[0]),
    });

    expect(project(held, AGENTS).asOfEvents).toEqual([EVENTS[0]]);
  });

  it("lights the held row while playing, and nothing while play waits", () => {
    const store = useCommGraphTimelineStore.getState();
    store.setPlaying(EPIC, true);
    store.setCursor(EPIC, commGraphCursorForEvent(EVENTS[1]));
    const ready = heldFeedOf({
      events: EVENTS,
      position: commGraphCursorForEvent(EVENTS[1]),
    });
    const view = renderHook((held) => useCommGraphPicture(EPIC, held, AGENTS), {
      initialProps: ready,
    });
    const lit = view.result.current.pulse;
    expect(lit).toMatchObject({ kind: "edge" });

    view.rerender({ ...ready, state: "loading" });
    expect(view.result.current.pulse).toBeNull();

    view.rerender(ready);
    expect(view.result.current.pulse).toEqual(lit);

    // Asked for another position, which this ready feed has yet to draw.
    act(() =>
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, commGraphCursorForEvent(EVENTS[0])),
    );
    expect(view.result.current.pulse).toBeNull();
  });

  it("lights no arrival while Play from live waits for the first page", () => {
    vi.useFakeTimers();
    const store = useCommGraphTimelineStore.getState();
    const arrived = heldFeedOf({
      events: EVENTS,
      lastArrival: EVENTS[1],
      older: "more",
      state: "loading",
    });
    const view = renderHook(() => useCommGraphPicture(EPIC, arrived, AGENTS));
    // A live graph that nobody plays shows it, whatever it is still reading.
    expect(view.result.current.pulse).toMatchObject({ kind: "edge" });
    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1]),
    );

    act(() => {
      store.setCursor(EPIC, COMM_GRAPH_FIRST_POSITION);
      store.setPlaying(EPIC, true);
    });

    expect(view.result.current.pulse).toBeNull();
    expect(view.result.current.pulseEventKey).toBeNull();
  });

  it("lights the last held message only once the next one is held", () => {
    const store = useCommGraphTimelineStore.getState();
    const position = commGraphCursorForEvent(EVENTS[1]);
    store.setPlaying(EPIC, true);
    store.setCursor(EPIC, position);
    const waiting = heldFeedOf({ events: EVENTS, newer: "more", position });
    const view = renderHook((held) => useCommGraphPicture(EPIC, held, AGENTS), {
      initialProps: waiting,
    });
    expect(view.result.current.pulse).toBeNull();
    expect(view.result.current.pulseEventKey).toBeNull();

    view.rerender({
      ...waiting,
      events: [...EVENTS, row(3, HIGH, { timestamp: 3_000 })],
    });

    expect(view.result.current.pulse).toMatchObject({ kind: "edge" });
    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1]),
    );
  });

  describe("creating messages", () => {
    /** `a` creating `receiverAgentId` in row `index`. */
    function creation(index: number, receiverAgentId: string, part: string) {
      return row(index, part, { kind: "agent_created", receiverAgentId });
    }

    // Rows 600 and 2,600 have the low random parts: at the position of row
    // 2,500 they are the picture's START and END.
    const LONG = rowsWithLow(3_000, [600, 2_600]);
    LONG[100] = creation(100, "before-start", HIGH);
    LONG[2_550] = creation(2_550, "after-position", HIGH);
    LONG[2_600] = creation(2_600, "at-end", LOW);
    LONG[2_601] = creation(2_601, "past-end", HIGH);
    // Chats that no message drawn names, so only their record and their
    // creating message can say whether they are there.
    const chats = {
      nodes: [
        // Its record says after the position, and its creating message, which
        // says before, is not read: it is left out.
        botNode("before-start", 5_000),
        // Its record says long before, and the creating message after the
        // position outweighs that: left out.
        botNode("after-position", 1),
        // The same on the last row that is read: left out.
        botNode("at-end", 1),
        // Its creating message is not read, so its record counts: shown.
        botNode("past-end", 1),
        // The record alone does show a chat.
        botNode("no-creating-message", 1),
      ],
      namedOnlyIds: new Set<string>(),
      foreignEndOf: NO_FOREIGN_END,
    };

    it.each([
      { range: "reaching far back", events: LONG },
      {
        range: "beginning shortly before the picture",
        events: LONG.slice(400),
      },
    ])(
      "count from the picture's START to its END, with a range $range",
      ({ events }) => {
        const index = events.indexOf(LONG[2_500]);
        const bounds = boundsAt(events, index);
        if (bounds === null) throw new Error("expected bounds");
        expect(events[bounds.start]).toBe(LONG[600]);
        expect(events[bounds.end]).toBe(LONG[2_600]);

        const held = heldFeedOf({
          events,
          position: commGraphCursorForEvent(events[index]),
        });

        expect([...project(held, chats).visibleAgentIds]).toEqual([
          "past-end",
          "no-creating-message",
        ]);
      },
    );
  });

  it("tells who is there as of the position's own time, once its row is gone", () => {
    const held = heldFeedOf({
      events: EVENTS,
      position: { timestamp: 1_500, hostId: "host-a", id: 99 },
    });

    const projected = project(held, {
      nodes: [
        botNode("a", 1),
        botNode("b", 1),
        botNode("made-before", 1_200),
        botNode("made-after", 1_600),
      ],
      namedOnlyIds: new Set<string>(),
      foreignEndOf: NO_FOREIGN_END,
    });

    expect([...projected.visibleAgentIds]).toEqual(["a", "b", "made-before"]);
  });
});

describe("a message with another task's agent of a local agent's id", () => {
  it.each(PEER_X_EITHER_WAY)(
    "names and shows the local B alone, $way",
    ({ foreign }) => {
      const { message, foreignEndOf } = peerCollision(foreign);
      const drawn = [message({ id: 1 })];

      expect([...commGraphNamedAgentIds(drawn, foreignEndOf)]).toEqual(["B"]);
      expect([
        ...commGraphShownAgentIds({
          agents: [
            { id: "X", createdAt: 0 },
            { id: "B", createdAt: 0 },
          ],
          namedOnlyIds: new Set(["X", "B"]),
          drawn,
          foreignEndOf,
          position: null,
          creationCursorByAgentId: new Map(),
        }),
      ]).toEqual(["B"]);
    },
  );
});
