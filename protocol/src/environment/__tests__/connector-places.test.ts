import { describe, expect, it } from "vitest";
import {
  connectorPlaceRowSchema,
  connectorPlacesQuerySchema,
  connectorPlacesResponseReaderSchema,
  connectorPlaceWriteSchema,
  type ConnectorPlaceRow,
} from "@traycer/protocol/environment/connector-places";

const ROW: ConnectorPlaceRow = {
  place: "C1",
  thread: null,
  name: "#eng",
  kind: "public",
  inPlace: null,
  level: "everything",
  receiverChatId: null,
  posts: { count: 200, more: true },
  setBy: { how: "asked", name: "Priya" },
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const THREAD: ConnectorPlaceRow = {
  ...ROW,
  thread: "1700.1",
  name: "Checkout is down",
  inPlace: "#eng",
  level: "replies",
};
const ANSWER = {
  places: [ROW],
  threads: [THREAD],
  counts: { places: 1, threads: 1 },
  levels: {
    place: ["mentions", "everything"],
    thread: ["mentions", "replies", "everything"],
  },
  canEdit: false,
  nextCursor: "page-2",
};
const BOT = { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" };

describe("reading a bot's places", () => {
  it("drops the fields it does not know", () => {
    expect(
      connectorPlacesResponseReaderSchema.parse({
        ...ANSWER,
        later: 1,
        places: [{ ...ROW, later: 1 }],
        counts: { ...ANSWER.counts, later: 1 },
        levels: { ...ANSWER.levels, later: 1 },
      }),
    ).toEqual(ANSWER);
  });

  it("leaves out only a row or a level choice it cannot read", () => {
    expect(
      connectorPlacesResponseReaderSchema.parse({
        ...ANSWER,
        places: [{ ...ROW, level: "digest" }, ROW],
        threads: [THREAD, { ...THREAD, kind: "forum" }],
        levels: {
          place: ["mentions", "digest", "everything"],
          thread: ANSWER.levels.thread,
        },
      }),
    ).toEqual(ANSWER);
  });

  it("keeps the row of a place without a name", () => {
    const answer = {
      ...ANSWER,
      places: [{ ...ROW, name: "" }],
      threads: [{ ...THREAD, inPlace: "" }],
    };

    expect(connectorPlacesResponseReaderSchema.parse(answer)).toEqual(answer);
  });

  it("keeps whether the reader set the level, and a server's answer without it", () => {
    const answer = {
      ...ANSWER,
      places: [
        ROW,
        { ...ROW, setBy: { how: "set", name: "Priya", you: true } },
      ],
    };

    expect(connectorPlacesResponseReaderSchema.parse(answer)).toEqual(answer);
  });

  it("keeps the group of a place that the service lists under one", () => {
    const answer = {
      ...ANSWER,
      places: [{ ...ROW, name: "General", group: "Engineering" }],
    };

    expect(connectorPlacesResponseReaderSchema.parse(answer)).toEqual(answer);
    expect(connectorPlaceRowSchema.parse(answer.places[0])).toEqual(
      answer.places[0],
    );
  });

  it("keeps a row whose setBy it cannot read, as set by nobody", () => {
    expect(
      connectorPlacesResponseReaderSchema.parse({
        ...ANSWER,
        places: [{ ...ROW, setBy: { how: "imported", name: "Priya" } }],
      }).places,
    ).toEqual([{ ...ROW, setBy: null }]);
  });
});

describe("asking for and setting a bot's places", () => {
  it.each(["set", "all"])("asks for the %s view", (view) => {
    const query = { ...BOT, provider: "slack", view };

    expect(connectorPlacesQuerySchema.parse(query)).toEqual(query);
  });

  it("refuses a view it does not have", () => {
    expect(
      connectorPlacesQuerySchema.safeParse({
        ...BOT,
        provider: "slack",
        view: "mine",
      }).success,
    ).toBe(false);
  });

  it("writes a level for a row nothing is stored for yet", () => {
    const write = {
      ...BOT,
      provider: "slack",
      place: "C1",
      thread: null,
      level: "mentions",
      updatedAt: null,
    };

    expect(connectorPlaceWriteSchema.parse(write)).toEqual(write);
    expect(
      connectorPlaceWriteSchema.safeParse({ ...write, environmentId: "env-1" })
        .success,
    ).toBe(false);
  });
});
