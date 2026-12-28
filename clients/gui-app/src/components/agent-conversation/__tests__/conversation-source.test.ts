import { describe, expect, it } from "vitest";
import {
  conversationSource,
  drawnMessages,
  feedToRead,
  openedConversation,
  type ConversationAction,
  type ConversationSource,
  type PagedConversationSource,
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
    read: { readId: 0, sidesKey: "sides", sides, feed },
    onScreen: null,
    waits: false,
    refused: new Set(),
  });
}

function pairOf(source: ConversationSource): PagedConversationSource {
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
const FEED = after(PAIR, { type: "leave", readId: 0 });
const DENIED = after(PAIR, { type: "denied", feed: PERSON });

/** Actions for a read, also sent after it has been replaced. */
const OF_THE_PAGES: ReadonlyArray<ConversationAction> = [
  { type: "read", readId: 0, step: newest([9]) },
  { type: "leave", readId: 0 },
  { type: "wait", waits: true },
];

const ACTIONS: ReadonlyArray<ConversationAction> = [
  ...OF_THE_PAGES,
  startAgain(OTHER_SIDES, TEAM),
  { type: "denied", feed: TEAM },
  { type: "denied", feed: PERSON },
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

  it("starts the fallback with a fresh backward cursor", () => {
    expect(FEED).toMatchObject({
      kind: "feed",
      read: {
        readId: 1,
        sidesKey: "sides",
        sides: SIDES,
        opening: null,
        reads: [{ before: null }],
      },
    });
  });

  it("does not leave the pages for a read that is over", () => {
    const started = after(READ, startAgain(SIDES, TEAM));
    const { readId } = pairOf(READ).read;

    expect(after(started, { type: "leave", readId })).toBe(started);
  });

  it("ignores a pair response from before the switch", () => {
    expect(after(FEED, { type: "read", readId: 0, step: newest([9]) })).toBe(
      FEED,
    );
  });

  it.each([
    { what: "the feed", action: startAgain(SIDES, TEAM) },
    { what: "the chats", action: startAgain(OTHER_SIDES, PERSON) },
  ])("starts fresh fallback pages when $what change", ({ action }) => {
    expect(after(FEED, action)).toMatchObject({
      kind: "feed",
      read: { readId: 2, opening: null, reads: [{ before: null }] },
    });
  });

  it("starts a fallback read without the team's feed when it is refused", () => {
    const team = after(opened(SIDES, TEAM), { type: "leave", readId: 0 });

    const refused = after(team, { type: "denied", feed: TEAM });

    expect(refused).toMatchObject({
      kind: "feed",
      read: { readId: 2, feed: null, previous: null },
      refused: new Set([TEAM]),
    });
  });

  it("leaves the whole feed once the person is refused", () => {
    expect(after(FEED, { type: "denied", feed: PERSON })).toEqual(DENIED);
  });

  it.each(ACTIONS)("does not leave a denial on $type", (action) => {
    expect(DENIED).toEqual({ kind: "denied" });
    expect(conversationSource(DENIED, action)).toBe(DENIED);
  });

  it("starts one feed-page read when the pair has too many chats", () => {
    const many = Array.from({ length: 11 }, (_, index) => String(index));
    const sides = { a: new Set(many), b: new Set(many) };

    const left = after(READ, startAgain(sides, PERSON));

    expect(left).toMatchObject({
      kind: "feed",
      read: { readId: 1, sidesKey: "others", sides, reads: [{ before: null }] },
    });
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

    expect(pairOf(wide).read.reads).toMatchObject([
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
