import type { ChatMessage } from "@/stores/composer/chat-store";
import { describe, expect, it } from "vitest";
import { TranscriptItems, type ListItem } from "../items";
import { TranscriptView } from "../view-rows";
import {
  assistant,
  MINUTE,
  NOON,
  options,
  person,
  prose,
  runningStep,
  sent,
  step,
  thought,
  unseenBetween,
  viewInput,
} from "./fixtures";

const ask = person(1, NOON, "person-a");
const FIRST = "A first made-up paragraph.";

/** A new object for every part on every update, as the row builder makes. */
function reply(text: string, steps: number, running: boolean): ChatMessage {
  return assistant(
    2,
    NOON + MINUTE,
    [
      sent("sent-1", "On it.", NOON + MINUTE),
      prose("text-1", text, running),
      ...Array.from({ length: steps }, (_, index) => step(`step-${index}`)),
    ],
    running,
  );
}

/** The running turn with more work after its first step. */
function working(more: ChatMessage["segments"]): ReadonlyArray<ChatMessage> {
  const base = reply(`${FIRST}\n\nSecond one grows more`, 1, true);
  return [ask, { ...base, segments: [...base.segments, ...more] }];
}

/** A later turn, beside which the first one can change too. */
function later(text: string): ChatMessage {
  return assistant(
    4,
    NOON + 3 * MINUTE,
    [sent("sent-4", text, NOON + 3 * MINUTE)],
    true,
  );
}

const UPDATES: ReadonlyArray<
  readonly [string, () => ReadonlyArray<ChatMessage>]
> = [
  ["the turn starts", () => [ask, reply("A first", 0, true)]],
  ["its text grows", () => [ask, reply(FIRST, 0, true)]],
  ["a paragraph starts", () => [ask, reply(`${FIRST}\n\nSecond`, 0, true)]],
  [
    "that paragraph grows",
    () => [ask, reply(`${FIRST}\n\nSecond one grows`, 0, true)],
  ],
  [
    "it grows again",
    () => [ask, reply(`${FIRST}\n\nSecond one grows more`, 0, true)],
  ],
  [
    "a tool step is added",
    () => [ask, reply(`${FIRST}\n\nSecond one grows more`, 1, true)],
  ],
  ["a thought starts", () => working([thought("thought-1", "Hmm")])],
  ["the thought grows", () => working([thought("thought-1", "Hmm, so")])],
  [
    "a step starts running",
    () => working([thought("thought-1", "Hmm, so"), runningStep("step-run")]),
  ],
  [
    "the step completes",
    () => working([thought("thought-1", "Hmm, so"), step("step-run")]),
  ],
  [
    "a link is used, then defined further down",
    () => [ask, reply(`${FIRST} See [ref].\n\nSecond`, 1, true)],
  ],
  [
    "the definition arrives",
    () => [
      ask,
      reply(
        `${FIRST} See [ref].\n\nSecond\n\n[ref]: https://example.com`,
        1,
        true,
      ),
    ],
  ],
  [
    "the turn completes",
    () => [ask, reply(`${FIRST}\n\nSecond, done.`, 1, false)],
  ],
  [
    "another message arrives",
    () => [
      ask,
      reply(`${FIRST}\n\nSecond, done.`, 1, false),
      person(3, NOON + 2 * MINUTE, "person-a"),
    ],
  ],
  [
    "a later turn starts",
    () => [
      ask,
      reply(`${FIRST}\n\nSecond, done.`, 1, false),
      person(3, NOON + 2 * MINUTE, "person-a"),
      later("Looking."),
    ],
  ],
  [
    "two messages change at once",
    () => [
      ask,
      reply(`${FIRST}\n\nSecond, done.`, 1, false),
      {
        ...person(3, NOON + 2 * MINUTE, "person-a"),
        content: "Made-up words, edited.",
      },
      later("Still looking."),
    ],
  ],
];

/**
 * What the list draws of an item. A part of a turn keeps the `message` it was
 * first drawn with, and a finished block of prose the text it was cut from;
 * both are documented as read only when held.
 */
function drawn(item: ListItem): object {
  if (item.kind === "prose")
    return { ...item, message: null, segment: item.segment.id };
  if (item.kind === "reply" || item.kind === "running")
    return { ...item, message: null };
  return item;
}

describe.each([
  ["Focused", true],
  ["Detailed", false],
])("a long-lived list in %s", (_, focused) => {
  it("draws after every update what a new one draws", () => {
    const view = new TranscriptView();
    const layout = new TranscriptItems();
    const itemOptions = options(focused, null);
    const unseen = focused ? unseenBetween(NOON, Infinity) : null;
    for (const [name, messages] of UPDATES) {
      const input = viewInput(messages(), focused, null);
      const kept = view.build(input);
      const fresh = new TranscriptView().build(input);
      const items = layout.build(kept.rows, itemOptions, unseen);
      const whole = new TranscriptItems().build(
        fresh.rows,
        itemOptions,
        unseen,
      );

      expect(kept, name).toEqual(fresh);
      expect(items.map(drawn), name).toEqual(whole.map(drawn));

      layout.publish();
      const held = layout.places.map((place) => layout.now(place));
      expect(held, name).toHaveLength(items.length);
      held.forEach((item, index) => expect(item, name).toBe(items[index]));
    }
  });
});

describe("a finished turn whose words change", () => {
  it("gives its footer the new words, which Copy reply reads", () => {
    const view = new TranscriptView();
    const layout = new TranscriptItems();
    const build = (text: string) =>
      layout.build(
        view.build(viewInput([ask, reply(text, 0, false)], false, null)).rows,
        options(false, null),
        null,
      );
    build("First words.");
    const footer = build("Other words.").find((item) => item.kind === "footer");

    expect(footer).toMatchObject({
      message: { segments: [{ id: "sent-1" }, { markdown: "Other words." }] },
    });
  });
});

describe("a growing paragraph", () => {
  it("changes nothing in Focused for a turn that has sent nothing", () => {
    const view = new TranscriptView();
    const layout = new TranscriptItems();
    const build = (text: string) => {
      const turn = assistant(
        2,
        NOON + MINUTE,
        [prose("text-1", text, true)],
        true,
      );
      const next = view.build(viewInput([ask, turn], true, null));
      return {
        view: next,
        items: layout.build(next.rows, options(true, null), null),
      };
    };
    const before = build("A first");
    const after = build(FIRST);

    expect(after.view).toBe(before.view);
    expect(after.items).toBe(before.items);
  });

  it("leaves the finished ones the same objects", () => {
    const view = new TranscriptView();
    const layout = new TranscriptItems();
    const build = (text: string) =>
      layout.build(
        view.build(viewInput([ask, reply(text, 0, true)], false, null)).rows,
        options(false, null),
        null,
      );
    const before = build(`${FIRST}\n\nSecond`);
    const after = build(`${FIRST}\n\nSecond one grows`);

    const last = after.findLastIndex((item) => item.kind === "prose");
    expect(after.filter((item) => item.kind === "prose")).toHaveLength(2);
    expect(after).toHaveLength(before.length);
    after.forEach((item, index) => {
      if (index !== last) expect(item).toBe(before[index]);
    });
    expect(after[last]).toMatchObject({ text: "Second one grows" });
  });
});
