import { describe, expect, it } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphNamedAgentIds,
  commGraphPictureBounds,
  commGraphPictureTime,
  commGraphShownAgentIds,
  type CommGraphPictureBounds,
} from "@/lib/comm-graph/comm-graph-picture";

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

describe("commGraphPictureTime", () => {
  it("stands at the newest time drawn, not at a late upload's", () => {
    const drawn = [
      row(1, HIGH, { timestamp: 5_000 }),
      row(2, HIGH, { timestamp: 9_000 }),
      row(3, HIGH, { timestamp: 1_000 }),
    ];

    expect(commGraphPictureTime(drawn)).toBe(9_000);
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
  const AHEAD = [
    row(2, HIGH, { senderAgentId: "ahead-worker", receiverAgentId: "bot" }),
  ];

  function shown(
    drawn: ReadonlyArray<CommGraphEvent>,
    ahead: ReadonlyArray<CommGraphEvent>,
    asOfMs: number | null,
  ): ReadonlyArray<string> {
    return [
      ...commGraphShownAgentIds({
        agents: AGENTS,
        workerIds: WORKERS,
        drawn,
        ahead,
        asOfMs,
      }),
    ];
  }

  it("shows a worker only while a drawn message names it, and a silent bot or thread from its creation", () => {
    expect(shown(DRAWN, AHEAD, 100)).toEqual([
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

  it("holds back a thread whose creating message is still ahead", () => {
    const creation = row(2, HIGH, {
      kind: "agent_created",
      senderAgentId: "bot",
      receiverAgentId: "thread",
    });

    expect(shown([], [creation], 100)).toEqual(["bot"]);
  });

  it("shows an agent its creating message names, whatever its record's date", () => {
    const creation = row(1, HIGH, {
      kind: "agent_created",
      senderAgentId: "bot",
      receiverAgentId: "later-thread",
    });

    expect(shown([creation], [], 100)).toEqual([
      "bot",
      "thread",
      "later-thread",
    ]);
  });

  it("shows a thread at the very time of its record", () => {
    expect(shown([], [], 500)).toContain("later-thread");
    expect(shown([], [], 499)).not.toContain("later-thread");
  });
});
