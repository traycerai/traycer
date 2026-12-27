import { describe, expect, it } from "vitest";
import {
  conversationSource,
  heldMessages,
  heldTeamMessages,
  messagesInLog,
  NOTHING_HELD,
  openedConversation,
  type ConversationAction,
  type ConversationSource,
  type HeldMessages,
  type PairOpening,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  EMPTY_COMM_GRAPH_LOG,
  type CommGraphCloudLog,
  type CommGraphFeedEvidence,
} from "@/lib/comm-graph/comm-graph-feed-evidence";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  listedComputer,
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import {
  pairCursor,
  pairEvent,
  pairPosition,
  type PairPage,
  type PairPosition,
} from "./pair-read-fixtures";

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
      next: null,
      resumeCursor: pairCursor(9),
    },
  ],
};

const PAIR = openedConversation(SIDES, "sides", NOTHING_HELD);
const FEED = conversationSource(PAIR, { type: "leave", key: "sides" });
const DENIED = conversationSource(PAIR, { type: "denied", feed: "person" });

const ACTIONS: ReadonlyArray<ConversationAction> = [
  { type: "sides", key: "others", sides: OTHER_SIDES },
  { type: "read", key: "sides", step: PAGE },
  { type: "leave", key: "sides" },
  { type: "reach", key: "sides", reach: "none" },
  { type: "denied", feed: "person" },
];

/** One chat against 33, which two reads share: 32 and the last. */
const MANY_SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(
    Array.from({ length: 33 }, (_, index) =>
      index === 0 ? "bot-b" : `bot-b-${String(index)}`,
    ),
  ),
};
const TWO_SHARES = openedConversation(MANY_SIDES, "sides", NOTHING_HELD);

const PERSON = "person";
const TEAM = "team:launch";
const COMPUTER = "computer:host-a";

function message(id: number) {
  return pairEvent({
    id,
    from: "bot-a",
    to: "bot-b",
    messageText: `message ${String(id)}`,
    originRefId: `receipt-${String(id)}`,
  });
}

function rowsOf(idList: ReadonlyArray<number>): CommGraphEvent[] {
  return idList.map((id) => normalizeCloudEvent(message(id)));
}

function ids(events: ReadonlyArray<{ readonly id: number }>): number[] {
  return events.map((event) => event.id);
}

interface ShareOfPage {
  readonly ids: ReadonlyArray<number>;
  readonly next: PairPosition | null;
  readonly cursor: PairPage["resumeCursor"];
}

/** The newest pages of `feed`, one for each share of the sides. */
function newestPages(
  feed: string,
  shares: ReadonlyArray<ShareOfPage>,
): PairStep {
  const pages = shares.map((share): PairPage => ({
    result: "page",
    events: share.ids.map(message),
    next: share.next,
    resumeCursor: share.cursor,
  }));
  return { type: "newest", feed, pages };
}

/** The same, for the sides the tab opened with. */
function newestOfShares(
  feed: string,
  shares: ReadonlyArray<ShareOfPage>,
): ConversationAction {
  return { type: "read", key: "sides", step: newestPages(feed, shares) };
}

/** The newest page of `feed`, holding the messages numbered `page.ids`. */
function newest(feed: string, page: ShareOfPage): ConversationAction {
  return newestOfShares(feed, [page]);
}

/** A newest page that reaches the first message, and says of no other row. */
function brought(
  feed: string,
  idList: ReadonlyArray<number>,
): ConversationAction {
  return newest(feed, { ids: idList, next: null, cursor: null });
}

function after(
  source: ConversationSource,
  ...actions: ReadonlyArray<ConversationAction>
): ConversationSource {
  return actions.reduce(conversationSource, source);
}

function openingOf(source: ConversationSource, feed: string): PairOpening {
  const read = source.read.feeds.get(feed);
  if (read === undefined) throw new Error(`nothing was read of ${feed}`);
  return read.opening;
}

/** The cloud deleting every message of `feed` below `below`, met on its feed. */
function deleted(
  source: ConversationSource,
  feed: string,
  below: number,
): ConversationAction {
  return {
    type: "read",
    key: "sides",
    step: { type: "deleted", opening: openingOf(source, feed), below },
  };
}

/** A log whose frames of each of `runs` follow the row numbered `after`. */
function logOf(input: {
  readonly ids: ReadonlyArray<number>;
  readonly runs: ReadonlyArray<{
    readonly feed: string;
    readonly after: number | null;
  }>;
  readonly version: number;
  readonly deletedBelow: CommGraphFeedEvidence["deletedBelow"];
}): CommGraphCloudLog {
  return {
    events: rowsOf(input.ids),
    evidence: {
      runs: input.runs.map((run) => ({
        feed: run.feed,
        after: run.after === null ? null : pairCursor(run.after),
      })),
      version: input.version,
      deletedBelow: input.deletedBelow,
    },
  };
}

function logged(log: CommGraphCloudLog, settles: boolean): ConversationAction {
  return { type: "log", reading: { log, settles } };
}

/** A log that holds no row and says the cloud deleted `feed` below `below`. */
function deletionLog(feed: string, below: number): CommGraphCloudLog {
  return {
    ...EMPTY_COMM_GRAPH_LOG,
    evidence: {
      ...EMPTY_COMM_GRAPH_LOG.evidence,
      deletedBelow: new Map([[feed, below]]),
    },
  };
}

function shownIds(held: HeldMessages): number[] {
  return ids(heldMessages(held));
}

describe("conversationSource", () => {
  it("starts on the pair read, and on the feed once that one has left it", () => {
    expect(PAIR.kind).toBe("pair");
    expect(FEED).toEqual({ kind: "feed", read: NOTHING_HELD });
  });

  it.each<ConversationSource>([PAIR, FEED, DENIED])(
    "goes from $kind to denied on a denial",
    (source) => {
      expect(
        conversationSource(source, { type: "denied", feed: "person" }),
      ).toEqual({ kind: "denied", read: NOTHING_HELD });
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
    expect(ids(heldMessages(changed.read))).toEqual([9]);
    expect(conversationSource(FEED, change)).toBe(FEED);
  });

  it("takes the shown messages along when it leaves the pair read", () => {
    const read = conversationSource(PAIR, {
      type: "read",
      key: "sides",
      step: PAGE,
    });

    const left = conversationSource(read, { type: "leave", key: "sides" });

    expect(left.kind).toBe("feed");
    expect(ids(heldMessages(left.read))).toEqual([9]);
  });

  it("reads 32 chats against one in a single read", () => {
    const a = Array.from({ length: 32 }, (_, index) => `bot-${String(index)}`);

    const opened = openedConversation(
      { a: new Set(a), b: new Set(["bot-b"]) },
      "wide",
      NOTHING_HELD,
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
      const denied = conversationSource(reached, {
        type: "denied",
        feed: "person",
      });
      expect(denied.kind).toBe("denied");
      expect(heldMessages(denied.read)).toEqual([]);
    },
  );
});

describe("conversationSource, told whose the computers are", () => {
  const OWN_COMPUTER: ConversationAction = {
    type: "directory",
    directory: [personComputer("host-a")],
  };

  it.each([
    { had: "the person's feed", feed: PERSON },
    { had: "the computer's", feed: COMPUTER },
  ])(
    "joins the rows of the person's computer to their others, under a boundary that $had had",
    ({ feed }) => {
      const read = after(
        PAIR,
        brought(PERSON, [5, 8]),
        brought(COMPUTER, [6, 9]),
      );
      const cut = after(read, deleted(read, feed, 7));

      const named = after(cut, OWN_COMPUTER);

      expect(shownIds(named.read)).toEqual([8, 9]);
      expect([...named.read.feeds.keys()]).toEqual([PERSON]);
    },
  );

  it("drops the rows of a computer that a known directory does not list", () => {
    const read = after(PAIR, brought(PERSON, [5]), brought(COMPUTER, [6]));

    const named = after(read, {
      type: "directory",
      directory: [personComputer("host-b")],
    });

    expect(shownIds(named.read)).toEqual([5]);
  });

  it("drops the rows of a computer that turns out to be a team's, and none of that team's", () => {
    const read = after(PAIR, brought(TEAM, [5]), brought(COMPUTER, [6]));
    const cut = after(read, deleted(read, COMPUTER, 6));

    const named = after(cut, {
      type: "directory",
      directory: [teamComputer("host-a", "launch")],
    });

    expect(shownIds(named.read)).toEqual([5]);
  });

  it("keeps a computer listed without an owner apart until its owner is named", () => {
    const read = after(PAIR, brought(PERSON, [5, 9]), brought(COMPUTER, [6]));
    const unowned = after(read, {
      type: "directory",
      directory: [listedComputer("host-a", null)],
    });

    const cut = after(unowned, deleted(unowned, PERSON, 8));
    expect(shownIds(cut.read)).toEqual([6, 9]);

    const named = after(cut, {
      type: "directory",
      directory: [personComputer("host-a")],
    });
    expect(shownIds(named.read)).toEqual([9]);
  });

  it.each([
    { first: "the one farther back", order: ["far", "near"] },
    { first: "the other", order: ["near", "far"] },
  ])(
    "joins two reads of one feed from the one farther back, with $first first",
    ({ order }) => {
      const pages = new Map([
        // Read after message 8 had arrived, over its time, and without it.
        [
          "far",
          newest(COMPUTER, {
            ids: [4, 10],
            next: pairPosition(3),
            cursor: pairCursor(20),
          }),
        ],
        [
          "near",
          newest(PERSON, { ids: [8, 10], next: pairPosition(7), cursor: null }),
        ],
      ]);
      const read = after(
        PAIR,
        ...order.flatMap((name) => pages.get(name) ?? []),
      );

      const named = after(read, OWN_COMPUTER);

      expect(shownIds(named.read)).toEqual([4, 10]);
      expect(
        named.read.feeds.get(PERSON)?.reads.map((share) => share.before),
      ).toEqual([pairPosition(3)]);
    },
  );

  it("drops a row of the read farther back that the other's later page is without", () => {
    const read = after(
      PAIR,
      newest(COMPUTER, {
        ids: [4, 9, 10],
        next: pairPosition(3),
        cursor: pairCursor(10),
      }),
      newest(PERSON, {
        ids: [10],
        next: pairPosition(7),
        cursor: pairCursor(20),
      }),
    );

    const named = after(read, OWN_COMPUTER);

    expect(shownIds(named.read)).toEqual([4, 10]);
  });

  it("joins no row that a read still held back for its live feed", () => {
    // The near read's shares were read at 10 and at 12, so 12 waits.
    const near = newestOfShares(COMPUTER, [
      { ids: [9], next: pairPosition(8), cursor: pairCursor(10) },
      { ids: [12], next: pairPosition(8), cursor: pairCursor(12) },
    ]);
    const far = newestOfShares(PERSON, [
      { ids: [9], next: pairPosition(3), cursor: pairCursor(9) },
      { ids: [], next: pairPosition(3), cursor: pairCursor(9) },
    ]);
    const read = after(TWO_SHARES, near, far);
    expect(shownIds(read.read)).toEqual([9]);

    const named = after(read, OWN_COMPUTER);

    expect(shownIds(named.read)).toEqual([9]);
  });

  it("joins what a computer and the person's others had shown for other sides", () => {
    const shown = after(PAIR, brought(PERSON, [5]), brought(COMPUTER, [6]), {
      type: "sides",
      key: "others",
      sides: OTHER_SIDES,
    });

    const named = after(shown, OWN_COMPUTER);

    expect(shownIds(named.read)).toEqual([5, 6]);
    expect([...named.read.earlier.keys()]).toEqual([PERSON]);
  });

  it("drops what a computer had shown for other sides and the person's pages said was deleted", () => {
    const shown = after(
      PAIR,
      brought(COMPUTER, [6, 7]),
      newest(PERSON, { ids: [7], next: null, cursor: pairCursor(9) }),
      { type: "sides", key: "others", sides: OTHER_SIDES },
    );

    const named = after(shown, OWN_COMPUTER);

    expect(shownIds(named.read)).toEqual([7]);
  });

  it("takes an older page asked for before its feed was named", () => {
    const read = after(
      PAIR,
      newest(COMPUTER, { ids: [9], next: pairPosition(8), cursor: null }),
    );
    const opening = openingOf(read, COMPUTER);
    const named = after(read, OWN_COMPUTER);
    const asked = named.read.feeds.get(PERSON)?.reads[0];
    if (asked === undefined) throw new Error("expected a read of the person's");
    const step: PairStep = {
      type: "older",
      opening,
      asked,
      page: {
        result: "page",
        events: [message(4)],
        next: null,
        resumeCursor: null,
      },
    };

    const older = after(named, { type: "read", key: "sides", step });

    expect(shownIds(older.read)).toEqual([4, 9]);
  });
});

describe("conversationSource, told what the task's log says", () => {
  it("deletes the held rows below a boundary of their own feed only", () => {
    const read = after(PAIR, brought(PERSON, [5, 9]), brought(TEAM, [6]));

    const cut = after(read, logged(deletionLog(PERSON, 8), false));

    expect(shownIds(cut.read)).toEqual([6, 9]);
  });

  it.each([
    { log: "a log that is followed", settles: true, shown: [5, 7, 12] },
    { log: "a log that is looked at", settles: false, shown: [5, 6, 7, 12] },
  ])(
    "keeps $shown of what was held, given $log that has come to version 10",
    ({ settles, shown }) => {
      const read = after(PAIR, brought(PERSON, [5, 6, 12]), brought(TEAM, [7]));
      const log = logOf({
        ids: [5],
        runs: [{ feed: PERSON, after: null }],
        version: 10,
        deletedBelow: new Map(),
      });

      const settled = after(read, logged(log, settles));

      expect(shownIds(settled.read)).toEqual(shown);
    },
  );

  it.each([
    {
      of: "two feeds",
      runs: [
        { feed: PERSON, after: null },
        { feed: TEAM, after: 3 },
      ],
    },
    { of: "a feed not known", runs: [{ feed: COMPUTER, after: null }] },
  ])("drops nothing for a log read from $of", ({ runs }) => {
    const read = after(PAIR, brought(PERSON, [6]), brought(COMPUTER, [7]));
    const log = logOf({
      ids: [],
      runs,
      version: 10,
      deletedBelow: new Map(),
    });

    expect(after(read, logged(log, true))).toBe(read);
  });

  it("draws no logged row known to be deleted or refused, until its team reads again", () => {
    const read = after(
      PAIR,
      brought(PERSON, [4]),
      newest(TEAM, {
        ids: [25],
        next: pairPosition(21),
        cursor: pairCursor(30),
      }),
    );
    const known = after(read, deleted(read, PERSON, 3), {
      type: "denied",
      feed: "team:docs",
    });
    const log = logOf({
      // 2 is below the boundary. The team's page covers 22 and not 20, and
      // was read before 31 arrived. 41 is of the refused team.
      ids: [2, 4, 20, 22, 25, 31, 41],
      runs: [
        { feed: PERSON, after: null },
        { feed: TEAM, after: 19 },
        { feed: "team:docs", after: 39 },
      ],
      version: 0,
      deletedBelow: new Map(),
    });

    expect(ids(messagesInLog(known.read, log, SIDES))).toEqual([4, 20, 25, 31]);

    const again = after(known, brought("team:docs", [41]));
    expect(ids(messagesInLog(again.read, log, SIDES))).toEqual([
      4, 20, 25, 31, 41,
    ]);
  });
});

describe("messagesInLog", () => {
  /** A log of the person's from before message 5 was deleted. */
  const LOG = logOf({
    ids: [5, 8],
    runs: [{ feed: PERSON, after: null }],
    version: 0,
    deletedBelow: new Map(),
  });
  /** Pages of the person's, read after 5 had come, over its time without it. */
  const WITHOUT = newest(PERSON, {
    ids: [8],
    next: null,
    cursor: pairCursor(9),
  });
  /** Newest pages that do not come back to the time of 5. */
  const LATER: ShareOfPage = {
    ids: [8],
    next: pairPosition(7),
    cursor: pairCursor(9),
  };

  it("draws no logged row that pages for other sides said was deleted", () => {
    const changed = after(PAIR, WITHOUT, {
      type: "sides",
      key: "others",
      sides: OTHER_SIDES,
    });
    expect(ids(messagesInLog(changed.read, LOG, OTHER_SIDES))).toEqual([8]);

    const read = after(changed, {
      type: "read",
      key: "others",
      step: newestPages(PERSON, [LATER]),
    });
    expect(ids(messagesInLog(read.read, LOG, OTHER_SIDES))).toEqual([8]);

    const changedAgain = after(read, {
      type: "sides",
      key: "sides",
      sides: SIDES,
    });
    expect(ids(messagesInLog(changedAgain.read, LOG, SIDES))).toEqual([8]);
  });

  it("draws no logged row of a team that its pages said was deleted before it was refused", () => {
    const refused = after(
      PAIR,
      newest(TEAM, { ids: [8], next: null, cursor: pairCursor(9) }),
      { type: "denied", feed: TEAM },
    );

    const again = after(refused, newest(TEAM, LATER));

    const log: CommGraphCloudLog = {
      ...LOG,
      evidence: { ...LOG.evidence, runs: [{ feed: TEAM, after: null }] },
    };
    expect(ids(messagesInLog(again.read, log, SIDES))).toEqual([8]);
  });

  it("draws no logged row that either of two joined reads said was deleted", () => {
    // The computer's was read before 5 arrived, and is gone on from.
    const read = after(
      PAIR,
      newest(COMPUTER, {
        ids: [3],
        next: pairPosition(2),
        cursor: pairCursor(4),
      }),
      newest(PERSON, {
        ids: [8],
        next: pairPosition(4),
        cursor: pairCursor(9),
      }),
    );

    const named = after(read, {
      type: "directory",
      directory: [personComputer("host-a")],
    });

    expect(ids(messagesInLog(named.read, LOG, SIDES))).toEqual([8]);
  });

  it("draws a logged row that only another share's pages have come back past", () => {
    const read = after(
      TWO_SHARES,
      newestOfShares(PERSON, [
        { ids: [], next: null, cursor: pairCursor(30) },
        { ids: [25], next: pairPosition(21), cursor: pairCursor(30) },
      ]),
    );
    const log = logOf({
      ids: [],
      runs: [{ feed: PERSON, after: null }],
      version: 0,
      deletedBelow: new Map(),
    });
    const ofSecondShare = normalizeCloudEvent({
      ...message(20),
      receiverAgentId: "bot-b-32",
    });

    expect(
      messagesInLog(read.read, { ...log, events: [ofSecondShare] }, MANY_SIDES),
    ).toEqual([ofSecondShare]);
  });
});

describe("conversationSource, on a refusal and after a change of reading", () => {
  const DIRECTORY = [teamComputer("host-t", "launch")];
  const REFUSAL: ConversationAction = { type: "denied", feed: PERSON };
  const LEAVE: ConversationAction = { type: "leave", key: "sides" };
  const BOTH = after(PAIR, brought(PERSON, [5]), brought(TEAM, [6, 8]));

  it("keeps a listed team's rows from the person's refusal, until the team's own", () => {
    const denied = after(BOTH, REFUSAL);
    expect(denied.kind).toBe("denied");
    expect(shownIds(denied.read)).toEqual([6, 8]);
    expect(ids(heldTeamMessages(denied.read, DIRECTORY))).toEqual([6, 8]);

    const refused = after(denied, { type: "denied", feed: TEAM });

    expect(refused.kind).toBe("denied");
    expect(shownIds(refused.read)).toEqual([]);
  });

  it.each([
    { change: "leaving the pair read", action: LEAVE },
    { change: "a refusal", action: REFUSAL },
  ])("keeps what a boundary deleted deleted after $change", ({ action }) => {
    const cut = after(BOTH, deleted(BOTH, TEAM, 7));

    const changed = after(cut, action);

    expect(ids(heldTeamMessages(changed.read, DIRECTORY))).toEqual([8]);
    expect(changed.read.deletedBelow).toEqual(new Map([[TEAM, 7]]));
  });

  it("brings back no deleted row with a page for other sides", () => {
    const cut = after(BOTH, deleted(BOTH, TEAM, 7));
    const changed = after(cut, {
      type: "sides",
      key: "others",
      sides: OTHER_SIDES,
    });

    const read = after(changed, {
      type: "read",
      key: "others",
      step: {
        type: "newest",
        feed: TEAM,
        pages: [
          {
            result: "page",
            events: [message(6), message(8)],
            next: null,
            resumeCursor: null,
          },
        ],
      },
    });

    expect(shownIds(read.read)).toEqual([5, 8]);
  });

  it("keeps what a followed log settled gone after a refusal", () => {
    const log = logOf({
      ids: [8],
      runs: [{ feed: TEAM, after: null }],
      version: 10,
      deletedBelow: new Map(),
    });

    const denied = after(BOTH, LEAVE, logged(log, true), REFUSAL);

    expect(shownIds(denied.read)).toEqual([8]);
  });

  it("still applies a log's boundary once refused", () => {
    const denied = after(BOTH, REFUSAL, logged(deletionLog(TEAM, 7), false));

    expect(shownIds(denied.read)).toEqual([8]);
  });
});
