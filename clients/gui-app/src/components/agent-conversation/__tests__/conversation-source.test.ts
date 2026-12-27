import { describe, expect, it } from "vitest";
import {
  conversationSource,
  drawnMessages,
  feedToRead,
  openedConversation,
  type ConversationAction,
  type ConversationSource,
  type PairSource,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import {
  personComputer,
  relaysThrough,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import { pairCursor, pairEvent, pairPosition } from "./pair-read-fixtures";

const PERSON = "person";
const TEAM = "team:launch";
const OTHER_TEAM = "team:docs";

const SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b"]),
};
const OTHER_SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b", "thread-b"]),
};

function opened(
  sides: AgentConversationSides,
  feed: string | null,
): ConversationSource {
  return openedConversation({
    readId: 0,
    sidesKey: "sides",
    sides,
    feed,
    onScreen: null,
    reach: "some",
    refused: new Set(),
  });
}

function pairOf(source: ConversationSource): PairSource {
  if (source.kind !== "pair") throw new Error("expected the pair's pages");
  return source;
}

function after(
  source: ConversationSource,
  ...actions: ReadonlyArray<ConversationAction>
): ConversationSource {
  return actions.reduce(conversationSource, source);
}

/** The newest page holding the messages numbered `ids`, with none older. */
function newest(
  ids: ReadonlyArray<number>,
): Extract<PairStep, { type: "newest" }> {
  return {
    type: "newest",
    pages: [
      {
        result: "page",
        events: ids.map((id) =>
          pairEvent({
            id,
            from: "bot-a",
            to: "bot-b",
            messageText: `message ${String(id)}`,
            originRefId: `receipt-${String(id)}`,
          }),
        ),
        next: null,
        resumeCursor: pairCursor(9),
      },
    ],
  };
}

/** `step` of the read there is. */
function reading(
  source: ConversationSource,
  step: PairStep,
): ConversationSource {
  const { readId } = pairOf(source).read;
  return after(source, { type: "read", readId, step });
}

function drawnIds(source: ConversationSource): number[] {
  return drawnMessages(pairOf(source).read).events.map((event) => event.id);
}

/** The other chats, or feed, that the read starts again for. */
function startAgain(
  sides: AgentConversationSides,
  feed: string,
): ConversationAction {
  return { type: "start", sidesKey: "others", sides, feed };
}

const PAIR = opened(SIDES, PERSON);
const READ = reading(PAIR, newest([8, 9]));
const FEED = after(PAIR, { type: "leave" });
const DENIED = after(PAIR, { type: "denied", feed: PERSON });

const ACTIONS: ReadonlyArray<ConversationAction> = [
  startAgain(OTHER_SIDES, TEAM),
  { type: "read", readId: 0, step: newest([9]) },
  { type: "leave" },
  { type: "reach", reach: "none" },
  { type: "denied", feed: TEAM },
];

describe("conversationSource", () => {
  it.each([
    { what: "chats", start: startAgain(OTHER_SIDES, PERSON) },
    { what: "feed", start: startAgain(SIDES, TEAM) },
  ])(
    "starts again with nothing read for another $what, over the list there was",
    ({ start }) => {
      const { read } = pairOf(after(READ, start));

      expect(read.readId).toBe(pairOf(READ).read.readId + 1);
      expect(read.events.size).toBe(0);
      expect(read.opening).toBeNull();
      expect(drawnMessages(read)).toEqual(drawnMessages(pairOf(READ).read));
    },
  );

  it("replaces the list there was as a whole, once the newest page is in", () => {
    const started = after(READ, startAgain(OTHER_SIDES, TEAM));

    const { read } = pairOf(reading(started, newest([9])));

    expect(drawnMessages(read)).toMatchObject({
      readId: read.readId,
      sides: OTHER_SIDES,
    });
    expect(drawnIds(reading(started, newest([9])))).toEqual([9]);
  });

  it("keeps the first list through two starts before a page is in", () => {
    const twice = after(
      READ,
      startAgain(OTHER_SIDES, PERSON),
      startAgain(SIDES, TEAM),
    );

    expect(drawnMessages(pairOf(twice).read)).toEqual(
      drawnMessages(pairOf(READ).read),
    );
  });

  it("hears nothing of a read that is over", () => {
    const started = after(READ, startAgain(SIDES, TEAM));
    const { readId } = pairOf(READ).read;

    expect(after(started, { type: "read", readId, step: newest([5]) })).toBe(
      started,
    );
  });

  it.each(ACTIONS)("does not leave the whole feed on $type", (action) => {
    expect(conversationSource(FEED, action)).toBe(FEED);
  });

  it("leaves the whole feed once the person is refused", () => {
    expect(after(FEED, { type: "denied", feed: PERSON })).toEqual(DENIED);
  });

  it.each([...ACTIONS, { type: "denied", feed: PERSON } as const])(
    "does not leave a denial on $type",
    (action) => {
      expect(DENIED).toEqual({ kind: "denied" });
      expect(conversationSource(DENIED, action)).toBe(DENIED);
    },
  );

  it("takes what is drawn along to the whole feed", () => {
    const left = after(READ, { type: "leave" });

    expect(left).toEqual({
      kind: "feed",
      held: drawnMessages(pairOf(READ).read),
    });
  });

  it("drops what it took along to the whole feed when the refusal is of that feed", () => {
    const team = reading(opened(SIDES, TEAM), newest([9]));

    const left = after(team, { type: "leave" }, { type: "denied", feed: TEAM });

    expect(left).toEqual({ kind: "feed", held: null });
  });

  it("goes to the whole feed with what is drawn when the chats become too many", () => {
    const many = Array.from({ length: 11 }, (_, index) => String(index));

    const left = after(
      READ,
      startAgain({ a: new Set(many), b: new Set(many) }, PERSON),
    );

    expect(left).toEqual(after(READ, { type: "leave" }));
  });

  it("starts again without the refused team's messages, and never reads its feed again", () => {
    const team = reading(opened(SIDES, TEAM), newest([9]));

    const refused = pairOf(after(team, { type: "denied", feed: TEAM }));

    expect(refused.read.feed).toBeNull();
    expect(drawnIds(refused)).toEqual([]);
    expect(refused.refused).toEqual(new Set([TEAM]));
    const next = pairOf(after(refused, startAgain(SIDES, PERSON)));
    expect(next.refused).toBe(refused.refused);
  });

  it("keeps the messages of another feed on screen when a team refuses", () => {
    const team = after(READ, startAgain(SIDES, TEAM));

    const refused = pairOf(after(team, { type: "denied", feed: TEAM }));

    expect(drawnMessages(refused.read)).toEqual(
      drawnMessages(pairOf(READ).read),
    );
  });

  it("does not start again for a refusal it has been told of", () => {
    const refused = after(opened(SIDES, TEAM), { type: "denied", feed: TEAM });
    const next = reading(
      after(refused, startAgain(SIDES, PERSON)),
      newest([9]),
    );

    expect(after(next, { type: "denied", feed: TEAM })).toBe(next);
  });

  it("reads 32 chats against one in a single read", () => {
    const a = Array.from({ length: 32 }, (_, index) => `bot-${String(index)}`);

    const wide = opened({ a: new Set(a), b: new Set(["bot-b"]) }, PERSON);

    expect(pairOf(wide).read.reads).toEqual([
      { sides: { a, b: ["bot-b"] }, before: null },
    ]);
  });

  it("draws nothing from before an older place until its page is in", () => {
    const [page] = newest([8, 9]).pages;
    const read = reading(PAIR, {
      type: "newest",
      pages: [{ ...page, next: pairPosition(9) }],
    });

    expect(drawnIds(read)).toEqual([9]);
  });
});

describe("feedToRead", () => {
  const MINE = personComputer("mine");
  const LAUNCH = teamComputer("launch", "launch");
  const DOCS = teamComputer("docs", "docs");

  it.each([
    { current: null, listed: [LAUNCH, MINE], refused: [], feed: TEAM },
    { current: PERSON, listed: [LAUNCH, MINE], refused: [], feed: PERSON },
    { current: PERSON, listed: [DOCS, LAUNCH], refused: [], feed: OTHER_TEAM },
    {
      current: null,
      listed: [LAUNCH, DOCS],
      refused: [TEAM],
      feed: OTHER_TEAM,
    },
    { current: null, listed: [LAUNCH], refused: [TEAM], feed: null },
    { current: PERSON, listed: [], refused: [], feed: PERSON },
  ])(
    "is $feed after $current when $listed.length are listed and $refused refused",
    ({ current, listed, refused, feed }) => {
      const relays = relaysThrough(listed);
      const input = { current, relays, refused: new Set(refused) };

      expect(feedToRead({ ...input, noneDialable: false })).toBe(feed);
    },
  );

  it("changes to nobody's by a list of computers that cannot be dialed, and starts by it", () => {
    const input = {
      relays: relaysThrough([LAUNCH]),
      noneDialable: true,
      refused: new Set<string>(),
    };

    expect(feedToRead({ ...input, current: PERSON })).toBe(PERSON);
    expect(feedToRead({ ...input, current: null })).toBe(TEAM);
  });
});
