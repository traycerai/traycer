import { describe, expect, it, vi } from "vitest";
import {
  conversationFeeds,
  conversationList,
  openedFeeds,
  type ConversationFeeds,
  type ConversationFeedsAction,
  type ConversationTeamAction,
  type ReadTeam,
  type TeamReadStatus,
} from "@/components/agent-conversation/conversation-feeds";
import {
  conversationOf,
  type PagedConversationSource,
  type PairPosition,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import {
  pairCursor,
  pairEvent,
  pairPosition,
  type PairPage,
} from "./pair-read-fixtures";

const LAUNCH = "environment-launch";
const DOCS = "environment-docs";
const CHATS = {
  sidesKey: "pair",
  sides: { a: new Set(["bot-a"]), b: new Set(["bot-b"]) },
};
const WITH_THREAD = {
  sidesKey: "pair and thread",
  sides: { a: new Set(["bot-a"]), b: new Set(["bot-b", "thread-b"]) },
};

/** A page of the messages numbered `ids`, with older ones before `next`. */
function page(ids: ReadonlyArray<number>, next: number | null): PairPage {
  return {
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
    next: next === null ? null : pairPosition(next),
    resumeCursor: pairCursor(99),
  };
}

function after(
  feeds: ConversationFeeds,
  ...actions: ReadonlyArray<ConversationFeedsAction>
): ConversationFeeds {
  return actions.reduce(conversationFeeds, feeds);
}

function readTeam(feeds: ConversationFeeds, environmentId: string): ReadTeam {
  const team = feeds.teams.get(environmentId);
  if (team === undefined || team.kind === "denied")
    throw new Error("expected a team that is read");
  return team;
}

function person(feeds: ConversationFeeds): PagedConversationSource {
  if (feeds.person.kind === "denied")
    throw new Error("expected the person's feed");
  return feeds.person;
}

function tell(
  feeds: ConversationFeeds,
  environmentId: string,
  action: ConversationTeamAction,
): ConversationFeeds {
  return after(feeds, { type: "team", environmentId, action });
}

/** What the read there is of a feed brings, `null` for the person's. */
function brings(
  feeds: ConversationFeeds,
  environmentId: string | null,
  step: PairStep,
  keptFrom: PairPosition | null,
): ConversationFeeds {
  const { read } =
    environmentId === null ? person(feeds) : readTeam(feeds, environmentId);
  const action = {
    type: "read" as const,
    readId: read.readId,
    step,
    keptFrom,
  };
  return environmentId === null
    ? after(feeds, { type: "person", action })
    : tell(feeds, environmentId, action);
}

function newest(ids: ReadonlyArray<number>, next: number | null): PairStep {
  return { type: "newest", pages: [page(ids, next)] };
}

const NO_ASKS = { loadingOlder: false, loadOlder: null };

function listOf(feeds: ConversationFeeds) {
  return conversationList(
    conversationOf(person(feeds).read, NO_ASKS),
    feeds.teams,
    { pool: {}, askOlder: () => undefined },
  );
}

function listedIds(feeds: ConversationFeeds): number[] {
  return listOf(feeds).drawn.events.map((event) => event.id);
}

const TEAMS = after(openedFeeds(CHATS), {
  type: "teams",
  environmentIds: [LAUNCH, DOCS],
  chats: CHATS,
});
/** Everything is read: the person's 7 and 9, and 5 and 8 of one team. */
const READ = brings(
  brings(
    brings(TEAMS, null, newest([7, 9], null), null),
    LAUNCH,
    newest([5, 8], null),
    null,
  ),
  DOCS,
  newest([], null),
  null,
);

describe("the list of a conversation's feeds", () => {
  it("has each message once, back to where every feed was read", () => {
    const feeds = brings(
      brings(TEAMS, null, newest([4, 6, 8], 4), null),
      LAUNCH,
      newest([2, 5, 6, 9], 5),
      null,
    );

    expect(listedIds(feeds)).toEqual([5, 6, 8, 9]);
    expect(listOf(feeds)).toMatchObject({
      before: pairPosition(5),
      opened: false,
      complete: false,
    });
  });

  it("keeps a team's copy of a message that is deleted from the person's feed", () => {
    const both = brings(
      READ,
      LAUNCH,
      { type: "rows", events: page([7], null).events },
      null,
    );

    const feeds = brings(both, null, { type: "deleted", below: 9 }, null);

    expect(listedIds(feeds)).toEqual([5, 7, 8, 9]);
  });

  it("asks the feed that ends it for older messages once, and none while that one starts again", () => {
    const held = brings(READ, DOCS, newest([6], 6), null);
    const pool = {};
    const asked = vi.fn();
    const listed = (feeds: ConversationFeeds) =>
      conversationList(
        conversationOf(person(feeds).read, NO_ASKS),
        feeds.teams,
        { pool, askOlder: asked },
      );

    listed(held).loadOlder?.();
    const { readId } = readTeam(held, DOCS).read;
    expect(asked).toHaveBeenCalledExactlyOnceWith(DOCS, readId);
    const out = brings(held, DOCS, { type: "askOlder", of: pool }, null);
    expect(listed(out)).toMatchObject({ loadOlder: null, loadingOlder: true });

    const again = after(held, {
      type: "teams",
      environmentIds: [LAUNCH, DOCS],
      chats: WITH_THREAD,
    });
    expect(listed(again).loadOlder).toBeNull();
    expect(listedIds(again)).toEqual(listedIds(held));
  });
});

describe("a team's part of a conversation", () => {
  it("is read anew for other chats, with what there was in the list until it is in", () => {
    const started = after(READ, {
      type: "teams",
      environmentIds: [LAUNCH, DOCS],
      chats: WITH_THREAD,
    });
    expect(listedIds(started)).toEqual([5, 7, 8, 9]);
    expect(readTeam(started, LAUNCH).read).toMatchObject({
      opening: null,
      sides: WITH_THREAD.sides,
    });

    const replaced = brings(started, LAUNCH, newest([6], null), null);

    expect(listedIds(replaced)).toEqual([6, 7, 9]);
  });

  it("hears nothing of a read that is over", () => {
    const { readId } = readTeam(READ, LAUNCH).read;
    const replaced = tell(READ, LAUNCH, { type: "replaced", readId });
    expect(listedIds(replaced)).toEqual([7, 9]);

    for (const action of [
      { type: "read", readId, step: newest([1], null) },
      { type: "status", readId, status: "failed" },
      { type: "leave", readId },
      { type: "replaced", readId },
    ] as const) {
      expect(tell(replaced, LAUNCH, action)).toBe(replaced);
    }
  });

  it("has failed until it is asked again, whatever its stream still says", () => {
    const { readId } = readTeam(READ, LAUNCH).read;
    const said = (status: TeamReadStatus) =>
      ({ type: "status", readId, status }) as const;
    const failed = tell(READ, LAUNCH, said("failed"));
    expect(listOf(failed).hasFailed).toBe(true);

    expect(tell(failed, LAUNCH, said("running"))).toBe(failed);
    expect(listOf(after(failed, { type: "retry" })).hasFailed).toBe(false);
  });

  it("reads the feed's own pages once the pair's cannot be had", () => {
    const { readId } = readTeam(READ, LAUNCH).read;

    const left = tell(READ, LAUNCH, { type: "leave", readId });

    expect(readTeam(left, LAUNCH)).toMatchObject({
      kind: "feed",
      read: { readId: readId + 1, reads: [{ sides: null, before: null }] },
    });
    expect(listedIds(left)).toEqual([5, 7, 8, 9]);
  });

  it("is gone once refused, until the task is attached or the pool connected to anew", () => {
    const { readId } = readTeam(READ, LAUNCH).read;
    const refused = tell(READ, LAUNCH, { type: "denied" });
    expect(listedIds(refused)).toEqual([7, 9]);
    expect(listOf(refused)).toMatchObject({ complete: true, hasFailed: false });
    expect(after(refused, { type: "retry" })).toBe(refused);

    for (const again of [
      tell(refused, LAUNCH, { type: "attached" }),
      after(refused, { type: "connected" }),
    ]) {
      expect(readTeam(again, LAUNCH).read).toMatchObject({
        readId: readId + 1,
        opening: null,
        previous: null,
      });
    }
  });
});

describe("the person's read that starts again under a reader", () => {
  it("replaces the list as a whole once it goes back as far, less what was deleted meanwhile", () => {
    const start = {
      type: "person" as const,
      action: { type: "start" as const, ...WITH_THREAD, feed: null },
    };
    const started = brings(
      after(READ, start),
      null,
      newest([9], 9),
      pairPosition(5),
    );
    expect(listedIds(started)).toEqual([5, 7, 8, 9]);

    const deleted = brings(started, null, { type: "deleted", below: 8 }, null);
    expect(listedIds(deleted)).toEqual([5, 8, 9]);

    const [asked] = person(deleted).read.reads;
    const replaced = brings(
      deleted,
      null,
      { type: "older", asked, page: page([8], null) },
      pairPosition(5),
    );
    expect(listedIds(replaced)).toEqual([5, 8, 9]);
    expect(person(replaced).read.previous).toBeNull();
  });
});
