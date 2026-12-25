import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ExternalMessageEvent,
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  foldOutsideExchanges,
  waitingOutsideEvents,
  type DrawnIssues,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import {
  transcriptListRows,
  transcriptRowsForView,
  type OutsideFoldHead,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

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

/** An issue a trigger brought: from a service, in no place, and never ended. */
function eventRow(
  id: string,
  at: number,
  named: Pick<ExternalMessageEvent, "title" | "reference">,
): UserRow {
  const row = outsideRow({ ...priya(id, at), ended: false });
  return {
    ...row,
    message: {
      kind: "external",
      content: row.message.content,
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: { ...named, url: null, facts: [], triggers: [], batch: null },
    },
  };
}

function issueRow(id: string, at: number, reference: string): UserRow {
  return eventRow(id, at, { title: "TypeError in checkout", reference });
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
  /** Every loaded row, those the bot's conversation leaves out too. */
  readonly rendered: ReadonlyArray<ChatMessage>;
  /** The list before any fold. */
  readonly listed: ReadonlyArray<TranscriptListRow>;
}

/** What the reader chose and sees, and how the issues were last drawn. */
interface Reading {
  readonly open: ReadonlyArray<string>;
  readonly closed: ReadonlyArray<string>;
  readonly before: DrawnIssues | null;
  readonly isOnScreen: (rowKey: string) => boolean;
  readonly followsEnd: boolean;
}

const EVERYTHING = (): boolean => true;
const NOTHING = (): boolean => false;

/** A chat's first draw, with nothing closed. */
function draw(
  messages: ReadonlyArray<Message>,
  open: ReadonlyArray<string>,
  withRows: (
    rows: ReadonlyArray<TranscriptListRow>,
  ) => ReadonlyArray<TranscriptListRow>,
): Drawn {
  return drawAs(
    messages,
    {
      open,
      closed: [],
      before: null,
      isOnScreen: NOTHING,
      followsEnd: true,
    },
    withRows,
  );
}

/** The draw after `previous`, of `messages` with everything on the screen. */
function redraw(previous: Drawn, messages: ReadonlyArray<Message>): Drawn {
  return drawAs(
    messages,
    {
      open: [],
      closed: [],
      before: previous.drawnIssues,
      isOnScreen: EVERYTHING,
      followsEnd: true,
    },
    asListed,
  );
}

/** The list a bot's conversation draws, as `ChatMessages` derives it. */
function drawAs(
  messages: ReadonlyArray<Message>,
  reading: Reading,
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
  const turnEvents = outsideTurnEvents(rendered);
  return {
    rendered,
    listed,
    ...foldOutsideExchanges({
      rows: listed,
      turnEvents,
      waitingEvents: waitingOutsideEvents({
        messages: rendered,
        turnEvents,
        judgingApprovalIds: new Set(),
      }),
      openEvents: new Set(reading.open),
      closedEvents: new Set(reading.closed),
      before: reading.before,
      isOnScreen: reading.isOnScreen,
      followsEnd: reading.followsEnd,
    }),
  };
}

function asListed(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<TranscriptListRow> {
  return rows;
}

/** Where the New line goes and what it counts, everything after `after` being unseen. */
function unreadSince(
  rows: ReadonlyArray<TranscriptListRow>,
  after: number,
): { readonly from: string | null; readonly count: number } {
  const marks = courierThreadMarks(rows, {
    now: DAY_TWO,
    unseen: { after, upTo: DAY_TWO },
    greetedAt: null,
    group: false,
    authors: null,
    viewerUserId: null,
    ownerUserId: null,
  });
  return { from: marks.unreadFrom, count: marks.unreadCount };
}

function dividerWords(head: OutsideFoldHead): string {
  const words = `${head.label} · ${String(head.count)}`;
  return head.open ? `(${words})` : `[${words}]`;
}

/**
 * One line per item: the row and part it draws, then what a fold draws around
 * it: `[label · count]` closed, `(label · count)` open, `end`, and
 * `endsAtLine`.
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
    const end = row.outsideFold?.end === true ? " end" : "";
    const endsAtLine =
      row.outsideFold?.endsAtLine === true ? " endsAtLine" : "";
    return `${id}${divider}${end}${endsAtLine}`;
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

    expect(unreadSince(drawn.rows, DAY_ONE)).toEqual({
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

const ISSUE = "Sentry · CHECKOUT-42";
const ONE_ISSUE = `${ISSUE} · 1`;

/** The issue every case below starts from, as the message `issue`. */
const ISSUE_ROW = issueRow("issue", DAY_ONE, "CHECKOUT-42");
const ANSWERED = reply("answer", DAY_ONE + 1, "issue");
const LATER = ownerRow("later", DAY_ONE + 100);

function steerRows(
  id: string,
  at: number,
): { readonly block: ContentBlock; readonly row: UserRow } {
  const row = ownerRow(id, at);
  if (row.message.kind !== "user") throw new Error("expected a typed message");
  return {
    row,
    block: {
      type: "steer",
      blockId: `steer:${id}`,
      status: "completed",
      timestamp: at,
      queueItemId: id,
      messageId: id,
      mode: "safe_point",
      sender: null,
      content: row.message.content,
    },
  };
}

/** A question raised for the person, open, naming `event` or none. */
function question(
  blockId: string,
  at: number,
  event: string | null,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    request: stampOf(blockId, questionInput(null, []), null),
    ...(event === null ? {} : { answersEvent: { messageId: event } }),
  };
}

/** A question still being asked, which names no message. */
function interview(blockId: string, at: number): ContentBlock {
  return {
    type: "interview",
    blockId,
    status: "streaming",
    timestamp: at,
    toolName: "AskUserQuestion",
    title: null,
    description: null,
    questions: [],
    answers: [],
    error: null,
    metadata: null,
    outcome: null,
    draftAnswers: [],
    settlement: null,
    diagnostics: [],
    delivery: null,
    settlementExtensions: {},
  };
}

/**
 * A permission prompt, waiting while `decision` is null. A decided one is drawn
 * in the row of the send before it.
 */
function approval(
  blockId: string,
  at: number,
  event: string | null,
  decision: { readonly approved: boolean; readonly reason: null } | null,
): Extract<ContentBlock, { type: "approval" }> {
  return {
    type: "approval",
    blockId,
    status: decision === null ? "streaming" : "completed",
    timestamp: at,
    toolName: "bash",
    description: null,
    inputSummary: null,
    inputDetail: null,
    decision,
    request: {
      ...stampOf(blockId, null, decision === null ? null : settlement({})),
      ...(event === null ? {} : { answersEvent: { messageId: event } }),
    },
  };
}

/** A connector card that names no message, drawn in the row of the send before it. */
function proposal(
  blockId: string,
  at: number,
  dismissed: boolean,
): ToolCallBlock {
  return {
    ...call(blockId, at),
    connectorProposal: {
      catalogueId: "github",
      reason: "Find relevant issues.",
      dismissed,
    },
  };
}

describe("foldOutsideExchanges: an issue", () => {
  const answered: ReadonlyArray<Message> = [
    ISSUE_ROW,
    turn("t1", DAY_ONE + 1, [ANSWERED]),
  ];

  it("closes an answered one into a divider once something newer follows", () => {
    const drawn = draw([...answered, LATER], [], asListed);

    expect(shape(drawn.rows)).toEqual([`issue [${ONE_ISSUE}]`, "later"]);
    expect([...drawn.closedOver]).toEqual([
      ["issue", "issue"],
      ["assistant:t1", "issue"],
    ]);
    expect([...drawn.hiddenRowIds]).toEqual(["assistant:t1"]);
  });

  it.each([
    { left: "answered with nothing after it", messages: answered },
    {
      left: "not answered, with something after it",
      messages: [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [words("thought", DAY_ONE + 1, "issue")]),
        LATER,
      ],
    },
  ])("leaves one $left in full", ({ messages }) => {
    const drawn = draw(messages, [], asListed);

    expect(drawn.rows).toBe(drawn.listed);
  });

  it("says nobody wrote it, so its divider makes no group chat", () => {
    const drawn = draw([...answered, LATER], [], asListed);

    expect(
      drawn.rows.map((row) =>
        row.kind === "hydrated" ? row.outsideFold?.head?.written : undefined,
      ),
    ).toEqual([false, undefined]);
  });

  it("counts a row that is not loaded as something newer", () => {
    const drawn = draw(answered, [], (rows) => [
      ...rows,
      {
        kind: "placeholder",
        key: "unloaded",
        ordinal: 2,
        entry: null,
        provenance: "index",
      },
    ]);

    expect(shape(drawn.rows)).toEqual([`issue [${ONE_ISSUE}]`, "placeholder"]);
  });

  it.each([
    {
      name: "its reference",
      row: ISSUE_ROW,
      label: ISSUE,
    },
    {
      name: "its title where it has no reference",
      row: eventRow("issue", DAY_ONE, {
        title: "TypeError in checkout",
        reference: null,
      }),
      label: "Sentry · TypeError in checkout",
    },
  ])("names the service and $name", ({ row, label }) => {
    const drawn = draw(
      [row, turn("t1", DAY_ONE + 1, [ANSWERED]), LATER],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`issue [${label} · 1]`, "later"]);
  });

  it("shares a divider with the same issue again that day", () => {
    const drawn = draw(
      [
        ...answered,
        issueRow("again", DAY_ONE + 10, "CHECKOUT-42"),
        turn("t2", DAY_ONE + 11, [reply("a2", DAY_ONE + 11, "again")]),
        LATER,
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`issue [${ISSUE} · 2]`, "later"]);
  });
});

const FOUR = [1, 2, 3, 4];
/** Four issues one turn answered. */
const BUSY_DAY: ReadonlyArray<Message> = [
  ...FOUR.map((n) =>
    issueRow(`issue-${String(n)}`, DAY_ONE + n, `CHECKOUT-${String(n)}`),
  ),
  turn(
    "t1",
    DAY_ONE + 10,
    FOUR.map((n) =>
      reply(`answer-${String(n)}`, DAY_ONE + 10 + n, `issue-${String(n)}`),
    ),
  ),
];

function closedIssue(n: number): string {
  return `issue-${String(n)} [Sentry · CHECKOUT-${String(n)} · 1]`;
}

describe("foldOutsideExchanges: a day of issues", () => {
  const asked: ReadonlyArray<Message> = [
    ...BUSY_DAY,
    LATER,
    turn("t2", DAY_ONE + 101, [reply("to-owner", DAY_ONE + 101, null)]),
  ];

  it("folds each under its own divider above the owner's exchange", () => {
    const drawn = draw(asked, [], asListed);

    expect(shape(drawn.rows)).toEqual([
      ...FOUR.map(closedIssue),
      "later",
      "assistant:t2",
    ]);
  });

  it("closes an opened one with the rules of the divider after it", () => {
    const drawn = draw(asked, ["issue-2"], asListed);

    expect(shape(drawn.rows)).toEqual([
      closedIssue(1),
      "issue-2 (Sentry · CHECKOUT-2 · 1)",
      "assistant:t1#1",
      closedIssue(3),
      closedIssue(4),
      "later",
      "assistant:t2",
    ]);
  });

  it("ends at the line of an open divider after it", () => {
    const drawn = draw(asked, ["issue-2", "issue-3"], asListed);

    expect(shape(drawn.rows)).toEqual([
      closedIssue(1),
      "issue-2 (Sentry · CHECKOUT-2 · 1)",
      "assistant:t1#1 endsAtLine",
      "issue-3 (Sentry · CHECKOUT-3 · 1)",
      "assistant:t1#2",
      closedIssue(4),
      "later",
      "assistant:t2",
    ]);
  });

  it("draws an end under an opened one that no divider follows", () => {
    const drawn = draw(asked, ["issue-4"], asListed);

    expect(shape(drawn.rows)).toEqual([
      ...[1, 2, 3].map(closedIssue),
      "issue-4 (Sentry · CHECKOUT-4 · 1)",
      "assistant:t1#3 end",
      "later",
      "assistant:t2",
    ]);
  });

  it.each([
    { folds: "all closed", open: [] },
    { folds: "the second opened", open: ["issue-2"] },
  ])("counts every unread answer once, $folds", ({ open }) => {
    const drawn = draw(BUSY_DAY, open, asListed);

    expect(unreadSince(drawn.rows, DAY_ONE)).toEqual({
      from: "issue-1",
      count: 4,
    });
  });
});

describe("foldOutsideExchanges: an issue a card waits over", () => {
  const second = issueRow("other", DAY_ONE, "CHECKOUT-7");
  const first = reply("answer", DAY_ONE + 2, "issue");
  const next = reply("other-answer", DAY_ONE + 4, "other");
  const both = (
    blocks: ReadonlyArray<ContentBlock>,
  ): ReadonlyArray<Message> => [
    ISSUE_ROW,
    second,
    turn("t1", DAY_ONE + 1, blocks),
    LATER,
  ];

  it("keeps it in full while a question that names it is open", () => {
    const drawn = draw(
      [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [
          ANSWERED,
          question("request", DAY_ONE + 2, "issue"),
        ]),
        LATER,
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
  });

  it.each([
    {
      card: "a card in the first answer's row",
      blocks: [first, proposal("card", DAY_ONE + 3, false), next],
    },
    {
      card: "a question",
      blocks: [first, question("card", DAY_ONE + 3, null), next],
    },
    {
      card: "an interview",
      blocks: [first, interview("card", DAY_ONE + 3), next],
    },
    {
      card: "a permission prompt",
      blocks: [first, approval("card", DAY_ONE + 3, null, null), next],
    },
  ])(
    "holds every issue of its turn while $card names none and waits",
    ({ blocks }) => {
      const drawn = draw(both(blocks), [], asListed);

      expect(drawn.rows).toBe(drawn.listed);
    },
  );

  it("holds only the issue an open question names", () => {
    const drawn = draw(
      both([first, question("card", DAY_ONE + 3, "issue"), next]),
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      "issue",
      "other [Sentry · CHECKOUT-7 · 1]",
      "assistant:t1#0",
      "assistant:t1#1",
      "later",
    ]);
  });

  it("holds nothing for a prompt the judge still has", () => {
    // No request yet: it becomes one only if the judge hands it to the person.
    const judged = {
      ...approval("card", DAY_ONE + 3, null, null),
      request: null,
    };
    const { rendered } = draw(both([first, judged, next]), [], asListed);

    expect(
      waitingOutsideEvents({
        messages: rendered,
        turnEvents: outsideTurnEvents(rendered),
        judgingApprovalIds: new Set(["card"]),
      }),
    ).toEqual(new Set());
  });

  it("lets them all fold once that card is settled", () => {
    const drawn = draw(
      both([first, proposal("card", DAY_ONE + 3, true), next]),
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      `issue [${ONE_ISSUE}]`,
      "other [Sentry · CHECKOUT-7 · 1]",
      "later",
    ]);
  });

  it("holds the issue a turn began with after the owner steered into it", () => {
    const steer = steerRows("steer", DAY_ONE + 3);
    const drawn = draw(
      [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [
          ANSWERED,
          steer.block,
          question("request", DAY_ONE + 4, null),
        ]),
        steer.row,
        LATER,
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
  });
});

/** The row that draws the send `blockId` is drawn, and no fold covers it. */
function expectKept(drawn: Drawn, blockId: string): void {
  const sent = drawn.listed.flatMap((row) =>
    row.kind === "hydrated" &&
    assistantTurnPartSegments(row.model.segments, row.part).some(
      (segment) => segment.id === blockId,
    )
      ? [row]
      : [],
  );
  expect(sent).toHaveLength(1);
  const [row] = sent;
  expect(drawn.rows.map(({ key }) => key)).toContain(row.key);
  expect(drawn.closedOver.has(row.key)).toBe(false);
  expect(drawn.hiddenRowIds.has(row.model.id)).toBe(false);
}

describe("foldOutsideExchanges: a reply to the person beside an issue", () => {
  const personal = reply("personal", DAY_ONE + 5, null);
  const steer = steerRows("steer", DAY_ONE + 3);

  it.each([
    {
      when: "the owner's message was in the turn from the start",
      messages: [
        ISSUE_ROW,
        ownerRow("mine", DAY_ONE + 1),
        turn("t1", DAY_ONE + 2, [
          reply("answer", DAY_ONE + 2, "issue"),
          personal,
        ]),
        LATER,
      ],
      folded: true,
    },
    {
      when: "the owner steered in after the issue was answered",
      messages: [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [ANSWERED, steer.block, personal]),
        steer.row,
        LATER,
      ],
      folded: true,
    },
    {
      when: "it is all a turn holding only the issue wrote",
      messages: [ISSUE_ROW, turn("t1", DAY_ONE + 1, [personal]), LATER],
      folded: false,
    },
    {
      when: "it follows the answer in a turn holding only the issue",
      messages: [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [ANSWERED, personal]),
        LATER,
      ],
      folded: true,
    },
    {
      when: "it shares a row with a decided prompt that names the issue",
      messages: [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [
          ANSWERED,
          personal,
          approval("prompt", DAY_ONE + 6, "issue", {
            approved: true,
            reason: null,
          }),
        ]),
        LATER,
      ],
      folded: true,
    },
  ])("is never folded away when $when", ({ messages, folded }) => {
    const drawn = draw(messages, [], asListed);

    expectKept(drawn, "personal");
    expect(shape(drawn.rows)[0]).toBe(
      folded ? `issue [${ONE_ISSUE}]` : "issue",
    );
  });

  it("counts the answer and the reply once each while the issue is open", () => {
    const drawn = draw(
      [ISSUE_ROW, turn("t1", DAY_ONE + 1, [ANSWERED, personal]), LATER],
      ["issue"],
      asListed,
    );

    expect(unreadSince(drawn.rows, DAY_ONE)).toEqual({
      from: "assistant:t1",
      count: 2,
    });
  });
});

const SECOND = "Sentry · CHECKOUT-2";
const SECOND_ROW = issueRow("second", DAY_ONE + 10, "CHECKOUT-2");
const SECOND_ANSWER = turn("t2", DAY_ONE + 11, [
  reply("second-answer", DAY_ONE + 11, "second"),
]);
const THIRD_ROW = issueRow("third", DAY_ONE + 20, "CHECKOUT-3");
/** The one issue answered, with nothing newer: drawn in full. */
const FIRST_DRAW: ReadonlyArray<Message> = [
  ISSUE_ROW,
  turn("t1", DAY_ONE + 1, [ANSWERED]),
];
/** A second issue arrives, so the first would fold. */
const ARRIVED: ReadonlyArray<Message> = [...FIRST_DRAW, SECOND_ROW];
const KEPT = [`issue (${ONE_ISSUE})`, "assistant:t1 end", "second"];
const FOLDED = [`issue [${ONE_ISSUE}]`, "second"];

/** The draw in which the first issue was kept open. */
function drawKept(): Drawn {
  return redraw(draw(FIRST_DRAW, [], asListed), ARRIVED);
}

function arrival(
  previous: Drawn,
  messages: ReadonlyArray<Message>,
  onScreen: ReadonlyArray<string>,
): Drawn {
  return drawAs(
    messages,
    {
      open: [],
      closed: [],
      before: previous.drawnIssues,
      isOnScreen: (key) => onScreen.includes(key),
      followsEnd: true,
    },
    asListed,
  );
}

describe("foldOutsideExchanges: an issue on the screen as it would fold", () => {
  it.each([
    { seen: "its card", onScreen: ["issue"], drawn: KEPT },
    { seen: "its answer", onScreen: ["assistant:t1"], drawn: KEPT },
    { seen: "no row of it", onScreen: ["second"], drawn: FOLDED },
  ])("is judged by $seen", ({ onScreen, drawn }) => {
    const next = arrival(draw(FIRST_DRAW, [], asListed), ARRIVED, onScreen);

    expect(shape(next.rows)).toEqual(drawn);
  });

  it("folds on a chat's first draw whatever is on the screen", () => {
    const drawn = drawAs(
      ARRIVED,
      {
        open: [],
        closed: [],
        before: null,
        isOnScreen: EVERYTHING,
        followsEnd: true,
      },
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(FOLDED);
  });

  it("stays closed once it is a fold, though its line is on the screen", () => {
    const next = redraw(draw(ARRIVED, [], asListed), [
      ...ARRIVED,
      SECOND_ANSWER,
      THIRD_ROW,
    ]);

    expect(shape(next.rows)).toEqual([
      `issue [${ONE_ISSUE}]`,
      `second (${SECOND} · 1)`,
      "assistant:t2 end",
      "third",
    ]);
  });

  it("folds when its rows were not loaded in the draw before", () => {
    const next = redraw(draw([SECOND_ROW], [], asListed), ARRIVED);

    expect(shape(next.rows)).toEqual(FOLDED);
  });

  it.each([
    {
      stays: "the kept one",
      onScreen: ["issue"],
      drawn: [
        `issue (${ONE_ISSUE})`,
        "assistant:t1",
        `second [${SECOND} · 1]`,
        "third",
      ],
    },
    {
      stays: "the newly answered one",
      onScreen: ["second"],
      drawn: [
        `issue [${ONE_ISSUE}]`,
        `second (${SECOND} · 1)`,
        "assistant:t2 end",
        "third",
      ],
    },
  ])(
    "leaves $stays open when it alone is on the screen as another folds",
    ({ onScreen, drawn }) => {
      const next = arrival(
        drawKept(),
        [...ARRIVED, SECOND_ANSWER, THIRD_ROW],
        onScreen,
      );

      expect(shape(next.rows)).toEqual(drawn);
    },
  );

  it("stays open off the screen while no other issue starts to fold", () => {
    const next = arrival(drawKept(), [...ARRIVED, SECOND_ANSWER], []);

    expect(shape(next.rows)).toEqual([...KEPT, "assistant:t2"]);
  });

  it.each([
    { from: "the reader", id: "mine", as: {}, folds: true },
    {
      from: "an agent",
      id: "mine",
      as: {
        agentSenderInfo: {
          agentId: "agent-2",
          senderTitle: null,
          expectReply: false,
          responseId: null,
        },
      },
      folds: false,
    },
    {
      from: "another member",
      id: "mine",
      as: { senderUserId: "member-2" },
      folds: false,
    },
    {
      from: "an answer to a request",
      id: "request-answer:r1",
      as: {},
      folds: false,
    },
    {
      from: "an answer to questions",
      id: "mine",
      as: {
        questionAnswers: { questionMessageId: "question", answers: [] },
      },
      folds: false,
    },
  ])(
    "folds for a new message of the reader's own: $from",
    ({ id, as, folds }) => {
      const drawn = drawAs(
        [...ARRIVED, SECOND_ANSWER, ownerRow(id, DAY_ONE + 100)],
        {
          open: [],
          closed: [],
          before: drawKept().drawnIssues,
          isOnScreen: EVERYTHING,
          followsEnd: true,
        },
        (rows) =>
          rows.map((row) =>
            row.kind === "hydrated" && row.model.id === id
              ? { ...row, model: { ...row.model, ...as } }
              : row,
          ),
      );

      expect(shape(drawn.rows)).toEqual(
        folds
          ? [`issue [${ONE_ISSUE}]`, `second [${SECOND} · 1]`, id]
          : [
              `issue (${ONE_ISSUE})`,
              "assistant:t1 endsAtLine",
              `second (${SECOND} · 1)`,
              "assistant:t2 end",
              id,
            ],
      );
    },
  );

  it("stays open when an older message of the reader's loads above it", () => {
    const next = arrival(
      drawKept(),
      [ownerRow("old", DAY_ONE - 10), ...ARRIVED],
      [],
    );

    expect(shape(next.rows)).toEqual(["old", ...KEPT]);
  });

  const mine = ownerRow("mine", DAY_ONE + 100);

  it.each([
    {
      does: "keeps the one on their screen as it starts to fold",
      before: () => draw(FIRST_DRAW, [], asListed),
      messages: [...FIRST_DRAW, mine],
      onScreen: ["issue"],
      drawn: [`issue (${ONE_ISSUE})`, "assistant:t1 end", "mine"],
    },
    {
      does: "leaves one already kept open",
      before: drawKept,
      messages: [...ARRIVED, mine],
      onScreen: [],
      drawn: [...KEPT, "mine"],
    },
    {
      does: "folds one off their screen as it starts to",
      before: () => draw(FIRST_DRAW, [], asListed),
      messages: [...FIRST_DRAW, mine],
      onScreen: [],
      drawn: [`issue [${ONE_ISSUE}]`, "mine"],
    },
  ])(
    "for a message sent by a reader who scrolled up, $does",
    ({ before, messages, onScreen, drawn }) => {
      const next = drawAs(
        messages,
        {
          open: [],
          closed: [],
          before: before().drawnIssues,
          isOnScreen: (key) => onScreen.includes(key),
          followsEnd: false,
        },
        asListed,
      );

      expect(shape(next.rows)).toEqual(drawn);
    },
  );

  const asking = question("request", DAY_ONE + 2, "issue");

  it.each([
    { between: "nothing", mine: [] },
    {
      between: "an earlier message of the reader's",
      mine: [ownerRow("mine", DAY_ONE + 5)],
    },
  ])(
    "stays open when its question is answered, with $between under it",
    ({ mine }) => {
      const asked = (block: ContentBlock): ReadonlyArray<Message> => [
        ISSUE_ROW,
        turn("t1", DAY_ONE + 1, [ANSWERED, block]),
        ...mine,
        SECOND_ROW,
      ];
      const next = redraw(
        draw(asked(asking), [], asListed),
        asked({
          ...asking,
          request: stampOf("request", questionInput(null, []), settlement({})),
        }),
      );

      expect(shape(next.rows)).toEqual([
        `issue (${ONE_ISSUE})`,
        "assistant:t1#0",
        "assistant:t1#1 end",
        ...mine.map(({ messageId }) => messageId),
        "second",
      ]);
    },
  );

  it("folds when the reader closes it, and is not opened again", () => {
    const close = (previous: Drawn, messages: ReadonlyArray<Message>): Drawn =>
      drawAs(
        messages,
        {
          open: [],
          closed: ["issue"],
          before: previous.drawnIssues,
          isOnScreen: EVERYTHING,
          followsEnd: true,
        },
        asListed,
      );
    const closed = close(drawKept(), ARRIVED);
    const next = redraw(closed, [...ARRIVED, SECOND_ANSWER, THIRD_ROW]);

    expect(shape(closed.rows)).toEqual(FOLDED);
    expect(shape(next.rows)).toEqual([
      `issue [${ONE_ISSUE}]`,
      `second (${SECOND} · 1)`,
      "assistant:t2 end",
      "third",
    ]);
  });
});

describe("foldOutsideExchanges: the same issue twice in a day, one kept", () => {
  const again: ReadonlyArray<Message> = [
    issueRow("again", DAY_ONE + 10, "CHECKOUT-42"),
    turn("t2", DAY_ONE + 11, [reply("a2", DAY_ONE + 11, "again")]),
  ];
  const all: ReadonlyArray<Message> = [...FIRST_DRAW, ...again, THIRD_ROW];

  it("gives a closed one and a kept one a line each", () => {
    const next = redraw(draw([...FIRST_DRAW, ...again], [], asListed), all);

    expect(shape(next.rows)).toEqual([
      `issue [${ONE_ISSUE}]`,
      `again (${ONE_ISSUE})`,
      "assistant:t2 end",
      "third",
    ]);
  });

  it("gives two kept ones one line", () => {
    const first = draw(FIRST_DRAW, [], asListed);
    const kept = redraw(first, [...FIRST_DRAW, ...again.slice(0, 1)]);
    const next = redraw(kept, all);

    expect(shape(next.rows)).toEqual([
      `issue (${ISSUE} · 2)`,
      "assistant:t1",
      "again",
      "assistant:t2 end",
      "third",
    ]);
  });
});
