import { describe, expect, it } from "vitest";
import {
  conversationSource,
  openedConversation,
  type ConversationAction,
  type ConversationSource,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import { pairCursor, pairEvent } from "./pair-read-fixtures";

const SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b"]),
};
const OTHER_SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b", "thread-b"]),
};

function row(id: number) {
  return pairEvent({
    id,
    from: "bot-a",
    to: "bot-b",
    messageText: `Row ${String(id)}`,
    originRefId: `receipt-${String(id)}`,
  });
}

const PAGE: PairStep = {
  type: "newest",
  from: "host-a",
  pages: [
    {
      result: "page",
      events: [
        pairEvent({
          id: 9,
          from: "bot-a",
          to: "bot-b",
          messageText: "Page row",
          originRefId: "receipt-9",
        }),
      ],
      before: null,
      resumeCursor: pairCursor(9),
    },
  ],
};

const PAIR = openedConversation(SIDES, "sides");
const FEED = conversationSource(PAIR, { type: "leave", key: "sides" });
const DENIED = conversationSource(PAIR, { type: "denied" });

const ACTIONS: ReadonlyArray<ConversationAction> = [
  { type: "sides", key: "others", sides: OTHER_SIDES },
  { type: "read", key: "sides", step: PAGE },
  { type: "leave", key: "sides" },
  { type: "waiting", key: "sides", waiting: true },
  { type: "denied" },
];

describe("conversationSource", () => {
  it("starts on the pair read, and on the feed once that one has left it", () => {
    expect(PAIR.kind).toBe("pair");
    expect(FEED).toEqual({ kind: "feed", held: [] });
  });

  it.each<ConversationSource>([PAIR, FEED, DENIED])(
    "goes from $kind to denied on a denial",
    (source) => {
      expect(conversationSource(source, { type: "denied" })).toEqual({
        kind: "denied",
      });
    },
  );

  it.each(ACTIONS)("stays denied through $type", (action) => {
    expect(conversationSource(DENIED, action)).toBe(DENIED);
  });

  it.each<ConversationAction>([
    { type: "read", key: "others", step: PAGE },
    { type: "read", key: "others", step: { type: "askOlder" } },
    { type: "leave", key: "others" },
    { type: "waiting", key: "others", waiting: true },
  ])("changes nothing on a $type for other sides", (action) => {
    expect(conversationSource(PAIR, action)).toBe(PAIR);
  });

  it("starts the read again when the sides change, and not once it has left", () => {
    const read = conversationSource(PAIR, {
      type: "read",
      key: "sides",
      step: PAGE,
    });
    const change: ConversationAction = {
      type: "sides",
      key: "others",
      sides: OTHER_SIDES,
    };

    expect(conversationSource(read, change)).toEqual(
      openedConversation(OTHER_SIDES, "others"),
    );
    expect(conversationSource(FEED, change)).toBe(FEED);
  });

  it("takes the shown messages along when it leaves the pair read", () => {
    const read = conversationSource(PAIR, {
      type: "read",
      key: "sides",
      step: PAGE,
    });

    const left = conversationSource(read, { type: "leave", key: "sides" });

    expect(
      left.kind === "feed" ? left.held.map((event) => event.id) : null,
    ).toEqual([9]);
  });

  it("keeps the older messages when a newest page holds only some rows already in", () => {
    const newestFrom = (
      from: string,
      ids: ReadonlyArray<number>,
      before: number,
    ): ConversationAction => ({
      type: "read",
      key: "sides",
      step: {
        type: "newest",
        from,
        pages: [
          {
            result: "page",
            events: ids.map(row),
            before: pairCursor(before),
            resumeCursor: pairCursor(ids[ids.length - 1]),
          },
        ],
      },
    });
    const first = conversationSource(PAIR, newestFrom("host-a", [4, 9], 3));
    const next = conversationSource(first, newestFrom("host-b", [9, 11], 8));

    const left = conversationSource(next, { type: "leave", key: "sides" });

    expect(
      left.kind === "feed" ? left.held.map((event) => event.id) : null,
    ).toEqual([4, 9, 11]);
  });

  it("reads 32 chats against one in a single read", () => {
    const a = Array.from({ length: 32 }, (_, index) => `bot-${String(index)}`);

    const opened = openedConversation(
      { a: new Set(a), b: new Set(["bot-b"]) },
      "wide",
    );

    expect(opened.kind === "pair" ? opened.read.reads : null).toEqual([
      { sides: { a, b: ["bot-b"] }, before: null },
    ]);
  });

  it("marks a tab as waiting, which still leaves and is still denied", () => {
    const waiting = conversationSource(PAIR, {
      type: "waiting",
      key: "sides",
      waiting: true,
    });

    expect(PAIR).toMatchObject({ waiting: false });
    expect(waiting).toMatchObject({ kind: "pair", waiting: true });
    expect(
      conversationSource(waiting, {
        type: "waiting",
        key: "sides",
        waiting: false,
      }),
    ).toMatchObject({ waiting: false });
    expect(
      conversationSource(waiting, { type: "leave", key: "sides" }),
    ).toEqual(FEED);
    expect(conversationSource(waiting, { type: "denied" })).toEqual(DENIED);
  });
});
