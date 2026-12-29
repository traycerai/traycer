import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  environmentCommunicationGraphPairPageRequestSchemaV10,
  environmentCommunicationGraphPairPageRequestSchemaV11,
  environmentCommunicationGraphReadPairPageV10,
  environmentCommunicationGraphReadPairPageV11,
  hostCommunicationGraphPairPageRequestSchemaV20,
  hostCommunicationGraphPairPageRequestSchemaV21,
  hostCommunicationGraphPairPageResponseSchemaV20,
  hostCommunicationGraphPairPageResponseSchemaV21,
  hostCommunicationGraphReadPairPageV20,
  hostCommunicationGraphReadPairPageV21,
} from "@traycer/protocol/host/epic/communication-graph";

const METHOD = "host.communicationGraph.readPairPage" as const;
const cursor = {
  ingestVersion: 4,
  eventId: "018f2e34-1234-7abc-8def-0123456789a4",
};
const position = {
  capturedAt: 123,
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

describe.each([
  {
    method: METHOD,
    major: 2,
    line: hostRpcRegistry[METHOD][2],
    contract: hostCommunicationGraphReadPairPageV20,
    latest: hostCommunicationGraphReadPairPageV21,
  },
  {
    method: "environment.communicationGraph.readPairPage" as const,
    major: 1,
    line: hostRpcRegistry["environment.communicationGraph.readPairPage"][1],
    contract: environmentCommunicationGraphReadPairPageV10,
    latest: environmentCommunicationGraphReadPairPageV11,
  },
])("$method registration", ({ method, major, line, contract, latest }) => {
  it("registers as optional at its own major and stays off the released floor", () => {
    expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
    expect(line.latestMinor).toBe(1);
    expect(line.versions[1].contract).toBe(latest);
    expect(line.versions[0].contract).toBe(contract);
    expect(line.versions[0].contract.schemaVersion).toEqual({
      major,
      minor: 0,
    });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
  });
});

describe("pair page anchor modes", () => {
  const receipt = {
    kind: "receipt",
    senderAgentId: "bot-a",
    receiverAgentId: "bot-b",
    messageId: "message-1",
  };
  const aroundPosition = { kind: "position", ...position };

  it.each([
    { after: position },
    { around: receipt },
    { around: aroundPosition },
  ])("accepts $after$around on both methods", (mode) => {
    const personal = { ...request, ...mode };
    expect(
      hostCommunicationGraphPairPageRequestSchemaV21.parse(personal),
    ).toEqual(personal);
    const team = { ...personal, environmentId: "environment-1" };
    expect(
      environmentCommunicationGraphPairPageRequestSchemaV11.parse(team),
    ).toEqual(team);
  });

  it("refuses conflicting modes through either method", () => {
    for (const modes of [
      { before: position, after: position },
      { before: position, around: receipt },
      { after: position, around: receipt },
    ]) {
      const personal = { ...request, ...modes };
      expect(
        hostCommunicationGraphPairPageRequestSchemaV21.safeParse(personal)
          .success,
      ).toBe(false);
      expect(
        environmentCommunicationGraphPairPageRequestSchemaV11.safeParse({
          ...personal,
          environmentId: "environment-1",
        }).success,
      ).toBe(false);
    }
  });

  it("requires a tagged receipt or a valid stored position", () => {
    for (const around of [
      { kind: "receipt", messageId: receipt.messageId },
      {
        kind: "receipt",
        receiverAgentId: receipt.receiverAgentId,
        messageId: receipt.messageId,
      },
      { ...receipt, kind: "origin" },
      { kind: "position", ...cursor },
    ]) {
      expect(
        hostCommunicationGraphPairPageRequestSchemaV21.safeParse({
          ...request,
          around,
        }).success,
      ).toBe(false);
    }
  });

  it("fills the new bounds on replies from minor zero", () => {
    const legacy = {
      result: "page" as const,
      events: [],
      next: position,
      resumeCursor: cursor,
    };
    const expected = { ...legacy, newer: null, anchor: null };
    const personal = hostRpcRegistry[METHOD][2].versions[1];
    const team =
      hostRpcRegistry["environment.communicationGraph.readPairPage"][1]
        .versions[1];
    expect(personal.upgradeFromPreviousVersion.upgradeResponse(legacy)).toEqual(
      expected,
    );
    expect(team.upgradeFromPreviousVersion.upgradeResponse(legacy)).toEqual(
      expected,
    );
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.parse(expected),
    ).toEqual(legacy);
  });

  it("carries both bounds and the anchor or an undisclosed receipt miss", () => {
    const page = {
      result: "page",
      events: [],
      next: { ...position, capturedAt: 122 },
      newer: { ...position, capturedAt: 124 },
      anchor: position,
      resumeCursor: cursor,
    };
    const schema = hostCommunicationGraphPairPageResponseSchemaV21;
    expect(schema.parse(page)).toEqual(page);
    expect(schema.parse({ result: "not-found" })).toEqual({
      result: "not-found",
    });
    expect(schema.safeParse({ ...page, newer: undefined }).success).toBe(false);
    expect(schema.safeParse({ ...page, anchor: cursor }).success).toBe(false);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "not-found",
      }).success,
    ).toBe(false);
  });
});

describe(METHOD, () => {
  it("serves no 1.0", () => {
    expect(hostRpcRegistry[METHOD]).not.toHaveProperty("1");
  });

  it("accepts side, identifier, row and byte boundaries", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        epicId: "e".repeat(191),
        sides: { a: ["x".repeat(191)], b: ["y".repeat(191)] },
        maxRows: 1,
        maxBytes: 1024,
      }).success,
    ).toBe(true);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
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

  it("pages by a stored position and refuses an arrival cursor", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        before: position,
      }).success,
    ).toBe(true);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        before: cursor,
      }).success,
    ).toBe(false);
  });

  it("requires an environment id of 1 to 36 characters on the environment method", () => {
    const schema = environmentCommunicationGraphPairPageRequestSchemaV10;
    for (const environmentId of ["e", "e".repeat(36)]) {
      expect(schema.safeParse({ ...request, environmentId }).success).toBe(
        true,
      );
    }
    for (const environmentId of ["", "e".repeat(37)]) {
      expect(schema.safeParse({ ...request, environmentId }).success).toBe(
        false,
      );
    }
    expect(schema.safeParse(request).success).toBe(false);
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
        hostCommunicationGraphPairPageRequestSchemaV20.safeParse(candidate)
          .success,
      ).toBe(false);
    }
  });

  it("refuses empty and oversized sides on side B", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        sides: { a: ["a"], b: [] },
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        sides: { a: ["a"], b: Array.from({ length: 33 }, () => "b") },
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        sides: { a: ["a"], b: [""] },
      }).success,
    ).toBe(false);
  });

  it("refuses invalid position UUIDs and negative times", () => {
    for (const eventId of [
      cursor.eventId.toUpperCase(),
      "018f2e34-1234-4abc-8def-0123456789a4",
      "event-4",
    ]) {
      expect(
        hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
          ...request,
          before: { capturedAt: 4, eventId },
        }).success,
      ).toBe(false);
    }
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        ...request,
        before: { capturedAt: -1, eventId: cursor.eventId },
      }).success,
    ).toBe(false);
  });

  it("requires before to be present even when there is no previous page", () => {
    expect(
      hostCommunicationGraphPairPageRequestSchemaV20.safeParse({
        epicId: request.epicId,
        sides: request.sides,
        maxRows: request.maxRows,
        maxBytes: request.maxBytes,
      }).success,
    ).toBe(false);
  });

  it("parses an empty page", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "page",
        events: [],
        next: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
  });

  it("defaults a missing peer epic on a cloud-feed a2a event", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.parse({
        result: "page",
        events: [cloudFeedEvent],
        next: null,
        resumeCursor: null,
      }),
    ).toEqual({
      result: "page",
      events: [{ ...cloudFeedEvent, peerEpicId: null }],
      next: null,
      resumeCursor: null,
    });
  });

  it("carries a resume cursor on the first page and on a later one", () => {
    for (const answer of [
      { result: "page", events: [], next: position, resumeCursor: cursor },
      { result: "page", events: [], next: null, resumeCursor: resumeSentinel },
      { result: "page", events: [], next: position, resumeCursor: null },
    ]) {
      expect(
        hostCommunicationGraphPairPageResponseSchemaV20.parse(answer),
      ).toEqual(answer);
    }
  });

  it("refuses an arrival cursor as next, and an answer without next", () => {
    for (const answer of [
      { result: "page", events: [], next: cursor, resumeCursor: null },
      { result: "page", events: [], resumeCursor: null },
      { result: "page", events: [], before: null, resumeCursor: null },
    ]) {
      expect(
        hostCommunicationGraphPairPageResponseSchemaV20.safeParse(answer)
          .success,
      ).toBe(false);
    }
  });

  it("caps page events at 200", () => {
    const events = Array.from({ length: 200 }, (_, index) => ({
      ...cloudFeedEvent,
      eventId: `event-${index}`,
    }));
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "page",
        events,
        next: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "page",
        events: [...events, { ...cloudFeedEvent, eventId: "event-200" }],
        next: null,
        resumeCursor: null,
      }).success,
    ).toBe(false);
  });

  it("refuses notice events in pair pages", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "page",
        events: [{ ...cloudFeedEvent, kind: "a2a_notice" }],
        next: null,
        resumeCursor: null,
      }).success,
    ).toBe(false);
  });

  it("requires a well-formed resume cursor on every page", () => {
    const base = {
      result: "page",
      events: [],
      next: null,
    };
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse(base).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        ...base,
        resumeCursor: { ingestVersion: 1, eventId: "bad-cursor" },
      }).success,
    ).toBe(false);
  });

  it("keeps a single oversized message representable", () => {
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "page",
        events: [
          { ...cloudFeedEvent, messageText: "x".repeat(2 * 1024 * 1024) },
        ],
        next: null,
        resumeCursor: null,
      }).success,
    ).toBe(true);
  });

  it("accepts only the four unavailable reasons and known result variants", () => {
    for (const reason of [
      "index-missing",
      "server-unsupported",
      "too-many-pairs",
      "upgrade-required",
    ]) {
      expect(
        hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
          result: "unavailable",
          reason,
        }).success,
      ).toBe(true);
    }
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "unavailable",
        reason: "cloud-error",
      }).success,
    ).toBe(false);
    expect(
      hostCommunicationGraphPairPageResponseSchemaV20.safeParse({
        result: "future-result",
      }).success,
    ).toBe(false);
  });
});
