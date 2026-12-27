import { describe, expect, it } from "vitest";
import {
  conversationSource,
  messagesOf,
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

const PAGE: PairStep = {
  type: "newest",
  feed: "person",
  hostId: "host-a",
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

const PAIR = openedConversation(SIDES, "sides", new Map());
const FEED = conversationSource(PAIR, { type: "leave", key: "sides" });
const DENIED = conversationSource(PAIR, { type: "denied" });

const ACTIONS: ReadonlyArray<ConversationAction> = [
  { type: "sides", key: "others", sides: OTHER_SIDES },
  { type: "read", key: "sides", step: PAGE },
  { type: "leave", key: "sides" },
  { type: "reach", key: "sides", reach: "none" },
  { type: "denied" },
];

describe("conversationSource", () => {
  it("starts on the pair read, and on the feed once that one has left it", () => {
    expect(PAIR.kind).toBe("pair");
    expect(FEED).toEqual({ kind: "feed", held: new Map() });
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
    { type: "read", key: "others", step: { type: "askOlder", of: {} } },
    { type: "leave", key: "others" },
    { type: "reach", key: "others", reach: "failed" },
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

    const changed = conversationSource(read, change);

    if (changed.kind !== "pair") throw new Error("expected the pair read");
    expect(changed).toMatchObject({ key: "others", sides: OTHER_SIDES });
    expect(changed.read.feeds.size).toBe(0);
    expect(messagesOf(changed.read.earlier).map((event) => event.id)).toEqual([
      9,
    ]);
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
      left.kind === "feed"
        ? messagesOf(left.held).map((event) => event.id)
        : null,
    ).toEqual([9]);
  });

  it("reads 32 chats against one in a single read", () => {
    const a = Array.from({ length: 32 }, (_, index) => `bot-${String(index)}`);

    const opened = openedConversation(
      { a: new Set(a), b: new Set(["bot-b"]) },
      "wide",
      new Map(),
    );

    expect(opened.kind === "pair" ? opened.read.newest : null).toEqual([
      { sides: { a, b: ["bot-b"] }, before: null },
    ]);
  });

  it.each(["none", "failed"] as const)(
    "holds the %s reach, keeping what was read, and still leaves and is denied",
    (reach) => {
      const read = conversationSource(PAIR, {
        type: "read",
        key: "sides",
        step: PAGE,
      });

      const reached = conversationSource(read, {
        type: "reach",
        key: "sides",
        reach,
      });

      if (read.kind !== "pair" || reached.kind !== "pair") {
        throw new Error("expected the pair read");
      }
      expect(read.reach).toBe("some");
      expect(reached.reach).toBe(reach);
      expect(reached.read).toBe(read.read);
      expect(
        conversationSource(reached, {
          type: "reach",
          key: "sides",
          reach: "some",
        }),
      ).toEqual(read);
      expect(
        conversationSource(reached, { type: "leave", key: "sides" }),
      ).toEqual(conversationSource(read, { type: "leave", key: "sides" }));
      expect(conversationSource(reached, { type: "denied" })).toEqual(DENIED);
    },
  );
});
