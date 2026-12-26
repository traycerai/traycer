import { describe, expect, it } from "vitest";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { DrawnIssues } from "@/components/courier/courier-outside-folds";
import {
  DAY_ONE,
  asListed,
  call,
  drawAs,
  drawRun,
  issueRow,
  ownerRow,
  reply,
  shape,
  turn,
  unreadSince,
  words,
  type ContentBlock,
  type Drawn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  event,
  ran,
  requestRow,
  type Scene,
} from "@/components/courier/__tests__/courier-webhook-folds-support";

const REQUEST_DONE = "Alerts · Disk · 1";
const ISSUE_DONE = "Sentry · CHECKOUT-42 · 1";

/** A webhook's request and its finished turn, in which the bot does `blocks`. */
function request(at: number, blocks: ReadonlyArray<ContentBlock>): Scene {
  return {
    messages: [
      requestRow(alert("r1", at, "Disk")),
      turn("t1", at + 1, [words("noted", at + 1, null), ...blocks]),
    ],
    events: ran("t1", "r1", at + 1),
  };
}

/** A trigger's issue and the turn that answers it, after doing `blocks`. */
function issue(
  at: number,
  blocks: ReadonlyArray<ContentBlock>,
): ReadonlyArray<Message> {
  return [
    issueRow("issue", at, "CHECKOUT-42"),
    turn("t2", at + 1, [...blocks, reply("answer", at + 2, "issue")]),
  ];
}

const REQUEST = request(DAY_ONE, []);
const ISSUE = issue(DAY_ONE + 10, []);
const LATER_REQUEST = request(DAY_ONE + 20, []);

interface Seen {
  readonly before: DrawnIssues | null;
  readonly onScreen: ReadonlyArray<string>;
  readonly followsEnd: boolean;
}

const UNSEEN_BEFORE: Seen = { before: null, onScreen: [], followsEnd: true };

function read(
  messages: ReadonlyArray<Message>,
  events: ReadonlyArray<ChatEvent>,
  seen: Seen,
): Drawn {
  return drawAs(
    messages,
    { events, activeTurn: null },
    {
      open: [],
      closed: [],
      before: seen.before,
      isOnScreen: (rowKey) => seen.onScreen.includes(rowKey),
      followsEnd: seen.followsEnd,
    },
    asListed,
  );
}

/** The draw in which the request arrives while the answered issue is on screen. */
function keptBesideRequest(): Drawn {
  return read([...ISSUE, ...LATER_REQUEST.messages], LATER_REQUEST.events, {
    before: read(ISSUE, [], UNSEEN_BEFORE).drawnIssues,
    onScreen: ["issue"],
    followsEnd: true,
  });
}

describe("a webhook's request and an issue in one chat", () => {
  it.each([
    {
      first: "the request",
      messages: [...REQUEST.messages, ...ISSUE],
      events: REQUEST.events,
      folds: [`r1 [${REQUEST_DONE}]`, `issue [${ISSUE_DONE}]`],
      covered: [
        ["r1", "r1"],
        ["assistant:t1", "r1"],
        ["issue", "issue"],
        ["assistant:t2", "issue"],
      ],
    },
    {
      first: "the issue",
      messages: [...ISSUE, ...LATER_REQUEST.messages],
      events: LATER_REQUEST.events,
      folds: [`issue [${ISSUE_DONE}]`, `r1 [${REQUEST_DONE}]`],
      covered: [
        ["issue", "issue"],
        ["assistant:t2", "issue"],
        ["r1", "r1"],
        ["assistant:t1", "r1"],
      ],
    },
  ])(
    "gives each its own divider with $first first",
    ({ messages, events, folds, covered }) => {
      const drawn = read(
        [...messages, ownerRow("later", DAY_ONE + 100)],
        events,
        UNSEEN_BEFORE,
      );

      expect(shape(drawn.rows)).toEqual([...folds, "later"]);
      expect([...drawn.closedOver]).toEqual(covered);
    },
  );

  it("folds the request beside an issue kept open on screen, with no rule of the issue's own", () => {
    expect(shape(keptBesideRequest().rows)).toEqual([
      `issue (${ISSUE_DONE})`,
      "assistant:t2",
      `r1 [${REQUEST_DONE}]`,
    ]);
  });

  it("ends a kept issue that stands after the folded request", () => {
    const second = issueRow("second", DAY_ONE + 30, "CHECKOUT-2");
    const messages = [...REQUEST.messages, ...ISSUE];
    const next = read([...messages, second], REQUEST.events, {
      before: read(messages, REQUEST.events, UNSEEN_BEFORE).drawnIssues,
      onScreen: ["issue"],
      followsEnd: true,
    });

    expect(shape(next.rows)).toEqual([
      `r1 [${REQUEST_DONE}]`,
      `issue (${ISSUE_DONE})`,
      "assistant:t2 end",
      "second",
    ]);
  });

  it.each([
    {
      reader: "following the end",
      followsEnd: true,
      rows: [`issue [${ISSUE_DONE}]`, `r1 [${REQUEST_DONE}]`, "mine"],
    },
    {
      reader: "scrolled up",
      followsEnd: false,
      rows: [
        `issue (${ISSUE_DONE})`,
        "assistant:t2",
        `r1 [${REQUEST_DONE}]`,
        "mine",
      ],
    },
  ])("after a message from a reader $reader", ({ followsEnd, rows }) => {
    const next = read(
      [...ISSUE, ...LATER_REQUEST.messages, ownerRow("mine", DAY_ONE + 100)],
      LATER_REQUEST.events,
      {
        before: keptBesideRequest().drawnIssues,
        onScreen: ["issue"],
        followsEnd,
      },
    );

    expect(shape(next.rows)).toEqual(rows);
  });

  it("folds the issue for an unfinished request, which stays in full", () => {
    const drawn = read(
      [...ISSUE, ...LATER_REQUEST.messages],
      [event("turn.started", "t1", "r1", DAY_ONE + 21)],
      UNSEEN_BEFORE,
    );

    expect(shape(drawn.rows)).toEqual([`issue [${ISSUE_DONE}]`, "r1"]);
  });

  // The request's turn holds only the bot's own words, which are no unread
  // message once folded; a fold counts the messages sent to the person.
  it.each([
    {
      unseen: "the request's turn alone",
      messages: [...ISSUE, ...LATER_REQUEST.messages],
      events: LATER_REQUEST.events,
      after: DAY_ONE + 15,
      mark: { from: null, count: 0 },
    },
    {
      unseen: "the issue's answer",
      messages: [...REQUEST.messages, ...ISSUE],
      events: REQUEST.events,
      after: DAY_ONE + 5,
      mark: { from: "issue", count: 1 },
    },
    {
      unseen: "both folds",
      messages: [...REQUEST.messages, ...ISSUE],
      events: REQUEST.events,
      after: DAY_ONE - 1,
      mark: { from: "issue", count: 1 },
    },
  ])(
    "puts the New line by what is unread in $unseen",
    ({ messages, events, after, mark }) => {
      const drawn = read(
        [...messages, ownerRow("later", DAY_ONE + 100)],
        events,
        UNSEEN_BEFORE,
      );

      expect(unreadSince(drawn.rows, after)).toEqual(mark);
    },
  );

  it("shows the bot's words when the webhook opens without counting them as a reply", () => {
    const messages = [...REQUEST.messages, ownerRow("later", DAY_ONE + 100)];
    for (const open of [[], ["r1"]]) {
      const drawn = drawRun(
        messages,
        { events: REQUEST.events, activeTurn: null },
        open,
        asListed,
      );
      expect(drawn.rows.some((row) => row.key === "assistant:t1")).toBe(
        open.length > 0,
      );
      expect(unreadSince(drawn.rows, DAY_ONE)).toEqual({
        from: null,
        count: 0,
      });
    }
  });

  const quiet = (blockId: string, at: number): ContentBlock => ({
    ...call(blockId, at),
    connectorLine: {
      kind: "changed",
      provider: "sentry",
      outcome: "done",
      line: "Resolved CHECKOUT-42 in Sentry",
      url: null,
      always: null,
    },
  });

  it.each([
    {
      whose: "the request's",
      webhook: request(DAY_ONE, [quiet("resolve", DAY_ONE + 2)]),
      answered: ISSUE,
    },
    {
      whose: "the issue's",
      webhook: REQUEST,
      answered: issue(DAY_ONE + 10, [quiet("resolve", DAY_ONE + 11)]),
    },
  ])("folds both with a quiet line in $whose turn", ({ webhook, answered }) => {
    const drawn = read(
      [...webhook.messages, ...answered, ownerRow("later", DAY_ONE + 100)],
      webhook.events,
      UNSEEN_BEFORE,
    );

    expect(shape(drawn.rows)).toEqual([
      `r1 [${REQUEST_DONE}]`,
      `issue [${ISSUE_DONE}]`,
      "later",
    ]);
  });
});
