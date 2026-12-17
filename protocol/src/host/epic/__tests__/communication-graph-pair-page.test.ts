import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  hostCommunicationGraphPairPageRequestSchemaV10,
  hostCommunicationGraphPairPageResponseSchemaV10,
  hostCommunicationGraphReadPairPageV10,
} from "@traycer/protocol/host/epic/communication-graph";

const METHOD = "host.communicationGraph.readPairPage";
const cursor = { ingestVersion: 4, eventId: "event-4" };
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

  it("accepts both side, identifier, row, byte and cursor boundaries", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV10.safeParse({
        ...request,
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
        before: cursor,
        maxRows: 200,
        maxBytes: 1_048_576,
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

  it("parses an a2a page, defaults a missing peer epic, and accepts nullable cursors", () => {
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
    expect(
      hostCommunicationGraphPairPageResponseSchemaV10.parse({
        result: "page",
        events: [{ ...cloudFeedEvent, peerEpicId: "epic-peer" }],
        before: cursor,
        resumeCursor: cursor,
      }),
    ).toMatchObject({ before: cursor, resumeCursor: cursor });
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
