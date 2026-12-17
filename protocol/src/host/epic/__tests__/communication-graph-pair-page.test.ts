import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  hostCommunicationGraphPairPageRequestSchemaV10,
  hostCommunicationGraphPairPageResponseSchemaV10,
  hostCommunicationGraphReadPairPageV10,
} from "@traycer/protocol/host/epic/communication-graph";

const METHOD = "host.communicationGraph.readPairPage";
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
  sides: { a: ["bot-a"], b: ["bot-b"] },
  before: null,
  maxRows: 20,
  maxBytes: 4096,
};
const cloudFeedEvent = {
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
};

describe(METHOD, () => {
  it("registers as optional 1.0 and stays off the released floor", () => {
    const entry = hostRpcRegistry[METHOD];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(0);
    expect(entry[1].versions[0].contract).toBe(
      hostCommunicationGraphReadPairPageV10,
    );
    expect(entry[1].versions[0].contract.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(METHOD);
  });

  it("accepts side, identifier, row and byte boundaries", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        epicId: "e".repeat(191),
        sides: { a: ["x".repeat(191)], b: ["y".repeat(191)] },
        maxRows: 1,
        maxBytes: 1024,
      }).success,
    ).toBe(true);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        sides: {
          a: Array.from({ length: 32 }, () => "a"),
          b: Array.from({ length: 32 }, () => "b"),
        },
        before: null,
        maxRows: 200,
        maxBytes: 1_048_576,
      }).success,
    ).toBe(true);
  });

  it("accepts the cloud resume sentinel as a pair cursor", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        before: resumeSentinel,
      }).success,
    ).toBe(true);
  });

  it("refuses empty or oversized sides, invalid bounds, and missing epic identity", () => {
    const requestWithoutEpicId = {
      sides: request.sides,
      before: request.before,
      maxRows: request.maxRows,
      maxBytes: request.maxBytes,
    };
    const invalid = [
      { ...request, sides: { a: [], b: ["b"] } },
      {
        ...request,
        sides: { a: Array.from({ length: 33 }, () => "a"), b: ["b"] },
      },
      { ...request, sides: { a: [""], b: ["b"] } },
      { ...request, sides: { a: ["a".repeat(192)], b: ["b"] } },
      { ...request, epicId: "e".repeat(192) },
      { ...request, maxRows: 0 },
      { ...request, maxRows: 201 },
      { ...request, maxBytes: 1023 },
      { ...request, maxBytes: 1_048_577 },
      { ...request, epicId: "" },
      requestWithoutEpicId,
    ];
    for (const candidate of invalid) {
      expect(
        hostCommunicationGraphPairPageRequestSchemaV10.safeParse(candidate)
          .success,
      ).toBe(false);
    }
  });

  it("refuses empty and oversized sides on side B", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        sides: { a: ["a"], b: [] },
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        sides: { a: ["a"], b: Array.from({ length: 33 }, () => "b") },
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        sides: { a: ["a"], b: [""] },
      }).success,
    ).toBe(false);
  });

  it("refuses invalid pair cursor UUIDs and negative versions", () => {
    for (const eventId of [
      cursor.eventId.toUpperCase(),
      "018f2e34-1234-4abc-8def-0123456789a4",
      "event-4",
    ]) {
      expect(
        hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
          ...request,
          before: { ingestVersion: 4, eventId },
        }).success,
      ).toBe(false);
    }
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
        before: { ingestVersion: -1, eventId: cursor.eventId },
      }).success,
    ).toBe(false);
  });

  it("requires before to be present even when there is no previous page", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        epicId: request.epicId,
        sides: request.sides,
        maxRows: request.maxRows,
        maxBytes: request.maxBytes,
      }).success,
    ).toBe(false);
  });

  it("parses an empty page", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "page",
        events: [],
        before: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
  });

  it("defaults a missing peer epic on a cloud-feed a2a event", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.parse({
        result: "page",
        events: [cloudFeedEvent],
        before: null,
        resumeCursor: null,
      }),
    ).toEqual({
      result: "page",
      events: [{ ...cloudFeedEvent, peerEpicId: null }],
      before: null,
      resumeCursor: null,
    });
  });

  it("accepts before and resume cursors independently as nullable fields", () => {
    const laterCursor = {
      ingestVersion: 5,
      eventId: "018f2e34-1234-7abc-8def-0123456789a5",
    };
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.parse({
        result: "page",
        events: [],
        before: null,
        resumeCursor: cursor,
      }),
    ).toMatchObject({ before: null, resumeCursor: cursor });
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.parse({
        result: "page",
        events: [],
        before: laterCursor,
        resumeCursor: null,
      }),
    ).toMatchObject({ before: laterCursor, resumeCursor: null });
  });

  it("caps page events at 200", () => {
    const events = Array.from({ length: 200 }, (_, index) => ({
      ...cloudFeedEvent,
      eventId: `event-${index}`,
    }));
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "page",
        events,
        before: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "page",
        events: [...events, { ...cloudFeedEvent, eventId: "event-200" }],
        before: null,
        resumeCursor: null,
      }).success,
    ).toBe(false);
  });

  it("refuses notice events in pair pages", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "page",
        events: [{ ...cloudFeedEvent, kind: "a2a_notice" }],
        before: null,
        resumeCursor: null,
      }).success,
    ).toBe(false);
  });

  it("requires a well-formed resume cursor on every page", () => {
    const base = {
      result: "page",
      events: [],
      before: null,
    };
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse(base).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        ...base,
        resumeCursor: { ingestVersion: 1, eventId: "bad-cursor" },
      }).success,
    ).toBe(false);
  });

  it("keeps a single oversized message representable", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "page",
        events: [
          { ...cloudFeedEvent, messageText: "x".repeat(2 * 1024 * 1024) },
        ],
        before: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
  });

  it("accepts only the three unavailable reasons and known result variants", () => {
    for (const reason of [
      "index-missing",
      "server-unsupported",
      "too-many-pairs",
    ]) {
      expect(
        hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
          result: "unavailable",
          reason,
        }).success,
      ).toBe(true);
    }
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "unavailable",
        reason: "cloud-error",
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.safeParse({
        result: "future-result",
      }).success,
    ).toBe(false);
  });
});
