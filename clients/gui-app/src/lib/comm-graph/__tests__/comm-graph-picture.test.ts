import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCommGraphTimelineProjection } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphArchivedAsOf,
  commGraphNamedAgentIds,
  commGraphPictureBounds,
  commGraphShownSince,
  type CommGraphPictureBounds,
} from "@/lib/comm-graph/comm-graph-picture";
import {
  commGraphCreationCursorByAgentId,
  commGraphCursorForEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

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

describe("commGraphPictureBounds", () => {
  it("has none without a message", () => {
    expect(commGraphPictureBounds([], -1)).toBeNull();
  });

  it.each([
    { index: 9, bounds: { start: 0, end: 9 } },
    { index: 3, bounds: { start: 0, end: 9 } },
  ])(
    "draws from the first of few messages to the newest, at row $index",
    ({ index, bounds }) => {
      expect(commGraphPictureBounds(rowsWithLow(10, [5]), index)).toEqual(
        bounds,
      );
    },
  );

  it.each([
    { index: 1_998, start: 0 },
    { index: 1_999, start: 100 },
  ])(
    "picks its START from the oldest band once 2,000 are up to row $index",
    ({ index, start }) => {
      expect(
        commGraphPictureBounds(rowsWithLow(2_000, [100]), index),
      ).toMatchObject({ start });
    },
  );

  it.each([
    { where: "before the band", lowAt: 0, start: 1 },
    { where: "the band's last", lowAt: 250, start: 250 },
    { where: "after the band", lowAt: 251, start: 1 },
  ])(
    "takes the START of 2,001 messages from its band, the lowest $where",
    ({ lowAt, start }) => {
      expect(
        commGraphPictureBounds(rowsWithLow(2_001, [lowAt]), 2_000),
      ).toEqual({ start, end: 2_000 });
    },
  );

  it.each([
    { following: 249, length: 260, end: 259 },
    { following: 250, length: 261, end: 110 },
    { following: 300, length: 311, end: 110 },
  ])(
    "ends on the newest until $following messages follow",
    ({ length, end }) => {
      expect(
        commGraphPictureBounds(rowsWithLow(length, [110]), 10),
      ).toMatchObject({ end });
    },
  );

  it("picks an END no further than 250 messages on", () => {
    expect(commGraphPictureBounds(rowsWithLow(400, [261]), 10)).toMatchObject({
      end: 11,
    });
    expect(commGraphPictureBounds(rowsWithLow(400, [260]), 10)).toMatchObject({
      end: 260,
    });
  });

  it("takes the first of two messages with the same random part", () => {
    expect(
      commGraphPictureBounds(
        rowsWithLow(3_000, [700, 710, 2_100, 2_110]),
        2_000,
      ),
    ).toEqual({ start: 1, end: 2_100 });
    expect(
      commGraphPictureBounds(rowsWithLow(3_000, [100, 110]), 2_050),
    ).toMatchObject({ start: 100 });
  });

  it("reads a row without a cloud id by its host and number", () => {
    const events = rowsWithLow(2_001, []).map((event) => ({
      ...event,
      eventId: undefined,
      id: event.id === 7 ? 0 : event.id + 1_000_000,
    }));

    expect(commGraphPictureBounds(events, 2_000)).toMatchObject({ start: 7 });
  });

  it("moves its bounds rarely and never back as the position goes on", () => {
    const events = randomRows(6_000, 7);
    const bounds: CommGraphPictureBounds[] = [];
    for (let index = 0; index < events.length; index += 1) {
      const at = commGraphPictureBounds(events, index);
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
    const named = commGraphNamedAgentIds([
      row(1, HIGH, { senderAgentId: "a", receiverAgentId: null }),
      row(2, HIGH, { senderAgentId: null, receiverAgentId: "c" }),
    ]);

    expect([...named]).toEqual(["a", "c"]);
  });
});

describe("commGraphShownSince", () => {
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
  ) {
    return commGraphShownSince({
      agents: AGENTS,
      workerIds: WORKERS,
      drawn,
      position,
      creationCursorByAgentId: commGraphCreationCursorByAgentId(created),
    });
  }

  it("shows a worker only while a drawn message names it, and a silent bot or thread from its creation", () => {
    expect([...shown(DRAWN, [], at(100)).keys()]).toEqual([
      "bot",
      "thread",
      "sender-worker",
      "receiver-worker",
    ]);
  });

  it("shows every bot and thread while live, and still no unnamed worker", () => {
    expect([...shown(DRAWN, [], null).keys()]).toEqual([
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

    expect([...shown([], [creation], at(100)).keys()]).not.toContain("thread");
    expect([...shown([], [creation], at(300)).keys()]).toContain("thread");
  });

  it("shows a thread from its creating message on, though its record is newer", () => {
    const creation = creationOf("later-thread", 50);

    expect([...shown([], [creation], at(100)).keys()]).toContain(
      "later-thread",
    );
    expect([...shown([], [creation], at(20)).keys()]).not.toContain(
      "later-thread",
    );
  });

  it("shows a thread a drawn message names at an earlier time than its creating message", () => {
    // Two computers whose clocks disagree.
    const creation = creationOf("later-thread", 200);
    const message = row(2, HIGH, {
      timestamp: 50,
      senderAgentId: "later-thread",
      receiverAgentId: "bot",
    });

    expect([...shown([message], [creation], at(100)).keys()]).toContain(
      "later-thread",
    );
    expect([...shown([], [creation], at(100)).keys()]).not.toContain(
      "later-thread",
    );
  });

  it("shows a thread held on its creating message itself", () => {
    const creation = creationOf("later-thread", 50);

    expect([
      ...shown([], [creation], commGraphCursorForEvent(creation)).keys(),
    ]).toContain("later-thread");
  });

  it("shows a thread at the very time of its record", () => {
    expect([...shown([], [], at(500)).keys()]).toContain("later-thread");
    expect([...shown([], [], at(499)).keys()]).not.toContain("later-thread");
  });

  it("has an agent there since the first drawn message that names it", () => {
    const first = row(1, HIGH, { senderAgentId: "sender-worker" });
    const second = row(2, HIGH, { senderAgentId: "sender-worker" });

    expect(shown([first, second], [], at(100)).get("sender-worker")).toBe(
      first,
    );
  });

  it("has a bot there since its creation, and a worker since its first message", () => {
    const message = row(1, HIGH, {
      timestamp: 30,
      senderAgentId: "bot",
      receiverAgentId: "sender-worker",
    });
    const since = shown([message], [], at(100));

    expect(since.get("bot")).toEqual({ timestamp: 10, hostId: "", id: 0 });
    expect(since.get("sender-worker")).toBe(message);
  });

  it("keeps a naming earlier than the creating message once both are reached", () => {
    const creation = creationOf("thread", 200);
    const message = row(2, HIGH, {
      timestamp: 50,
      senderAgentId: "thread",
      receiverAgentId: "bot",
    });

    expect(shown([message], [creation], at(300)).get("thread")).toBe(message);
  });

  it("has an agent there since its creating message itself, where that is held", () => {
    const creation = creationOf("thread", 10);

    expect(shown([], [creation], at(100)).get("thread")).toEqual(
      commGraphCursorForEvent(creation),
    );
  });

  it("has an agent with no creating message there before every message of that millisecond", () => {
    const message = row(1, HIGH, {
      timestamp: 10,
      senderAgentId: "thread",
      receiverAgentId: "bot",
    });

    expect(shown([message], [], at(100)).get("thread")).toEqual({
      timestamp: 10,
      hostId: "",
      id: 0,
    });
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

describe("what a record says, held on the newest message", () => {
  const EPIC = "epic-picture-newest";
  const EVENTS = [
    row(1, HIGH, { timestamp: 1_000 }),
    row(2, HIGH, { timestamp: 2_000 }),
  ];

  function record(id: string, createdAt: number): CommGraphAgentNode {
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

  // Nobody names either of the silent ones. `made-since` is newer than the
  // newest message.
  const AGENTS = {
    nodes: [
      record("a", 1),
      record("b", 1),
      record("silent-bot", 2_000),
      record("made-since", 2_001),
      record("silent-worker", 1),
    ],
    workerIds: new Set(["silent-worker"]),
  };

  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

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
  ])("shows these, $where", ({ position, shown }) => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(
        EPIC,
        position === null ? null : commGraphCursorForEvent(position),
      );

    const view = renderHook(() =>
      useCommGraphTimelineProjection(EPIC, EVENTS, AGENTS, null),
    );

    expect([...view.result.current.visibleAgentIds]).toEqual(shown);
  });

  it("tells who is there as of the row before, once the held row is gone", () => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, { timestamp: 1_500, hostId: "host-a", id: 99 });
    const agents = {
      nodes: [record("a", 1), record("b", 1), record("made-between", 1_200)],
      workerIds: new Set<string>(),
    };

    const view = renderHook(() =>
      useCommGraphTimelineProjection(EPIC, EVENTS, agents, null),
    );

    expect(view.result.current.position?.timestamp).toBe(1_000);
    expect([...view.result.current.visibleAgentIds]).toEqual(["a", "b"]);
  });

  it("shows nobody before the first message, and places no worker it names", () => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, { timestamp: 500, hostId: "host-a", id: 99 });
    const agents = {
      nodes: [record("a", 1_000), record("b", 1_000)],
      workerIds: new Set(["b"]),
    };

    const view = renderHook(() =>
      useCommGraphTimelineProjection(EPIC, EVENTS, agents, null),
    );

    const { drawnEvents, placedAgents, visibleAgentIds } = view.result.current;
    expect([...visibleAgentIds]).toEqual([]);
    expect(drawnEvents).toEqual([]);
    expect(placedAgents.map((placed) => placed.id)).toEqual(["a"]);
  });

  it("keeps the position's time when a later row arrives that names neither", () => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(EVENTS[1]));
    const view = renderHook(
      (events: ReadonlyArray<CommGraphEvent>) =>
        useCommGraphTimelineProjection(EPIC, events, AGENTS, null),
      { initialProps: EVENTS },
    );
    const before = view.result.current;

    view.rerender([...EVENTS, row(3, HIGH, { timestamp: 9_000 })]);

    expect([...view.result.current.visibleAgentIds]).toEqual([
      "a",
      "b",
      "silent-bot",
    ]);
    expect(view.result.current.position).toEqual(before.position);
    expect(view.result.current.position?.timestamp).toBe(2_000);
  });
});

describe("a bot created long after its record's date", () => {
  const EPIC = "epic-picture-created-late";
  const HELD = 5;
  const CREATED = 300;
  /** 301 messages between `a` and `b`; the last one creates `late-bot`. */
  const EVENTS = Array.from({ length: CREATED + 1 }, (_unused, index) =>
    row(
      index,
      HIGH,
      index === CREATED
        ? { kind: "agent_created", receiverAgentId: "late-bot" }
        : {},
    ),
  );
  const AGENTS = {
    nodes: ["a", "b", "late-bot"].map((id): CommGraphAgentNode => ({
      id,
      kind: "chat",
      name: id,
      hostId: "host-a",
      parentId: null,
      harnessId: null,
      model: null,
      archived: false,
      archivedAt: null,
      createdAt: 0,
    })),
    workerIds: new Set<string>(),
  };

  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it.each([
    { when: "before", at: HELD, shown: ["a", "b"] },
    { when: "at", at: CREATED, shown: ["a", "b", "late-bot"] },
  ])("is there from that message on: held $when it", ({ at, shown }) => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(EVENTS[at]));

    const view = renderHook(() =>
      useCommGraphTimelineProjection(EPIC, EVENTS, AGENTS, null),
    );

    expect([...view.result.current.visibleAgentIds]).toEqual(shown);
  });
});
