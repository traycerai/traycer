import { describe, expect, it, vi } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import * as requestAnswerLinks from "@/components/chat/segments/request-answer-links";
import type { SlackUserMessage } from "@traycer/protocol/persistence/epic/schemas";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  failedRowAt,
  rateLimit,
  settledRow,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import { setupRow } from "@/components/courier/__tests__/courier-setup-row-fixture";
import { courierDayClockLabel } from "@/components/courier/courier-time-label";
import {
  courierSegmentKey,
  courierThreadMarks,
  type CourierThreadMarks,
  type CourierMarksContext,
} from "@/components/courier/courier-thread-marks";
import {
  DENSE_INDEX,
  DENSE_INDEX_UNLOADED_NONE,
  focusedListRows,
  NOW,
  UNSEEN,
  WHOLE_INDEX,
  type FocusedIndexChat,
} from "@/components/courier/__tests__/courier-focused-index-fixture";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import {
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

const AT = new Date(2026, 11, 11, 9, 30).getTime();

/** A finished bot turn drawing `segment` last, as the one row of the list. */
function rowsEndingOn(
  segment: MessageSegment,
): ReadonlyArray<TranscriptListRow> {
  const model = { ...makeMessageAt(1, "assistant", AT), segments: [segment] };
  return [{ kind: "hydrated", key: "turn", ordinal: 0, model, part: null }];
}

function cardTimeUnder(segment: MessageSegment): string | null {
  return (
    courierThreadMarks(rowsEndingOn(segment), {
      now: AT,
      unseen: null,
      greetedAt: null,
      teamChat: false,
      group: false,
      authors: null,
      viewerUserId: null,
      ownerUserId: null,
    }).cardRunTime.get("turn")?.label ?? null
  );
}

describe("courierThreadMarks: the time under a run that ends on a card", () => {
  const decided: MessageSegment = {
    id: "approval",
    kind: "approval",
    toolName: "bash",
    description: null,
    inputSummary: "rg -n banner",
    inputDetail: null,
    decision: { approved: true, reason: null },
  };

  it("draws none under a request's line, which carries its own time", () => {
    expect(
      cardTimeUnder({ ...decided, request: stampOf("request-1", null, null) }),
    ).toBeNull();
  });

  it.each(["notice first", "error first"])(
    "draws none under a failure routing could not save, written %s",
    (order) => {
      const failed = settledRow(failedRowAt(1, 0, rateLimit(1)), 1);
      const segments =
        order === "notice first"
          ? failed.segments
          : failed.segments.toReversed();
      const { cardRunTime } = courierThreadMarks(
        [row({ ...failed, segments })],
        CONTEXT,
      );
      expect(cardRunTime.size).toBe(0);
    },
  );

  it("keeps the run's own time under an approval without a request, an interview and any other card", () => {
    const interview: MessageSegment = {
      id: "interview",
      kind: "interview",
      status: "completed",
      toolName: null,
      questions: [],
      answers: [],
      draftAnswers: [],
      outcome: "answered",
      settlement: null,
      error: null,
      delivery: null,
      forkedWithoutAnswer: false,
    };
    const notice: MessageSegment = {
      id: "routing-notice",
      kind: "provider_notice",
      status: "completed",
      noticeKind: "harness_message",
      tone: "info",
      title: "Resumed",
      message: null,
      details: [],
      receipt: null,
      parentId: null,
    };

    expect(cardTimeUnder(decided)).not.toBeNull();
    expect(cardTimeUnder(interview)).not.toBeNull();
    expect(cardTimeUnder(notice)).not.toBeNull();
    expect(
      cardTimeUnder({ ...notice, id: "shell-gate-unchecked:call-1" }),
    ).not.toBeNull();
  });

  it("keeps the run's own time under a post drawn as its line alone, not under one with a bubble", () => {
    const post = (markdown: string, files: string[]): MessageSegment => ({
      id: "post",
      kind: "text",
      markdown,
      isStreaming: false,
      connectorPost: {
        sendId: "send-1",
        provider: "slack",
        place: { id: "C-eng", name: "#eng", kind: "public" },
        thread: null,
        status: "posted",
        cause: null,
        reason: null,
        dismissed: false,
        text: markdown === "" ? null : markdown,
        files,
        url: null,
      },
    });

    expect(cardTimeUnder(post("", []))).not.toBeNull();
    expect(cardTimeUnder(post("Deployed.", []))).toBeNull();
    expect(cardTimeUnder(post("", ["report.pdf"]))).toBeNull();
  });
});

/** Ten in the morning, local, on a fixed day. */
const START = new Date(2026, 5, 10, 10, 0, 0, 0).getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const CONTEXT: CourierMarksContext = {
  now: new Date(2026, 5, 10, 0, 0, 0, 0).getTime(),
  unseen: null,
  greetedAt: START,
  teamChat: false,
  group: false,
  authors: null,
  viewerUserId: null,
  ownerUserId: null,
};

function row(model: ChatMessage): TranscriptListRow {
  return { kind: "hydrated", key: model.id, ordinal: 0, model, part: null };
}

/** A row whose body is not loaded. */
const NOT_LOADED: TranscriptListRow = {
  kind: "placeholder",
  key: "not-loaded",
  ordinal: 0,
  entry: null,
  provenance: "index",
};

function person(index: number, at: number): ChatMessage {
  return makeMessageAt(index, "user", at);
}

function text(id: string): MessageSegment {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

function bot(
  index: number,
  at: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  return { ...makeMessageAt(index, "assistant", at), segments };
}

const SLACK: SlackUserMessage = {
  kind: "slack",
  content: { type: "doc", content: [] },
  author: {
    displayName: "A Slack user",
    slackUserId: "U1",
    traycerUserId: null,
  },
  ts: "1760000010.000100",
  trigger: "mention",
  followUp: false,
  omitted: [],
};

describe("courierThreadMarks, the time on each bubble", () => {
  it("gives every bot bubble and every person bubble its own time and clock label", () => {
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(bot(1, START + MINUTE, [text("a"), text("b")])),
        row(person(2, START + 5 * MINUTE)),
      ],
      CONTEXT,
    );

    expect(marks.personBubbleTime.get("message-0")).toEqual({
      at: START,
      label: courierDayClockLabel(START, CONTEXT.now),
    });
    expect(marks.personBubbleTime.get("message-2")).toEqual({
      at: START + 5 * MINUTE,
      label: courierDayClockLabel(START + 5 * MINUTE, CONTEXT.now),
    });
    for (const id of ["a", "b"]) {
      expect(
        marks.botBubbleTime.get(courierSegmentKey("message-1", id)),
      ).toEqual({
        at: START + MINUTE,
        label: courierDayClockLabel(START + MINUTE, CONTEXT.now),
      });
    }
    expect(marks.personBubbleTime.size).toBe(2);
    expect(marks.botBubbleTime.size).toBe(2);
  });

  it("gives a person's reaction no time, and leaves the typed messages around it theirs", () => {
    const reaction: ChatMessage = {
      ...person(1, START + MINUTE),
      structuredContent: personReactionContent({
        onMessageId: "record-1",
        onBlockId: "block-1",
        emoji: "👍",
      }),
    };
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(reaction),
        row(person(2, START + 2 * MINUTE)),
      ],
      CONTEXT,
    );

    expect([...marks.personBubbleTime.keys()]).toEqual([
      "message-0",
      "message-2",
    ]);
  });

  it("gives a Slack message and another agent's message no time", () => {
    const slack: ChatMessage = { ...person(0, START), slackMessage: SLACK };
    const fromAgent: ChatMessage = {
      ...person(1, START + MINUTE),
      agentSenderInfo: {
        agentId: "agent-1",
        senderTitle: "Review Agent",
        expectReply: false,
        responseId: null,
      },
    };
    const marks = courierThreadMarks([row(slack), row(fromAgent)], CONTEXT);

    expect(marks.personBubbleTime.size).toBe(0);
  });

  it("gives the person's answer to a request a time, as it is the person's bubble, and another agent's message none", () => {
    const answer: ChatMessage = {
      ...person(0, START),
      id: requestAnswerMessageId("request-1"),
      agentSenderInfo: {
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    };
    const fromAgent: ChatMessage = {
      ...person(1, START + MINUTE),
      agentSenderInfo: {
        agentId: "agent-1",
        senderTitle: "Review Agent",
        expectReply: false,
        responseId: null,
      },
    };
    const marks = courierThreadMarks([row(answer), row(fromAgent)], CONTEXT);

    expect([...marks.personBubbleTime]).toEqual([
      [
        answer.id,
        { at: START, label: courierDayClockLabel(START, CONTEXT.now) },
      ],
    ]);
  });

  it("still puts the time of a run that ends on a card under that card, and none on a bubble's run", () => {
    const card: MessageSegment = {
      id: "card",
      kind: "command",
      command: "echo hi",
      cwd: null,
      exitCode: 0,
      isStreaming: false,
      endState: null,
      stopped: false,
      progress: null,
      startedAt: 0,
      backgroundTask: null,
      parentId: null,
    };
    const marks = courierThreadMarks(
      [
        row(bot(0, START, [text("a"), card])),
        row(person(1, START + 3 * MINUTE)),
        row(bot(2, START + 4 * MINUTE, [text("b")])),
      ],
      CONTEXT,
    );

    expect([...marks.cardRunTime]).toEqual([
      [
        "message-0",
        { at: START, label: courierDayClockLabel(START, CONTEXT.now) },
      ],
    ]);
  });

  function recovered(id: string): MessageSegment {
    return {
      kind: "text",
      id,
      markdown: id,
      isStreaming: false,
      externalReply: { sendId: id, status: "posted" },
    };
  }

  it("counts the unseen bubbles and puts the New line above the first of them", () => {
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(bot(1, START + MINUTE, [recovered("seen")])),
        row(person(2, START + 2 * MINUTE)),
        row(bot(3, START + 3 * MINUTE, [recovered("a"), recovered("b")])),
        row(bot(4, START + 4 * MINUTE, [recovered("c")])),
      ],
      {
        ...CONTEXT,
        unseen: { after: START + MINUTE, upTo: START + 4 * MINUTE },
      },
    );

    expect(marks.unreadCount).toBe(3);
    expect(marks.unreadFrom).toBe("message-3");
    expect(marks.unreadMore).toBe(false);
  });

  /** Seen up to `START + MINUTE`, written up to `START + 3 * MINUTE`. */
  const SEEN_ONE_MINUTE_IN: CourierMarksContext = {
    ...CONTEXT,
    unseen: { after: START + MINUTE, upTo: START + 3 * MINUTE },
  };
  const unseenReply = row(bot(2, START + 2 * MINUTE, [recovered("new")]));

  it("counts only loaded bubbles, as a floor, with a row not loaded after the last seen one", () => {
    const marks = courierThreadMarks(
      [row(bot(0, START, [text("seen")])), NOT_LOADED, unseenReply],
      SEEN_ONE_MINUTE_IN,
    );

    expect(marks.unreadCount).toBe(1);
    expect(marks.unreadMore).toBe(true);
  });

  it("counts a floor with a row not loaded at the tail", () => {
    const marks = courierThreadMarks(
      [row(bot(0, START, [text("seen")])), unseenReply, NOT_LOADED],
      SEEN_ONE_MINUTE_IN,
    );

    expect(marks.unreadMore).toBe(true);
  });

  it.each([
    ["bot bubble", row(bot(0, START, [text("seen")]))],
    ["person's message", row(person(0, START))],
  ])(
    "keeps a gap unknown when a seen %s follows the only row not loaded",
    (_label, seen) => {
      const marks = courierThreadMarks(
        [NOT_LOADED, seen, unseenReply],
        SEEN_ONE_MINUTE_IN,
      );

      expect(marks.unreadMore).toBe(true);
    },
  );

  it("keeps the saved edge without losing a day change later in the screen", () => {
    const first = row(person(0, START));
    if (first.kind !== "hydrated") throw new Error("Expected a loaded person");
    const marks = courierThreadMarks(
      [
        { ...first, heldStart: { opensDay: false, afterRunEnd: true } },
        row(person(1, START + MINUTE)),
        row(person(2, START + DAY)),
      ],
      { ...CONTEXT, greetedAt: null },
    );
    expect([...marks.dayBefore.keys()]).toEqual(["message-2"]);
    expect(marks.afterRunEnd.has(first.key)).toBe(true);
  });

  it("keeps a genuine day line at the saved edge without adding a run gap", () => {
    const first = row(person(0, START));
    if (first.kind !== "hydrated") throw new Error("Expected a loaded person");
    const marks = courierThreadMarks(
      [
        { ...first, heldStart: { opensDay: true, afterRunEnd: false } },
        row(person(1, START + MINUTE)),
      ],
      { ...CONTEXT, now: CONTEXT.now + DAY },
    );
    expect([...marks.dayBefore]).toEqual([[first.key, "Yesterday"]]);
    expect(marks.afterRunEnd.has(first.key)).toBe(false);
  });

  it("still opens a new day where the day changes", () => {
    const marks = courierThreadMarks(
      [row(person(0, START)), row(person(1, START + DAY))],
      CONTEXT,
    );

    expect([...marks.dayBefore.keys()]).toEqual(["message-1"]);
  });
});

const VIEWER = "member-viewer";
const VIEWER_CONTEXT: CourierMarksContext = {
  ...CONTEXT,
  teamChat: true,
  viewerUserId: VIEWER,
};

/** A message another member wrote, as the app marks it with its sender. */
function teammate(index: number, at: number, memberId: string): ChatMessage {
  return { ...person(index, at), senderUserId: memberId };
}

function slackFrom(
  index: number,
  traycerUserId: string | null,
  at: number,
): ChatMessage {
  return {
    ...person(index, at),
    slackMessage: { ...SLACK, author: { ...SLACK.author, traycerUserId } },
  };
}

function fromAgent(index: number, at: number): ChatMessage {
  return {
    ...person(index, at),
    senderUserId: "member-agent",
    agentSenderInfo: {
      agentId: "agent-1",
      senderTitle: "Review Agent",
      expectReply: false,
      responseId: null,
    },
  };
}

describe("courierThreadMarks, a group chat", () => {
  function groupOf(
    rows: ReadonlyArray<ChatMessage>,
    context: CourierMarksContext,
  ): boolean {
    return courierThreadMarks(rows.map(row), context).group;
  }

  it("is one when a loaded message is another member's", () => {
    expect(
      groupOf(
        [person(0, START), teammate(1, START + MINUTE, "member-2")],
        VIEWER_CONTEXT,
      ),
    ).toBe(true);
  });

  it("is not one in a person's own chat, whoever wrote in it", () => {
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(teammate(1, START + MINUTE, "member-2")),
        row(slackFrom(2, null, START + 2 * MINUTE)),
        row(bot(3, START + 3 * MINUTE, [text("a")])),
      ],
      { ...VIEWER_CONTEXT, teamChat: false, group: true },
    );

    expect(marks.group).toBe(false);
    expect(marks.authorStart.size).toBe(0);
    expect(marks.otherPersonRows.size).toBe(0);
  });

  it("is one when a Slack message's author has no linked member", () => {
    expect(groupOf([slackFrom(0, null, START)], VIEWER_CONTEXT)).toBe(true);
  });

  it("is not one when a Slack message's author is the viewer", () => {
    const marks = courierThreadMarks(
      [row(slackFrom(0, VIEWER, START))],
      VIEWER_CONTEXT,
    );

    expect(marks.group).toBe(false);
    expect(marks.otherPersonRows.size).toBe(0);
  });

  it("is not one for an agent's message or the viewer's own", () => {
    expect(
      groupOf([person(0, START), fromAgent(1, START + MINUTE)], VIEWER_CONTEXT),
    ).toBe(false);
  });

  it("stays one with no other person's message loaded when the chat showed one", () => {
    const marks = courierThreadMarks(
      [row(person(0, START)), row(bot(1, START + MINUTE, [text("a")]))],
      { ...VIEWER_CONTEXT, group: true },
    );

    expect(marks.group).toBe(true);
    expect(marks.otherPersonRows.size).toBe(0);
    expect([...marks.authorStart]).toEqual(["message-1"]);
  });

  it("opens each run of the bot and of a teammate with a face, on its first row", () => {
    const marks = courierThreadMarks(
      [
        row(bot(0, START, [text("a")])),
        row(bot(1, START + MINUTE, [text("b")])),
        row(teammate(2, START + 2 * MINUTE, "member-2")),
        row(teammate(3, START + 3 * MINUTE, "member-2")),
        row(bot(4, START + 4 * MINUTE, [text("c")])),
        row(person(5, START + 5 * MINUTE)),
      ],
      VIEWER_CONTEXT,
    );

    expect([...marks.authorStart]).toEqual([
      "message-0",
      "message-2",
      "message-4",
    ]);
    expect([...marks.otherPersonRows]).toEqual([
      ["message-2", "member-2"],
      ["message-3", "member-2"],
    ]);
  });

  it("splits a teammate's run from the viewer's and from another teammate's", () => {
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(teammate(1, START + MINUTE, "member-2")),
        row(person(2, START + 2 * MINUTE)),
        row(teammate(3, START + 3 * MINUTE, "member-2")),
        row(teammate(4, START + 4 * MINUTE, "member-3")),
      ],
      VIEWER_CONTEXT,
    );

    expect([...marks.afterRunEnd]).toEqual([
      "message-1",
      "message-2",
      "message-3",
      "message-4",
    ]);
    expect([...marks.authorStart]).toEqual([
      "message-1",
      "message-3",
      "message-4",
    ]);
  });

  it("opens a bot's message drawn as two parts with one face, on its first part", () => {
    const turn = bot(1, START + MINUTE, [text("a")]);
    const marks = courierThreadMarks(
      [
        row(teammate(0, START, "member-2")),
        {
          kind: "hydrated",
          key: "turn-part-0",
          ordinal: 1,
          model: turn,
          part: null,
        },
        {
          kind: "hydrated",
          key: "turn-part-1",
          ordinal: 2,
          model: turn,
          part: null,
        },
      ],
      VIEWER_CONTEXT,
    );

    expect([...marks.authorStart]).toEqual(["message-0", "turn-part-0"]);
  });

  it("gives a teammate's bubble its own time, as the viewer's has", () => {
    const marks = courierThreadMarks(
      [row(person(0, START)), row(teammate(1, START + MINUTE, "member-2"))],
      VIEWER_CONTEXT,
    );

    expect(marks.personBubbleTime.get("message-1")).toEqual({
      at: START + MINUTE,
      label: courierDayClockLabel(START + MINUTE, VIEWER_CONTEXT.now),
    });
    expect(marks.personBubbleTime.get("message-0")).toEqual({
      at: START,
      label: courierDayClockLabel(START, VIEWER_CONTEXT.now),
    });
  });

  it("leaves a chat only the viewer writes in with no faces and the same runs", () => {
    const marks = courierThreadMarks(
      [
        row(person(0, START)),
        row(person(1, START + MINUTE)),
        row(bot(2, START + 2 * MINUTE, [text("a")])),
      ],
      VIEWER_CONTEXT,
    );

    expect(marks.group).toBe(false);
    expect(marks.authorStart.size).toBe(0);
    expect(marks.otherPersonRows.size).toBe(0);
    expect([...marks.afterRunEnd]).toEqual(["message-2"]);
  });
});

describe("courierThreadMarks, a worktree setup line", () => {
  it("sets the line apart from the run before it and the row after it", () => {
    const setup = {
      ...setupRow(true, ["failed"]),
      createdAt: START + MINUTE,
    };
    const marks = courierThreadMarks(
      [
        row(person(1, START)),
        row(setup),
        row(bot(2, START + 2 * MINUTE, [text("a")])),
      ],
      CONTEXT,
    );

    expect([...marks.afterRunEnd]).toEqual([setup.id, "message-2"]);
  });
});

describe("courierThreadMarks, an answer to a request", () => {
  const OWNER = "member-owner";
  const MEMBER = "member-2";

  /** The bot's turn that raised request `r1`, settled `by`, and the answer delivered. */
  function answered(by: "owner" | "member" | null): ReadonlyArray<ChatMessage> {
    const approval: MessageSegment = {
      id: "approval",
      kind: "approval",
      toolName: "bash",
      description: null,
      inputSummary: "ls",
      inputDetail: null,
      decision: null,
      request: stampOf("r1", null, by === null ? null : settlement({ by })),
    };
    return [
      person(0, START),
      bot(1, START + MINUTE, [approval]),
      {
        ...person(2, START + 2 * MINUTE),
        id: requestAnswerMessageId("r1"),
      },
    ];
  }

  function marksFor(
    rows: ReadonlyArray<ChatMessage>,
    viewerUserId: string,
  ): CourierThreadMarks {
    return courierThreadMarks(rows.map(row), {
      ...CONTEXT,
      viewerUserId,
      teamChat: true,
      ownerUserId: OWNER,
    });
  }

  it("stays another person's in a personal chat a connected service brought a message to, as an older Slack message does, with no face for the bot", () => {
    const outside: ChatMessage = {
      ...teammate(3, START + 3 * MINUTE, "slack:dan-kim"),
      externalMessage: {
        sender: { displayName: "Dan Kim", provider: "slack" },
        replyable: true,
        late: false,
      },
    };
    const marks = courierThreadMarks(
      [
        ...answered("member"),
        outside,
        slackFrom(4, null, START + 4 * MINUTE),
        bot(5, START + 5 * MINUTE, [text("a")]),
      ].map(row),
      { ...CONTEXT, viewerUserId: OWNER, ownerUserId: OWNER },
    );

    expect(marks.group).toBe(true);
    expect(marks.botFace).toBe(false);
    const others = [requestAnswerMessageId("r1"), "message-3", "message-4"];
    expect([...marks.otherPersonRows.keys()]).toEqual(others);
    expect([...marks.authorStart]).toEqual(others);
  });

  it("is another person's, unnamed and on its own run, when a member answered and the viewer owns the chat", () => {
    const marks = marksFor(answered("member"), OWNER);

    expect(marks.group).toBe(true);
    expect([...marks.otherPersonRows]).toEqual([
      [requestAnswerMessageId("r1"), null],
    ]);
    expect(marks.authorStart.has(requestAnswerMessageId("r1"))).toBe(true);
  });

  it("is the owner's when the owner answered and the viewer is another member", () => {
    const marks = marksFor(answered("owner"), MEMBER);

    expect(marks.group).toBe(true);
    expect([...marks.otherPersonRows]).toEqual([
      [requestAnswerMessageId("r1"), OWNER],
    ]);
  });

  it("is the viewer's when the owner answered and the viewer owns the chat", () => {
    const marks = marksFor(answered("owner"), OWNER);

    expect(marks.group).toBe(false);
    expect(marks.otherPersonRows.size).toBe(0);
  });

  it("is the viewer's when a member answered and the viewer is a member", () => {
    const marks = marksFor(answered("member"), MEMBER);

    expect(marks.group).toBe(false);
    expect(marks.otherPersonRows.size).toBe(0);
  });

  it("is the viewer's while no settlement is loaded", () => {
    const marks = marksFor(answered(null), MEMBER);

    expect(marks.group).toBe(false);
    expect(marks.otherPersonRows.size).toBe(0);
  });
});

describe("courierThreadMarks, a long turn drawn as many items", () => {
  const SEGMENTS = 100;

  it("reads each of its segments for a request once, whatever the number of items it is drawn in", () => {
    const turn = bot(
      0,
      START,
      Array.from({ length: SEGMENTS }, (_unused, index) =>
        text(`part-${String(index)}`),
      ),
    );
    // One list item for each segment, all of the one message.
    const items: ReadonlyArray<TranscriptListRow> = turn.segments.map(
      (_segment, index) => ({
        kind: "hydrated",
        key: `${turn.id}:${String(index)}`,
        ordinal: index,
        model: turn,
        part: null,
      }),
    );
    const reads = vi.spyOn(requestAnswerLinks, "requestStampOf");
    try {
      courierThreadMarks(items, CONTEXT);

      expect(reads.mock.calls.length).toBeLessThanOrEqual(SEGMENTS);
    } finally {
      reads.mockRestore();
    }
  });
});

describe("courierThreadMarks over a window of the Focused index", () => {
  function marksOf(chat: FocusedIndexChat): CourierThreadMarks {
    return courierThreadMarks(focusedListRows(chat), {
      ...CONTEXT,
      now: NOW,
      greetedAt: null,
      teamChat: false,
      unseen: UNSEEN,
    });
  }

  it("marks what a window of every row marks", () => {
    const marks = marksOf(DENSE_INDEX);

    expect(marks.unreadFrom).toBe("b10");
    expect(marks.unreadCount).toBe(3);
    expect(marks.unreadMore).toBe(true);
    expect([...marks.dayBefore.keys()]).toEqual(["p0", "b10"]);
    expect([...marks.afterRunEnd]).toEqual([
      "b1",
      "p3",
      "p7",
      "b10",
      "p11",
      "b12",
    ]);
    expect(marks).toEqual(marksOf(WHOLE_INDEX));
  });

  it("marks the same with a listed entry of class none that is not loaded", () => {
    expect(marksOf(DENSE_INDEX_UNLOADED_NONE)).toEqual(marksOf(WHOLE_INDEX));
  });
});
