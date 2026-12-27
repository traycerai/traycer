import { describe, expect, it } from "vitest";
import {
  connectorPlaceAnswerSchema,
  connectorPlaceLevelWriteSchema,
  connectorPlaceRowSchema,
  connectorPlacesPauseAnswerReaderSchema,
  connectorPlacesPauseAnswerSchema,
  connectorPlacesPauseWriteSchema,
  connectorPlacesResponseSchema,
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

describe("Off for a place", () => {
  const off = { ...ROW, place: "C2", level: "off" };
  const page = {
    ...ANSWER,
    places: [ROW, off],
    levels: { ...ANSWER.levels, place: [...ANSWER.levels.place, "off"] },
  };

  it("accepts Off in a write, the saved row and the list", () => {
    const write = {
      ...BOT,
      provider: "slack",
      place: off.place,
      thread: null,
      level: off.level,
      updatedAt: off.updatedAt,
    };
    expect(connectorPlaceLevelWriteSchema.parse(write)).toEqual(write);
    expect(connectorPlaceAnswerSchema.parse({ place: off })).toEqual({
      place: off,
    });
    expect(connectorPlacesResponseSchema.parse(page)).toEqual(page);
  });

  it("lets a reader without Off keep the other rows and choices", () => {
    expect(connectorPlacesResponseReaderSchema.parse(page)).toEqual(ANSWER);
  });

  it("allows four choices and refuses a fifth", () => {
    const place = [...ANSWER.levels.thread, "off"];
    const levels = { ...ANSWER.levels, place };
    expect(
      connectorPlacesResponseSchema.parse({ ...page, levels }).levels,
    ).toEqual(levels);
    expect(
      connectorPlacesResponseSchema.safeParse({
        ...page,
        levels: { ...levels, place: [...place, "off"] },
      }).success,
    ).toBe(false);
  });
});

describe("pausing a bot in one service", () => {
  const pause = { at: "2026-12-12T08:30:00+01:00", byName: "Ana" };

  it("names the bot and service, never a single installation", () => {
    const write = { ...BOT, provider: "discord", paused: true };
    expect(connectorPlacesPauseWriteSchema.parse(write)).toEqual(write);
    expect(
      connectorPlacesPauseWriteSchema.safeParse({ ...write, installKey: "a" })
        .success,
    ).toBe(false);
    expect(
      connectorPlacesPauseWriteSchema.safeParse({ ...write, paused: "false" })
        .success,
    ).toBe(false);
  });

  it.each([pause, { ...pause, byName: null }, null])(
    "reads a saved state in the list and the write answer (%j)",
    (paused) => {
      const page = { ...ANSWER, paused };
      expect(connectorPlacesResponseSchema.parse(page)).toEqual(page);
      expect(connectorPlacesResponseReaderSchema.parse(page)).toEqual(page);
      expect(connectorPlacesPauseAnswerSchema.parse({ paused })).toEqual({
        paused,
      });
    },
  );

  it("ignores new fields only on the reading side", () => {
    const paused = { ...pause, later: true };
    expect(connectorPlacesPauseAnswerSchema.safeParse({ paused }).success).toBe(
      false,
    );
    expect(
      connectorPlacesPauseAnswerReaderSchema.parse({ paused, later: true }),
    ).toEqual({ paused: pause });
  });

  it("keeps the list without offering pause on an unreadable state", () => {
    const paused = { ...pause, at: "yesterday" };
    expect(
      connectorPlacesPauseAnswerReaderSchema.safeParse({ paused }).success,
    ).toBe(false);
    expect(
      connectorPlacesResponseReaderSchema.parse({ ...ANSWER, paused }),
    ).toEqual(ANSWER);
  });
});
