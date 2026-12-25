import type { ChatMessage } from "@/stores/composer/chat-store";
import { describe, expect, it } from "vitest";
import { TranscriptItems, type ListItem } from "../items";
import type { Unseen } from "../unseen";
import { TranscriptView } from "../view-rows";
import {
  assistant,
  hydrated,
  kinds,
  MINUTE,
  NOON,
  options,
  person,
  prose,
  sent,
  step,
  unseenBetween,
  viewInput,
} from "./fixtures";

const WHOLE_FOCUSED = options(true, null);

function laid(
  messages: ReadonlyArray<ChatMessage>,
  unseen: Unseen | null,
): ReadonlyArray<ListItem> {
  return new TranscriptItems().build(
    messages.map(hydrated),
    WHOLE_FOCUSED,
    unseen,
  );
}

function joins(items: ReadonlyArray<ListItem>) {
  return items.flatMap((item) =>
    item.kind === "person" || item.kind === "reply"
      ? [[item.joinTop, item.joinBottom]]
      : [],
  );
}

function answer(index: number, at: number): ChatMessage {
  return assistant(
    index,
    at,
    [sent(`sent-${index}`, "A made-up answer.", at)],
    false,
  );
}

describe("times", () => {
  it("stands above the first message and after a pause, not inside one", () => {
    const items = laid(
      [
        person(1, NOON, "person-a"),
        person(2, NOON + 4 * MINUTE, "person-a"),
        person(3, NOON + 9 * MINUTE, "person-a"),
      ],
      null,
    );

    expect(kinds(items)).toEqual([
      "time",
      "person",
      "person",
      "time",
      "person",
    ]);
  });

  it("stands at a new day even a minute later", () => {
    const midnight = new Date(2030, 4, 16).getTime();
    const items = laid(
      [
        person(1, midnight - MINUTE / 2, "person-a"),
        person(2, midnight + MINUTE / 2, "person-a"),
      ],
      null,
    );

    expect(kinds(items)).toEqual(["time", "person", "time", "person"]);
  });
});

describe("bubble joins", () => {
  it("joins neighbours of one sender and not of another", () => {
    const items = laid(
      [
        person(1, NOON, "person-a"),
        person(2, NOON, "person-a"),
        person(3, NOON, "person-b"),
        answer(4, NOON),
        answer(5, NOON),
      ],
      null,
    );

    expect(joins(items)).toEqual([
      [false, true],
      [true, false],
      [false, false],
      [false, true],
      [true, false],
    ]);
  });

  it("breaks at a time row", () => {
    const items = laid(
      [person(1, NOON, "person-a"), person(2, NOON + 10 * MINUTE, "person-a")],
      null,
    );

    expect(joins(items)).toEqual([
      [false, false],
      [false, false],
    ]);
  });

  it("does not join a message relayed from outside to the person's own", () => {
    const relayed: ChatMessage = {
      ...person(2, NOON, "person-a"),
      slackMessage: undefined,
      externalMessage: {
        sender: { displayName: "Outside", provider: "made-up" },
        replyable: false,
        late: false,
        occurredAt: NOON,
      },
    };
    const items = laid([person(1, NOON, "person-a"), relayed], null);

    expect(kinds(items)).toEqual(["time", "person", "person"]);
    expect(joins(items)).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});

describe("the New line", () => {
  const messages = [
    answer(1, NOON),
    answer(2, NOON + MINUTE),
    answer(3, NOON + 2 * MINUTE),
  ];

  it("stands once, above the first unseen reply, and breaks the join", () => {
    const items = laid(messages, unseenBetween(NOON, NOON + 2 * MINUTE));

    expect(kinds(items)).toEqual(["time", "reply", "new", "reply", "reply"]);
    expect(joins(items)).toEqual([
      [false, false],
      [false, true],
      [true, false],
    ]);
    expect(items.find((item) => item.kind === "new")).toMatchObject({
      rowId: "message-2",
      count: 2,
      more: false,
    });
  });

  it("is not drawn when no reply falls in the range", () => {
    const own = person(4, NOON + 3 * MINUTE, "person-a");
    const items = laid(
      [...messages, own],
      unseenBetween(NOON + 2 * MINUTE, NOON + 3 * MINUTE),
    );

    expect(kinds(items)).not.toContain("new");
  });
});

describe("a conversation from before bots in tasks", () => {
  const cut = { kind: "fold", before: NOON + MINUTE } as const;
  const turn = (index: number, at: number) =>
    assistant(
      index,
      at,
      [
        prose(`text-${index}`, "Made-up prose.", false),
        step(`step-${index}`),
        sent(`sent-${index}`, "Made-up answer.", at),
      ],
      false,
    );
  const messages = [turn(1, NOON), turn(2, NOON + 2 * MINUTE)];

  function folded(open: boolean): ReadonlyArray<ListItem> {
    const view = new TranscriptView().build(
      viewInput(messages, true, { cut, open }),
    );
    return new TranscriptItems().build(view.rows, options(true, cut), null);
  }

  it("is one item while closed", () => {
    const items = folded(false);

    expect(items.filter((item) => item.kind === "fold")).toHaveLength(1);
    expect(items.some((item) => item.rowId === "message-1")).toBe(false);
    expect(items.some((item) => item.rowId === "message-2")).toBe(true);
  });

  it("draws older rows as Detailed and newer ones as Focused when open", () => {
    const items = folded(true);
    const of = (rowId: string) =>
      kinds(items.filter((item) => item.rowId === rowId)).filter(
        (kind) => kind !== "time",
      );

    expect(of("message-1")).toEqual(["prose", "work", "reply", "footer"]);
    expect(of("message-2")).toEqual(["reply"]);
  });
});
