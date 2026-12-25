import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { describe, expect, it, vi } from "vitest";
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
  viewInput,
} from "./fixtures";

const ask = person(1, NOON, "person-a");

function turn(segments: ReadonlyArray<MessageSegment>): ChatMessage {
  return assistant(2, NOON + MINUTE, segments, true);
}

function detailed() {
  const view = new TranscriptView();
  const layout = new TranscriptItems();
  const build = (messages: ReadonlyArray<ChatMessage>) =>
    layout.build(
      view.build(viewInput(messages, false, null)).rows,
      options(false, null),
      null,
    );
  return { layout, build };
}

/** One listener on every place, as the mounted rows have. */
function watchAll(layout: TranscriptItems) {
  return layout.places.map((place) => {
    const listener = vi.fn();
    layout.watch(place, listener);
    return listener;
  });
}

function held(layout: TranscriptItems): ReadonlyArray<ListItem> {
  return layout.places.map((place) => layout.now(place));
}

function expectSameItems(
  actual: ReadonlyArray<ListItem>,
  expected: ReadonlyArray<ListItem>,
) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((item, index) => expect(item).toBe(expected[index]));
}

const words = prose("text-1", "Made-up words", true);

describe("an update that only changes what one item holds", () => {
  it.each<[string, MessageSegment, MessageSegment]>([
    ["words that grow", words, prose("text-1", "Made-up words, more", true)],
    [
      "a thought that grows",
      thought("thought-1", "Hmm"),
      thought("thought-1", "Hmm, so"),
    ],
    ["a step that completes", runningStep("step-1"), step("step-1")],
  ])("keeps the array and tells one row: %s", (_, was, is) => {
    const { layout, build } = detailed();
    const before = build([ask, turn([was])]);
    const places = layout.places;
    const listeners = watchAll(layout);

    const after = build([ask, turn([is])]);
    const changed = after.findIndex((item, index) => item !== before[index]);
    layout.publish();

    expect(layout.places).toBe(places);
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(listeners.map((listener) => listener.mock.calls.length)).toEqual(
      places.map((__, index) => (index === changed ? 1 : 0)),
    );
    expectSameItems(held(layout), after);
  });

  it("gives the row the newest of two builds before one publish", () => {
    const { layout, build } = detailed();
    build([ask, turn([words])]);
    const listeners = watchAll(layout);

    build([ask, turn([prose("text-1", "Made-up words, more", true)])]);
    const newest = build([
      ask,
      turn([prose("text-1", "Made-up words, more still", true)]),
    ]);
    layout.publish();

    expectSameItems(held(layout), newest);
    expect(held(layout)).toContainEqual(
      expect.objectContaining({ text: "Made-up words, more still" }),
    );
    expect(
      listeners.reduce((sum, listener) => sum + listener.mock.calls.length, 0),
    ).toBe(1);
  });

  it.each([
    ["published", true],
    ["not yet published", false],
  ])("is in the new array when an item is added, %s", (_, publish) => {
    const { layout, build } = detailed();
    build([ask, turn([words])]);
    const places = layout.places;
    const grown = prose("text-1", "Made-up words, more", true);
    build([ask, turn([grown])]);
    if (publish) layout.publish();

    const added = build([ask, turn([grown, step("step-1")])]);

    expect(layout.places).not.toBe(places);
    expectSameItems(layout.places, added);
    expectSameItems(held(layout), added);
  });
});

describe("a reply directly above a Traycer notice", () => {
  const answered = assistant(
    2,
    NOON + MINUTE,
    [sent("sent-2", "A made-up answer.", NOON + MINUTE)],
    false,
  );
  const notice: ChatMessage = {
    ...person(3, NOON + 2 * MINUTE, "person-a"),
    content: "A made-up notice.",
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: "Traycer",
      expectReply: false,
      responseId: null,
    },
  };
  const later = (state: MessageSegment) =>
    assistant(
      4,
      NOON + 3 * MINUTE,
      [sent("sent-4", "Looking.", NOON + 3 * MINUTE), state],
      true,
    );

  it.each([
    ["Focused", true],
    ["Detailed", false],
  ])("keeps its row through a later turn's update in %s", (_, focused) => {
    const view = new TranscriptView();
    const layout = new TranscriptItems();
    const build = (state: MessageSegment) => {
      const rows = view.build(
        viewInput([ask, answered, notice, later(state)], focused, null),
      ).rows;
      const items = layout.build(rows, options(focused, null), null);
      return {
        row: rows.find(
          (row) => row.kind === "hydrated" && row.model.id === answered.id,
        ),
        reply: items.find(
          (item) => item.kind === "reply" && item.rowId === answered.id,
        ),
      };
    };

    const before = build(runningStep("step-1"));
    // More than words changed, so every pass over the chat runs again.
    const after = build(step("step-1"));

    expect(before.row).toMatchObject({ model: { closeToNext: true } });
    expect(before.reply).toBeDefined();
    expect(after.row).toBe(before.row);
    expect(after.reply).toBe(before.reply);
  });
});
