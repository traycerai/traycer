import { afterEach, describe, expect, it } from "vitest";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  reconcileCommGraphCloudAuthorityCursor,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

/** A row of one millisecond, which a case names by its host and row id. */
function row(
  hostId: string,
  id: number,
  overrides: Partial<CommGraphEvent>,
): CommGraphEvent {
  return {
    hostId,
    id,
    timestamp: 1_000,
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

function orderOf(rows: ReadonlyArray<CommGraphEvent>): string[] {
  return [...rows]
    .sort(compareCommGraphEvents)
    .map((event) => `${event.hostId}:${String(event.id)}`);
}

function inEveryOrder<Item>(items: ReadonlyArray<Item>): Item[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((first, index) =>
    inEveryOrder(items.filter((_item, other) => other !== index)).map(
      (rest) => [first, ...rest],
    ),
  );
}

describe("compareCommGraphEvents", () => {
  it("puts an earlier message first, whatever else its row says", () => {
    expect(
      orderOf([
        row("host-a", 1, { eventId: "a", timestamp: 2_000 }),
        row("host-b", 2, { eventId: "b" }),
        row("host-c", 3, { timestamp: 1_500 }),
      ]),
    ).toEqual(["host-b:2", "host-c:3", "host-a:1"]);
  });

  it("puts cloud rows of one millisecond in event id order, whatever their host and row id say", () => {
    expect(
      orderOf([
        row("host-a", 1, { eventId: "event-2" }),
        row("host-b", 9, { eventId: "event-1" }),
        row("host-a", 5, { eventId: "event-3" }),
      ]),
    ).toEqual(["host-b:9", "host-a:1", "host-a:5"]);
  });

  it("orders event ids as plain strings, upper case before lower", () => {
    expect(
      orderOf([
        row("host-a", 1, { eventId: "b" }),
        row("host-a", 2, { eventId: "a" }),
        row("host-a", 3, { eventId: "B" }),
        row("host-a", 4, { eventId: "A" }),
      ]),
    ).toEqual(["host-a:4", "host-a:3", "host-a:2", "host-a:1"]);
  });

  it("orders rows without an event id by host, then by row id", () => {
    expect(
      orderOf([
        row("host-b", 1, {}),
        row("host-a", 10, {}),
        row("host-a", 2, {}),
      ]),
    ).toEqual(["host-a:2", "host-a:10", "host-b:1"]);
  });

  it("puts a row without an event id before the cloud rows of its millisecond, given in any order", () => {
    const tied = [
      row("host-a", 1, { eventId: "event-2" }),
      row("host-b", 2, {}),
      row("host-c", 3, { eventId: "event-1" }),
    ];

    for (const given of inEveryOrder(tied)) {
      expect(orderOf(given)).toEqual(["host-b:2", "host-c:3", "host-a:1"]);
    }
  });

  it("is a total order over rows with and without event ids", () => {
    const rows = [
      row("host-a", 1, { eventId: "event-2" }),
      row("host-b", 2, {}),
      row("host-c", 3, { eventId: "event-1" }),
      row("host-a", 4, {}),
      row("host-b", 5, { eventId: "event-3" }),
      row("host-a", 6, { timestamp: 2_000 }),
    ];
    const sign = (a: CommGraphEvent, b: CommGraphEvent) =>
      Math.sign(compareCommGraphEvents(a, b));

    for (const a of rows) {
      for (const b of rows) {
        // Only a row itself is its equal, and each pair has one answer.
        expect(sign(a, b) === 0).toBe(a === b);
        expect(sign(a, b) + sign(b, a)).toBe(0);
        for (const c of rows) {
          if (sign(a, b) < 0 && sign(b, c) < 0) expect(sign(a, c)).toBe(-1);
        }
      }
    }
  });
});

describe("a cursor saved without an event id", () => {
  const EPIC = "epic-events";
  const EARLIER = row("host-z", 1, { eventId: "event-0", timestamp: 500 });
  const ROWS = [
    EARLIER,
    row("host-a", 2, { eventId: "event-1" }),
    row("host-a", 3, { eventId: "event-2" }),
    row("host-a", 4, { eventId: "event-3" }),
  ];
  const SAVED: CommGraphTimeCursor = {
    timestamp: 1_000,
    hostId: "host-a",
    id: 3,
  };

  afterEach(() => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("stands before the cloud rows of its millisecond", () => {
    expect(commGraphEventsAsOfCursor(ROWS, SAVED)).toEqual([EARLIER]);
  });

  it("is on its own row once reconciled with the cloud rows", () => {
    useCommGraphTimelineStore.getState().setCursor(EPIC, SAVED);

    reconcileCommGraphCloudAuthorityCursor(EPIC, ROWS, true);

    const cursor =
      useCommGraphTimelineStore.getState().stateByEpicId[EPIC]?.cursor;
    expect(cursor).toEqual(commGraphCursorForEvent(ROWS[2]));
    expect(commGraphEventsAsOfCursor(ROWS, cursor ?? null)).toEqual(
      ROWS.slice(0, 3),
    );
  });

  it.each([
    { rows: "all in", isComplete: true, cursor: null, playing: false },
    { rows: "still coming", isComplete: false, cursor: SAVED, playing: true },
  ])(
    "without a row of its own, with the rows $rows",
    ({ isComplete, cursor, playing }) => {
      useCommGraphTimelineStore.getState().setCursor(EPIC, SAVED);
      useCommGraphTimelineStore.getState().setPlaying(EPIC, true);

      reconcileCommGraphCloudAuthorityCursor(EPIC, [EARLIER], isComplete);

      expect(
        useCommGraphTimelineStore.getState().stateByEpicId[EPIC],
      ).toMatchObject({ cursor, playing });
    },
  );
});
