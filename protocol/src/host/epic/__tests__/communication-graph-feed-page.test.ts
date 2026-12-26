import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  environmentCommunicationGraphFeedPageRequestSchemaV10,
  environmentCommunicationGraphReadPageV10,
  hostCommunicationGraphFeedPageRequestSchemaV10,
  hostCommunicationGraphFeedPageResponseSchemaV10,
  hostCommunicationGraphReadPageV10,
} from "@traycer/protocol/host/epic/communication-graph";

const METHODS = [
  {
    method: "host.communicationGraph.readPage",
    contract: hostCommunicationGraphReadPageV10,
  },
  {
    method: "environment.communicationGraph.readPage",
    contract: environmentCommunicationGraphReadPageV10,
  },
] as const;

const cursor = {
  ingestVersion: 4,
  eventId: "018f2e34-1234-7abc-8def-0123456789a4",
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

const event = {
  eventId: "event-4",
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
  messageText: "hello",
  noticeReason: null,
  originKind: "gui_message",
  originChatId: "chat-a",
  originRefId: "message-1",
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
const unknownChat = {
  result: "unknown",
  taskId: null,
  chatId: "bot-b",
  named: false,
};
const page = {
  events: [event],
  next: cursor,
  resumeCursor: null,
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

describe.each(METHODS)("$method", ({ method, contract }) => {
  it("registers as optional 1.0 and stays off the released floor", () => {
    const entry = hostRpcRegistry[method];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(0);
    expect(entry[1].versions[0].contract).toBe(contract);
    expect(contract.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
  });
});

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

  it("accepts both directions from a null cursor, a position or the resume sentinel", () => {
    for (const direction of ["before", "after"]) {
      for (const position of [null, cursor, resumeSentinel]) {
        const parsed = hostCommunicationGraphFeedPageRequestSchemaV10.parse({
          ...request,
          direction,
          cursor: position,
          includeCursor: true,
        });
        expect(parsed).toMatchObject({ direction, cursor: position });
      }
    }
    refusesRequest({ ...request, direction: "around" });
  });

  it("refuses a cursor that is not a position", () => {
    refusesRequest({
      ...request,
      cursor: { ingestVersion: -1, eventId: cursor.eventId },
    });
    refusesRequest({
      ...request,
      cursor: { ingestVersion: 4, eventId: "event-4" },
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
  it("parses a page with an event, a card and an unknown chat without a task", () => {
    expect(hostCommunicationGraphFeedPageResponseSchemaV10.parse(page)).toEqual(
      page,
    );
  });

  it("parses a head page of an empty feed with a version 0 resume cursor", () => {
    const empty = {
      events: [],
      next: null,
      resumeCursor: { ingestVersion: 0, eventId: resumeSentinel.eventId },
      chats: [],
    };
    expect(
      hostCommunicationGraphFeedPageResponseSchemaV10.parse(empty),
    ).toEqual(empty);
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
      eventId: `event-${index}`,
    }));
    expect(acceptsResponse({ ...page, events })).toBe(true);
    expect(
      acceptsResponse({
        ...page,
        events: [...events, { ...event, eventId: "event-1000" }],
      }),
    ).toBe(false);
  });
});
