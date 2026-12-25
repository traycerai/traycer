import { markCourierExchange } from "@/components/courier/courier-bot-exchanges";
import type { OldHistoryCut } from "@/lib/chat/old-history-cut";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { describe, expect, it } from "vitest";
import {
  assistant,
  hydrated,
  kinds,
  MINUTE,
  NOON,
  options,
  person,
  sent,
} from "../../__tests__/fixtures";
import { TranscriptItems, type ListItem } from "../../items";
import {
  authorsOf,
  isOtherPerson,
  sameAuthors,
  withFaces,
  type Authors,
} from "../runs";

const VIEWER = "viewer";

function laid(
  messages: ReadonlyArray<ChatMessage>,
  cut: OldHistoryCut | null,
): ReadonlyArray<ListItem> {
  return new TranscriptItems().build(
    messages.map(hydrated),
    options(true, cut),
    null,
  );
}

function turn(
  index: number,
  at: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  return assistant(index, at, segments, false);
}

function reply(id: string): MessageSegment {
  return sent(id, "A made-up answer.", NOON);
}

function line(id: string): MessageSegment {
  return markCourierExchange(sent(id, "A message to another chat.", NOON), {
    direction: "sent",
    peers: ["chat-made-up"],
    messages: 1,
    failed: 0,
    failedPeers: [],
    messageId: null,
  });
}

function card(id: string): MessageSegment {
  return {
    id,
    kind: "artifact_operation",
    operation: "create",
    artifactKind: "spec",
    artifactId: "artifact-made-up",
    title: "A made-up plan",
    change: null,
    changedAt: NOON,
  };
}

/** Each item beside the times and the setup line, with the face it stands by. */
function faces(messages: ReadonlyArray<ChatMessage>) {
  const items = laid(messages, null);
  const authors = authorsOf(items, VIEWER);
  return items
    .filter((item) => item.kind !== "time" && item.kind !== "setup")
    .map((item) => [item.kind, authors.get(item.key) ?? null]);
}

function fromSlack(traycerUserId: string | null): ChatMessage {
  return {
    ...person(1, NOON, VIEWER),
    slackMessage: {
      kind: "slack",
      content: { type: "doc", content: [] },
      author: {
        displayName: "Made Up",
        slackUserId: "U-made-up",
        traycerUserId,
      },
      ts: "1.000100",
      trigger: "mention",
      followUp: false,
      omitted: [],
    },
  };
}

describe("authorsOf", () => {
  it("opens the bot's run once over replies and turns, and again after a person", () => {
    expect(
      faces([
        turn(1, NOON, [reply("a"), reply("b")]),
        turn(2, NOON, [reply("c")]),
        person(3, NOON, "person-a"),
        turn(4, NOON, [reply("d")]),
      ]),
    ).toEqual([
      ["reply", "bot-opens"],
      ["reply", "bot"],
      ["reply", "bot"],
      ["person", "person"],
      ["reply", "bot-opens"],
    ]);
  });

  it("opens a new run after a time between two replies", () => {
    const later = NOON + 10 * MINUTE;
    const messages = [
      turn(1, NOON, [reply("a")]),
      turn(2, later, [sent("b", "A later made-up answer.", later)]),
    ];

    expect(kinds(laid(messages, null))).toEqual([
      "time",
      "reply",
      "time",
      "reply",
    ]);
    expect(faces(messages)).toEqual([
      ["reply", "bot-opens"],
      ["reply", "bot-opens"],
    ]);
  });

  it("counts a card inside a run as part of it", () => {
    expect(faces([turn(1, NOON, [reply("a"), card("b"), reply("c")])])).toEqual(
      [
        ["reply", "bot-opens"],
        ["card", "bot"],
        ["reply", "bot"],
      ],
    );
  });

  it("gives a line no face, and ends a run only at a turn of nothing but lines", () => {
    expect(
      faces([
        turn(1, NOON, [reply("a"), line("b"), reply("c")]),
        turn(2, NOON, [line("d"), line("e")]),
        turn(3, NOON, [reply("f")]),
        turn(4, NOON, [line("g")]),
        turn(5, NOON, [line("h"), reply("i")]),
      ]),
    ).toEqual([
      ["reply", "bot-opens"],
      ["card", null],
      ["reply", "bot"],
      ["card", null],
      ["card", null],
      ["reply", "bot-opens"],
      ["card", null],
      ["card", null],
      ["reply", "bot-opens"],
    ]);
  });
});

describe("isOtherPerson", () => {
  it("counts members and Slack authors, but not the reader writing from Slack", () => {
    expect(isOtherPerson(person(1, NOON, "person-a"), VIEWER)).toBe(true);
    expect(isOtherPerson(fromSlack(null), VIEWER)).toBe(true);
    expect(isOtherPerson(fromSlack("person-a"), VIEWER)).toBe(true);
    expect(isOtherPerson(fromSlack(VIEWER), VIEWER)).toBe(false);
  });
});

describe("withFaces", () => {
  const messages = [
    person(1, NOON, "person-a"),
    turn(2, NOON, [reply("a")]),
    person(3, NOON + 20 * MINUTE, "person-a"),
    turn(4, NOON + 20 * MINUTE, [
      sent("b", "A later made-up answer.", NOON + 20 * MINUTE),
    ]),
  ];

  it("drops the older conversation at a fold, all of it when whole, and nothing without a cut", () => {
    const fold: OldHistoryCut = { kind: "fold", before: NOON + 10 * MINUTE };
    const whole: OldHistoryCut = { kind: "whole" };
    const uncut = laid(messages, null);

    expect(kinds(withFaces(laid(messages, fold), fold))).toEqual([
      "time",
      "person",
      "reply",
    ]);
    expect(withFaces(laid(messages, whole), whole)).toEqual([]);
    expect(withFaces(uncut, null)).toBe(uncut);
  });
});

describe("sameAuthors", () => {
  it("compares every key and value, and null only with null", () => {
    const authors: Authors = new Map([["a", "bot-opens"]]);

    expect(sameAuthors(authors, new Map(authors))).toBe(true);
    expect(sameAuthors(authors, new Map([["a", "bot"]]))).toBe(false);
    expect(sameAuthors(authors, new Map([...authors, ["b", "bot"]]))).toBe(
      false,
    );
    expect(sameAuthors(null, authors)).toBe(false);
    expect(sameAuthors(authors, null)).toBe(false);
    expect(sameAuthors(null, null)).toBe(true);
  });
});
