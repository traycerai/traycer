import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import type { ExternalUserMessage } from "@traycer/protocol/persistence/epic/messages";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  foldOutsideExchanges,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  questionInput,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import {
  transcriptListRows,
  transcriptRowsForView,
  type OutsideFoldHead,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

type UserRow = Extract<Message, { role: "user" }>;
type AssistantRow = Extract<Message, { role: "assistant" }>;
type ContentBlock = AssistantRow["blocks"][number];
type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;
type PostStamp = NonNullable<ToolCallBlock["connectorPost"]>;

const DAY_ONE = new Date(2026, 11, 11, 9, 30).getTime();
const DAY_TWO = new Date(2026, 11, 12, 9, 30).getTime();

const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Reviewer",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const ENG: ExternalMessagePlace = {
  id: "C-eng",
  name: "#eng",
  kind: "public",
  shared: false,
  thread: null,
  threadTitle: null,
  message: "vendor-1",
  asked: true,
  url: null,
  botsInARow: null,
};

const ALERTS: ExternalMessagePlace = {
  ...ENG,
  id: "C-alerts",
  name: "#sentry-alerts",
};

interface Outside {
  readonly id: string;
  readonly at: number;
  readonly name: string;
  readonly place: ExternalMessagePlace;
  readonly ended: boolean;
  readonly note: ExternalMessageNote | null;
}

function priya(id: string, at: number): Outside {
  return {
    id,
    at,
    name: "Priya Shah",
    place: ENG,
    ended: true,
    note: null,
  };
}

function outsideRow(input: Outside): UserRow {
  return {
    role: "user",
    messageId: input.id,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "external",
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: input.id }] },
        ],
      },
      sender: { displayName: input.name, provider: "slack" },
      replyable: true,
      late: false,
      place: input.place,
      ...(input.note === null ? {} : { note: input.note }),
      ...(input.ended ? { ended: true as const } : {}),
    },
    timestamp: input.at,
    sessionAnchor: null,
  };
}

function ownerRow(id: string, at: number): UserRow {
  return {
    role: "user",
    messageId: id,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      browserAnnotations: [],
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

function turn(
  turnId: string,
  at: number,
  blocks: ReadonlyArray<ContentBlock>,
): AssistantRow {
  return {
    role: "assistant",
    messageId: turnId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot-1",
      displayName: "Reviewer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...blocks],
    startedAt: at,
    timestamp: at,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function call(blockId: string, at: number): ToolCallBlock {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: at,
    toolName: "tool",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    request: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    startedAt: at,
    endedAt: at,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    sandbox: null,
  };
}

/** A send to the person that names `event`, or no message when it is `null`. */
function reply(
  blockId: string,
  at: number,
  event: string | null,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: blockId,
      responseId: null,
      expectReply: false,
    },
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

/** The bot's own words, which it sent nowhere, on `event` or naming none. */
function words(
  blockId: string,
  at: number,
  event: string | null,
): ContentBlock {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: at,
    text: blockId,
    providerNotice: null,
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

function post(
  blockId: string,
  at: number,
  event: string | null,
  stamp: Pick<PostStamp, "status" | "cause" | "dismissed">,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    toolName: "traycer_post",
    connectorPost: {
      sendId: blockId,
      provider: "slack",
      place: { id: "C-eng", name: "#eng", kind: "public" },
      thread: null,
      reason: null,
      text: blockId,
      files: [],
      url: null,
      ...stamp,
    },
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

function posted(
  blockId: string,
  at: number,
  event: string | null,
): ToolCallBlock {
  return post(blockId, at, event, {
    status: "posted",
    cause: null,
    dismissed: false,
  });
}

interface Drawn extends FoldedOutsideRows {
  /** The list before any fold. */
  readonly listed: ReadonlyArray<TranscriptListRow>;
}

/** The list a bot's conversation draws, as `ChatMessages` derives it. */
function draw(
  messages: ReadonlyArray<Message>,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  const input: RenderedMessagesInput = {
    messages,
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-outside",
    ownerId: "owner-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const { result } = renderHook(() => useRenderedMessages(input, DISPLAY));
  const rendered = result.current;
  const listed = withRows(
    transcriptRowsForView(
      transcriptListRows({
        window: null,
        rendered: projectCourierTranscript({
          exchangePeers: NO_EXCHANGE_PEERS,
          messages: rendered,
          judgingApprovalIds: new Set(),
        }),
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
      null,
    ),
  );
  return {
    listed,
    ...foldOutsideExchanges({
      rows: listed,
      turnEvents: outsideTurnEvents(rendered),
      openEvents: new Set(open),
    }),
  };
}

function asListed(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<TranscriptListRow> {
  return rows;
}

function dividerWords(head: OutsideFoldHead): string {
  const words = `${head.label} · ${String(head.count)}`;
  return head.open ? `(${words})` : `[${words}]`;
}

/**
 * One line per item: the row and part it draws, then what a fold draws around
 * it: `[label · count]` closed, `(label · count)` open, and `end`.
 */
function shape(rows: ReadonlyArray<TranscriptListRow>): ReadonlyArray<string> {
  return rows.map((row) => {
    if (row.kind !== "hydrated") return row.kind;
    const id =
      row.part === null
        ? row.model.id
        : `${row.model.id}#${String(row.part.index)}`;
    const head = row.outsideFold?.head ?? null;
    const divider = head === null ? "" : ` ${dividerWords(head)}`;
    return `${id}${divider}${row.outsideFold?.end === true ? " end" : ""}`;
  });
}

const ONE = "Priya Shah · #eng · 1";

describe("foldOutsideExchanges: one exchange", () => {
  const messages: ReadonlyArray<Message> = [
    outsideRow(priya("ask", DAY_ONE)),
    turn("t1", DAY_ONE + 1, [words("answer", DAY_ONE + 1, "ask")]),
  ];

  it("closes a finished one into a divider over the message and the answer", () => {
    const drawn = draw(messages, [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
    expect([...drawn.closedOver]).toEqual([
      ["ask", "ask"],
      ["assistant:t1", "ask"],
    ]);
    expect([...drawn.hiddenRowIds]).toEqual(["assistant:t1"]);
  });

  it("names the writer alone where the service gave the place no name", () => {
    const drawn = draw(
      [outsideRow({ ...priya("ask", DAY_ONE), place: { ...ENG, name: "" } })],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["ask [Priya Shah · 1]"]);
  });

  it("leaves one that has not ended in full", () => {
    // Its own words are not drawn until the message has ended.
    const drawn = draw(
      [
        outsideRow({ ...priya("ask", DAY_ONE), ended: false }),
        turn("t1", DAY_ONE + 1, [posted("answer", DAY_ONE + 1, "ask")]),
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
    expect(shape(drawn.rows)).toEqual(["ask", "assistant:t1"]);
  });

  it("draws an opened one in full between its head and its end", () => {
    const drawn = draw(messages, ["ask"], asListed);

    expect(shape(drawn.rows)).toEqual([`ask (${ONE})`, "assistant:t1 end"]);
    expect(drawn.closedOver.size).toBe(0);
    expect(drawn.hiddenRowIds.size).toBe(0);
  });
});

describe("foldOutsideExchanges: a shared divider", () => {
  const first = priya("first", DAY_ONE);
  const second = priya("second", DAY_ONE + 10);
  const firstTurn = turn("t1", DAY_ONE + 1, [
    words("a1", DAY_ONE + 1, "first"),
  ]);
  const secondTurn = (at: number): AssistantRow =>
    turn("t2", at + 1, [words("a2", at + 1, "second")]);

  it("stands for two finished ones of one writer and place on one day", () => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(second), secondTurn(second.at)],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["first [Priya Shah · #eng · 2]"]);
  });

  it.each([
    {
      differs: "writer",
      later: { ...second, name: "Omar Farouk" },
      label: "Omar Farouk · #eng · 1",
    },
    {
      differs: "place",
      later: { ...second, place: ALERTS },
      label: "Priya Shah · #sentry-alerts · 1",
    },
    { differs: "day", later: { ...second, at: DAY_TWO }, label: ONE },
  ])("does not join two that differ by $differs", ({ later, label }) => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(later), secondTurn(later.at)],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`first [${ONE}]`, `second [${label}]`]);
  });

  it("does not join an exchange that posted", () => {
    const drawn = draw(
      [
        outsideRow(first),
        firstTurn,
        outsideRow(second),
        turn("t2", second.at + 1, [posted("sent", second.at + 1, "second")]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`first [${ONE}]`, `second [${ONE}]`]);
  });

  it("does not join across the owner's own message", () => {
    const drawn = draw(
      [
        outsideRow(first),
        firstTurn,
        ownerRow("mine", DAY_ONE + 5),
        outsideRow(second),
        secondTurn(second.at),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      `first [${ONE}]`,
      "mine",
      `second [${ONE}]`,
    ]);
  });

  it("does not join across a row that is not loaded", () => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(second), secondTurn(second.at)],
      [],
      (rows) => {
        const at = rows.findIndex((row) => row.key === "second");
        return [
          ...rows.slice(0, at),
          {
            kind: "placeholder",
            key: "unloaded",
            ordinal: 2,
            entry: null,
            provenance: "index",
          },
          ...rows.slice(at),
        ];
      },
    );

    expect(shape(drawn.rows)).toEqual([
      `first [${ONE}]`,
      "placeholder",
      `second [${ONE}]`,
    ]);
  });
});

describe("foldOutsideExchanges: a note beside a message", () => {
  const reaction = {
    ...priya("thumbs", DAY_ONE + 10),
    note: { kind: "reaction" as const, emoji: "👍", removed: false },
  };
  const ask = [
    outsideRow(priya("ask", DAY_ONE)),
    turn("t1", DAY_ONE + 1, [words("a1", DAY_ONE + 1, "ask")]),
  ];

  it("leaves a note the bot did nothing with out of the count", () => {
    const drawn = draw([...ask, outsideRow(reaction)], [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
    expect([...drawn.closedOver.keys()]).toContain("thumbs");
  });

  it("counts a note the bot did something with", () => {
    const drawn = draw(
      [
        ...ask,
        outsideRow(reaction),
        turn("t2", reaction.at + 1, [words("a2", reaction.at + 1, "thumbs")]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["ask [Priya Shah · #eng · 2]"]);
  });

  it("draws bare notes alone as they were", () => {
    const drawn = draw(
      [
        outsideRow(reaction),
        outsideRow({ ...reaction, id: "again", at: reaction.at + 1 }),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["thumbs", "again"]);
  });
});

describe("foldOutsideExchanges: what waits for the person", () => {
  const at = DAY_ONE + 1;
  const connectorProposal = {
    catalogueId: "github",
    reason: "Find relevant issues.",
    dismissed: false,
  };
  const webhookCall = (
    state: WebhookStamp["state"],
    over: Partial<WebhookStamp>,
  ): ToolCallBlock => ({
    ...call("webhook", at),
    webhook: {
      kind: "ask",
      bindingId: "b1",
      name: "Alerts",
      instruction: "Look into the alert.",
      receiverChatId: null,
      state,
      reason: null,
      ...over,
    },
    answersEvent: { messageId: "ask" },
  });
  const exchange = (
    block: ContentBlock,
    asked: boolean,
  ): ReadonlyArray<Message> => [
    outsideRow({
      ...priya("ask", DAY_ONE),
      place: { ...ENG, asked },
    }),
    turn("t1", at, [block]),
  ];

  it.each([
    {
      holds: "an open request",
      block: {
        ...call("open-request", at),
        request: stampOf("r1", questionInput(null, []), null),
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a trigger proposal nobody dismissed",
      block: {
        ...call("trigger", at),
        triggerProposal: {
          catalogueId: "sentry",
          scopeKey: "project:checkout-web",
          scopeLabel: "checkout-web",
          eventKind: "issue.created",
          filters: {},
          reason: "Watch checkout errors.",
          installSnapshot: { state: "disconnected" as const },
          dismissed: false,
        },
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a connector proposal nobody dismissed",
      block: {
        ...call("connector", at),
        connectorProposal,
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a webhook that waits for a person's Allow",
      block: webhookCall("waiting", {}),
      asked: true,
    },
    {
      holds: "a webhook that could not be added",
      block: webhookCall("failed", {}),
      asked: true,
    },
    {
      holds: "a post that is not confirmed",
      block: post("checking", at, "ask", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
      asked: true,
    },
    {
      holds: "a post that did not go out",
      block: post("failed", at, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: false,
      }),
      asked: true,
    },
    {
      holds: "a post on a message the bot only heard",
      block: posted("unasked", at, "ask"),
      asked: false,
    },
    {
      holds: "a message to the person, on a message the bot only heard",
      block: reply("note-to-person", at, "ask"),
      asked: false,
    },
  ])("keeps an exchange with $holds in full", ({ block, asked }) => {
    const drawn = draw(exchange(block, asked), [], asListed);

    expect(shape(drawn.rows)).toEqual(["ask", "assistant:t1"]);
  });

  it.each([
    {
      holds: "a connector the bot was added to",
      block: {
        ...call("added", at),
        connectorProposal: {
          ...connectorProposal,
          channel: { state: "added" as const, name: "Reviewer", url: null },
        },
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a webhook the bot added",
      block: webhookCall("done", {}),
      asked: true,
    },
    {
      holds: "a webhook that waits in the chat this one was copied from",
      block: webhookCall("waiting", { forkedWithoutAnswer: true }),
      asked: true,
    },
    {
      holds: "a failed post a person closed",
      block: post("closed", at, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: true,
      }),
      asked: true,
    },
    {
      holds: "the bot's own words, on a message the bot only heard",
      block: words("kept-to-itself", at, "ask"),
      asked: false,
    },
  ])("folds an exchange with $holds", ({ block, asked }) => {
    const drawn = draw(exchange(block, asked), [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
  });
});

describe("foldOutsideExchanges: a webhook's request", () => {
  it("keeps its box and the answer under it once its work is over", () => {
    const request = outsideRow(priya("request", DAY_ONE));
    const message: ExternalUserMessage = {
      kind: "external",
      content: { type: "doc", content: [] },
      sender: { displayName: null, provider: "webhook" },
      replyable: false,
      late: false,
      ended: true,
      webhook: {
        bindingId: "b1",
        name: "Alerts",
        title: "Disk is full",
        fields: [],
        raw: "{}",
        cut: false,
        test: false,
      },
    };
    const drawn = draw(
      [
        { ...request, message },
        turn("t1", DAY_ONE + 1, [reply("answer", DAY_ONE + 1, "request")]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["request", "assistant:t1"]);
  });
});

describe("foldOutsideExchanges: a message the bot sent the person", () => {
  const at = DAY_ONE + 1;

  it("keeps an asked exchange in full beside its post", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("t1", at, [
          posted("sent", at, "ask"),
          reply("note-to-person", at + 1, "ask"),
        ]),
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
    expect(drawn.hiddenRowIds.size).toBe(0);
  });

  it("shares no divider between the alerts before and after it", () => {
    const alert = (id: string, sent: number) =>
      outsideRow({ ...priya(id, sent), place: { ...ALERTS, asked: false } });
    const drawn = draw(
      [
        alert("before", DAY_ONE),
        turn("t1", DAY_ONE + 1, [words("w1", DAY_ONE + 1, "before")]),
        alert("told", DAY_ONE + 2),
        turn("t2", DAY_ONE + 3, [reply("note", DAY_ONE + 3, "told")]),
        alert("after", DAY_ONE + 4),
        turn("t3", DAY_ONE + 5, [words("w3", DAY_ONE + 5, "after")]),
      ],
      [],
      asListed,
    );
    const label = "Priya Shah · #sentry-alerts · 1";

    expect(shape(drawn.rows)).toEqual([
      `before [${label}]`,
      "told",
      "assistant:t2",
      `after [${label}]`,
    ]);
  });

  it("counts it under the New line when it is unread", () => {
    const drawn = draw(
      [
        outsideRow({
          ...priya("heard", DAY_ONE),
          place: { ...ENG, asked: false },
        }),
        turn("t1", at, [reply("note-to-person", at, "heard")]),
      ],
      [],
      asListed,
    );

    const marks = courierThreadMarks(drawn.rows, {
      now: DAY_TWO,
      unseen: { after: DAY_ONE, upTo: DAY_TWO },
      greetedAt: null,
      group: false,
      authors: null,
      viewerUserId: null,
      ownerUserId: null,
    });

    expect({ from: marks.unreadFrom, count: marks.unreadCount }).toEqual({
      from: "assistant:t1",
      count: 1,
    });
  });
});

describe("foldOutsideExchanges: a settled question", () => {
  it("folds with the message it was asked for", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        // With the owner's message in the turn, only its own stamp places it.
        ownerRow("mine", DAY_ONE + 1),
        turn("t1", DAY_ONE + 2, [
          {
            type: "interview",
            blockId: "question",
            status: "completed",
            timestamp: DAY_ONE + 2,
            toolName: "AskUserQuestion",
            title: null,
            description: null,
            questions: [],
            answers: [],
            error: null,
            metadata: null,
            outcome: "answered",
            draftAnswers: [],
            settlement: null,
            diagnostics: [],
            delivery: null,
            settlementExtensions: {},
            answersEvent: { messageId: "ask" },
          },
        ]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`, "mine"]);
    expect([...drawn.hiddenRowIds]).toEqual(["assistant:t1"]);
  });
});

describe("foldOutsideExchanges: a turn that answered several messages", () => {
  const omar: Outside = {
    ...priya("omar-ask", DAY_ONE + 1),
    name: "Omar Farouk",
  };
  const OMAR = "Omar Farouk · #eng · 1";

  it("puts each answer under its own message", () => {
    const messages = [
      outsideRow(priya("ask", DAY_ONE)),
      outsideRow(omar),
      turn("t1", DAY_ONE + 2, [
        words("to-priya", DAY_ONE + 2, "ask"),
        words("to-omar", DAY_ONE + 3, "omar-ask"),
      ]),
    ];

    const drawn = draw(messages, ["ask", "omar-ask"], asListed);

    expect(shape(drawn.rows)).toEqual([
      `ask (${ONE})`,
      "assistant:t1#0 end",
      `omar-ask (${OMAR})`,
      "assistant:t1#1 end",
    ]);
  });

  it("gives a block that names none to the only message its turn holds", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("t1", DAY_ONE + 1, [posted("unnamed", DAY_ONE + 1, null)]),
      ],
      ["ask"],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask (${ONE})`, "assistant:t1 end"]);
  });

  it("gives a block that names none to the earlier of two from one writer and place", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        outsideRow(priya("more", DAY_ONE + 1)),
        turn("t1", DAY_ONE + 2, [
          posted("to-ask", DAY_ONE + 2, "ask"),
          posted("unnamed", DAY_ONE + 3, null),
          posted("to-more", DAY_ONE + 4, "more"),
        ]),
      ],
      ["ask"],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      `ask (${ONE})`,
      "assistant:t1#0",
      "assistant:t1#1 end",
      `more [${ONE}]`,
    ]);
  });

  it("leaves a block that names none out of every fold when the owner wrote too", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        ownerRow("mine", DAY_ONE + 1),
        turn("t1", DAY_ONE + 2, [posted("unnamed", DAY_ONE + 2, null)]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`, "mine", "assistant:t1"]);
  });
});
