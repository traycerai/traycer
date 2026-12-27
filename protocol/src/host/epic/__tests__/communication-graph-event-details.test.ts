import { describe, expect, it } from "vitest";
import {
  answersEventDetailsRequest,
  environmentCommunicationGraphEventDetailsRequestSchemaV10,
  hostCommunicationGraphEventDetailsRequestSchemaV10,
  hostCommunicationGraphEventDetailsResponseSchemaV10,
} from "@traycer/protocol/host/epic/communication-graph";

function eventId(sequence: number): string {
  return `018f2e34-1234-7abc-8def-${String(sequence).padStart(12, "0")}`;
}

function eventIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => eventId(index));
}

const request = {
  epicId: "epic-1",
  eventIds: [eventId(1)],
  maxBytes: 4096,
};
const environmentRequest = { ...request, environmentId: "environment-1" };

const entry = {
  eventId: eventId(1),
  messageText: "hello",
  originKind: "gui_message",
  originChatId: "chat-a",
  originRefId: "message-1",
};
const bareEntry = {
  eventId: eventId(2),
  messageText: null,
  originKind: null,
  originChatId: null,
  originRefId: null,
};
const answer = { entries: [entry], settledCount: 1 };

function acceptsRequest(candidate: object): boolean {
  return hostCommunicationGraphEventDetailsRequestSchemaV10.safeParse(candidate)
    .success;
}

function acceptsResponse(candidate: object): boolean {
  return hostCommunicationGraphEventDetailsResponseSchemaV10.safeParse(
    candidate,
  ).success;
}

describe("communication graph event details requests", () => {
  it.each([
    { epicId: "e" },
    { epicId: "e".repeat(191) },
    { eventIds: eventIds(1) },
    { eventIds: eventIds(200) },
    { maxBytes: 1024 },
    { maxBytes: 1024 * 1024 },
  ])("accepts a bound %#", (override) => {
    expect(acceptsRequest({ ...request, ...override })).toBe(true);
  });

  it.each([
    { name: "an empty task id", override: { epicId: "" } },
    { name: "a long task id", override: { epicId: "e".repeat(192) } },
    { name: "no event ids", override: { eventIds: [] } },
    { name: "201 event ids", override: { eventIds: eventIds(201) } },
    {
      name: "a repeated event id",
      override: { eventIds: [eventId(1), eventId(2), eventId(1)] },
    },
    {
      name: "a UUID v4",
      override: { eventIds: ["018f2e34-1234-4abc-8def-000000000001"] },
    },
    {
      name: "an uppercase UUID v7",
      override: { eventIds: [eventId(1).toUpperCase()] },
    },
    { name: "too few bytes", override: { maxBytes: 1023 } },
    { name: "too many bytes", override: { maxBytes: 1024 * 1024 + 1 } },
    { name: "a fraction of a byte", override: { maxBytes: 1024.5 } },
  ])("refuses $name", ({ override }) => {
    expect(acceptsRequest({ ...request, ...override })).toBe(false);
  });

  it("requires an environment id of 1 to 36 characters on the environment method", () => {
    const schema = environmentCommunicationGraphEventDetailsRequestSchemaV10;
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

describe("communication graph event details responses", () => {
  it.each([
    { name: "text and an origin", value: answer },
    { name: "neither", value: { entries: [bareEntry], settledCount: 1 } },
    { name: "no entry", value: { entries: [], settledCount: 1 } },
  ])("parses an answer with $name", ({ value }) => {
    expect(
      hostCommunicationGraphEventDetailsResponseSchemaV10.parse(value),
    ).toStrictEqual(value);
  });

  it("refuses a settled count outside 1 to 200", () => {
    for (const settledCount of [0, 201]) {
      expect(acceptsResponse({ ...answer, settledCount })).toBe(false);
    }
  });

  it("caps entries at 200", () => {
    const entries = eventIds(200).map((id) => ({ ...entry, eventId: id }));
    const full = { entries, settledCount: 200 };
    expect(acceptsResponse(full)).toBe(true);
    expect(
      acceptsResponse({
        ...full,
        entries: [...entries, { ...entry, eventId: eventId(200) }],
      }),
    ).toBe(false);
  });

  it("requires an entry's text to be stated", () => {
    const withoutText = {
      eventId: entry.eventId,
      originKind: entry.originKind,
      originChatId: entry.originChatId,
      originRefId: entry.originRefId,
    };
    expect(acceptsResponse({ ...answer, entries: [withoutText] })).toBe(false);
  });

  it.each(["workflow", "remote_host"])(
    "refuses the origin kind %s",
    (originKind) => {
      expect(
        acceptsResponse({ ...answer, entries: [{ ...entry, originKind }] }),
      ).toBe(false);
    },
  );

  it.each([{ originChatId: "chat-a" }, { originRefId: "message-1" }])(
    "refuses %o without an origin kind",
    (origin) => {
      expect(
        acceptsResponse({ ...answer, entries: [{ ...bareEntry, ...origin }] }),
      ).toBe(false);
    },
  );
});

describe("an event details answer against its request", () => {
  const A = eventId(1);
  const B = eventId(2);
  const C = eventId(3);

  function answers(
    asked: readonly string[],
    answered: readonly string[],
    settledCount: number,
  ): boolean {
    return answersEventDetailsRequest(
      { entries: answered.map((id) => ({ eventId: id })), settledCount },
      asked,
    );
  }

  it.each([
    { name: "every asked entry", asked: [A, B], got: [A, B], settled: 2 },
    {
      name: "a settled id in the middle without an entry",
      asked: [A, B, C],
      got: [A, C],
      settled: 3,
    },
    { name: "nothing but settled ids", asked: [A, B], got: [], settled: 2 },
    {
      name: "fewer settled than asked",
      asked: [A, B, C],
      got: [A],
      settled: 2,
    },
  ])("accepts $name", ({ asked, got, settled }) => {
    expect(answers(asked, got, settled)).toBe(true);
  });

  it.each([
    { name: "an entry past the settled count", got: [B], settled: 1 },
    { name: "an id not asked", got: [C], settled: 2 },
    { name: "the same entry twice", got: [A, A], settled: 2 },
    { name: "entries in reversed order", got: [B, A], settled: 2 },
    { name: "more settled than asked", got: [A, B], settled: 3 },
    { name: "nothing settled", got: [], settled: 0 },
  ])("refuses $name", ({ got, settled }) => {
    expect(answers([A, B], got, settled)).toBe(false);
  });
});
