import { describe, expect, it } from "vitest";
import {
  environmentCommunicationGraphFeedPageRequestSchemaV10,
  hostCommunicationGraphFeedPageRequestSchemaV10,
  hostCommunicationGraphFeedPageResponseSchemaV10,
} from "@traycer/protocol/host/epic/communication-graph";

/** A position in a page's order: a row's stored time and id. */
const position = {
  capturedAt: 123,
  eventId: "018f2e34-1234-7abc-8def-0123456789a4",
};
/** A position in the live feed's order: when a row arrived. */
const arrival = {
  ingestVersion: 4,
  eventId: "018f2e34-1234-7abc-8def-0123456789a4",
};
/** The lowest position of its millisecond, which a stored row can have too. */
const startOfTime = {
  capturedAt: 123,
  eventId: "00000000-0000-7000-8000-000000000000",
};
/** The highest position of its millisecond, which a stored row can have too. */
const endOfTime = {
  capturedAt: 123,
  eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
};
const resumeSentinel = {
  ingestVersion: 9,
  eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
};
const request = {
  epicId: "epic-1",
  direction: "before",
  cursor: null,
  includeCursor: false,
  maxRows: 100,
  maxBytes: 4096,
};
const environmentRequest = { ...request, environmentId: "environment-1" };

function eventId(sequence: number): string {
  return `018f2e34-1234-7abc-8def-${String(sequence).padStart(12, "0")}`;
}

/** The position of a row: what a page's `next` names. */
function keyOf(row: { capturedAt: number; eventId: string }) {
  return { capturedAt: row.capturedAt, eventId: row.eventId };
}

const event = {
  eventId: eventId(4),
  originHostId: "host-1",
  originSequence: 8,
  ingestVersion: 4,
  kind: "a2a_message",
  capturedAt: 123,
  senderAgentId: "bot-a",
  receiverAgentId: "bot-b",
  responseId: "thread-1",
  inReplyTo: null,
  expectReply: true,
  noticeReason: null,
  historicalUpload: false,
  peerEpicId: null,
  peerEnd: null,
};
const card = {
  result: "card",
  taskId: "epic-1",
  chatId: "bot-a",
  named: true,
  title: "Bot A",
  tenantKind: "chat",
  kind: "bot",
  parentChatId: null,
  ownerUserId: "user-1",
  hostId: "host-1",
  harnessId: "claude",
  archived: false,
  archivedAt: null,
  createdAt: 100,
};
// The hidden receiver of a same-task row: in the answer's task, and named.
const unknownChat = {
  result: "unknown",
  taskId: "epic-1",
  chatId: "bot-b",
  named: true,
};
// A `before` page, so it continues from its first row.
const page = {
  taskId: "epic-1",
  events: [event],
  next: keyOf(event),
  resumeCursor: resumeSentinel,
  chats: [card, unknownChat],
};

function refusesRequest(candidate: object): void {
  expect(
    hostCommunicationGraphFeedPageRequestSchemaV10.safeParse(candidate).success,
  ).toBe(false);
}

function acceptsResponse(candidate: object): boolean {
  return hostCommunicationGraphFeedPageResponseSchemaV10.safeParse(candidate)
    .success;
}

describe("communication graph feed page requests", () => {
  it("accepts both ends of the identifier, row and byte bounds", () => {
    for (const bounds of [
      { epicId: "e", maxRows: 1, maxBytes: 1024 },
      { epicId: "e".repeat(191), maxRows: 1_000, maxBytes: 4 * 1024 * 1024 },
    ]) {
      expect(
        hostCommunicationGraphFeedPageRequestSchemaV10.safeParse({
          ...request,
          ...bounds,
        }).success,
      ).toBe(true);
    }
  });

  it("refuses identifiers, rows and bytes outside their bounds", () => {
    for (const override of [
      { epicId: "" },
      { epicId: "e".repeat(192) },
      { maxRows: 0 },
      { maxRows: 1_001 },
      { maxBytes: 1023 },
      { maxBytes: 4 * 1024 * 1024 + 1 },
    ]) {
      refusesRequest({ ...request, ...override });
    }
  });

  it("accepts both directions from a null cursor or a position", () => {
    for (const direction of ["before", "after"]) {
      for (const cursor of [null, position]) {
        const parsed = hostCommunicationGraphFeedPageRequestSchemaV10.parse({
          ...request,
          direction,
          cursor,
          includeCursor: false,
        });
        expect(parsed).toMatchObject({ direction, cursor });
      }
    }
    refusesRequest({ ...request, direction: "around" });
  });

  it("accepts a read from a time on, of all before it, and of all up to its end", () => {
    for (const form of [
      { direction: "after", cursor: startOfTime, includeCursor: true },
      { direction: "before", cursor: startOfTime, includeCursor: false },
      { direction: "before", cursor: endOfTime, includeCursor: true },
    ]) {
      expect(
        hostCommunicationGraphFeedPageRequestSchemaV10.parse({
          ...request,
          ...form,
        }),
      ).toEqual({ ...request, ...form });
    }
  });

  it("refuses an arrival cursor as the position to read from", () => {
    refusesRequest({ ...request, cursor: arrival });
  });

  it("accepts a time from 0 to the largest safe integer, and no other", () => {
    for (const capturedAt of [0, Number.MAX_SAFE_INTEGER]) {
      expect(
        hostCommunicationGraphFeedPageRequestSchemaV10.safeParse({
          ...request,
          cursor: { ...position, capturedAt },
        }).success,
      ).toBe(true);
    }
    for (const capturedAt of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      refusesRequest({ ...request, cursor: { ...position, capturedAt } });
    }
  });

  it("refuses a cursor whose id is a UUID of another version", () => {
    refusesRequest({
      ...request,
      cursor: { ...position, eventId: "018f2e34-1234-4abc-8def-0123456789a4" },
    });
  });

  it("refuses a cursor whose UUID v7 is in uppercase", () => {
    refusesRequest({
      ...request,
      cursor: { ...position, eventId: position.eventId.toUpperCase() },
    });
  });

  it("requires includeCursor and cursor to be stated", () => {
    refusesRequest({
      epicId: request.epicId,
      direction: request.direction,
      cursor: request.cursor,
      maxRows: request.maxRows,
      maxBytes: request.maxBytes,
    });
    refusesRequest({
      epicId: request.epicId,
      direction: request.direction,
      includeCursor: request.includeCursor,
      maxRows: request.maxRows,
      maxBytes: request.maxBytes,
    });
  });

  it("requires an environment id of 1 to 36 characters on the environment method", () => {
    const schema = environmentCommunicationGraphFeedPageRequestSchemaV10;
    for (const environmentId of ["e", "e".repeat(36)]) {
      expect(
        schema.safeParse({ ...environmentRequest, environmentId }).success,
      ).toBe(true);
    }
    for (const environmentId of ["", "e".repeat(37)]) {
      expect(
        schema.safeParse({ ...environmentRequest, environmentId }).success,
      ).toBe(false);
    }
    expect(schema.safeParse(request).success).toBe(false);
  });
});

describe("communication graph feed page responses", () => {
  it("parses a page with an event, a card and an unknown chat", () => {
    expect(hostCommunicationGraphFeedPageResponseSchemaV10.parse(page)).toEqual(
      page,
    );
  });

  it("parses unknown chats without a task, for a row that does not place its ends", () => {
    // A notice that names a peer task places no end, so neither has a task.
    const unplaced = {
      ...page,
      events: [
        {
          ...event,
          kind: "a2a_notice",
          noticeReason: "turn-ended",
          peerEpicId: "epic-peer",
          peerEnd: null,
        },
      ],
      chats: [
        { result: "unknown", taskId: null, chatId: "bot-a", named: true },
        { result: "unknown", taskId: null, chatId: "bot-b", named: true },
      ],
    };
    expect(
      hostCommunicationGraphFeedPageResponseSchemaV10.parse(unplaced),
    ).toEqual(unplaced);
  });

  it("refuses an arrival cursor as next and a page position as resumeCursor", () => {
    expect(acceptsResponse({ ...page, next: arrival })).toBe(false);
    expect(acceptsResponse({ ...page, resumeCursor: position })).toBe(false);
  });

  it("requires a resume cursor on every page", () => {
    expect(acceptsResponse({ ...page, resumeCursor: null })).toBe(false);
    expect(
      acceptsResponse({
        taskId: page.taskId,
        events: page.events,
        next: page.next,
        chats: page.chats,
      }),
    ).toBe(false);
  });

  it.each([startOfTime, endOfTime])(
    "parses a page that holds and ends at $eventId of a time",
    (edge) => {
      const atEdge = { ...page, events: [{ ...event, ...edge }], next: edge };
      expect(
        hostCommunicationGraphFeedPageResponseSchemaV10.parse(atEdge),
      ).toEqual(atEdge);
    },
  );

  it("parses a head page of an empty feed with a version 0 resume cursor", () => {
    const empty = {
      taskId: "epic-1",
      events: [],
      next: null,
      resumeCursor: { ingestVersion: 0, eventId: resumeSentinel.eventId },
      chats: [],
    };
    expect(
      hostCommunicationGraphFeedPageResponseSchemaV10.parse(empty),
    ).toEqual(empty);
  });

  it("requires the task id on every page", () => {
    expect(
      acceptsResponse({
        events: page.events,
        next: page.next,
        resumeCursor: page.resumeCursor,
        chats: page.chats,
      }),
    ).toBe(false);
    expect(acceptsResponse({ ...page, taskId: "" })).toBe(false);
  });

  it("parses a page with an event of every kind", () => {
    const events = [
      event,
      {
        ...event,
        eventId: eventId(5),
        ingestVersion: 5,
        kind: "a2a_notice",
        noticeReason: "turn-ended",
      },
      {
        ...event,
        eventId: eventId(6),
        ingestVersion: 6,
        kind: "agent_created",
      },
    ];
    // An `after` page, so it continues from its last row.
    const everyKind = { ...page, events, next: keyOf(events[2]) };
    expect(
      hostCommunicationGraphFeedPageResponseSchemaV10.parse(everyKind),
    ).toEqual(everyKind);
  });

  it("drops a row's text and origin", () => {
    const withText = {
      ...event,
      messageText: "hello",
      originKind: "gui_message",
      originChatId: "chat-a",
      originRefId: "message-1",
    };
    expect(
      hostCommunicationGraphFeedPageResponseSchemaV10.parse({
        ...page,
        events: [withText],
      }),
    ).toStrictEqual(page);
  });

  it("refuses a row for a host agent verb", () => {
    expect(
      acceptsResponse({
        ...page,
        events: [{ ...event, kind: "host_agent_verb" }],
      }),
    ).toBe(false);
  });

  it("accepts either end, or neither, as the peer end", () => {
    for (const peerEnd of ["sender", "receiver", null]) {
      expect(
        acceptsResponse({ ...page, events: [{ ...event, peerEnd }] }),
      ).toBe(true);
    }
    expect(
      acceptsResponse({ ...page, events: [{ ...event, peerEnd: "both" }] }),
    ).toBe(false);
  });

  it("refuses a card of an unknown tenant kind", () => {
    expect(
      acceptsResponse({
        ...page,
        chats: [{ ...card, tenantKind: "workflow" }],
      }),
    ).toBe(false);
  });

  it("caps page events at 1,000", () => {
    const events = Array.from({ length: 1_000 }, (_, index) => ({
      ...event,
      eventId: eventId(index),
    }));
    const full = { ...page, events, next: keyOf(events[0]) };
    expect(acceptsResponse(full)).toBe(true);
    expect(
      acceptsResponse({
        ...full,
        events: [...events, { ...event, eventId: eventId(1_000) }],
      }),
    ).toBe(false);
  });
});
